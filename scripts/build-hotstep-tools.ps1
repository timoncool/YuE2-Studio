param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$OutputDirectory,
    [ValidateSet('universal', 'sm_89')]
    [string]$CudaArchitecture = 'universal',
    [ValidateSet('cuda13', 'cuda12', 'cpu')]
    [string]$Build = 'cuda13',
    [switch]$Cuda12TrainerBackend,
    # Prepare a candidate without changing the installed version's download pins.
    [ValidatePattern('^[0-9a-f]{40}$')]
    [string]$SourceCommit,
    [ValidateRange(1, 2147483647)]
    [int]$Parallelism = [Environment]::ProcessorCount
)

# Builds HOT-Step's tools at the pinned commit.
#   cuda13 (default): one package - the adapter trainer (ace-train, staged as
#     music-train.exe), the audio-to-MIDI transcriber (ace-midi, staged as
#     music-midi.exe) and the captioner (ace-caption) - on one set of ggml
#     libraries, zipped for the release asset that the training pack and Audio
#     to MIDI both download into one folder; and the captioner's own asset.
#   cuda12: the transcriber alone on CUDA 12.9 (MSVC 14.44), for the cards and
#     drivers CUDA 13 has no code for.
#     With -Cuda12TrainerBackend, only the trainer-plugin DLL is rebuilt and archived.
#   cpu: the transcriber alone without CUDA, for machines without an NVIDIA card.
# Its ggml carries HOT-Step's patches, so it never shares a folder with the engine's.

$PSDefaultParameterValues['*:ErrorAction'] = 'Stop'
$ErrorActionPreference = 'Continue'

$repoRoot = Split-Path -Parent $PSScriptRoot
$source = Get-Content -Raw (Join-Path $repoRoot 'engines\music-train-source.json') | ConvertFrom-Json
$midi = Get-Content -Raw (Join-Path $repoRoot 'engines\music-midi-source.json') | ConvertFrom-Json
foreach ($field in 'repository', 'commit', 'release_tag', 'asset', 'cuda_architectures') {
    if ($source.$field -ne $midi.$field) { throw "engines\music-midi-source.json and music-train-source.json name different $field ($($midi.$field) / $($source.$field)): the tools are one package." }
}
if ($SourceCommit) {
    $old = $source.commit.Substring(0, 8)
    $next = $SourceCommit.Substring(0, 8)
    $source.commit = $midi.commit = $SourceCommit
    $source.asset = $midi.asset = $source.asset.Replace($old, $next)
    $source.caption_asset = $source.caption_asset.Replace($old, $next)
}
$buildRoot = if ($env:YUE_ENGINE_BUILD_ROOT) { $env:YUE_ENGINE_BUILD_ROOT } else { $env:TEMP }
$worktree = Join-Path $buildRoot "hotstep-$($source.commit.Substring(0, 8))"

function Copy-HotStepBinary([string]$Path, [string]$Destination) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf) -or
        (Get-Item -LiteralPath $Path -ErrorAction Stop).Length -eq 0) {
        throw "Missing or empty HOT-Step binary: $Path"
    }
    Copy-Item -LiteralPath $Path -Destination $Destination -Force -ErrorAction Stop
}

function Install-HotStepRuntime {
    param(
        [string]$BinDirectory,
        [string]$Destination,
        [ValidateSet('cpu', 'cuda12', 'cuda13')][string]$Build,
        [Parameter(Mandatory)][string[]]$Variants,
        [string[]]$Tools,
        [hashtable]$Shipped,
        [string]$Commit,
        [string]$CpuPatchHash,
        [string]$CudaArchitecture,
        [switch]$CaptionOnly
    )
    if ($CaptionOnly) { $Tools = @('ace-caption') }
    foreach ($tool in $Tools) {
        Copy-HotStepBinary (Join-Path $BinDirectory "$tool.exe") (Join-Path $Destination $Shipped[$tool])
    }
    $libraries = @('ggml', 'ggml-base') + $Variants
    if ($Build -ne 'cpu' -and -not $CaptionOnly) { $libraries += 'ggml-cuda' }
    foreach ($library in $libraries) {
        Copy-HotStepBinary (Join-Path $BinDirectory "$library.dll") $Destination
    }
    $stamp = [pscustomobject]@{
        commit = $Commit
        ggml_cpu_patch_sha256 = $CpuPatchHash
        build = $Build
        cuda_architecture = $CudaArchitecture
        runtimes = @($Tools | ForEach-Object { $Shipped[$_] })
    }
    [System.IO.File]::WriteAllText((Join-Path $Destination 'runtime.json'), ($stamp | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
}

function Get-MidiCuda12Dependencies([string]$Setup, [string]$Backend) {
    # cmd does not rescan the value of a delayed expansion for embedded exclamation marks.
    $previousBackend = $env:HOTSTEP_MIDI_BACKEND
    try {
        $env:HOTSTEP_MIDI_BACKEND = $Backend
        $inspect = "$Setup && set `"VSLANG=1033`" && dumpbin /NOLOGO /DEPENDENTS `"!HOTSTEP_MIDI_BACKEND!`""
        $lines = & cmd.exe /d /v:on /s /c $inspect
        if ($LASTEXITCODE -ne 0) { throw "dumpbin failed for $Backend (exit $LASTEXITCODE)." }
        return $lines
    } finally {
        $env:HOTSTEP_MIDI_BACKEND = $previousBackend
    }
}

function Install-MidiCuda12Runtime {
    param(
        [string[]]$DependencyLines,
        [string]$ToolkitRoot,
        [string]$Destination,
        [string]$ExpectedHash
    )
    $dependencies = foreach ($line in $DependencyLines) {
        if ($line -match '^\s*([\w.+-]+\.dll)\s*$') { $Matches[1] }
    }
    if (-not $dependencies) { throw 'No DLL dependencies recognized in dumpbin output for ggml-cuda.dll.' }
    $runtime = 'cudart64_12.dll'
    foreach ($dependency in $dependencies) {
        if ($dependency -match '^cudart(?:32|64)?(?:_\d+)?\.dll$' -and $dependency -ne $runtime) {
            throw "Unexpected CUDA Runtime dependency: $dependency"
        }
    }
    if ($dependencies -contains $runtime) {
        $staged = Join-Path $Destination $runtime
        Copy-HotStepBinary (Join-Path $ToolkitRoot "bin\$runtime") $staged
        $actualHash = (Get-FileHash -LiteralPath $staged -Algorithm SHA256 -ErrorAction Stop).Hash
        if ($actualHash -ne $ExpectedHash) {
            throw "SHA256 mismatch for $staged (expected $ExpectedHash, got $actualHash)"
        }
    }
    Copy-HotStepBinary (Join-Path $ToolkitRoot 'LICENSE') (Join-Path $Destination 'CUDA-LICENSE.txt')
}

function Get-VcVars64 {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (-not (Test-Path $vswhere)) { throw 'vswhere.exe was not found; install Visual Studio C++ Build Tools.' }
    $installationPath = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($installationPath)) { throw 'No Visual Studio C++ build installation was found.' }
    $vcvars = Join-Path $installationPath.Trim() 'VC\Auxiliary\Build\vcvars64.bat'
    if (-not (Test-Path $vcvars)) { throw "vcvars64.bat is missing: $vcvars" }
    return $vcvars
}

if ($Cuda12TrainerBackend -and $Build -ne 'cuda12') { throw 'Cuda12TrainerBackend requires -Build cuda12.' }
$cuda12Root = 'D:\Projects\_tools\cuda-12.9'
if ($Build -eq 'cuda13' -and -not (Get-Command nvcc -ErrorAction SilentlyContinue)) { throw 'The trainer is CUDA only: nvcc is required.' }
if ($Build -eq 'cuda12' -and -not (Test-Path (Join-Path $cuda12Root 'bin\nvcc.exe'))) { throw "CUDA 12.9 is not at $cuda12Root." }
if (-not (Get-Command ninja -ErrorAction SilentlyContinue)) { throw 'Ninja is required on PATH.' }

if (-not (Test-Path (Join-Path $worktree '.git'))) {
    git clone $source.repository $worktree
    if ($LASTEXITCODE -ne 0) { throw 'Could not clone HOT-Step-CPP.' }
}
git -C $worktree fetch origin $source.commit
if ($LASTEXITCODE -ne 0) { throw "Could not fetch HOT-Step-CPP commit $($source.commit)." }
git -C $worktree checkout --detach $source.commit
if ($LASTEXITCODE -ne 0) { throw "Could not check out HOT-Step-CPP commit $($source.commit)." }
# ggml carries the training patches; the VST3 SDK is only needed for the
# build tree to configure.
git -C $worktree submodule update --init --recursive engine/ggml engine/vendor/vst3sdk
if ($LASTEXITCODE -ne 0) { throw 'Could not initialise the HOT-Step submodules.' }
$ggml = Join-Path $worktree 'engine/ggml'
$cpuPatch = Join-Path $PSScriptRoot 'hotstep-ggml-xcr0.patch'
git -C $ggml apply --reverse --check $cpuPatch 2>$null
if ($LASTEXITCODE -ne 0) {
    git -C $ggml apply $cpuPatch
    if ($LASTEXITCODE -ne 0) { throw 'Could not apply HOT-ggml XCR0 detection.' }
}
$cpuPatchHash = (Get-FileHash -LiteralPath $cpuPatch -Algorithm SHA256).Hash.ToLowerInvariant()

# Both tools load each ggml backend as a library, with a build of ggml-cpu for
# every processor generation: without the CUDA runtime, on a card the build has
# no code for, or on a processor without AVX2 they start on what is there
# instead of stopping with "no backend available" or 0xc000001d. Vulkan is not
# built: the transcriber's Vulkan path writes wrong notes (HOT-Step 3e7a0778 and
# 91e92a8a alike), and the trainer computes on CUDA. Machine code for every
# card, no PTX; no NCCL. tinyBLAS and CUDA graphs are on, as llama.cpp ships
# them: standalone ggml leaves both off.
$ccache = if (Get-Command ccache -ErrorAction SilentlyContinue) { '-DGGML_CCACHE=ON' } else { '-DGGML_CCACHE=OFF' }
$common = "-DGGML_VULKAN=OFF -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON -DGGML_NATIVE=OFF $ccache -DGGML_LLAMAFILE=ON -DGGML_CUDA_GRAPHS=ON"
switch ($Build) {
    'cuda13' {
        # BF16 training needs Ampere or newer; transcription runs on Turing too.
        $architectures = switch ($CudaArchitecture) {
            'universal' { $source.cuda_architectures }
            'sm_89' { '89-real' }
        }
        $flags = "-DGGML_CUDA=ON -DGGML_CUDA_NCCL=OFF `"-DCMAKE_CUDA_ARCHITECTURES=$architectures`""
        # CUDA 13.3 cudafe++ fails with MSVC 14.52; use the same supported compiler as CUDA 12.9.
        $setup = "call `"$(Get-VcVars64)`" -vcvars_ver=14.44 >nul"
        $tools = @($source.target, $midi.target, 'ace-caption')
        # Older pinned tools remain buildable for existing training runs.
        if (Test-Path -LiteralPath (Join-Path $worktree "$($source.source_dir)\tools\flash-corpus.cpp")) {
            $tools += 'flash-corpus'
        }
        $buildDirectory = "build-tools-$CudaArchitecture"
    }
    'cuda12' {
        $flags = "-DGGML_CUDA=ON -DGGML_CUDA_NCCL=OFF -DCUDAToolkit_ROOT=$($cuda12Root -replace '\\', '/') -DCMAKE_CUDA_COMPILER=$($cuda12Root -replace '\\', '/')/bin/nvcc.exe -DCMAKE_CUDA_FLAGS=-Wno-deprecated-gpu-targets `"-DCMAKE_CUDA_ARCHITECTURES=$($midi.cuda12_architectures)`""
        $setup = "call `"$(Get-VcVars64)`" -vcvars_ver=14.44 >nul && set `"CUDA_PATH=$cuda12Root`" && set `"PATH=$cuda12Root\bin;!PATH!`""
        $tools = @($midi.target)
        $buildDirectory = 'build-midi-cuda12'
        if ($Cuda12TrainerBackend) {
            $flags = $flags.Replace($midi.cuda12_architectures, $source.cuda_architectures)
            $tools = @()
            $buildDirectory = 'build-trainer-backend-cuda12'
        }
    }
    'cpu' {
        $flags = '-DGGML_CUDA=OFF'
        $setup = "call `"$(Get-VcVars64)`" >nul"
        $tools = @($midi.target)
        $buildDirectory = 'build-midi-cpu'
    }
}
$symbols = '-DCMAKE_MSVC_DEBUG_INFORMATION_FORMAT=ProgramDatabase -DCMAKE_EXE_LINKER_FLAGS=/DEBUG -DCMAKE_SHARED_LINKER_FLAGS=/DEBUG'
# settings come from this script alone, not from a cache an earlier run left
$configure = "$setup && set `"VSLANG=1033`" && cmake --fresh -S . -B `"$buildDirectory`" -G Ninja -DCMAKE_BUILD_TYPE=Release $common $flags $symbols"
Push-Location (Join-Path $worktree $source.source_dir)
try { & cmd.exe /d /v:on /s /c $configure | Out-Host } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw 'Configuring the HOT-Step tools failed.' }
# every processor variant is a target of its own: ggml-cpu-haswell, ggml-cpu-alderlake...
$ninja = Get-Content -Raw (Join-Path $worktree "$($source.source_dir)\$buildDirectory\build.ninja")
$variants = [regex]::Matches($ninja, '(?m)^build (ggml-cpu-[a-z0-9_]+): phony') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
if ($variants.Count -eq 0) { throw 'The configured build has no processor variants of ggml-cpu.' }
$cudaTarget = if ($Build -eq 'cpu') { '' } else { 'ggml-cuda' }
$targets = if ($Cuda12TrainerBackend) { $cudaTarget } else { "$($tools -join ' ') $cudaTarget $($variants -join ' ')" }
$command = "$setup && set `"VSLANG=1033`" && cmake --build `"$buildDirectory`" --target $targets --parallel $Parallelism"
Push-Location (Join-Path $worktree $source.source_dir)
try { & cmd.exe /d /v:on /s /c $command | Out-Host } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw 'The HOT-Step tools build failed.' }

$binDirectory = Join-Path $worktree "$($source.source_dir)\$buildDirectory"

$output = [System.IO.Path]::GetFullPath($OutputDirectory)
if ($output -eq [System.IO.Path]::GetPathRoot($output)) { throw 'OutputDirectory must be a specific child directory, not a drive root.' }
if ($Cuda12TrainerBackend) {
    New-Item -ItemType Directory -Force -Path $output | Out-Null
    $backend = Join-Path $binDirectory 'ggml-cuda.dll'
    $archive = Join-Path $output $source.cuda12_backend_asset
    if (-not (Test-Path -LiteralPath $backend -PathType Leaf)) { throw "The build completed without $backend." }
    $license = Join-Path $ggml 'LICENSE'
    $cudaLicense = Join-Path $output 'CUDA-LICENSE.txt'
    Copy-Item -LiteralPath (Join-Path $cuda12Root 'LICENSE') -Destination $cudaLicense
    Compress-Archive -LiteralPath @($backend, $license, $cudaLicense) -DestinationPath $archive -Force
    [pscustomobject]@{ zip = $archive; bytes = (Get-Item $archive).Length; sha256 = (Get-FileHash $archive -Algorithm SHA256).Hash.ToLowerInvariant(); commit = $source.commit } | ConvertTo-Json -Compress
    return
}
if (Test-Path $output) { Remove-Item -Recurse -Force $output }
New-Item -ItemType Directory -Force -Path $output | Out-Null
$shipped = @{ $source.target = $source.shipped_as; $midi.target = $midi.shipped_as; 'ace-caption' = 'ace-caption.exe'; 'flash-corpus' = 'flash-corpus.exe' }
$runtimeParameters = @{
    BinDirectory = $binDirectory
    Build = $Build
    Variants = $variants
    Tools = $tools
    Shipped = $shipped
    Commit = $source.commit
    CpuPatchHash = $cpuPatchHash
    CudaArchitecture = $CudaArchitecture
}
Install-HotStepRuntime @runtimeParameters -Destination $output
if ($Build -eq 'cuda12') {
    $backend = Join-Path $output 'ggml-cuda.dll'
    $dependencies = Get-MidiCuda12Dependencies -Setup $setup -Backend $backend
    # distribution/components-src/engines.json: windows-x86_64 required.cudart64_12.dll
    $runtimeHash = '760c38928bbe5759f7b31ed6692599eb7ec83cedd5702e84c2b72028a89837e1'
    Install-MidiCuda12Runtime -DependencyLines $dependencies -ToolkitRoot $cuda12Root -Destination $output -ExpectedHash $runtimeHash
}
Copy-Item (Join-Path $worktree "$($source.source_dir)\LICENSE") (Join-Path $output 'LICENSE-HOT-Step.txt') -Force
Copy-Item (Join-Path $ggml 'LICENSE') (Join-Path $output 'LICENSE-ggml.txt') -Force
if ($Build -eq 'cuda13') {
    $toolkitRoot = Split-Path -Parent (Split-Path -Parent (Get-Command nvcc -CommandType Application).Source)
    Copy-Item (Join-Path $toolkitRoot 'LICENSE') (Join-Path $output 'CUDA-LICENSE.txt') -Force
}

$assetName = switch ($Build) { 'cuda13' { $source.asset } 'cuda12' { $midi.cuda12_asset } 'cpu' { $midi.cpu_asset } }
$zip = Join-Path (Split-Path -Parent $output) $assetName
if (Test-Path $zip) { Remove-Item -Force $zip }
Compress-Archive -Path "$output\*" -DestinationPath $zip -Force
[pscustomobject]@{ zip = $zip; bytes = (Get-Item $zip).Length; sha256 = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant(); commit = $source.commit } | ConvertTo-Json -Compress

if ($Build -eq 'cuda13') {
    # the captioner's own asset: ggml without the CUDA backend, which it finds beside the trainer when that is installed
    $captioner = "$output-caption"
    if (Test-Path $captioner) { Remove-Item -Recurse -Force $captioner }
    New-Item -ItemType Directory -Force -Path $captioner | Out-Null
    Install-HotStepRuntime @runtimeParameters -Destination $captioner -CaptionOnly
    Copy-Item (Join-Path $worktree "$($source.source_dir)\LICENSE") (Join-Path $captioner 'LICENSE-HOT-Step.txt') -Force
    Copy-Item (Join-Path $ggml 'LICENSE') (Join-Path $captioner 'LICENSE-ggml.txt') -Force
    $captionZip = Join-Path (Split-Path -Parent $output) $source.caption_asset
    if (Test-Path $captionZip) { Remove-Item -Force $captionZip }
    Compress-Archive -Path "$captioner\*" -DestinationPath $captionZip -Force
    [pscustomobject]@{ zip = $captionZip; bytes = (Get-Item $captionZip).Length; sha256 = (Get-FileHash $captionZip -Algorithm SHA256).Hash.ToLowerInvariant(); commit = $source.commit } | ConvertTo-Json -Compress
}
