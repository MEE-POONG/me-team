[CmdletBinding()]
param([ValidatePattern('^[a-f0-9]{32}$')] [string] $FixtureId)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

$network = 'meteam-gate-20261211'
$mongo = 'meteam-gate-mongo'
$apps = [ordered]@{
    'meteam-gate-main' = 'http://127.0.0.1:20420/api/health/ready'
    'meteam-gate-office' = 'http://127.0.0.1:20404/api/health/ready'
}

function Invoke-Docker {
    $output = & docker @args
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed: $($args[0])" }
    $output
}

function Get-AppIdentity {
    @(foreach ($container in $apps.Keys) {
        Invoke-Docker inspect --format '{{.Id}} {{.State.StartedAt}} {{.RestartCount}}' $container
    }) -join "`n"
}

function Wait-AppHealth([int]$statusCode, [string]$dockerStatus, [int]$seconds) {
    $deadline = (Get-Date).AddSeconds($seconds)
    do {
        $samples = @(foreach ($container in $apps.Keys) {
            $elapsed = [System.Diagnostics.Stopwatch]::StartNew()
            $response = Invoke-WebRequest -Uri $apps[$container] -SkipHttpErrorCheck -TimeoutSec 5 -MaximumRedirection 0
            $elapsed.Stop()
            $health = Invoke-Docker inspect --format '{{.State.Health.Status}}' $container
            [pscustomobject]@{ Container = $container; Http = $response.StatusCode; Docker = $health;
                Milliseconds = $elapsed.ElapsedMilliseconds; ExpectedBody = ($response.Content | ConvertFrom-Json).ok -eq ($statusCode -eq 200) }
        })
        if (-not ($samples | Where-Object { $_.Http -ne $statusCode -or $_.Docker -ne $dockerStatus -or -not $_.ExpectedBody })) {
            $samples | ConvertTo-Json -Compress
            return
        }
        Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $deadline)
    throw "Expected both fixture apps to return HTTP $statusCode and report Docker status $dockerStatus"
}

foreach ($container in @($apps.Keys) + $mongo) {
    $connected = Invoke-Docker inspect --format "{{if index .NetworkSettings.Networks `"$network`"}}yes{{end}}" $container
    if ($connected -ne 'yes') { throw "$container is not in the release fixture network" }
    if ($FixtureId) {
        $owner = Invoke-Docker inspect --format '{{if .Config.Labels}}{{index .Config.Labels "me-team.release-fixture"}}{{end}}' $container
        if ($owner -ne $FixtureId) { throw "$container is not part of this release fixture run" }
    }
}

$identity = Get-AppIdentity
Wait-AppHealth 200 'healthy' 40
Invoke-Docker stop --time 5 $mongo | Out-Null
try {
    Wait-AppHealth 503 'unhealthy' 125
} finally {
    Invoke-Docker start $mongo | Out-Null
}
Wait-AppHealth 200 'healthy' 75
if ((Get-AppIdentity) -ne $identity) { throw 'An application restarted during the dependency failure test' }
Write-Output 'Both containers recovered with their original start times and restart counts.'
