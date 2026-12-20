using namespace System.Management.Automation.Language

$ErrorActionPreference = 'Stop'
$errors = $null
$builder = Join-Path $PSScriptRoot 'build-hotstep-tools.ps1'
$ast = [Parser]::ParseFile($builder, [ref]$null, [ref]$errors)
if ($errors.Count) { throw "Builder parser errors: $($errors -join '; ')" }
foreach ($name in 'Copy-HotStepBinary', 'Install-HotStepRuntime') {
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
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
