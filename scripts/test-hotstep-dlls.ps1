using namespace System.Management.Automation.Language

$ErrorActionPreference = 'Stop'
$errors = $null
$builder = Join-Path $PSScriptRoot 'build-hotstep-tools.ps1'
$ast = [Parser]::ParseFile($builder, [ref]$null, [ref]$errors)
if ($errors.Count) { throw "Builder parser errors: $($errors -join '; ')" }
foreach ($name in 'Copy-HotStepBinary', 'Install-HotStepRuntime', 'Get-MidiCuda12Dependencies', 'Install-MidiCuda12Runtime') {
    $definition = $ast.Find({
        param($node)
        $node -is [FunctionDefinitionAst] -and $node.Name -eq $name
    }, $false)
    if (-not $definition) { throw "Missing function $name" }
    . ([scriptblock]::Create($definition.Extent.Text))
}

function Assert-Package([string]$Package, [string]$Build, [string[]]$Executables, [string[]]$Libraries) {
    $directory = Join-Path $root $Package
    $actual = (Get-ChildItem -LiteralPath $directory -File).Name
    $expected = $Executables + $Libraries + 'runtime.json'
    if (Compare-Object $expected $actual -CaseSensitive) {
        throw "Unexpected $Package contents: $actual (expected $expected)"
    }
    $stamp = Get-Content -Raw -LiteralPath (Join-Path $directory 'runtime.json') | ConvertFrom-Json
    if ($stamp.runtimes -isnot [array] -or ($stamp.runtimes -join ',') -cne ($Executables -join ',')) {
        throw "Incorrect runtimes array in $Package"
    }
    if ($stamp.build -cne $Build -or $stamp.commit -cne $parameters.Commit -or
        $stamp.ggml_cpu_patch_sha256 -cne $parameters.CpuPatchHash -or
        $stamp.cuda_architecture -cne $parameters.CudaArchitecture) {
        throw "Incorrect provenance in $Package"
    }
    Write-Output "$Package files and runtime.json OK: $($stamp.runtimes -join ', ')"
}

$root = Join-Path ([System.IO.Path]::GetTempPath()) "HOT-Step test $([guid]::NewGuid())"
New-Item -ItemType Directory -Path $root | Out-Null
try {
    $bin = Join-Path $root 'build output'
    foreach ($directory in 'build output', 'cpu', 'cuda12', 'cuda13', 'caption', 'invalid') {
        New-Item -ItemType Directory -Path (Join-Path $root $directory) | Out-Null
    }
    $cpu = @('ggml.dll', 'ggml-base.dll', 'ggml-cpu-x64.dll', 'ggml-cpu-haswell.dll')
    $cuda = $cpu + 'ggml-cuda.dll'
    $tools = @('ace-train', 'ace-midi', 'ace-caption', 'flash-corpus')
    $files = $cuda + @('ggml-cpu-old.dll', 'ggml-vulkan.dll') + @($tools | ForEach-Object { "$_.exe" })
    foreach ($file in $files) {
        [System.IO.File]::WriteAllText((Join-Path $bin $file), $file)
    }
    $parameters = @{
        BinDirectory = $bin
        Variants = @('ggml-cpu-x64', 'ggml-cpu-haswell')
        Shipped = @{
            'ace-train' = 'music-train.exe'
            'ace-midi' = 'music-midi.exe'
            'ace-caption' = 'ace-caption.exe'
            'flash-corpus' = 'flash-corpus.exe'
        }
        Commit = 'a' * 40
        CpuPatchHash = 'b' * 64
        CudaArchitecture = 'universal'
    }
    foreach ($build in 'cpu', 'cuda12') {
        Install-HotStepRuntime @parameters -Build $build -Tools 'ace-midi' -Destination (Join-Path $root $build)
    }
    Install-HotStepRuntime @parameters -Build cuda13 -Tools $tools -Destination (Join-Path $root 'cuda13')
    Install-HotStepRuntime @parameters -Build cuda13 -Tools $tools -Destination (Join-Path $root 'caption') -CaptionOnly
    Assert-Package cpu cpu @('music-midi.exe') $cpu
    Assert-Package cuda12 cuda12 @('music-midi.exe') $cuda
    Assert-Package caption cuda13 @('ace-caption.exe') $cpu
    Assert-Package cuda13 cuda13 @('music-train.exe', 'music-midi.exe', 'ace-caption.exe', 'flash-corpus.exe') $cuda

    foreach ($file in 'ggml-cpu-haswell.dll', 'ggml-base.dll', 'ggml-cuda.dll') {
        $path = Join-Path $bin $file
        foreach ($state in 'missing', 'empty') {
            if ($state -eq 'missing') { Remove-Item -LiteralPath $path }
            else { [System.IO.File]::WriteAllText($path, '') }
            try {
                Install-HotStepRuntime @parameters -Build cuda12 -Tools 'ace-midi' -Destination (Join-Path $root 'invalid')
                throw "Accepted $state $file"
            } catch {
                if ($_.Exception.Message -ne "Missing or empty HOT-Step binary: $path") { throw }
            }
        }
        [System.IO.File]::WriteAllText($path, $file)
        Write-Output "Rejected missing and empty $file"
    }

    $toolkit = Join-Path $root 'CUDA toolkit'
    $destination = Join-Path $root 'MIDI package!PATH!'
    New-Item -ItemType Directory -Path (Join-Path $toolkit 'bin'), $destination | Out-Null
    $runtime = Join-Path $toolkit 'bin\cudart64_12.dll'
    $license = Join-Path $toolkit 'LICENSE'
    $stagedRuntime = Join-Path $destination 'cudart64_12.dll'
    $stagedLicense = Join-Path $destination 'CUDA-LICENSE.txt'
    $cudaParameters = @{
        ToolkitRoot = $toolkit
        Destination = $destination
        ExpectedHash = '0' * 64
    }
    $static = @('Dump of file C:\build output\cudart64_12.dll', '    KERNEL32.dll', '    notcudart64_12.dll')
    $dynamic = $static + '    CuDaRt64_12.DLL  '
    & {
        $expectedBackend = Join-Path $destination 'ggml-cuda.dll'
        $originalBackend = $env:HOTSTEP_MIDI_BACKEND
        $LASTEXITCODE = 0
        function cmd.exe {
            if ($env:HOTSTEP_MIDI_BACKEND -cne $expectedBackend -or
                ($args -join ' ') -cne '/d /v:on /s /c setup && set "VSLANG=1033" && dumpbin /NOLOGO /DEPENDENTS "!HOTSTEP_MIDI_BACKEND!"') {
                throw 'Expected delayed expansion of the backend path only at dumpbin invocation'
            }
            return $dynamic
        }
        $lines = Get-MidiCuda12Dependencies -Setup 'setup' -Backend $expectedBackend
        if (($lines -join ',') -cne ($dynamic -join ',') -or $env:HOTSTEP_MIDI_BACKEND -cne $originalBackend) {
            throw 'Incorrect dumpbin output or leaked backend environment variable'
        }
        Write-Output 'Backend path with spaces and exclamation marks passed via environment OK'
    }
    foreach ($case in @(
        @{ Lines = @(); Error = 'No DLL dependencies recognized*' }
        @{ Lines = @('Dump of file C:\bad\cudart64_12.dll', 'invalid'); Error = 'No DLL dependencies recognized*' }
        @{ Lines = $dynamic + '    cudart64_13.dll'; Error = 'Unexpected CUDA Runtime dependency: cudart64_13.dll' }
        @{ Lines = $dynamic; Error = "Missing or empty HOT-Step binary: $runtime" }
    )) {
        try {
            Install-MidiCuda12Runtime @cudaParameters -DependencyLines $case.Lines
            throw "Expected failure: $($case.Error)"
        } catch {
            if ($_.Exception.Message -notlike $case.Error) { throw }
        }
    }
    Write-Output 'Rejected empty and malformed dumpbin output, wrong cudart ABI and missing runtime'

    [System.IO.File]::WriteAllText($license, '')
    try {
        Install-MidiCuda12Runtime @cudaParameters -DependencyLines $static
        throw 'Accepted empty CUDA license'
    } catch {
        if ($_.Exception.Message -ne "Missing or empty HOT-Step binary: $license") { throw }
    }
    [System.IO.File]::WriteAllText($license, 'fixture license')
    [System.IO.File]::WriteAllBytes($runtime, [byte[]]@(0, 1, 128, 255))
    Install-MidiCuda12Runtime @cudaParameters -DependencyLines $static
    if ((Test-Path -LiteralPath $stagedRuntime) -or [System.IO.File]::ReadAllText($stagedLicense) -cne 'fixture license') {
        throw 'Static CUDA package must contain the license but not cudart'
    }
    Write-Output 'Static CUDA license and exact DLL matching OK'
    Remove-Item -LiteralPath $stagedLicense
    try {
        Install-MidiCuda12Runtime @cudaParameters -DependencyLines $dynamic
        throw 'Accepted incorrect cudart hash'
    } catch {
        if ($_.Exception.Message -notlike 'SHA256 mismatch for *') { throw }
    }
    Remove-Item -LiteralPath $stagedRuntime
    $cudaParameters.ExpectedHash = (Get-FileHash -LiteralPath $runtime -Algorithm SHA256).Hash.ToLowerInvariant()
    Install-MidiCuda12Runtime @cudaParameters -DependencyLines $dynamic
    if ((Get-FileHash -LiteralPath $stagedRuntime -Algorithm SHA256).Hash -ne $cudaParameters.ExpectedHash -or
        [System.IO.File]::ReadAllText($stagedLicense) -cne 'fixture license') {
        throw 'Incorrect dynamic CUDA runtime or license'
    }
    Write-Output 'Rejected wrong SHA256; mixed-case cudart import, runtime bytes and license OK'
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
