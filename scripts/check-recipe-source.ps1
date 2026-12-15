param(
    [Parameter(Mandatory)][ValidateSet('ace-server','am-server')][string]$Target,
    [Parameter(Mandatory)][string]$Source
)
# The committed recipe and its ggml gitlink define the build. A successful
# reverse-apply alone would also accept a tree containing unrelated changes.
$ErrorActionPreference = 'Stop'
$Source = (Resolve-Path -LiteralPath $Source).Path
$expected = if ($Target -eq 'ace-server') {
    'd8a79c3ea2a1b345071febf7ef7371dd2fb300d6'
} else {
    '8f5717dcf6bf5ed5412c89505e5933802a1e57da'
}
$commit = git -C $Source rev-parse HEAD
if ($LASTEXITCODE -or $commit -cne $expected) { throw "Unexpected $Target revision: $commit" }
$link = git -C $Source rev-parse HEAD:./ggml
if ($LASTEXITCODE) { throw 'Missing ggml gitlink.' }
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
