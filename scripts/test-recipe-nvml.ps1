using namespace System.Management.Automation.Language

$ErrorActionPreference = 'Stop'
$errors = $null
$recipe = [Parser]::ParseFile((Join-Path $PSScriptRoot 'build-recipe-runtime.ps1'), [ref]$null, [ref]$errors)
if ($errors.Count) { throw "Recipe parser errors: $($errors -join '; ')" }
$functionAst = $recipe.Find({
    param($node)
    $node -is [FunctionDefinitionAst] -and $node.Name -eq 'Set-RecipeNvmlInclude'
}, $false)
$call = $recipe.Find({
    param($node)
    $node -is [CommandAst] -and $node.GetCommandName() -eq 'Set-RecipeNvmlInclude'
}, $false)
if (!$functionAst -or !$call) { throw 'Missing NVML preflight function or call.' }
. ([scriptblock]::Create($functionAst.Extent.Text))
$probe = [scriptblock]::Create($recipe.ParamBlock.Extent.Text + [Environment]::NewLine + $call.Extent.Text)

function Test-NvmlCase($Target, $Backend, $Directory, [switch]$Reject, [switch]$Added,
    [string]$ErrorPattern = '*-NvmlIncludeDirectory*only one*nvml.h*') {
    $before = $env:INCLUDE
    $changedEnvironment = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $arguments = @{ Target = $Target; Backend = $Backend; Source = '.'; BuildDirectory = $build }
    if ($Directory) { $arguments.NvmlIncludeDirectory = $Directory }
    $rejected = $false
    try {
        & $probe @arguments
    } catch {
        if (!$Reject -or $_.Exception.Message -notlike $ErrorPattern) { throw }
        $rejected = $true
    }
    $case = "$Target $Backend [$Directory]"
    if ($Reject -ne $rejected) { throw "Unexpected preflight result: $case" }
    $expected = $before
    if ($Added) {
        $expected = $isolated
        if ($before) { $expected += ";$before" }
    }
    if ($env:INCLUDE -cne $expected -or $changedEnvironment.Contains('INCLUDE') -ne $Added) {
        throw "Unexpected INCLUDE or restoration tracking: $case"
    }
}

$originalInclude = $env:INCLUDE
$root = [IO.Directory]::CreateTempSubdirectory('recipe-nvml-')
try {
    $compiler = Join-Path $root.FullName 'cuda\bin\nvcc.exe'
    $build = $root.CreateSubdirectory('build').FullName
    $toolkit = $root.CreateSubdirectory('cuda\include').FullName
    $existing = $root.CreateSubdirectory('existing include').FullName
    $isolated = $root.CreateSubdirectory('NVML only').FullName
    $header = Join-Path $isolated 'nvml.h'
    $missing = Join-Path $root.FullName 'missing'

    [Environment]::SetEnvironmentVariable('INCLUDE', [NullString]::Value, 'Process')
    Test-NvmlCase am-server cuda13 -Reject
    Test-NvmlCase am-server cuda12 $missing -Reject
    Test-NvmlCase am-server cuda12 $isolated -Reject
    [IO.File]::WriteAllText($header, '')
    Test-NvmlCase am-server cuda13 $isolated -Reject
    [IO.File]::WriteAllText($header, '// stub')
    Test-NvmlCase am-server cuda12 $header -Reject
    Test-NvmlCase am-server cuda13 $isolated -Added
    $env:INCLUDE = "$missing;$existing"
    Test-NvmlCase am-server cuda12 "$isolated\." -Added
    Write-Output 'CUDA 12/13: missing, empty, invalid paths and isolated nvml.h with spaces OK'

    $empty = $root.CreateSubdirectory('empty').FullName
    [IO.File]::WriteAllText((Join-Path $empty 'nvml.h'), '')
    [IO.File]::WriteAllText((Join-Path $existing 'nvml.h'), '// existing')
    $env:INCLUDE = "$empty;$existing"
    Test-NvmlCase am-server cuda12 -Reject
    Test-NvmlCase am-server cuda13 $isolated -Added
    Write-Output 'Empty first INCLUDE header shadows later headers; isolated override OK'

    Push-Location -LiteralPath $root.FullName
    try {
        $env:INCLUDE = '.\existing include'
        Test-NvmlCase am-server cuda13 -Reject
        Test-NvmlCase am-server cuda12 $isolated -Added
        $headers = $root.CreateSubdirectory('build\headers').FullName
        [IO.File]::WriteAllText((Join-Path $headers 'nvml.h'), '// build')
        $env:INCLUDE = '.\headers'
        Test-NvmlCase am-server cuda13 $isolated
    } finally {
        Pop-Location
    }
    Write-Output 'Relative INCLUDE resolved from build directory, not caller OK'

    $linked = $root.CreateSubdirectory('linked').FullName
    $linkPath = Join-Path $linked 'nvml.h'
    try {
        [void][IO.File]::CreateSymbolicLink($linkPath, $header)
    } catch {
        if ($_.Exception.GetBaseException().HResult -notin -2147023582, -2147024891) { throw }
        Write-Output 'SKIP symbolic link creation unavailable on this host'
    }
    if ([IO.File]::Exists($linkPath)) {
        $env:INCLUDE = $linked
        Test-NvmlCase am-server cuda13
        [IO.File]::WriteAllText($header, '')
        Test-NvmlCase am-server cuda12 -Reject
        [IO.File]::WriteAllText($header, '// stub')
        $env:INCLUDE = $missing
        Test-NvmlCase am-server cuda13 $linked -Reject
        Write-Output 'Existing symlink checked by target bytes, isolated symlink still rejected'
    }

    $env:INCLUDE = $missing
    [IO.File]::WriteAllText((Join-Path $isolated 'cuda.h'), '// extra')
    Test-NvmlCase am-server cuda13 $isolated -Reject
    foreach ($backend in 'cpu','vulkan') { Test-NvmlCase am-server $backend $isolated }
    foreach ($backend in 'cuda12','cuda13','cuda12-volta') { Test-NvmlCase ace-server $backend $isolated }
    Write-Output 'Extra SDK header rejected; CPU, Vulkan and HOT-Step unaffected'

    $env:INCLUDE = "$missing;$existing"
    Test-NvmlCase am-server cuda12 $isolated
    $env:INCLUDE = $missing
    [IO.File]::WriteAllText((Join-Path $toolkit 'nvml.h'), '// toolkit')
    Test-NvmlCase am-server cuda13 $isolated
    Write-Output 'Existing INCLUDE and selected nvcc toolkit take priority OK'

    [IO.File]::WriteAllText((Join-Path $toolkit 'nvml.h'), '')
    $emptyToolkit = 'Empty CUDA toolkit header:*nvml.h*INCLUDE*-NvmlIncludeDirectory*'
    Test-NvmlCase am-server cuda12 $existing -Reject -ErrorPattern $emptyToolkit
    $env:INCLUDE = $existing
    Test-NvmlCase am-server cuda13 -Reject -ErrorPattern $emptyToolkit
    Write-Output 'Empty toolkit nvml.h rejected despite valid isolated header or INCLUDE'
} finally {
    if ($null -eq $originalInclude) {
        [Environment]::SetEnvironmentVariable('INCLUDE', [NullString]::Value, 'Process')
    } else {
        $env:INCLUDE = $originalInclude
    }
    $root.Delete($true)
}
