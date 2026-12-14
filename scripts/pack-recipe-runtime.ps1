param(
    [Parameter(Mandatory)][ValidateSet('ace-server','am-server')][string]$Target,
    [Parameter(Mandatory)][ValidateSet('cpu','cuda13','cuda12','cuda12-volta','vulkan')][string]$Backend,
    [Parameter(Mandatory)][string]$Source,
    [Parameter(Mandatory)][string]$OutputDirectory
)
# Same flat package as build-hotstep-tools.ps1. Keep the five application-local
# MSVC libraries from build-yue-runtime.ps1. cuBLAS is a shared studio download.
$ErrorActionPreference = 'Stop'
$Source = (Resolve-Path -LiteralPath $Source).Path
$build = Join-Path $Source "build-server-$Backend"
$commit = git -C $Source rev-parse HEAD
if ($LASTEXITCODE -or $commit -notmatch '^[0-9a-f]{40}$') { throw 'Missing source revision.' }
$ggml = git -C "$Source\ggml" rev-parse HEAD
if ($LASTEXITCODE -or $ggml -notmatch '^[0-9a-f]{40}$') { throw 'Missing ggml revision.' }
$cache = Get-Content -LiteralPath "$build\CMakeCache.txt"
function Get-CMakeSetting([string]$Name) {
    $lines = @($cache | Where-Object { $_.StartsWith($Name + ':') })
    if ($lines.Count -ne 1) { throw "Missing or ambiguous CMake setting $Name" }
    return ($lines[0] -split '=', 2)[1]
}
$cuda = $Backend.StartsWith('cuda')
$required = @{
    CMAKE_BUILD_TYPE = 'Release'; GGML_NATIVE = 'OFF'; BUILD_SHARED_LIBS = 'ON'
    GGML_CPU_ALL_VARIANTS = 'ON'; GGML_BACKEND_DL = 'ON'; GGML_OPENMP = 'ON'
    GGML_CUDA_GRAPHS = 'ON'; GGML_LLAMAFILE = 'ON'; GGML_CCACHE = 'ON'
    GGML_CUDA = $(if ($cuda) { 'ON' } else { 'OFF' })
    GGML_VULKAN = $(if ($Backend -eq 'vulkan') { 'ON' } else { 'OFF' })
}
if ($cuda) { $required.GGML_CUDA_NCCL = 'OFF' }
if ($Backend -eq 'cuda12-volta') {
    if ($Target -ne 'ace-server') { throw 'Unexpected Volta profile.' }
    $required.GGML_CUDA_FORCE_CUBLAS = 'ON'
    $required.HOT_STEP_DISABLE_FA = 'ON'
}
if ($cuda) {
    $modern = '75-real;80-real;86-real;89-real;90-real;120a-real'
    $required.CMAKE_CUDA_ARCHITECTURES = switch ($Backend) {
        'cuda13' { $modern }
        'cuda12-volta' { '70-real' }
        'cuda12' {
            if ($Target -eq 'ace-server') { "52-real;60-real;61-real;$modern" }
            else { "52-real;60-real;61-real;70-real;$modern" }
        }
    }
}
foreach ($key in $required.Keys) {
    if ((Get-CMakeSetting $key) -ne $required[$key]) { throw "Wrong $key for $Backend." }
}
$engine = if ($Target -eq 'ace-server') { 'hotstep' } else { 'acemusic' }
$base = "$engine-server-$($commit.Substring(0,8))-windows-x64-$Backend"
$output = [IO.Path]::GetFullPath($OutputDirectory)
$stage = Join-Path $output $base
$zip = "$stage.zip"
if ((Test-Path -LiteralPath $stage) -or (Test-Path -LiteralPath $zip)) {
    throw "Use a clean staging folder; not replacing $stage."
}
$files = @("$Target.exe", 'ggml-base.dll', 'ggml.dll')
$variants = 'x64','sse42','sandybridge','haswell','skylakex','icelake','cascadelake','cannonlake','alderlake'
$files += @($variants | ForEach-Object { "ggml-cpu-$_.dll" })
if ($cuda) { $files += 'ggml-cuda.dll' }
if ($Backend -eq 'vulkan') { $files += 'ggml-vulkan.dll' }
foreach ($item in $files) {
    if (!(Test-Path -LiteralPath "$build\$item" -PathType Leaf)) { throw "Missing $item" }
}
$unexpected = Get-ChildItem -LiteralPath $build -File -Filter 'ggml*.dll' | Where-Object Name -NotIn $files
if ($unexpected) { throw "Stale or unaccounted ggml modules: $($unexpected.Name)" }
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if ($LASTEXITCODE -or !$vs) { throw 'MSVC not found.' }
$redist = Get-ChildItem -LiteralPath "$vs\VC\Redist\MSVC" -Directory |
    Where-Object { $_.Name -match '^\d' } | Sort-Object { [version]$_.Name } | Select-Object -Last 1
$crt = Get-ChildItem -LiteralPath "$($redist.FullName)\x64" -Directory -Filter 'Microsoft.VC*.CRT' | Select-Object -First 1
$omp = Get-ChildItem -LiteralPath "$($redist.FullName)\x64" -Directory -Filter 'Microsoft.VC*.OpenMP' | Select-Object -First 1
if (!$crt -or !$omp) { throw 'Visual C++ redistributables not found.' }
New-Item -ItemType Directory -Path $stage -Force | Out-Null
foreach ($item in $files) { Copy-Item -LiteralPath "$build\$item" -Destination $stage }
foreach ($item in 'msvcp140.dll','msvcp140_1.dll','msvcp140_codecvt_ids.dll','vcruntime140.dll','vcruntime140_1.dll') {
    Copy-Item -LiteralPath (Join-Path $crt.FullName $item) -Destination $stage
}
Copy-Item -LiteralPath "$($omp.FullName)\vcomp140.dll" -Destination $stage
Copy-Item -LiteralPath "$Source\LICENSE" -Destination "$stage\LICENSE-engine.txt"
Copy-Item -LiteralPath "$Source\ggml\LICENSE" -Destination "$stage\LICENSE-ggml.txt"
$stamp = [ordered]@{ commit = $commit; ggml = $ggml; build = $Backend; runtime = "$Target.exe" }
if ($engine -eq 'hotstep') {
    Copy-Item -LiteralPath "$Source\..\LICENSE" -Destination "$stage\LICENSE-HOT-Step.txt"
} else {
    $patch = Join-Path $PSScriptRoot 'acemusic-weights-loader.patch'
    git -C $Source apply --reverse --check $patch
    if ($LASTEXITCODE) { throw 'The approved loader is not applied.' }
    $stamp.loader_sha256 = (Get-FileHash -LiteralPath $patch).Hash.ToLowerInvariant()
}
if ($cuda) {
    $toolkit = Split-Path -Parent (Split-Path -Parent (Get-CMakeSetting 'CMAKE_CUDA_COMPILER'))
    Copy-Item -LiteralPath "$toolkit\LICENSE" -Destination "$stage\CUDA-LICENSE.txt"
    $stamp.cuda_architectures = Get-CMakeSetting 'CMAKE_CUDA_ARCHITECTURES'
    if ($Backend.StartsWith('cuda12')) {
        Copy-Item -LiteralPath "$toolkit\bin\cudart64_12.dll" -Destination $stage
    }
}
[IO.File]::WriteAllText("$stage\runtime.json", ($stamp | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
Compress-Archive -Path "$stage\*" -DestinationPath $zip
$contents = [ordered]@{}
Get-ChildItem -LiteralPath $stage -File | Sort-Object Name | ForEach-Object {
    $contents[$_.Name] = (Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant()
}
[ordered]@{
    zip = $zip; bytes = (Get-Item -LiteralPath $zip).Length
    sha256 = (Get-FileHash -LiteralPath $zip).Hash.ToLowerInvariant()
    commit = $commit; marker = "$Target.exe"; contents = $contents
} | ConvertTo-Json -Depth 3
