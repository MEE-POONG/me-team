[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $MeTeamUrl,
    [Parameter(Mandatory)] [string] $OfficeUrl,
    [string] $Session = 'meteam-staging'
)

$ErrorActionPreference = 'Stop'
$smoke = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'browser.js') -Raw
$origins = @{ main = $MeTeamUrl; office = $OfficeUrl } | ConvertTo-Json -Compress -EscapeHandling EscapeHtml
$launch = New-TemporaryFile

try {
    [IO.File]::WriteAllText($launch.FullName, "async page => ($smoke)(page, $origins)")
    & npx.cmd --yes --package '@playwright/cli' playwright-cli "-s=$Session" run-code --filename $launch.FullName
    if ($LASTEXITCODE -ne 0) { throw 'Staging browser smoke failed' }
} finally {
    Remove-Item -LiteralPath $launch.FullName
}
