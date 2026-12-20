using namespace System.IO
using namespace System.IO.Compression

param(
    [Parameter(Mandatory)][string]$ToolsZip,
    [Parameter(Mandatory)][ValidatePattern('\A[0-9a-fA-F]{64}\z')][string]$ToolsSha256,
    [Parameter(Mandatory)][string]$BackendZip,
    [Parameter(Mandatory)][ValidatePattern('\A[0-9a-fA-F]{64}\z')][string]$BackendSha256,
    [Parameter(Mandatory)][string]$CudaRuntime,
    [Parameter(Mandatory)][ValidatePattern('\A[0-9a-fA-F]{64}\z')][string]$CudaRuntimeSha256,
    [Parameter(Mandatory)][ValidatePattern('\A[0-9a-fA-F]{40}\z')][string]$Commit,
    [Parameter(Mandatory)][string]$OutputZip
)

$ErrorActionPreference = 'Stop'
$runtimes = @('music-train.exe', 'music-midi.exe', 'ace-caption.exe', 'flash-corpus.exe')
$variants = 'alderlake', 'cannonlake', 'cascadelake', 'haswell', 'icelake', 'sandybridge', 'skylakex', 'sse42', 'x64'
$toolsFiles = $runtimes + @('ggml.dll', 'ggml-base.dll', 'ggml-cuda.dll') +
    @($variants | ForEach-Object { "ggml-cpu-$_.dll" }) +
    @('runtime.json', 'LICENSE-HOT-Step.txt', 'LICENSE-ggml.txt', 'CUDA-LICENSE.txt')
$backendFiles = @('ggml-cuda.dll', 'LICENSE', 'CUDA-LICENSE.txt')

function Get-VerifiedEntries([FileStream]$Stream, [string]$Hash, [string[]]$Expected) {
    if ((Get-FileHash -InputStream $Stream -Algorithm SHA256).Hash -ne $Hash) {
        throw "SHA256 mismatch: $($Stream.Name)"
    }
    $Stream.Position = 0
    $archive = [ZipArchive]::new($Stream, [ZipArchiveMode]::Read, $true)
    $archives.Add($archive)
    $entries = [hashtable]::new([StringComparer]::Ordinal)
    $dosVolumeLabel = 0x08
    $invalidAttributes = $dosVolumeLabel -bor [FileAttributes]::Directory -bor [FileAttributes]::ReparsePoint -bor [FileAttributes]::Device
    foreach ($entry in $archive.Entries) {
        $name = $entry.FullName
        $unixType = ($entry.ExternalAttributes -shr 16) -band 0xf000
        if ([array]::IndexOf($Expected, $name) -lt 0 -or $entries.ContainsKey($name) -or
            $entry.Length -eq 0 -or $unixType -notin 0, 0x8000 -or
            ($entry.ExternalAttributes -band [int]$invalidAttributes)) {
            throw "Unexpected, duplicate, empty or non-regular entry in $($Stream.Name): $name"
        }
        $entries.Add($name, $entry)
    }
    foreach ($name in $Expected) {
        if (!$entries.ContainsKey($name)) { throw "Missing entry in $($Stream.Name): $name" }
    }
    return $entries
}

function Copy-VerifiedEntry([ZipArchiveEntry]$Entry, [Stream]$Destination) {
    $buffer = [byte[]]::new(128KB)
    [long]$total = 0
    $stream = $Entry.Open()
    try {
        while (($count = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $total += $count
            if ($total -gt $Entry.Length) { break }
            $Destination.Write($buffer, 0, $count)
        }
        if ($total -ne $Entry.Length) {
            throw "Length mismatch for $($Entry.FullName): expected $($Entry.Length), read $total"
        }
    } finally { $stream.Dispose() }
}

function Get-LicenseHash([ZipArchiveEntry]$Entry) {
    $stream = $Entry.Open()
    try { return (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
    finally { $stream.Dispose() }
}

$outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputZip)
if (Test-Path -LiteralPath $outputPath) { throw "Output already exists: $outputPath" }
$temporary = Join-Path ([Path]::GetDirectoryName($outputPath)) ([Path]::GetRandomFileName())
$archives = [Collections.Generic.List[ZipArchive]]::new()
$toolsStream = $backendStream = $runtimeStream = $null
try {
    $toolsStream = [File]::OpenRead((Get-Item -LiteralPath $ToolsZip).FullName)
    $backendStream = [File]::OpenRead((Get-Item -LiteralPath $BackendZip).FullName)
    $runtimeStream = [File]::OpenRead((Get-Item -LiteralPath $CudaRuntime).FullName)
    if ($runtimeStream.Length -eq 0) { throw "Empty CUDA runtime: $CudaRuntime" }
    $tools = Get-VerifiedEntries $toolsStream $ToolsSha256 $toolsFiles
    $backend = Get-VerifiedEntries $backendStream $BackendSha256 $backendFiles
    # These entries are not streamed into the output ZIP.
    Copy-VerifiedEntry $tools['ggml-cuda.dll'] ([Stream]::Null)
    Copy-VerifiedEntry $tools['CUDA-LICENSE.txt'] ([Stream]::Null)
    Copy-VerifiedEntry $backend['LICENSE'] ([Stream]::Null)
    if ((Get-LicenseHash $tools['LICENSE-ggml.txt']) -ne (Get-LicenseHash $backend['LICENSE'])) {
        throw 'ggml license mismatch'
    }

    $patchHash = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'hotstep-ggml-xcr0.patch') -Algorithm SHA256).Hash
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    $stampStream = [MemoryStream]::new()
    try {
        Copy-VerifiedEntry $tools['runtime.json'] $stampStream
        $json = $utf8.GetString($stampStream.ToArray())
    } finally { $stampStream.Dispose() }
    $document = [System.Text.Json.JsonDocument]::Parse($json)
    try {
        $stamp = [hashtable]::new([StringComparer]::Ordinal)
        # Advance past each entire root property, including any nested build fields.
        $cursor = 0
        foreach ($property in $document.RootElement.EnumerateObject()) {
            $stamp.Add($property.Name, $property.Value)
            $rawProperty = $property.ToString()
            $start = $json.IndexOf($rawProperty, $cursor, [StringComparison]::Ordinal)
            if ($start -lt 0) { throw "Cannot locate runtime property: $($property.Name)" }
            $cursor = $start + $rawProperty.Length
            if ([StringComparer]::Ordinal.Equals($property.Name, 'build')) {
                $buildLength = $property.Value.GetRawText().Length
                $buildStart = $cursor - $buildLength
            }
        }
        if (![StringComparer]::OrdinalIgnoreCase.Equals($stamp['commit'].GetString(), $Commit) -or
            ![StringComparer]::Ordinal.Equals($stamp['build'].GetString(), 'cuda13') -or
            ![StringComparer]::Ordinal.Equals($stamp['cuda_architecture'].GetString(), 'universal') -or
            ![StringComparer]::OrdinalIgnoreCase.Equals($stamp['ggml_cpu_patch_sha256'].GetString(), $patchHash)) {
            throw 'Invalid runtime provenance'
        }
        $expected = [Collections.Generic.HashSet[string]]::new([string[]]$runtimes, [StringComparer]::Ordinal)
        $actual = [string[]]@($stamp['runtimes'].EnumerateArray() | ForEach-Object { $_.GetString() })
        if ($actual.Count -ne $runtimes.Count -or !$expected.SetEquals($actual)) {
            throw 'Invalid runtime list'
        }
    } finally { $document.Dispose() }
    # Keep the builder's whitespace, line endings and field order intact.
    $stampBytes = $utf8.GetBytes($json.Remove($buildStart, $buildLength).Insert($buildStart, '"cuda12"'))

    $file = [File]::Open($temporary, [FileMode]::CreateNew, [FileAccess]::ReadWrite, [FileShare]::None)
    try {
        try {
            $zip = [ZipArchive]::new($file, [ZipArchiveMode]::Create, $true)
            try {
                foreach ($name in $toolsFiles + 'cudart64_12.dll') {
                    $entry = $zip.CreateEntry($name)
                    $entry.LastWriteTime = [DateTimeOffset]::new(2000, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
                    $destination = $entry.Open()
                    try {
                        if ($name -eq 'runtime.json') {
                            $destination.Write($stampBytes, 0, $stampBytes.Length)
                        } elseif ($name -eq 'cudart64_12.dll') {
                            $digest = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
                            try {
                                $buffer = [byte[]]::new(128KB)
                                while (($count = $runtimeStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                                    $digest.AppendData($buffer, 0, $count)
                                    $destination.Write($buffer, 0, $count)
                                }
                                if ($runtimeStream.Position -eq 0 -or [Convert]::ToHexString($digest.GetHashAndReset()) -ne $CudaRuntimeSha256) {
                                    throw "SHA256 mismatch or empty CUDA runtime: $CudaRuntime"
                                }
                            } finally { $digest.Dispose() }
                        } else {
                            $source = if ($name -in 'ggml-cuda.dll', 'CUDA-LICENSE.txt') { $backend[$name] } else { $tools[$name] }
                            Copy-VerifiedEntry $source $destination
                        }
                    } finally { $destination.Dispose() }
                }
            } finally { $zip.Dispose() }
            $file.Position = 0
            $result = [ordered]@{
                zip = $outputPath
                bytes = $file.Length
                sha256 = (Get-FileHash -InputStream $file -Algorithm SHA256).Hash.ToLowerInvariant()
                commit = $Commit
            } | ConvertTo-Json -Compress
        } finally { $file.Dispose() }
        [File]::Move($temporary, $outputPath)
    } catch {
        [File]::Delete($temporary)
        throw
    }
    $result
} finally {
    foreach ($archive in $archives) { $archive.Dispose() }
    if ($runtimeStream) { $runtimeStream.Dispose() }
    if ($backendStream) { $backendStream.Dispose() }
    if ($toolsStream) { $toolsStream.Dispose() }
}
