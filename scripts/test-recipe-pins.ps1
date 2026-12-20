using namespace System.Management.Automation.Language

param(
    [Parameter(Mandatory)][string]$HotSource,
    [Parameter(Mandatory)][string]$AmSource
)

$ErrorActionPreference = 'Stop'

function Read-ScriptAst([string]$Name) {
    $path = Join-Path $PSScriptRoot $Name
    $errors = $null
    $ast = [Parser]::ParseFile($path, [ref]$null, [ref]$errors)
    if ($errors.Count) { throw "$Name parser errors: $($errors -join '; ')" }
    return $ast
}

function Get-Revision([string]$Directory, [string]$Revision) {
    $sha = git -C $Directory rev-parse --verify $Revision
    if ($LASTEXITCODE -or $sha -cnotmatch '^[0-9a-f]{40}$') {
        throw "Cannot resolve $Revision in $Directory"
    }
    return $sha
}

$checker = Read-ScriptAst 'check-recipe-source.ps1'
$tools = Read-ScriptAst 'build-hotstep-tools.ps1'
$runtime = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'build-recipe-runtime.sh')
$assignment = $checker.Find({
    param($node)
    $node -is [AssignmentStatementAst] -and $node.Left.Extent.Text -ceq '$pins'
}, $false)
$pins = $assignment.Right.Find({ param($node) $node -is [HashtableAst] }, $false).SafeGetValue()
if ($pins.Count -ne 2) { throw 'Expected exactly two server recipes.' }

$recipes = @(
    @{
        target = 'ace-server'; source = $HotSource; repo = 'timoncool/HOT-Step-CPP'
        commit = 'b31997c16c465af2a1209a70c418b386e22ecf0a'
    }
    @{
        target = 'am-server'; source = $AmSource; repo = 'timoncool/acemusic.cpp'
        commit = 'bec15d1a593320d754fc6e9d919b3f5202c1d254'
    }
)
foreach ($recipe in $recipes) {
    $target = $recipe.target
    $commit = Get-Revision $recipe.source 'HEAD'
    if ($commit -cne $recipe.commit) {
        throw "$target checkout is $commit, expected $($recipe.commit)"
    }
    $link = Get-Revision $recipe.source 'HEAD:./ggml'
    $ggml = Get-Revision (Join-Path $recipe.source 'ggml') 'HEAD'
    if ($link -cne $ggml) { throw "$target gitlink $link differs from ggml HEAD $ggml" }
    if ($pins[$target].commit -cne $commit -or $pins[$target].ggml -cne $ggml) {
        throw "$target PowerShell pins differ from checkout: $commit ggml $ggml"
    }
    $branches = [regex]::Matches($runtime, "(?ms)^[ \t]*$target\)([^;]*);;")
    if ($branches.Count -ne 1) { throw "Expected one shell branch for $target" }
    $branch = $branches[0].Groups[1].Value
    foreach ($entry in "repo=$($recipe.repo)", "commit=$commit", "ggml=$ggml") {
        if ($branch -cnotmatch "(?m)^[ \t]*$([regex]::Escape($entry))\s*$") {
            throw "$target shell recipe must specify $entry"
        }
    }
    Write-Output "$target $commit ggml $ggml"
}

# Bind only the parameter block, never the checkout, build or packaging commands.
$bind = [scriptblock]::Create($tools.ParamBlock.Extent.Text + [Environment]::NewLine + '$Parallelism')
if ((& $bind -OutputDirectory '.') -ne [Environment]::ProcessorCount) {
    throw 'Unexpected default Parallelism.'
}
if ((& $bind -OutputDirectory '.' -Parallelism 3) -ne 3) { throw 'Parallelism override failed.' }
foreach ($invalid in 0, -1) {
    try {
        & $bind -OutputDirectory '.' -Parallelism $invalid
        throw "Parallelism accepted $invalid"
    } catch [System.Management.Automation.ParameterBindingException] {
        if ($_.Exception.ParameterName -ne 'Parallelism') { throw }
    }
}
if ($tools.Extent.Text -cnotmatch 'cmake --build [^\r\n]*--parallel \$Parallelism"') {
    throw 'HOT-Step build does not use Parallelism.'
}
Write-Output 'Parallelism default, override, range and CMake binding OK'
