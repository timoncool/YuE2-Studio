# Run from a Windows release checkout. Reads ZIPs in place; no unpacking or SDK.
param(
    [string[]]$ArchiveRoots,
    [string]$Report
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
if (!$ArchiveRoots) {
    if ($env:UMS_RELEASE_ARCHIVES) { $ArchiveRoots = $env:UMS_RELEASE_ARCHIVES -split ';' }
    elseif ($env:YUE_ENGINE_BUILD_ROOT) {
        $ArchiveRoots = @((Join-Path $env:YUE_ENGINE_BUILD_ROOT 'packages'))
        $source = Get-Content -Raw -LiteralPath (Join-Path $repo 'distribution/components-src/ace-music.json') | ConvertFrom-Json
        if ($source.audio_tool_servers.windows.audiocpp -match '^recipe-acpp-([a-f0-9]+)-windows-') {
            $ArchiveRoots += Join-Path (Split-Path $env:YUE_ENGINE_BUILD_ROOT -Parent) "acpp-asset-$($Matches[1])"
        }
    } else { throw 'Supply -ArchiveRoots or set UMS_RELEASE_ARCHIVES to the ZIP folders separated by semicolons.' }
}
if (!$Report) { $Report = Join-Path $repo 'target/recipe-release-windows.json' }
$oldRoots = $env:UMS_RELEASE_ARCHIVES
$oldReport = $env:UMS_RELEASE_REPORT
try {
    $env:UMS_RELEASE_ARCHIVES = ($ArchiveRoots | ForEach-Object { [IO.Path]::GetFullPath($_) }) -join ';'
    $env:UMS_RELEASE_REPORT = [IO.Path]::GetFullPath($Report)
    [IO.Directory]::CreateDirectory((Split-Path $env:UMS_RELEASE_REPORT -Parent)) | Out-Null
    $start = [DateTime]::UtcNow
    & cargo test --locked --offline --manifest-path (Join-Path $repo 'Cargo.toml') -p music-server --lib -- --ignored --exact components::recipe_release::windows_release_archives --nocapture
    if ($LASTEXITCODE) { throw "Runtime package verification failed. Report: $Report" }
    $file = Get-Item -LiteralPath $env:UMS_RELEASE_REPORT
    $result = Get-Content -Raw -LiteralPath $file.FullName | ConvertFrom-Json
    if ($file.LastWriteTimeUtc -lt $start -or !$result.passed.Count -or $result.failed.Count) { throw 'No fresh, successful ZIP report.' }
    Write-Host "Verified $($result.passed.Count) Windows archives, catalogue $($result.sequence). Static checks only: $Report"
} finally {
    $env:UMS_RELEASE_ARCHIVES = $oldRoots
    $env:UMS_RELEASE_REPORT = $oldReport
}
