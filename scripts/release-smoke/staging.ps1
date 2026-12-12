[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $MeTeamUrl,
    [Parameter(Mandatory)] [string] $OfficeUrl,
    [switch] $CheckOnly,
    [guid] $FixtureAccountId = [guid]::Empty,
    [string] $Session = 'meteam-staging'
)

$ErrorActionPreference = 'Stop'
$smoke = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'browser.js') -Raw
$settings = @{ main = $MeTeamUrl; office = $OfficeUrl; checkOnly = [bool]$CheckOnly }
if ($FixtureAccountId -ne [guid]::Empty) { $settings.fixtureAccountId = $FixtureAccountId.ToString() }
$arguments = $settings | ConvertTo-Json -Compress -EscapeHandling EscapeHtml
$launch = New-TemporaryFile

try {
    [IO.File]::WriteAllText($launch.FullName, "async page => ($smoke)(page, $arguments)")
    & npx.cmd --yes --package '@playwright/cli' playwright-cli "-s=$Session" run-code --filename $launch.FullName
    if ($LASTEXITCODE -ne 0) { throw 'Staging browser smoke failed' }
} finally {
    Remove-Item -LiteralPath $launch.FullName
}
