<#
Publish the component catalogue: assemble docs/components/1/components.json from
distribution/components-src/*.json, check every new or changed file or engine archive address
(size and SHA-256 of the bytes actually served), raise the sequence above HEAD and
both live sources, sign it with the studio's updater key and verify it.
The new pair in docs/ is kept only if installation and verification both succeed.

  scripts/publish-components.ps1            # check, sign, leave the result for a commit
  scripts/publish-components.ps1 -SkipFetch # skip full downloads, still probe public engine links

The site serves docs/ of main: the catalogue reaches studios when the commit is on main.
The key is the one build-release.ps1 uses: %USERPROFILE%\.tauri\yue2-studio.key and
its .password beside it, or TAURI_SIGNING_PRIVATE_KEY(_PASSWORD).
#>
param([switch]$SkipFetch)
$ErrorActionPreference = 'Stop'
# Windows PowerShell turns a native program's stderr into a terminating error under Stop; its exit code decides instead.
function Invoke-Native([string]$Failure, [scriptblock]$Command) {
    $ErrorActionPreference = 'Continue'
    & $Command 2>&1 | ForEach-Object { Write-Host "$_" }
    if ($LASTEXITCODE -ne 0) { throw "[ERROR] $Failure" }
}

function Assert-Download([string]$Name, $Entry, $PreviousEntries, [string]$Temp) {
    $previousUrls = foreach ($before in $PreviousEntries) {
        if ($before.sha256 -eq $Entry.sha256 -and $before.bytes -eq $Entry.bytes) {
            $before.url
            $before.mirrors
        }
    }

    $urls = @($Entry.url)
    if ($Entry.mirrors) { $urls += $Entry.mirrors }
    foreach ($url in $urls) {
        if ($previousUrls -ccontains $url) { continue }

        Write-Output "[..] checking ${Name}: $url"
        try {
            Invoke-Native "${Name}: $url is not reachable" { curl.exe -fsSL --retry 3 -o $Temp $url }
            $length = (Get-Item $Temp).Length
            $sha = (Get-FileHash -Algorithm SHA256 $Temp).Hash.ToLowerInvariant()
            if ($length -ne $Entry.bytes -or $sha -ne $Entry.sha256) {
                throw "[ERROR] ${Name}: $url served $length bytes, SHA $sha; the table says $($Entry.bytes), $($Entry.sha256)"
            }
        } finally { Remove-Item -LiteralPath $Temp -Force -ErrorAction SilentlyContinue }
    }
}

function Assert-PublicEngineArchives($Data, [string]$Temp) {
    # HEAD may already contain an unpublished candidate. Probe the actual public
    # URLs even when the full archive was verified locally or in a previous run.
    $urls = foreach ($entry in $Data.engines) { $entry.url; $entry.mirrors }
    $urls += foreach ($property in $Data.files.PSObject.Properties) {
        foreach ($link in (@($property.Value.url) + @($property.Value.mirrors))) {
            if ($property.Name -like 'recipe-*' -or $link -like 'https://github.com/*/releases/download/*') { $link }
        }
    }
    foreach ($url in ($urls | Where-Object { $_ } | Sort-Object -Unique -CaseSensitive)) {
        try {
            $result = curl.exe -q -fsSL --retry 2 --max-time 45 --range 0-15 --max-filesize 16 -o $Temp -w '%{http_code}:%{size_download}' $url
            if ($LASTEXITCODE -ne 0 -or $result -ne '206:16') {
                throw "[ERROR] public engine archive unavailable or invalid range response (${result}): $url"
            }
        } finally { Remove-Item -LiteralPath $Temp -Force -ErrorAction SilentlyContinue }
    }
}

function Get-CatalogueSequence($Data, [string]$Source) {
    $value = $Data.sequence
    if (($value -isnot [int] -and $value -isnot [long]) -or $value -lt 0) {
        throw "[ERROR] ${Source}: expected a non-negative integer sequence within the publisher's Int64 range"
    }
    return [long]$value
}

$root = Split-Path -Parent $PSScriptRoot
$relative = 'docs/components/1/components.json'
$catalogue = Join-Path $root $relative
$catalogueDirectory = Split-Path -Parent $catalogue
$publishedUrls = @(
    'https://timoncool.github.io/YuE2-Studio/components/1/components.json'
    "https://raw.githubusercontent.com/timoncool/YuE2-Studio/main/$relative"
)

$keyFile = Join-Path $env:USERPROFILE '.tauri\yue2-studio.key'
if ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY) -and (Test-Path $keyFile)) {
    $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -Raw $keyFile).Trim()
}
if ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) -and (Test-Path "$keyFile.password")) {
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (Get-Content -Raw "$keyFile.password").Trim()
}
foreach ($name in 'TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD') {
    if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name))) { throw "[ERROR] $name is empty" }
}

New-Item -ItemType Directory -Force -Path $catalogueDirectory | Out-Null
try {
    $lock = [IO.FileStream]::new((Join-Path $catalogueDirectory '.publish.lock'), 'OpenOrCreate', 'ReadWrite', 'None', 4096, 'DeleteOnClose')
} catch {
    throw "[ERROR] could not lock ${catalogueDirectory} for publication: $($_.Exception.Message)"
}

$work = Join-Path $catalogueDirectory ('.publish-' + [guid]::NewGuid())
$preserveWork = $false
try {
    $committed = git -C $root ls-tree --name-only HEAD -- $relative
    if ($LASTEXITCODE -ne 0) { throw '[ERROR] could not inspect the catalogue in HEAD' }
    $old = $null
    $sequence = 0L
    if ($committed) {
        $committedJson = git -C $root show "HEAD:$relative" | Out-String
        if ($LASTEXITCODE -ne 0) { throw '[ERROR] could not read the catalogue in HEAD' }
        $old = ConvertFrom-Json -InputObject $committedJson
        $sequence = Get-CatalogueSequence $old 'HEAD'
    }

    New-Item -ItemType Directory -Path $work | Out-Null
    $next = Join-Path $work 'components.json'
    Invoke-Native 'the catalogue tables do not assemble' { python (Join-Path $root 'distribution\components-src\build_catalogue.py') $next }

    $data = Get-Content -Raw -Encoding utf8 $next | ConvertFrom-Json
    Assert-PublicEngineArchives $data (Join-Path $work 'probe')
    if (-not $SkipFetch) {
        $temp = Join-Path $work 'download'
        foreach ($property in $data.files.PSObject.Properties) {
            $before = if ($old) { $old.files.($property.Name) } else { $null }
            Assert-Download $property.Name $property.Value $before $temp
        }
        foreach ($engine in $data.engines) {
            $previous = $old.engines | Where-Object {
                $_.engine -ceq $engine.engine -and $_.platform -ceq $engine.platform -and
                $_.revision -ceq $engine.revision -and $_.archive -ceq $engine.archive
            }
            Assert-Download $engine.archive $engine $previous $temp
        }
    }

    foreach ($url in $publishedUrls) {
        try {
            $response = Invoke-WebRequest -Uri $url -Headers @{ 'Cache-Control' = 'no-cache' } -TimeoutSec 30 -UseBasicParsing
            $live = ConvertFrom-Json -InputObject $response.Content
        } catch {
            throw "[ERROR] the published catalogue at $url could not be read: $($_.Exception.Message)"
        }
        $sequence = [Math]::Max($sequence, (Get-CatalogueSequence $live $url))
    }
    if ($sequence -eq [long]::MaxValue) { throw '[ERROR] the catalogue sequence cannot be incremented' }
    $sequence += 1L
    Invoke-Native 'could not stamp the sequence' { python -c "import json,sys,datetime;p=sys.argv[1];d=json.load(open(p,encoding='utf-8'));d['sequence']=int(sys.argv[2]);d['published']=datetime.date.today().isoformat();open(p,'w',encoding='utf-8',newline='\n').write(json.dumps(d,ensure_ascii=False,indent=1)+'\n')" $next $sequence }

    Push-Location (Join-Path $root 'desktop')
    try {
        $schemaFile = Join-Path $root 'config/training-schemas.json'
        if (Test-Path -LiteralPath $schemaFile) {
            # Preserve all other catalogue bytes (including dates and large numeric values).
            $schemas = [IO.File]::ReadAllText($schemaFile).Trim()
            if (!$schemas.StartsWith('[')) { throw 'training-schemas.json must be a JSON array' }
            ConvertFrom-Json -InputObject $schemas -ErrorAction Stop | Out-Null
            $body = [IO.File]::ReadAllText($next)
            if (!$body.StartsWith('{') -or $body -match '"training_schemas"\s*:') { throw 'Unexpected catalogue structure' }
            [IO.File]::WriteAllText($next, $body.Insert(1, '"training_schemas":' + $schemas + ','), [Text.UTF8Encoding]::new($false))
        }
        Invoke-Native 'signing failed' { npx tauri signer sign $next }
    } finally { Pop-Location }
    if (-not (Test-Path "$next.sig")) { throw '[ERROR] no signature was written' }

    $names = 'components.json', 'components.json.sig'
    $installed = @()
    try {
        foreach ($name in $names) {
            $publicationStep = "installing $name"
            $current = Join-Path $catalogueDirectory $name
            $candidate = Join-Path $work $name
            if (Test-Path -LiteralPath $current -PathType Leaf) {
                [IO.File]::Move($current, (Join-Path $work "$name.previous"))
            }
            [IO.File]::Move($candidate, $current)
            $installed += $name
        }
        $publicationStep = 'verifying the signed catalogue'
        Push-Location (Join-Path $root 'crates\music-server')
        try { Invoke-Native 'the signed catalogue does not verify' { cargo test --lib components:: --quiet } }
        finally { Pop-Location }
    } catch {
        $failure = "[ERROR] ${publicationStep} failed: $($_.Exception.Message)"
        $rollbackErrors = foreach ($name in $names) {
            try {
                $current = Join-Path $catalogueDirectory $name
                $backup = Join-Path $work "$name.previous"
                if ($name -in $installed) {
                    Remove-Item -LiteralPath $current -Force
                }
                if (Test-Path -LiteralPath $backup) { [IO.File]::Move($backup, $current) }
            } catch {
                "${name}: $($_.Exception.Message)"
            }
        }
        if ($rollbackErrors) {
            $preserveWork = $true
            throw "$failure; rollback failed, recovery files remain in ${work}: $($rollbackErrors -join '; ')"
        }
        throw $failure
    }
} finally {
    try {
        if (-not $preserveWork -and (Test-Path -LiteralPath $work)) {
            Remove-Item -LiteralPath $work -Recurse -Force
        }
    } finally { $lock.Dispose() }
}
Write-Output "[OK] components.json sequence $sequence signed; commit docs/components, and it is live once on main"
