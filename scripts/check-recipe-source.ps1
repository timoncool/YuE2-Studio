param(
    [Parameter(Mandatory)][ValidateSet('ace-server','am-server')][string]$Target,
    [Parameter(Mandatory)][string]$Source
)
# The committed recipe and its ggml gitlink define the build. A successful
# reverse-apply alone would also accept a tree containing unrelated changes.
$ErrorActionPreference = 'Stop'
$Source = (Resolve-Path -LiteralPath $Source).Path
$pins = @{
    'ace-server' = @{
        commit = 'b31997c16c465af2a1209a70c418b386e22ecf0a'
        ggml = 'dde444ea49fc4345722f44aaec85252f88b00e68'
    }
    'am-server' = @{
        commit = 'bec15d1a593320d754fc6e9d919b3f5202c1d254'
        ggml = '9b044a1dabb929ba14444fab3fdff5ddebe067ee'
    }
}
$expected = $pins[$Target]
$commit = git -C $Source rev-parse HEAD
if ($LASTEXITCODE -or $commit -cne $expected.commit) { throw "Unexpected $Target revision: $commit" }
$link = git -C $Source rev-parse HEAD:./ggml
if ($LASTEXITCODE -or $link -cne $expected.ggml) { throw "Unexpected $Target ggml gitlink: $link" }
$ggml = git -C "$Source/ggml" rev-parse HEAD
if ($LASTEXITCODE -or $ggml -cne $link) { throw "Unexpected ggml revision: $ggml" }
$dirty = git -C "$Source/ggml" status --porcelain --untracked-files=normal --ignore-submodules=none
if ($LASTEXITCODE -or $dirty) { throw 'Unexpected ggml changes.' }

$previous = $env:GIT_INDEX_FILE
$index = Join-Path $Source ('.recipe-index-' + [guid]::NewGuid().ToString('N'))
try {
    $env:GIT_INDEX_FILE = $index
    git -C $Source read-tree HEAD
    if ($LASTEXITCODE) { throw 'Cannot read pinned tree.' }
    git -C $Source diff --exit-code --name-only --ignore-submodules=none --
    if ($LASTEXITCODE) { throw "Unexpected changes in $Target sources." }
    $extra = git -C $Source ls-files --others --exclude-standard -- . ':!build-server-*' ":!$([IO.Path]::GetFileName($index))"
    if ($LASTEXITCODE -or $extra) { throw "Unexpected files in $Target sources: $extra" }
} finally {
    if ($null -eq $previous) {
        [Environment]::SetEnvironmentVariable('GIT_INDEX_FILE', [NullString]::Value, 'Process')
    } else {
        $env:GIT_INDEX_FILE = $previous
    }
    if (Test-Path -LiteralPath $index) { Remove-Item -LiteralPath $index }
}
