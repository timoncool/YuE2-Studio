param(
    [Parameter(Mandatory)][ValidateSet('ace-server','am-server')][string]$Target,
    [Parameter(Mandatory)][string]$Source
)
# The committed recipe and its ggml gitlink define the build. A successful
# reverse-apply alone would also accept a tree containing unrelated changes.
$ErrorActionPreference = 'Stop'
$Source = (Resolve-Path -LiteralPath $Source).Path
$expected = if ($Target -eq 'ace-server') {
    'ed96f7391b1089e54308557fd8f2832dfac68467'
} else {
    'a3581716301d443578a62e2008abdabf6e5394b6'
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
