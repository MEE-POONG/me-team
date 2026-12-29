#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $MeTeamImage,
    [Parameter(Mandatory)] [string] $OfficeImage
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$runId = [guid]::NewGuid().ToString('N')
$label = "me-team.release-fixture=$runId"
$network = 'meteam-gate-20261211'
$session = "meteam-release-$runId"
$certs = Join-Path ([IO.Path]::GetTempPath()) "meteam-gate-$runId"
$networkId = $null
$browserStarted = $false
$passed = $false

function Invoke-Docker {
    $output = & docker @args
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed: $($args[0])" }
    $output
}

function Invoke-Playwright {
    & npx.cmd --yes --package '@playwright/cli' playwright-cli "-s=$session" @args
    if ($LASTEXITCODE -ne 0) { throw "Playwright command failed: $($args[0])" }
}

function Wait-For([string] $description, [scriptblock] $check) {
    $deadline = (Get-Date).AddSeconds(60)
    do {
        try { if (& $check) { return } } catch { Write-Verbose $_.Exception.Message }
        Start-Sleep -Seconds 1
    } while ((Get-Date) -lt $deadline)
    throw "Timed out waiting for $description"
}

function Test-Http([string] $url, [int] $status) {
    (Invoke-WebRequest $url -MaximumRedirection 0 -TimeoutSec 5 -SkipHttpErrorCheck).StatusCode -eq $status
}

$engine = if ($env:DOCKER_HOST -and !$env:DOCKER_CONTEXT) { $env:DOCKER_HOST } else {
    Invoke-Docker context inspect --format '{{.Endpoints.docker.Host}}'
}
if ($engine -notmatch '^(npipe:|unix:|tcp://(localhost|127\.0\.0\.1|\[::1\]):)') {
    throw 'Use a local Docker engine for the loopback smoke fixture.'
}
if (Get-NetTCPConnection -State Listen -LocalPort 20404,20420,20425 -ErrorAction SilentlyContinue) {
    throw 'The local fixture needs ports 20404, 20420 and 20425.'
}
$mainId = Invoke-Docker image inspect --format '{{.Id}}' -- $MeTeamImage
$officeId = Invoke-Docker image inspect --format '{{.Id}}' -- $OfficeImage
if ($mainId -notmatch '^sha256:[a-f0-9]{64}$' -or $officeId -notmatch '^sha256:[a-f0-9]{64}$') {
    throw 'Expected one local image per application.'
}
[ordered]@{MeTeamImage=$mainId;OfficeImage=$officeId} | ConvertTo-Json -Compress

try {
    $networkId = Invoke-Docker network create --label $label $network
    New-Item -ItemType Directory -Path $certs | Out-Null
    $mailbox = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'mailbox.mjs')).Path
    $database = 'mongodb://mongo:27017/meteam_release_fixture?replicaSet=rs0&serverSelectionTimeoutMS=5500'
    $certArgs = @(
        'run','--rm','--pull','never','--network','none','--label',$label,'--mount',"type=bind,source=$certs,target=/qa",
        '--entrypoint','openssl',$officeId,'req','-x509','-newkey','rsa:2048','-nodes',
        '-keyout','/qa/smtp.key','-out','/qa/smtp.crt','-days','1','-subj','/CN=qa-smtp','-addext','subjectAltName=DNS:qa-smtp'
    )
    Invoke-Docker @certArgs | Out-Null
    $mailArgs = @(
        'run','-d','--pull','never','--label',$label,'--name','meteam-gate-mail',
        '--network',$networkId,'--network-alias','qa-smtp','-p','127.0.0.1:20425:8025','--no-healthcheck',
        '--mount',"type=bind,source=$certs,target=/qa,readonly",'--mount',"type=bind,source=$mailbox,target=/app/qa-mailbox.mjs,readonly",
        '--entrypoint','node',$mainId,'/app/qa-mailbox.mjs'
    )
    Invoke-Docker @mailArgs | Out-Null
    $officeArgs = @(
        'run','-d','--pull','never','--label',$label,'--name','meteam-gate-office',
        '--network',$networkId,'-p','127.0.0.1:20404:3004','-e',"DATABASE_URL=$database",
        '-e','ME_TEAM_APP_BASE_URL=http://127.0.0.1:20420',$officeId
    )
    Invoke-Docker @officeArgs | Out-Null
    Wait-For 'Office HTTP 503 before MongoDB starts' { Test-Http 'http://127.0.0.1:20404/api/health/ready' 503 }
    Write-Output 'Office startup readiness without MongoDB: 503'

    Invoke-Docker run -d --label $label --name meteam-gate-mongo --network $networkId --network-alias mongo mongo:8 --replSet rs0 --bind_ip_all | Out-Null
    Wait-For 'MongoDB ping' { (Invoke-Docker exec meteam-gate-mongo mongosh --quiet --eval 'db.adminCommand({ping:1}).ok') -eq '1' }
    Invoke-Docker exec meteam-gate-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'mongo:27017'}]}).ok" | Out-Null
    Wait-For 'MongoDB replica set primary' { (Invoke-Docker exec meteam-gate-mongo mongosh --quiet --eval 'db.hello().isWritablePrimary') -eq 'true' }

    $cert = Join-Path $certs 'smtp.crt'
    $mainArgs = @(
        'run','-d','--pull','never','--label',$label,'--name','meteam-gate-main','--network',$networkId,'-p','127.0.0.1:20420:20020',
        '-e',"DATABASE_URL=$database",'-e','APP_BASE_URL=http://127.0.0.1:20420','-e','SMTP_URL=smtps://qa-smtp:2465',
        '-e','SMTP_FROM=release@example.test','-e','NODE_EXTRA_CA_CERTS=/qa/ca.crt',
        '--mount',"type=bind,source=$cert,target=/qa/ca.crt,readonly",$mainId
    )
    Invoke-Docker @mainArgs | Out-Null
    Invoke-Docker exec -e 'ME_ADMIN_PASSWORD=release-office-test-12345' meteam-gate-office node server/admin-setup.ts create release-admin@example.test 'Release QA Admin' | Out-Null
    Wait-For 'MeTeam readiness' { Test-Http 'http://127.0.0.1:20420/api/health/ready' 200 }
    Wait-For 'Office readiness' { Test-Http 'http://127.0.0.1:20404/api/health/ready' 200 }
    Wait-For 'SMTP fixture readiness' {
        (Invoke-RestMethod 'http://127.0.0.1:20425/ready' -MaximumRedirection 0 -TimeoutSec 5).lostAcknowledgement -eq $true
    }

    $browserStarted = $true
    Invoke-Playwright open 'http://127.0.0.1:20420/register' --browser=chrome
    Invoke-Playwright run-code "--filename=$(Join-Path $PSScriptRoot 'browser.js')"
    & (Join-Path $PSScriptRoot 'readiness.ps1') -FixtureId $runId
    $passed = $true
} finally {
    if ($browserStarted) {
        try { Invoke-Playwright close } catch { Write-Warning $_.Exception.Message }
    }
    if ($networkId) {
        try {
            $containers = @(Invoke-Docker ps -aq --no-trunc --filter "label=$label")
            if ($containers.Count) { Invoke-Docker rm -f -v @containers | Out-Null }
            Invoke-Docker network rm $networkId | Out-Null
        } catch {
            if ($passed) { throw }
            Write-Warning $_.Exception.Message
        } finally {
            foreach ($file in @('smtp.key','smtp.crt')) {
                $path = Join-Path $certs $file
                if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path }
            }
            if ((Test-Path -LiteralPath $certs -PathType Container) -and !(Get-ChildItem -LiteralPath $certs -Force)) {
                Remove-Item -LiteralPath $certs
            }
        }
    }
}
