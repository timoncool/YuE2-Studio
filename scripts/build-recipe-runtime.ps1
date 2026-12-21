param(
    [Parameter(Mandatory)][ValidateSet('ace-server','am-server')][string]$Target,
    [Parameter(Mandatory)][string]$Source,
    [Parameter(Mandatory)][string]$BuildDirectory,
    [Parameter(Mandatory)][ValidateSet('cpu','vulkan','cuda13','cuda12','cuda12-volta')][string]$Backend,
    [string]$Cuda12Root = 'D:\Projects\_tools\cuda-12.9',
    [int]$Parallelism = [Environment]::ProcessorCount,
    [string]$NvmlIncludeDirectory
)
# Use a clean, pinned source tree with its own submodules, never the development binary.
# This stage only builds; distribution and pin updates are separate after compatibility checks.
$ErrorActionPreference = 'Stop'

function Set-RecipeNvmlInclude($Target, $Backend, $Compiler, $BuildDirectory, $NvmlIncludeDirectory, $ChangedEnvironment) {
    if ($Target -ne 'am-server' -or $Backend -notin 'cuda12','cuda13') { return }

    $toolkitInclude = Join-Path (Split-Path (Split-Path $Compiler)) 'include'
    foreach ($directory in @($toolkitInclude) + ($env:INCLUDE -split ';')) {
        $directory = $directory.Trim().Trim('"')
        if (!$directory) { continue }
        $header = [IO.Path]::GetFullPath("$directory\nvml.h", $BuildDirectory)
        if (!(Test-Path -LiteralPath $header -PathType Leaf)) { continue }
        # FileInfo.Length may describe the link, not the file the compiler opens.
        $stream = [IO.File]::OpenRead($header)
        try {
            if ($stream.Length -gt 0) { return }
        } finally {
            $stream.Dispose()
        }
        if ($directory -eq $toolkitInclude) {
            throw "Empty CUDA toolkit header: $header. The toolkit -I path takes precedence over INCLUDE; -NvmlIncludeDirectory cannot override it."
        }
        # The compiler stops at the first matching header, even if it is empty.
        break
    }

    $message = "Missing NVML header for $Target $Backend. Pass -NvmlIncludeDirectory with a directory containing only one regular, non-empty nvml.h file."
    if (!$NvmlIncludeDirectory -or !(Test-Path -LiteralPath $NvmlIncludeDirectory -PathType Container)) {
        throw $message
    }
    $directory = Get-Item -LiteralPath $NvmlIncludeDirectory -Force
    if ($directory -isnot [IO.DirectoryInfo] -or $directory.FullName.Contains(';') -or
        ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw $message }
    $entries = $directory.GetFileSystemInfos()
    if ($entries.Count -ne 1 -or $entries[0] -isnot [IO.FileInfo] -or $entries[0].Name -ne 'nvml.h' -or
        ($entries[0].Attributes -band [IO.FileAttributes]::ReparsePoint) -or $entries[0].Length -eq 0) {
        throw $message
    }
    [void]$ChangedEnvironment.Add('INCLUDE')
    $env:INCLUDE = if ($env:INCLUDE) { "$($directory.FullName);$env:INCLUDE" } else { $directory.FullName }
}

if ($Backend -eq 'cuda12-volta' -and $Target -ne 'ace-server') {
    throw 'The dedicated Volta profile is specific to HOT-Step.'
}
$Source = (Resolve-Path -LiteralPath $Source).Path
& "$PSScriptRoot/check-recipe-source.ps1" -Target $Target -Source $Source
$BuildDirectory = [IO.Path]::GetFullPath($BuildDirectory)
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
$vcvars = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
if (!(Test-Path -LiteralPath $vcvars)) { throw "Missing MSVC: $vcvars" }
# Import the child environment for this invocation only, even in a shared pwsh.
$originalEnvironment = @{}
foreach ($entry in [Environment]::GetEnvironmentVariables('Process').GetEnumerator()) {
    $originalEnvironment[$entry.Key] = $entry.Value
}
$changedEnvironment = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
try {
    $vars = & cmd.exe /d /s /c "call `"$vcvars`" -vcvars_ver=14.44 >nul && set"
    if ($LASTEXITCODE) { throw 'Cannot initialise MSVC 14.44' }
    foreach ($line in $vars) {
        if ($line -match '^([^=]+)=(.*)$') {
            [Environment]::SetEnvironmentVariable($Matches[1],$Matches[2],'Process')
            [void]$changedEnvironment.Add($Matches[1])
        }
    }
    $env:VSLANG = '1033'
    [void]$changedEnvironment.Add('VSLANG')
    $flags = @('-DCMAKE_BUILD_TYPE=Release', '-DGGML_NATIVE=OFF','-DBUILD_SHARED_LIBS=ON',
        '-DGGML_CPU_ALL_VARIANTS=ON','-DGGML_BACKEND_DL=ON','-DGGML_LLAMAFILE=ON')
    if (Get-Command ccache.exe -ErrorAction SilentlyContinue) { $flags += '-DGGML_CCACHE=ON' }
    if ($Backend -like 'cuda*') {
        $arch = '75-real;80-real;86-real;89-real;90-real;120a-real'
        if ($Backend.StartsWith('cuda12')) {
            $env:CUDA_PATH = $Cuda12Root
            [void]$changedEnvironment.Add('CUDA_PATH')
            $env:PATH = "$Cuda12Root\bin;$env:PATH"
            [void]$changedEnvironment.Add('PATH')
            # Keep sm_70 out of HOT-Step's normal path. The separate Volta profile
            # follows the author's release.yml: MMA attention and MMQ require Turing.
            if ($Backend -eq 'cuda12-volta') {
                $arch = '70-real'
                $flags += @('-DGGML_CUDA_FORCE_CUBLAS=ON', '-DHOT_STEP_DISABLE_FA=ON')
            } elseif ($Target -eq 'ace-server') {
                $arch = "52-real;60-real;61-real;$arch"
            } else {
                $arch = "52-real;60-real;61-real;70-real;$arch"
            }
            $flags += '-DCMAKE_CUDA_FLAGS=-Wno-deprecated-gpu-targets'
        }
        $compiler = (Get-Command nvcc.exe).Source
        $version = & $compiler --version
        if ($LASTEXITCODE -or !(($version -join ' ') -match ('release ' + $Backend.Substring(4,2) + '\.'))) { throw "Wrong nvcc: $compiler" }
        Set-RecipeNvmlInclude $Target $Backend $compiler $BuildDirectory $NvmlIncludeDirectory $changedEnvironment
        $flags += @('-DGGML_CUDA=ON','-DGGML_CUDA_NCCL=OFF','-DGGML_CUDA_GRAPHS=ON',
            "-DCMAKE_CUDA_COMPILER=$compiler","-DCUDAToolkit_ROOT=$(Split-Path (Split-Path $compiler))",
            "-DCMAKE_CUDA_ARCHITECTURES=$arch")
    } else { $flags += '-DGGML_CUDA=OFF' }
    $flags += if ($Backend -eq 'vulkan') { '-DGGML_VULKAN=ON' } else { '-DGGML_VULKAN=OFF' }
    cmake --fresh -S $Source -B $BuildDirectory -G Ninja @flags
    if ($LASTEXITCODE) { throw "Configuration failed: $Target $Backend" }
    $graph = Get-Content -Raw -LiteralPath (Join-Path $BuildDirectory 'build.ninja')
    $variants = @([regex]::Matches($graph, '(?m)^build (ggml-cpu-[a-z0-9_]+): phony') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
    if ($variants.Count -lt 2) { throw 'Missing CPU variants' }
    $targets = @($Target) + $variants
    if ($Backend -like 'cuda*') { $targets += 'ggml-cuda' }
    if ($Backend -eq 'vulkan') { $targets += 'ggml-vulkan' }
    cmake --build $BuildDirectory --target @targets --parallel $Parallelism
    if ($LASTEXITCODE) { throw "Build failed: $Target $Backend" }
    foreach ($file in @("$Target.exe",'ggml.dll','ggml-base.dll') + @($targets | Where-Object { $_ -like 'ggml-*' } | ForEach-Object { "$_.dll" })) {
        if (!(Test-Path -LiteralPath (Join-Path $BuildDirectory $file) -PathType Leaf)) { throw "Missing $file" }
    }
    Write-Output "$Target $Backend ready for verification ($($variants.Count) CPU modules)."
} finally {
    foreach ($name in $changedEnvironment) {
        if ($originalEnvironment.ContainsKey($name)) {
            [Environment]::SetEnvironmentVariable($name, $originalEnvironment[$name], 'Process')
        } else {
            # In PowerShell 7.5+ a plain $null argument becomes an empty string.
            [Environment]::SetEnvironmentVariable($name, [NullString]::Value, 'Process')
        }
    }
}
