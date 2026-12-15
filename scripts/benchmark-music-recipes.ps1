#Requires -Version 7.2
<#
Compare installed music recipes through the studio itself (inspired by the
Kinetic Studio A/B/C quality audit, jaredlaham, 59998216). One song at a time.
No automatic model installation. Each successful run stays in the library.
Use -Models to compare a different set of installed recipes. -Repeat 2 also
checks determinism; timings include setup, song import and polling latency.
#>
param(
    [string]$InputFile = "$PSScriptRoot/quality/ru-night-drive.json",
    [string[]]$Models = @('acemusic-flash-q8_0','hotstep-flash-q8_0','ace_music_q8_0'),
    [string]$Directory = "music-comparison-$(Get-Date -Format yyyyMMdd-HHmmss)",
    [ValidateRange(1,65535)][int]$Port = 8791,
    [switch]$CompareAbc,
    [ValidateRange(1,10)][int]$Repeat = 1
)
$ErrorActionPreference = 'Stop'
$root = "http://127.0.0.1:$Port"
$inputSong = Get-Content -LiteralPath $InputFile -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable
if (!$inputSong.style -or $inputSong.seed -isnot [long] -or $inputSong.seed -lt 0 -or
    $inputSong.seed -gt [uint32]::MaxValue -or $inputSong.duration -lt 60) {
    throw 'Supply style, fixed seed and at least a minute of music.'
}
if ($inputSong.generate_score -isnot [bool] -or $inputSong.abc) {
    throw 'This benchmark requires a boolean generate_score and no input score.'
}
if ($inputSong.Contains('stream') -and $inputSong.stream -isnot [bool]) { throw 'Expected boolean stream' }
if (!$Models.Count -or @($Models | Sort-Object -Unique).Count -ne $Models.Count) { throw 'Select distinct models' }
$profiles = (Invoke-RestMethod "$root/v1/music/recipes" -NoProxy).profiles
$cases = foreach ($model in $Models) {
    $matchesForModel = @($profiles | Where-Object { $_.model -ceq $model })
    if ($matchesForModel.Count -ne 1) { throw "Expected one catalogue profile for $model" }
    $engine = [uri]::EscapeDataString($matchesForModel[0].engine)
    $profile = Invoke-RestMethod "$root/v1/music/recipes/$engine/profiles/$([uri]::EscapeDataString($model))" -NoProxy
    if (!$profile.ready -or !$profile.music_source) { throw "Install the requested profile first: $model" }
    $provider = $matchesForModel[0].engine
    if ($profile.recipe.family -ne 'ace_music' -or $provider -notin 'hotstep','audio.cpp','acemusic-cpp') {
        throw "No ABC benchmark contract for $model"
    }
    # Use each installed recipe’s solver unless the fixture explicitly overrides it.
    $parameters = @{stream=($inputSong.stream ?? $true)}
    $keys = @($profile.recipe.fields.key)
    if ('stream' -notin $keys) { throw "Missing stream control: $model" }
    foreach ($key in @('steps','depth','sampler_mode','language','generate_score')) {
        $name = if ($key -eq 'sampler_mode') { 'sampler' } else { $key }
        if (!$inputSong.Contains($name)) { continue }
        $value = $inputSong[$name]
        if ($key -in $keys) {
            $field = $profile.recipe.fields | Where-Object key -eq $key
            if ($field.options -and $value -cnotin $field.options) { throw "Unsupported $name for $model" }
            $parameters[$key] = $value
        } elseif (!(($key -eq 'depth' -and $provider -eq 'acemusic-cpp' -and $value -eq 2) -or
                    ($key -eq 'language' -and $value -ceq 'auto'))) {
            throw "Unsupported $name for $model"
        }
    }
    $modes = if ($CompareAbc) { $true; $false } else { $inputSong.generate_score }
    foreach ($mode in $modes) {
        $params = $parameters.Clone()
        $params.generate_score = $mode
        @{ item = $profile; source = $profile.music_source; provider = $provider; parameters = $params }
    }
}
$dir = (New-Item -ItemType Directory -Path $Directory).FullName
$inputSong | ConvertTo-Json -Depth 32 | Set-Content "$dir/input.json" -Encoding utf8
$client = [System.Net.Http.HttpClient]::new([System.Net.Http.HttpClientHandler]@{UseProxy=$false;AllowAutoRedirect=$false})
$deadline = [TimeSpan]::FromHours(1)
$client.Timeout = $deadline
$rows = @()
try {
    foreach ($case in $cases) {
        $parameters = $case.parameters
        $body = @{ music_source=$case.source; title=$inputSong.title; style=$inputSong.style
            lyrics=$inputSong.lyrics; duration_seconds=$inputSong.duration; output_format='wav32'
            seed=$inputSong.seed; parameters=$parameters }
        $json = $body | ConvertTo-Json -Depth 20
        foreach ($n in 1..$Repeat) {
            $id = $case.item.id
            if ($id -notmatch '^[A-Za-z0-9_-]+$') { throw 'Invalid model name' }
            $file = "$dir/$id-$n"
            if ($CompareAbc) { $file += $(if ($parameters.generate_score) { "-abc" } else { "-noabc" }) }
            $json | Set-Content "$file.request.json" -Encoding utf8
            $timer = [Diagnostics.Stopwatch]::StartNew()
            $job = Invoke-RestMethod "$root/v1/music/jobs" -NoProxy -Method Post -Body $json -ContentType 'application/json; charset=utf-8' -TimeoutSec ([int]$deadline.TotalSeconds)
            $uri = "$root/v1/music/jobs/$([uri]::EscapeDataString([string]$job.id))"
            $first = $null
            $previewBytes = 0L
            $previewRequested = $false
            $previewError = $null
            while ($job.status -in 'queued','running') {
                $remaining = $deadline - $timer.Elapsed
                if ($remaining -le [TimeSpan]::Zero) { throw "Timed out waiting for $uri" }
                if ($parameters.stream -and !$previewRequested -and $job.status -eq 'running') {
                    $previewRequested = $true
                    $limit = [Threading.CancellationTokenSource]::new($remaining)
                    try {
                        $preview = $client.GetAsync("$uri/preview",[Net.Http.HttpCompletionOption]::ResponseHeadersRead,$limit.Token).GetAwaiter().GetResult()
                        try {
                            if ($preview.IsSuccessStatusCode) {
                                $reader = $preview.Content.ReadAsStream()
                                try {
                                    $buffer = [byte[]]::new(65536)
                                    while (($read = $reader.ReadAsync($buffer,0,$buffer.Length,$limit.Token).GetAwaiter().GetResult()) -gt 0) {
                                        $previewBytes += $read
                                        if ($previewBytes -gt 44 -and $null -eq $first) { $first = $timer.Elapsed.TotalSeconds }
                                    }
                                } finally { $reader.Dispose() }
                            }
                        } finally { $preview.Dispose() }
                    } catch {
                        # The job may have failed while its preview was open.
                        $previewError = $_
                    } finally { $limit.Dispose() }
                }
                $remaining = $deadline - $timer.Elapsed
                if ($remaining -le [TimeSpan]::Zero) { throw "Timed out waiting for $uri" }
                $job = Invoke-RestMethod $uri -NoProxy -TimeoutSec ([int][Math]::Ceiling($remaining.TotalSeconds))
                if ($job.status -in 'queued','running') { Start-Sleep -Milliseconds 180 }
            }
            $timer.Stop()
            $job | ConvertTo-Json -Depth 64 | Set-Content "$file.job.json" -Encoding utf8
            if ($job.status -ne 'completed') {
                $detail = if ([string]::IsNullOrWhiteSpace($job.message)) { $job.error } else { $job.message }
                throw "$id $($job.status): $detail"
            }
            if ($previewError) { throw $previewError }
            $settings = $job.generation_settings
            if ($parameters.stream -and $null -eq $first) { throw "No preview data from $uri" }
            if ($settings.seed -ne $inputSong.seed -or $settings.duration_seconds -ne $inputSong.duration -or
                $settings.profile_id -cne $id -or $settings.catalogue_sequence -ne $case.item.catalogue_sequence) {
                throw "Changed benchmark inputs in $uri"
            }
            foreach ($key in $parameters.Keys) {
                # Omitted solver fields can be recovered from explicit inputs.
                # A reported value that contradicts those inputs invalidates the run.
                if ($key -in 'steps','sampler_mode' -and $null -eq $settings.parameters.$key) { continue }
                if ($settings.parameters.$key -cne $parameters[$key]) { throw "Changed $key in $uri" }
            }
            # audio.cpp fails if the generated ABC does not close,
            # but returns only the audio. Do not claim we received the text.
            $score = 'returned'
            if (!$parameters.generate_score) {
                if (![string]::IsNullOrWhiteSpace($settings.abc)) { throw "Unexpected ABC in $uri" }
                $score = 'off'
            } elseif ([string]::IsNullOrWhiteSpace($settings.abc)) {
                if ($case.provider -ne 'audio.cpp' -or $settings.parameters.generate_score -ne $true) {
                    throw "Missing generated ABC in $uri"
                }
                $score = 'requested; text not returned'
            }
            $song = $job.song ?? $job.songs[0]
            if ($song.audio_url -notmatch '^/v1/library/media/[\w-]+$') { throw "Missing audio URL for $uri" }
            Invoke-WebRequest "$root$($song.audio_url)" -NoProxy -OutFile "$file.wav"
            $digest = (Get-FileHash -LiteralPath "$file.wav" -Algorithm SHA256).Hash
            $rows += [PSCustomObject]@{model=$id; run=$n; seed=$job.generation_settings.seed;
                engine=$case.provider; abc=$score; stream=$parameters.stream; duration=$settings.duration_seconds
                steps=($settings.parameters.steps ?? $parameters.steps); sampler=($settings.parameters.sampler_mode ?? $parameters.sampler_mode)
                depth=$settings.parameters.depth; language=($settings.parameters.language ?? 'auto')
                seconds=$timer.Elapsed.TotalSeconds; first=$first; preview_bytes=$previewBytes
                song=$song.id; sha256=$digest; catalogue=$case.item.catalogue_sequence}
            $rows | Export-Csv -LiteralPath "$dir/results.csv" -Encoding utf8
            $rows[-1]
        }
    }
} finally { $client.Dispose() }
