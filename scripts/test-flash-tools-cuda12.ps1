using namespace System.IO
using namespace System.IO.Compression

$ErrorActionPreference = 'Stop'
$packer = Join-Path $PSScriptRoot 'pack-flash-tools-cuda12.ps1'
$commit = 'a' * 40
$patch = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'hotstep-ggml-xcr0.patch')).Hash.ToLowerInvariant()
$executables = @('music-train.exe', 'music-midi.exe', 'ace-caption.exe', 'flash-corpus.exe')
$stamp = [ordered]@{
    metadata = @{ build = 'cuda13' }
    commit = $commit
    ggml_cpu_patch_sha256 = $patch
    build = 'root-build'
    otherBuild = 'unchanged'
    cuda_architecture = 'universal'
    runtimes = $executables
}
$tools = [ordered]@{}
foreach ($name in $executables + @(
    'ggml.dll', 'ggml-base.dll', 'ggml-cuda.dll', 'ggml-cpu-alderlake.dll',
    'ggml-cpu-cannonlake.dll', 'ggml-cpu-cascadelake.dll', 'ggml-cpu-haswell.dll',
    'ggml-cpu-icelake.dll', 'ggml-cpu-sandybridge.dll', 'ggml-cpu-skylakex.dll',
    'ggml-cpu-sse42.dll', 'ggml-cpu-x64.dll', 'LICENSE-HOT-Step.txt',
    'LICENSE-ggml.txt', 'CUDA-LICENSE.txt'
)) {
    $tools[$name] = [Text.Encoding]::UTF8.GetBytes("tools:$name") + [byte[]](0, 255)
}
$stampTemplate = ($stamp | ConvertTo-Json).Replace('"otherBuild"', '"build\u0000"')
$inputStamp = $stampTemplate.Replace('"root-build"', '"cuda\u00313"')
$tools['runtime.json'] = [Text.Encoding]::UTF8.GetBytes($inputStamp)
$backend = [ordered]@{
    'ggml-cuda.dll' = [byte[]](12, 0, 255)
    'LICENSE' = $tools['LICENSE-ggml.txt']
    'CUDA-LICENSE.txt' = [Text.Encoding]::UTF8.GetBytes('CUDA 12')
}

function Write-Fixture($Path, $Files, $Duplicate, $Attributes, $FalseLength) {
    $zip = [ZipFile]::Open($Path, [ZipArchiveMode]::Create)
    try {
        $names = @($Files.Keys)
        if ($FalseLength) {
            $names = @($FalseLength) + @($names -ne $FalseLength)
            $Files[$FalseLength] = [byte[]]@()
        }
        if ($Duplicate) { $names += $Duplicate }
        foreach ($name in $names) {
            $entry = $zip.CreateEntry($name)
            if ($Attributes -and $Attributes.ContainsKey($name)) { $entry.ExternalAttributes = $Attributes[$name] }
            $stream = $entry.Open()
            try { $stream.Write($Files[$name], 0, $Files[$name].Length) }
            finally { $stream.Dispose() }
        }
    } finally { $zip.Dispose() }
    if ($FalseLength) {
        # The comment-free EOCD points to the first central directory record.
        $bytes = [File]::ReadAllBytes($Path)
        $central = [BitConverter]::ToInt32($bytes, $bytes.Length - 6)
        if ([BitConverter]::ToUInt32($bytes, $central) -ne 0x02014b50 -or
            [BitConverter]::ToUInt32($bytes, $central + 20) -ne 0) {
            throw 'Expected an empty first ZIP entry'
        }
        $bytes[$central + 24] = 1
        [File]::WriteAllBytes($Path, $bytes)
    }
    return (Get-FileHash -LiteralPath $Path).Hash
}

function Assert-Rejected($Case, $Side, $Change, $Duplicate, $Attributes, $FalseLength) {
    $parameters = $valid.Clone()
    $parameters.OutputZip = Join-Path $root "$Case result.zip"
    if ($Side -eq 'Parameters') {
        & $Change $parameters
    } else {
        $files = [ordered]@{}
        $original = if ($Side -eq 'Tools') { $tools } else { $backend }
        foreach ($name in $original.Keys) { $files[$name] = $original[$name] }
        if ($Change) { & $Change $files }
        $path = Join-Path $root "$Case input.zip"
        $parameters["$($Side)Zip"] = $path
        $parameters["$($Side)Sha256"] = Write-Fixture $path $files $Duplicate $Attributes $FalseLength
    }
    $before = @(Get-ChildItem -LiteralPath $root -Force | Get-FileHash)
    $rejected = $false
    try { & $packer @parameters | Out-Null }
    catch { $rejected = $true }
    if (!$rejected) { throw "Accepted $Case" }
    $after = @(Get-ChildItem -LiteralPath $root -Force | Get-FileHash)
    if ((Compare-Object $before $after -Property Path, Hash) -or
        (Get-ChildItem -LiteralPath $root -Force -Directory)) {
        throw "Changed files or left partial output: $Case"
    }
    Write-Output "Rejected $Case; files unchanged"
}

$root = Join-Path ([Path]::GetTempPath()) "Flash tools $([guid]::NewGuid())"
New-Item -ItemType Directory -Path $root | Out-Null
try {
    $valid = @{
        ToolsZip = Join-Path $root 'Tools.zip'
        BackendZip = Join-Path $root 'Backend.zip'
        CudaRuntime = Join-Path $root 'redistributable fixture.bin'
        Commit = $commit
        OutputZip = Join-Path $root 'Flash.zip'
    }
    $valid.ToolsSha256 = Write-Fixture $valid.ToolsZip $tools
    $valid.BackendSha256 = Write-Fixture $valid.BackendZip $backend
    $runtimeBytes = [byte[]]::new(128KB + 3)
    $runtimeBytes[0] = 12
    $runtimeBytes[-1] = 255
    [File]::WriteAllBytes($valid.CudaRuntime, $runtimeBytes)
    $valid.CudaRuntimeSha256 = (Get-FileHash -LiteralPath $valid.CudaRuntime).Hash.ToLowerInvariant()
    $report = & $packer @valid | ConvertFrom-Json
    $hash = (Get-FileHash -LiteralPath $valid.OutputZip).Hash.ToLowerInvariant()
    if ($report.zip -cne $valid.OutputZip -or $report.commit -cne $commit -or
        $report.bytes -ne (Get-Item -LiteralPath $valid.OutputZip).Length -or $report.sha256 -cne $hash) {
        throw 'Incorrect package report'
    }
    $expectedStamp = $stampTemplate.Replace('"root-build"', '"cuda12"')
    $zip = [ZipFile]::OpenRead($valid.OutputZip)
    try {
        $expectedNames = @($tools.Keys) + 'cudart64_12.dll'
        if ($zip.Entries.Count -ne 21 -or (Compare-Object $expectedNames $zip.Entries.FullName -CaseSensitive)) {
            throw 'Wrong inventory'
        }
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName
            $expected = switch ($name) {
                'runtime.json' { [Text.Encoding]::UTF8.GetBytes($expectedStamp) }
                'ggml-cuda.dll' { $backend[$name] }
                'cudart64_12.dll' { $runtimeBytes }
                'CUDA-LICENSE.txt' { $backend[$name] }
                default { $tools[$name] }
            }
            $bytes = [MemoryStream]::new()
            $stream = $entry.Open()
            try {
                $stream.CopyTo($bytes)
                if ([Convert]::ToBase64String($bytes.ToArray()) -cne [Convert]::ToBase64String($expected)) {
                    throw "Byte mismatch: $name"
                }
            } finally {
                $stream.Dispose()
                $bytes.Dispose()
            }
        }
    } finally { $zip.Dispose() }
    $second = $valid.Clone()
    $second.OutputZip = Join-Path $root 'repeat.zip'
    & $packer @second | Out-Null
    if ((Get-FileHash -LiteralPath $second.OutputZip).Hash -ne $hash -or
        (Get-FileHash -LiteralPath $valid.ToolsZip).Hash -ne $valid.ToolsSha256 -or
        (Get-FileHash -LiteralPath $valid.BackendZip).Hash -ne $valid.BackendSha256 -or
        (Get-FileHash -LiteralPath $valid.CudaRuntime).Hash -ne $valid.CudaRuntimeSha256) {
        throw 'Non-repeatable package or modified inputs'
    }
    Write-Output "OK: $($expectedNames.Count) files, bytes, stamp, report, repeatability and unchanged inputs"

    Assert-Rejected toolsHash Parameters { $args[0].ToolsSha256 = '0' * 64 }
    Assert-Rejected backendHash Parameters { $args[0].BackendSha256 = '0' * 64 }
    Assert-Rejected runtimeHash Parameters { $args[0].CudaRuntimeSha256 = '0' * 64 }
    Assert-Rejected missingRuntime Parameters { $args[0].CudaRuntime = Join-Path $root 'missing.bin' }
    Assert-Rejected emptyRuntime Parameters {
        $args[0].CudaRuntime = Join-Path $root 'empty.bin'
        [File]::WriteAllBytes($args[0].CudaRuntime, [byte[]]@())
        $args[0].CudaRuntimeSha256 = (Get-FileHash -LiteralPath $args[0].CudaRuntime).Hash
    }
    Assert-Rejected toolsRuntime Tools { $args[0]['cudart64_12.dll'] = $runtimeBytes }
    Assert-Rejected backendRuntime Backend { $args[0]['cudart64_12.dll'] = $runtimeBytes }
    Assert-Rejected commit Parameters { $args[0].Commit = 'b' * 40 }
    Assert-Rejected occupied Parameters { $args[0].OutputZip = $valid.OutputZip }
    Assert-Rejected license Backend { $args[0]['LICENSE'] = [byte[]](1, 2) }
    Assert-Rejected companion Tools { $args[0].Remove('flash-corpus.exe') }
    Assert-Rejected variant Tools { $args[0].Remove('ggml-cpu-x64.dll') }
    Assert-Rejected duplicate Backend -Duplicate 'ggml-cuda.dll'
    Assert-Rejected traversal Tools { $args[0]['../escape'] = [byte[]](1) }
    Assert-Rejected nested Backend { $args[0]['dir/file'] = [byte[]](2) }
    Assert-Rejected empty Backend { $args[0]['ggml-cuda.dll'] = [byte[]]@() }
    Assert-Rejected emptyCopied Backend -FalseLength 'ggml-cuda.dll'
    Assert-Rejected emptyReplaced Tools -FalseLength 'ggml-cuda.dll'
    Assert-Rejected emptyLicense Tools -FalseLength 'CUDA-LICENSE.txt'
    Assert-Rejected link Tools -Attributes @{ 'ggml.dll' = 0xa1ff0000 }
    Assert-Rejected toolsVolume Tools -Attributes @{ 'ggml.dll' = 0x08 }
    Assert-Rejected backendVolume Backend -Attributes @{ 'ggml-cuda.dll' = 0x08 }
    $stamp.build = 'cuda13'
    foreach ($field in 'commit', 'ggml_cpu_patch_sha256', 'build', 'cuda_architecture', 'runtimes') {
        $invalid = $stamp | ConvertTo-Json | ConvertFrom-Json
        if ($field -eq 'runtimes') { $invalid.runtimes[0] += "`0" }
        else { $invalid.$field += "`0" }
        Assert-Rejected "nul-$field" Tools {
            $args[0]['runtime.json'] = [Text.Encoding]::UTF8.GetBytes(($invalid | ConvertTo-Json))
        }
    }
    foreach ($field in 'ggml_cpu_patch_sha256', 'build', 'cuda_architecture', 'runtimes') {
        $invalid = $stamp | ConvertTo-Json | ConvertFrom-Json
        $invalid.$field = switch ($field) {
            'ggml_cpu_patch_sha256' { '0' * 64 }
            'build' { 'cuda12' }
            'cuda_architecture' { 'sm_89' }
            'runtimes' { $executables[0..2] }
        }
        Assert-Rejected $field Tools {
            $args[0]['runtime.json'] = [Text.Encoding]::UTF8.GetBytes(($invalid | ConvertTo-Json))
        }
    }
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
