//! Serveurperso's am-server protocol. The audio is a single WAV stream;
//! the job result is multipart JSON + latents and is NOT the track.
use super::*;
use reqwest::multipart::{Form, Part};

pub(super) fn parameter(body: &mut Value, wire: &str, value: &Value) -> anyhow::Result<()> {
    for group in ["plan_sampling", "abc_sampling", "music_sampling"] {
        if let Some(key) = wire.strip_prefix(group).and_then(|s| s.strip_prefix('_')) {
            ensure!(matches!(key, "temperature" | "top_k" | "top_p" | "repetition_penalty" | "penalty_window"),
                    "Unsupported sampling option");
            body[group][key] = value.clone();
            return Ok(());
        }
    }
    match wire {
        "generate_score" => body["abc"] = value.clone(),
        "decoder_tile" => {
            ensure!(matches!(value.as_str(), Some("auto" | "128/32" | "96/16" | "80/16" | "64/16")),
                "Invalid decoder tile");
            body[wire] = value.clone();
        }
        "low_vram" => {
            body[wire] = match value.as_str() {
                Some("on") => json!(true),
                Some("off") => json!(false),
                Some("auto") => json!("auto"),
                None if value.is_boolean() => value.clone(),
                _ => anyhow::bail!("Invalid low VRAM option"),
            };
        }
        "lm_seed" => {
            let seed = value.as_i64().context("Invalid LM seed")?;
            ensure!((-1..=i64::from(u32::MAX)).contains(&seed), "Invalid LM seed");
            // The Studio's linked mode preserves one reproducible seed for both stages.
            if seed != -1 {
                body[wire] = value.clone();
            }
        }
        "music_tokens" => {
            let codes = value.as_str().context("Expected music codes")?.trim();
            if !codes.is_empty() {
                // prompt.h: 25 codes/s for at most 600 seconds, values 0..32767.
                ensure!(codes.len() <= 98304 && codes.split(',').count() <= 25 * 600
                    && codes.split(',').all(|s| s.trim().parse::<u16>().is_ok_and(|code| code < 32768)),
                    "Invalid music codes");
                body[wire] = json!(codes);
            }
        }
        "bpm" => {
            ensure!(value.as_f64().is_some_and(|v| v == -1.0 || (0.08..=300.).contains(&v)), "Invalid tempo");
            body[wire] = value.clone();
        }
        "streaming" | "steps" | "sampler" | "plan" | "keyscale" | "timesignature" | "language" =>
            body[wire] = value.clone(),
        "redo" => {
            let n = value.as_i64().or_else(|| value.as_str()?.parse().ok());
            ensure!(matches!(n, Some(12 | 16 | 32)), "Invalid overlap");
            body[wire] = json!(n);
        }
        _ => anyhow::bail!("Unsupported acemusic.cpp option: {wire}"),
    }
    Ok(())
}

fn replay_part(bytes: &[u8]) -> anyhow::Result<Value> {
    // Read just the first JSON part. Do not parse or store binary latents.
    let mime = b"--acemusic-batch-boundary\r\nContent-Type: application/json\r\n\r\n";
    let part = bytes.strip_prefix(mime).context("Missing acemusic.cpp replay part")?;
    let mut values = serde_json::Deserializer::from_slice(part).into_iter::<Value>();
    let replay = values.next().context("Empty replay part")??;
    ensure!(part[values.byte_offset()..].starts_with(b"\r\n--acemusic-batch-boundary"), "Truncated replay");
    let score = replay["score"].as_str().unwrap_or_default();
    ensure!(score.len() <= 65536, "ABC score too long");
    let mut result = json!({"abc":score, "flash_plan":replay["plan"]});
    if let Some(tokens) = replay["music_tokens"].as_str().filter(|s| !s.is_empty()) {
        parameter(&mut result, "music_tokens", &json!(tokens))?;
    }
    Ok(result)
}

const HEADER: usize = 44;
const LIMIT: usize = 128 * 1024 * 1024;

fn finish_wav(wav: &mut [u8]) -> anyhow::Result<()> {
    let n = wav.len();
    ensure!(n > HEADER && n <= LIMIT && n % 4 == 0 &&
        &wav[..4] == b"RIFF" && &wav[8..16] == b"WAVEfmt " && &wav[20..24] == [1,0,2,0] &&
        wav[24..28] == 48000u32.to_le_bytes() && wav[34..36] == [16,0] && &wav[36..40] == b"data",
        "Expected 48 kHz stereo PCM16 from acemusic.cpp");
    // A live reader receives 0xffffffff for both sizes. A late reader
    // gets the closed file: don't hide a truncated payload by rewriting it.
    let riff_size = u32::from_le_bytes(wav[4..8].try_into()?);
    let data_size = u32::from_le_bytes(wav[40..44].try_into()?);
    ensure!(
        (riff_size == u32::MAX && data_size == u32::MAX)
            || (riff_size as usize == n - 8 && data_size as usize == n - HEADER),
        "Incomplete acemusic.cpp WAV"
    );
    wav[4..8].copy_from_slice(&((n - 8) as u32).to_le_bytes());
    wav[40..44].copy_from_slice(&((n - HEADER) as u32).to_le_bytes());
    Ok(())
}

async fn audio(mut reply: reqwest::Response, preview: Option<&Preview>) -> anyhow::Result<Vec<u8>> {
    let mut wav = Vec::new();
    let mut sent = HEADER;
    while let Some(data) = reply.chunk().await? {
        ensure!(wav.len() + data.len() <= LIMIT, "Audio exceeds the song limit");
        wav.extend_from_slice(&data);
        // HTTP boundaries need not align to samples or even to the WAV header.
        let end = wav.len() & !3;
        if let Some(feed) = preview && end >= sent + 16384 {
            let mut fragment = wav[..HEADER].to_vec();
            fragment.extend_from_slice(&wav[sent..end]);
            feed.push(fragment)?;
            sent = end;
        }
    }
    finish_wav(&mut wav)?;
    if let Some(feed) = preview && sent < wav.len() {
        let mut last = wav[..HEADER].to_vec();
        last.extend_from_slice(&wav[sent..]);
        feed.push(last)?;
    }
    Ok(wav)
}

// Upstream README 64e1749e, two-minute songs, decimal GB. Prefer free
// memory. If the driver only reports capacity leave the Studio reserve.
fn conserve_memory(peak_mb: Option<u32>, free: Option<f64>, total: f64) -> bool {
    let Some(peak) = peak_mb else { return false };
    let need = f64::from(peak) * 1e6 / (1u64 << 30) as f64;
    free.unwrap_or(total) < need + TRACKS_RESERVE_GIB
}

// Only recommend an initial selection. A saved variant is never replaced.
pub(super) fn recommend(profiles: &mut [Value], free: Option<f64>, total: f64) {
    let budget = free.unwrap_or(total);
    if budget <= 0.0 && total <= 0.0 { return; }
    let mut best = None;
    for (i, p) in profiles.iter().enumerate() {
        let r = &p["recipe"];
        let Some(peak) = r["resident_peak_mb"].as_u64() else { continue };
        if p["installable"] != true && p["ready"] != true { continue; }
        // At 8 GiB or less prefer Q8 staged over a barely fitting Q5.
        let rank = if budget > 8.0 && !conserve_memory(Some(peak as u32), free, total) {
            (3, peak)
        } else if !conserve_memory(r["low_peak_mb"].as_u64().map(|n| n as u32), free, total)
            && r["compact_tile"].is_number() {
            (2, peak)
        } else {
            (1, u64::MAX - peak)
        };
        if best.is_none_or(|(current, _)| rank > current) { best = Some((rank, i)); }
    }
    if let Some((_, index)) = best {
        for (i, p) in profiles.iter_mut().enumerate() {
            p["recommended"] = json!(i == index);
            p["recipe"]["recommended"] = json!(i == index);
            p["recipe"]["default_for_family"] = json!(i == index);
        }
    }
}

#[test]
fn auto_vram_respects_device_budget_and_precision() {
    assert!(conserve_memory(Some(8800), None, 8.0));
    assert!(conserve_memory(Some(8800), Some(6.0), 24.0));
    assert!(!conserve_memory(Some(8800), Some(10.0), 12.0));
    assert!(conserve_memory(Some(12900), Some(10.0), 12.0));
    assert!(!conserve_memory(Some(7300), Some(8.0), 12.0));
}

// Read the selected device again after eviction. The inventory cached at
// application startup may include another model, or miss a newly busy GPU.
fn free_at_launch(gpu: &EngineOptions, build: Build) -> Option<f64> {
    match build {
        Build::Cuda12 | Build::Cuda13 => {
            let id = &gpu.resolved_cuda_gpu.as_ref()?.uuid;
            let row = query_nvidia_gpu(Some(id), "uuid,memory.free").ok()?;
            let (uuid, mib) = row.trim().split_once(',')?;
            if !id.eq_ignore_ascii_case(uuid.trim()) { return None; }
            Some(mib.trim().parse::<u64>().ok()? as f64 / 1024.0)
        }
        Build::Vulkan => {
            let id = &gpu.resolved_vulkan_gpu.as_ref()?.identity;
            let inventory = vulkan_gpu_inventory().ok()?;
            let card = find_vulkan_gpu(&inventory.cards, id).ok()?;
            Some(card.free_memory_bytes? as f64 / (1u64 << 30) as f64)
        }
        _ => None,
    }
}

// Windows am-server reads narrow argv. Keep the Unicode data root in
// CreateProcessW's working directory, not in the GGUF arguments.
fn model_argument(cwd: &FsPath, model: &FsPath) -> PathBuf {
    if cfg!(windows) && !model.as_os_str().as_encoded_bytes().is_ascii() && cwd.is_absolute() {
        for (levels, parent) in cwd.ancestors().enumerate() {
            if let Ok(suffix) = model.strip_prefix(parent) {
                if suffix.as_os_str().as_encoded_bytes().is_ascii() {
                    let mut relative = PathBuf::new();
                    for _ in 0..levels {
                        relative.push("..");
                    }
                    return relative.join(suffix);
                }
                break;
            }
        }
    }
    model.to_owned()
}

#[cfg(windows)]
#[test]
fn unicode_profile_works_with_normal_and_filtered_server_directories() {
    let root = FsPath::new("F:/Studio/музыка");
    let model = root.join("models/lm.gguf");
    let cwd = root.join("runtime/server");
    assert_eq!(model_argument(&cwd, &model), FsPath::new("../../models/lm.gguf"));
    assert_eq!(model_argument(&cwd.join("cpu-view"), &model), FsPath::new("../../../models/lm.gguf"));
    let other = FsPath::new("D:/models/lm.gguf");
    assert_eq!(model_argument(&cwd, other), other);
}

const SYNTH_MODELS: [&str; 3] = ["lm", "dit", "decoder"];
const ENCODE_MODELS: [&str; 2] = ["encoder", "tokenizer"];
const MAX_FRAMES: usize = RECORDING_SECONDS as usize * 25;

pub(super) fn set_source(
    profile: &Profile,
    plan: &Plan,
    parameters: &mut BTreeMap<String, Value>,
    body: &mut Value,
) -> anyhow::Result<()> {
    let recipe = &profile.recipe;
    let runtime = format!("recipe-acemusic-cpp-bec15d1a-{}", plan.runtime_key);
    let supports = |key: &str, wire: &str| recipe.fields.iter().any(|field|
        field.key == key && !field.session && field.wire.as_deref().unwrap_or(key) == wire);
    ensure!(profile.engine == ACEMUSIC && recipe.family == "ace_music" && recipe.route == "synth"
        && matches!(profile.set.id.as_str(), "acemusic-flash-q8_0" | "acemusic-flash-bf16"
            | "acemusic-flash-q6_k" | "acemusic-flash-q5_k_m")
        && recipe.runtimes.get(&plan.runtime_key).is_some_and(|files| files.as_slice() == [runtime])
        && supports("music_tokens", "music_tokens") && supports("stream", "streaming"),
        "This profile does not support recording continuation.");
    ensure!(parameters.get("source_song_id").and_then(Value::as_str).is_some_and(identifier),
        "Select a valid library recording.");
    ensure!(body.get("music_tokens").is_none()
        && parameters.get("music_tokens").and_then(Value::as_str).is_some_and(|s| s.trim().is_empty()),
        "Clear music codes before continuing a recording.");
    ensure!(["caption", "lyrics"].iter().all(|key| body[*key].as_str().is_some_and(|s| !s.contains('\0'))),
        "Invalid recording caption or lyrics.");
    for (key, default) in [("source_start", 0), ("source_end", -1)] {
        body[key] = parameters.entry(key.into()).or_insert_with(|| json!(default)).clone();
    }
    source_frames(body, MAX_FRAMES)?;
    Ok(())
}

fn source_frames(body: &Value, available: usize) -> anyhow::Result<usize> {
    let start = body["source_start"].as_f64().context("Expected source start in seconds.")?;
    let end = body["source_end"].as_f64().context("Expected source end in seconds.")?;
    let max = f64::from(RECORDING_SECONDS);
    ensure!((0.0..=max).contains(&start) && (end == -1.0 || (end > start && end <= max)),
        "Invalid recording interval (0 to 600 seconds).");
    // pipeline.h converts seconds to float before snapping to pairs of 25 Hz frames.
    let first = ((start as f32 * 25.0) as usize).min(available) / 2 * 2;
    let end = if end == -1.0 { available } else { ((end as f32 * 25.0) as usize).min(available) };
    let frames = end.saturating_sub(first) / 2 * 2;
    ensure!(frames > 0, "The selected recording interval is empty.");
    Ok(frames)
}

async fn start(
    exe: &FsPath,
    mut command: tokio::process::Command,
    paths: &BTreeMap<String, PathBuf>,
    extra_models: &[&str],
    build: Build,
    stop: &AtomicBool,
) -> anyhow::Result<(hotstep_runtime::Server, reqwest::Client, String, Value)> {
    let add_paths = |cmd: &mut tokio::process::Command, cwd: &FsPath| {
        for role in SYNTH_MODELS.into_iter().chain(extra_models.iter().copied()) {
            let model = paths.get(role).context("Missing acemusic.cpp model")?;
            cmd.arg(format!("--{role}")).arg(model_argument(cwd, model));
        }
        Ok(())
    };
    let device = match build {
        Build::Cpu => "CPU".to_owned(),
        Build::Cuda12 | Build::Cuda13 => "CUDA0".to_owned(), // masked to the selected UUID by start_server
        Build::Vulkan => {
            let gpu = cached_engine_gpu().map_err(anyhow::Error::msg)?;
            format!("Vulkan{}", gpu.resolved_vulkan_gpu.context("No Vulkan device")?.index)
        }
        Build::Metal => "MTL0".to_owned(),
    };
    command.arg("--device").arg(device);
    let (process, http, url, props) =
        hotstep_runtime::start_with_paths(exe, command, add_paths, "acemusic.cpp", "/props", stop)
            .await.context(native_music_jobs::RecipeFailure::Runtime)?;
    ensure!(props["sample_rate"] == 48000 && props["lm"].is_string(), "Incompatible acemusic.cpp runtime");
    Ok((process, http, url, props))
}

fn job_id(accepted: &Value) -> anyhow::Result<&str> {
    accepted["id"].as_str().filter(|s| s.len() == 16 && s.bytes().all(|c| c.is_ascii_hexdigit()))
        .context("Invalid acemusic.cpp job ID")
}

pub(super) async fn render(
    recipe: &Recipe,
    exe: &FsPath,
    paths: &BTreeMap<String, PathBuf>,
    build: Build,
    mut body: Value,
    recording: Option<Vec<u8>>,
    preview: Option<&Preview>,
    stop: &AtomicBool,
) -> anyhow::Result<(Vec<u8>, Value, Option<&'static str>)> {
    let mut command = tokio::process::Command::new(exe);
    let mode = body.as_object_mut().and_then(|o| o.remove("low_vram"));
    let tile = body.as_object_mut().and_then(|o| o.remove("decoder_tile"));
    let budget = if !matches!(build, Build::Cpu)
        && (mode.as_ref().and_then(Value::as_str) == Some("auto")
            || (mode.as_ref().and_then(Value::as_bool) == Some(true)
                && tile.as_ref().and_then(Value::as_str) == Some("auto")))
        && let Ok(gpu) = cached_engine_gpu()
    {
        let fallback = gpu.card_free_gib();
        let total = gpu.card_total_gib();
        let live = tokio::task::spawn_blocking(move || free_at_launch(&gpu, build)).await.ok().flatten();
        Some((live.or(fallback), total))
    } else { None };
    let low = match mode {
        Some(Value::Bool(manual)) => manual,
        Some(Value::String(s)) if s == "auto" && !matches!(build, Build::Cpu) => {
            budget.is_some_and(|(free, total)| conserve_memory(recipe.resident_peak_mb, free, total))
        }
        _ => false,
    };
    eprintln!("[acemusic.cpp] {} low_vram={low}", recipe.variant);
    if low {
        command.arg("--low-vram");
    }
    let selected = match tile.as_ref().and_then(Value::as_str) {
        Some("128/32") => Some((128, 32)),
        Some("96/16") => Some((96, 16)),
        Some("80/16") => Some((80, 16)),
        Some("64/16") => Some((64, 16)),
        Some("auto") if low && budget.is_some_and(|(free, total)|
            conserve_memory(recipe.low_peak_mb, free, total)) => recipe.compact_tile.map(|n| (n, 16)),
        _ => None,
    };
    if let Some((frames, overlap)) = selected {
        command.arg("--vae-chunk").arg(frames.to_string())
            .arg("--vae-overlap").arg(overlap.to_string());
        eprintln!("[acemusic.cpp] decoder tile={frames}/{overlap}");
    }
    if let Some(language) = body.as_object_mut().and_then(|o| o.remove("language")) {
        let code = language.as_str().context("Expected lyrics language")?;
        ensure!((2..=12).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_alphabetic() || b == b'-'),
            "Invalid lyrics language");
        command.env("ACEMUSIC_LYRICS_LANGUAGE", code);
    }
    let extras: &[&str] = if recording.is_some() { &ENCODE_MODELS } else { &[] };
    let (process, http, url, props) = start(exe, command, paths, extras, build, stop).await?;
    let continuing = recording.is_some();
    let http = if continuing {
        ensure!(props["encoder"] == true && props["tokenizer"] == true, "acemusic.cpp tokenization unavailable");
        local_client(&url)?
    } else {
        http
    };
    let accepted = submit_synth(&http, &url, body, recording, stop).await?;
    let id = job_id(&accepted)?;
    let job = format!("{url}/job?id={id}");
    let listen = async {
        let reply = http.get(format!("{job}&stream=0")).timeout(Duration::from_secs(3600))
            .send().await?.error_for_status()?;
        audio(reply, preview).await
    };
    let result = async {
        loop {
            let status: Value = if continuing {
                serde_json::from_slice(&read_reply(http.get(&job), JSON_LIMIT).await?)?
            } else {
                hotstep_runtime::json_response(http.get(&job).send().await?).await?
            };
            match status["status"].as_str() {
                Some("done") => break,
                Some("running") => tokio::time::sleep(Duration::from_millis(300)).await,
                _ if continuing => anyhow::bail!("acemusic.cpp continuation failed"),
                _ => anyhow::bail!("acemusic.cpp: {}", status["status"]),
            }
        }
        let reply = http.get(format!("{job}&result=1")).send().await?.error_for_status()?;
        replay_part(&reply.bytes().await?)
    };
    let (audio, details) = tokio::try_join!(listen, result)?;
    Ok((audio, details, process.dit_backend()))
}

const JSON_LIMIT: usize = 128 * 1024;
const FRAME_BYTES: usize = 128 * size_of::<f32>();

async fn read_reply(request: reqwest::RequestBuilder, limit: usize) -> anyhow::Result<Vec<u8>> {
    let mut reply = request.send().await?;
    let status = reply.status();
    ensure!(status.is_success(), "acemusic.cpp request failed ({status})");
    let mut bytes = Vec::new();
    while let Some(chunk) = reply.chunk().await? {
        ensure!(chunk.len() <= limit - bytes.len(), "acemusic.cpp response too large");
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn token_job(
    http: &reqwest::Client,
    url: &str,
    stage: &str,
    form: Form,
    result_limit: usize,
    stop: &AtomicBool,
) -> anyhow::Result<Vec<u8>> {
    let mut active = None;
    let interrupted = tokio::select! {
        biased;
        _ = async {
            while !stop.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        } => "Stopped.",
        _ = tokio::time::sleep(Duration::from_secs(3600)) => "acemusic.cpp job timed out",
        result = async {
            let submit = http.post(format!("{url}/{stage}")).multipart(form);
            let accepted: Value = serde_json::from_slice(&read_reply(submit, JSON_LIMIT).await?)?;
            let id = job_id(&accepted)?;
            let job = active.insert(format!("{url}/job?id={id}"));
            loop {
                ensure!(!stop.load(Ordering::SeqCst), "Stopped.");
                let bytes = read_reply(http.get(job.as_str()), JSON_LIMIT).await?;
                ensure!(!stop.load(Ordering::SeqCst), "Stopped.");
                let status: Value = serde_json::from_slice(&bytes)?;
                match status["status"].as_str() {
                    Some("done") => break,
                    Some("running") => tokio::time::sleep(Duration::from_millis(300)).await,
                    _ => anyhow::bail!("acemusic.cpp {stage} job failed"),
                }
            }
            read_reply(http.get(format!("{job}&result=1")), result_limit).await
        } => {
            if !stop.load(Ordering::SeqCst) {
                return result;
            }
            "Stopped."
        }
    };
    if let Some(job) = active {
        let _ = http.post(format!("{job}&cancel=1")).timeout(Duration::from_secs(2)).send().await;
    }
    anyhow::bail!(interrupted)
}

fn local_client(url: &str) -> anyhow::Result<reqwest::Client> {
    ensure!(url.strip_prefix("http://127.0.0.1:")
        .and_then(|port| port.parse::<u16>().ok()).is_some_and(|port| port != 0),
        "Expected local acemusic.cpp server");
    Ok(reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()?)
}

async fn encode_audio(
    http: &reqwest::Client,
    url: &str,
    audio: Vec<u8>,
    caption: &str,
    lyrics: &str,
    stop: &AtomicBool,
) -> anyhow::Result<(bytes::Bytes, String)> {
    let filename = if audio.starts_with(b"RIFF") { "audio.wav" } else { "audio.mp3" };
    let input = Form::new().part("audio", Part::bytes(audio).file_name(filename));
    let latents = bytes::Bytes::from(token_job(http, url, "vae", input, MAX_FRAMES * FRAME_BYTES, stop).await?);
    ensure!(!latents.is_empty() && latents.len() % FRAME_BYTES == 0, "Invalid acemusic.cpp latent shape");
    for sample in latents.chunks_exact(size_of::<f32>()) {
        ensure!(f32::from_le_bytes(sample.try_into()?).is_finite(), "Nonfinite acemusic.cpp latent");
    }
    let input = Form::new()
        .part("src_latents", Part::stream(latents.clone()).file_name("latents.bin"))
        .text("caption", caption.to_owned())
        .text("lyrics", lyrics.to_owned());
    let bytes = token_job(http, url, "tokenize", input, JSON_LIMIT, stop).await?;
    let result: Value = serde_json::from_slice(&bytes)?;
    let mut body = json!({});
    parameter(&mut body, "music_tokens", &result["codes"])?;
    let codes = body["music_tokens"].as_str().context("Empty acemusic.cpp music codes")?;
    Ok((latents, codes.to_owned()))
}

async fn tokenize_audio(
    url: &str,
    audio: Vec<u8>,
    caption: &str,
    lyrics: &str,
    stop: &AtomicBool,
) -> anyhow::Result<String> {
    let http = local_client(url)?;
    let (_, codes) = encode_audio(&http, url, audio, caption, lyrics, stop).await?;
    Ok(codes)
}

async fn submit_synth(
    http: &reqwest::Client,
    url: &str,
    mut body: Value,
    recording: Option<Vec<u8>>,
    stop: &AtomicBool,
) -> anyhow::Result<Value> {
    let submit = http.post(format!("{url}/synth"));
    let Some(audio) = recording else {
        ensure!(body.get("source_start").is_none(), "Missing library recording.");
        return hotstep_runtime::json_response(submit.json(&body).send().await?).await;
    };
    let caption = body["caption"].as_str().context("Missing caption")?;
    let lyrics = body["lyrics"].as_str().context("Missing lyrics")?;
    let (latents, codes) = encode_audio(http, url, audio, caption, lyrics, stop).await?;
    let available = (latents.len() / FRAME_BYTES).min(codes.split(',').count());
    let frames = source_frames(&body, available)?;
    let capacity = match body.get("duration") {
        Some(value) => (value.as_f64().context("Invalid song duration.")? as f32 * 25.0) as usize,
        None if body["duration_mode"] == "auto" => MAX_FRAMES,
        None => anyhow::bail!("Missing song duration."),
    };
    ensure!(capacity / 2 > frames / 2,
        "Choose a longer song duration or a shorter recording interval.");
    body["source_tokens"] = Value::String(codes);
    let form = Form::new()
        .part("request", Part::bytes(serde_json::to_vec(&body)?).file_name("request.json"))
        .part("src_latents", Part::stream(latents).file_name("latents.bin"));
    ensure!(!stop.load(Ordering::SeqCst), "Stopped.");
    Ok(serde_json::from_slice(&read_reply(submit.multipart(form), JSON_LIMIT).await?)?)
}

pub(super) async fn tokenize(
    exe: &FsPath,
    paths: &BTreeMap<String, PathBuf>,
    build: Build,
    audio: Vec<u8>,
    caption: &str,
    lyrics: &str,
    stop: &AtomicBool,
) -> anyhow::Result<String> {
    ensure!(!audio.is_empty(), "Empty acemusic.cpp recording");
    ensure!(!stop.load(Ordering::SeqCst), "Stopped.");
    for role in SYNTH_MODELS.into_iter().chain(ENCODE_MODELS) {
        ensure!(paths.get(role).is_some_and(|path| path.is_file()), "Missing acemusic.cpp {role} model");
    }
    let command = tokio::process::Command::new(exe);
    let (_process, _, url, props) = start(exe, command, paths, &ENCODE_MODELS, build, stop).await?;
    ensure!(props["encoder"] == true && props["tokenizer"] == true, "acemusic.cpp tokenization unavailable");
    tokenize_audio(&url, audio, caption, lyrics, stop).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TokenizeRecording {
    model: String,
    song_id: String,
    #[serde(default)]
    caption: String,
    #[serde(default)]
    lyrics: String,
}

impl TokenizeRecording {
    fn valid(&self) -> bool {
        identifier(&self.model) && identifier(&self.song_id)
            && self.caption.len() <= 4096 && !self.caption.contains('\0')
            && self.lyrics.len() <= 16384 && !self.lyrics.contains('\0')
    }
}

pub(super) fn add_tokenizer_models(profile: &Profile, dl: &Downloader, plan: &mut Plan) -> anyhow::Result<()> {
    let files = profile.flash_extra_assets(dl, plan, "tokenizer")?;
    ensure!(ENCODE_MODELS.iter().all(|role| !plan.paths.contains_key(*role)), "Duplicate tokenizer role");
    ensure!(files.iter().all(|asset| dl.is_installed(asset)), "Incomplete tokenizer package");
    for (role, id) in [("encoder", "ace-flash-am-encoder-bf16"), ("tokenizer", "ace-flash-am-tokenizer-f32")] {
        let asset = files.iter().find(|asset| asset.id == id).context("Missing tokenizer role")?;
        plan.paths.insert(role.into(), dl.path_of(asset));
    }
    Ok(())
}

// Ten minutes of 48 kHz stereo PCM24 plus room for the container.
const RECORDING_LIMIT: usize = 192 * 1024 * 1024;
const RECORDING_SECONDS: u32 = 600;

// Container sample counts and MP3 bitrate estimates cannot bound the decoded recording.
fn check_compressed(
    bytes: bytes::Bytes, extension: &str, seconds: u32, byte_limit: usize,
) -> anyhow::Result<bool> {
    use symphonia::core::{
        codecs::{CodecParameters, audio::{AudioDecoderOptions, well_known::CODEC_ID_MP3}},
        formats::{FormatOptions, TrackType, probe::Hint, well_known::FORMAT_ID_MP3},
        io::MediaSourceStream,
        meta::MetadataOptions,
    };

    let mut hint = Hint::new();
    hint.with_extension(extension);
    let source = MediaSourceStream::new(Box::new(std::io::Cursor::new(bytes)), Default::default());
    let mut format = symphonia::default::get_probe()
        .probe(&hint, source, FormatOptions::default(), MetadataOptions::default())?;
    let track = format.default_track(TrackType::Audio).context("Missing audio track")?;
    let track_id = track.id;
    let Some(CodecParameters::Audio(params)) = &track.codec_params else {
        anyhow::bail!("Missing audio parameters");
    };
    // Symphonia can trim MP3 packets at a bitrate-estimated end time. Count
    // every decoded frame and discount only explicit encoder delay and padding.
    let mp3 = params.codec == CODEC_ID_MP3;
    let encoder_frames = if mp3 {
        u64::from(track.delay.unwrap_or(0)) + u64::from(track.padding.unwrap_or(0))
    } else {
        0
    };
    let options = AudioDecoderOptions::default().gapless(!mp3);
    let mut decoder = symphonia::default::get_codecs().make_audio_decoder(params, &options)?;
    // PCM24 has a 68-byte extensible header. Budget for both the stereo
    // output and every channel retained by the Studio's planar decoder.
    let sample_limit = byte_limit.saturating_sub(68) / 3;
    let mut frames = 0usize;
    let mut samples = 0usize;
    let mut rate = None;
    let mut planes: Vec<Vec<f32>> = Vec::new();
    while let Some(packet) = format.next_packet()? {
        if packet.track_id != track_id {
            continue;
        }
        let decoded = decoder.decode(&packet)?;
        let hz = decoded.spec().rate();
        ensure!(hz > 0 && *rate.get_or_insert(hz) == hz, "Invalid recording sample rate");
        decoded.copy_to_vecs_planar(&mut planes);
        let count = planes.first().context("Missing audio channels")?.len();
        frames += count;
        samples += planes.iter().map(Vec::len).sum::<usize>();
        ensure!(frames as u64 <= u64::from(seconds) * u64::from(hz) + encoder_frames, "Recording too long");
        ensure!(frames <= sample_limit / 2 && samples <= sample_limit, "Decoded recording too large");
    }
    ensure!(frames as u64 > encoder_frames, "Empty recording");
    // MP3 packets inside CAF, MP4 or Matroska are not a standalone MPEG stream.
    Ok(mp3 && format.format_info().format == FORMAT_ID_MP3)
}

fn check_wav(audio: &[u8]) -> anyhow::Result<()> {
    use std::io::Read;

    // RIFF chunk sizes exclude their alignment byte. Give Hound only the
    // format and complete data chunks, without copying or changing the WAV.
    let (header, _) = audio.split_at_checked(12).context("Missing WAV header")?;
    let size = u32::from_le_bytes(header[4..8].try_into()?) as usize;
    let mut chunks = audio.get(12..size.saturating_add(8)).context("Invalid RIFF size")?;
    let mut format = None;
    let data = loop {
        let length = chunks.get(4..8).context("Missing WAV chunk header")?;
        let size = u32::from_le_bytes(length.try_into()?) as usize;
        let (chunk, rest) = chunks.split_at_checked(size.saturating_add(8)).context("Truncated WAV chunk")?;
        match &chunk[..4] {
            b"fmt " => {
                ensure!(format.is_none(), "Duplicate WAV format");
                format = Some(chunk);
            }
            b"data" => break chunk,
            _ => {}
        }
        chunks = rest.get(size % 2..).context("Missing WAV alignment byte")?;
    };
    let input = header.chain(format.context("Missing WAV format")?).chain(data);
    let mut reader = hound::WavReader::new(input)?;
    let spec = reader.spec();
    let frames = reader.duration();
    ensure!(frames > 0 && u64::from(frames) <= u64::from(RECORDING_SECONDS) * u64::from(spec.sample_rate),
        "Invalid recording duration");
    if spec.sample_format == hound::SampleFormat::Float {
        for sample in reader.samples::<f32>() {
            ensure!(sample?.is_finite(), "Nonfinite WAV sample");
        }
    }
    Ok(())
}

pub(super) fn recording_audio(library: &library::Library, id: &str) -> Result<Vec<u8>, (StatusCode, Json<ApiError>)> {
    use std::io::Read;

    let missing = || api_error(StatusCode::NOT_FOUND, "Library recording unavailable.".into());
    let invalid = || api_error(StatusCode::BAD_REQUEST, "Select valid audio up to 600 seconds long.".into());
    let too_large = || api_error(StatusCode::PAYLOAD_TOO_LARGE, "Recording too large.".into());
    let song = library.get_song(id)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Could not read the library.".into()))?
        .ok_or_else(missing)?;
    refuse_trashed(&song)?;
    let path = library.media_path_for_song(&song).ok_or_else(missing)?;
    let extension = path.extension().and_then(|s| s.to_str())
        .filter(|s| audio_pcm::reads_audio(s)).ok_or_else(invalid)?.to_ascii_lowercase();
    let file = std::fs::File::open(&path).map_err(|_| missing())?;
    let metadata = file.metadata().map_err(|_| missing())?;
    if !metadata.is_file() || metadata.len() == 0 {
        return Err(invalid());
    }
    if metadata.len() > RECORDING_LIMIT as u64 {
        return Err(too_large());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(RECORDING_LIMIT as u64 + 1).read_to_end(&mut bytes).map_err(|_| missing())?;
    if bytes.len() > RECORDING_LIMIT {
        return Err(too_large());
    }
    let audio = if bytes.starts_with(b"RIFF") {
        bytes
    } else {
        let source = bytes::Bytes::from(bytes);
        let standalone_mp3 = check_compressed(source.clone(), &extension, RECORDING_SECONDS, RECORDING_LIMIT)
            .map_err(|_| invalid())?;
        if standalone_mp3 {
            // Re-decoding a padded VBR stream with estimated gapless trimming can lose its tail.
            source.into()
        } else {
            let decoded = audio_pcm::decode_stereo_bytes(source.into(), &extension).map_err(|_| invalid())?;
            audio_pcm::wav24_bytes(&decoded).map_err(|_| invalid())?
        }
    };
    if audio.len() > RECORDING_LIMIT {
        return Err(too_large());
    }
    if audio.starts_with(b"RIFF") {
        check_wav(&audio).map_err(|_| invalid())?;
    }
    Ok(audio)
}

pub(crate) async fn tokenize_recording(
    State(state): State<AppState>,
    Json(body): Json<TokenizeRecording>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if !body.valid() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Invalid recording or text.".into()));
    }
    let profile = find(ACEMUSIC, &body.model)
        .filter(|p| p.recipe.family == "ace_music" && p.recipe.route == "synth")
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Unknown ACE Music profile.".into()))?;
    if engine_is_paused(&state) {
        return Err(api_error(StatusCode::CONFLICT, ENGINE_PAUSED_MESSAGE.into()));
    }
    let Ok(_lease) = state.engine_use.clone().try_write_owned() else {
        return Err(api_error(StatusCode::CONFLICT, "The local music engine is busy.".into()));
    };
    if state.jobs.read().await.values().any(song_in_engine) || state.training.active_run().await.is_some() {
        return Err(api_error(StatusCode::CONFLICT, "Wait for active generation or training to finish.".into()));
    }
    let install = || api_error(StatusCode::CONFLICT, "Install the ACE Music profile, runtime and tokenizer first.".into());
    let dl = profile.downloader(&state).clone();
    let build = audio_cpp_music::engine_build(&state).await.map_err(|_| install())?;
    let runtime = state.engine_runtime.clone();
    let library = state.library.clone();
    let (exe, paths, audio) = tokio::task::spawn_blocking(move || {
        let mut plan = profile.resolve(&dl, build).map_err(|_| install())?;
        let exe = plan.exe.as_ref().filter(|exe| exe.is_file()).cloned().ok_or_else(install)?;
        if !runtime.missing(plan.shared_cuda).is_empty()
            || !plan.assets.iter().all(|asset| dl.is_installed(asset))
        {
            return Err(install());
        }
        add_tokenizer_models(&profile, &dl, &mut plan).map_err(|_| install())?;
        let audio = recording_audio(&library, &body.song_id)?;
        Ok((exe, plan.paths, audio))
    }).await.map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Recording preparation failed.".into()))??;

    state.ace_runtime.stop().await.map_err(|_| api_error(StatusCode::CONFLICT, "ACE-Step is busy.".into()))?;
    state.minimax.stop().await;
    evict_kept_models(&state, "before tokenization").await;
    let codes = tokenize(&exe, &paths, build, audio, &body.caption, &body.lyrics, &AtomicBool::new(false))
        .await.map_err(|_| api_error(StatusCode::BAD_GATEWAY, "ACE Music tokenization failed.".into()))?;
    Ok(Json(json!({"music_tokens":codes})))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Router,
        extract::{FromRequest, Multipart, Request, State},
        response::{IntoResponse, Response},
    };
    use std::sync::{Arc, Mutex};

    const RECORDING: &[u8] = b"RIFF\x00\x00\x00\x00WAVE";
    const VAE_ID: &str = "0123456789abcdef";

    #[test]
    fn tokenization_accepts_only_profile_and_song_ids_and_optional_text() {
        let request = json!({"model":"acemusic-flash-q8_0", "song_id":"song-1"});
        let mut body: TokenizeRecording = serde_json::from_value(request.clone()).unwrap();
        assert!(body.valid() && body.caption.is_empty() && body.lyrics.is_empty());
        for key in ["path", "url", "audio", "engine", "music_tokens"] {
            let mut other = request.clone();
            other[key] = json!("injected");
            assert!(serde_json::from_value::<TokenizeRecording>(other).is_err());
        }
        for key in ["model", "song_id"] {
            let mut other = request.clone();
            other.as_object_mut().unwrap().remove(key);
            assert!(serde_json::from_value::<TokenizeRecording>(other.clone()).is_err());
            for invalid in ["", "  ", "../song", r"C:\music\song.wav", "song.wav"] {
                other[key] = json!(invalid);
                assert!(!serde_json::from_value::<TokenizeRecording>(other.clone()).unwrap().valid());
            }
        }
        body.caption = "a\0b".into();
        assert!(!body.valid());
        body.caption.clear();
        body.lyrics = "x".repeat(16385);
        assert!(!body.valid());
    }

    #[test]
    fn tokenizer_requires_the_whole_catalogue_package_but_adds_only_two_roles() {
        let root = tempfile::tempdir().unwrap();
        let dl = Downloader::new(root.path().to_owned());
        let mut table: Value = serde_json::from_str(include_str!("../../../../distribution/components-src/ace-music.json")).unwrap();
        let mut extras: Value = serde_json::from_str(include_str!("../../../../distribution/components-src/flash-extras.json")).unwrap();
        for &(id, _) in TOKENIZER.files {
            extras["files"][id]["bytes"] = json!(3);
            extras["files"][id]["sha256"] = json!("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        }
        table["files"].as_object_mut().unwrap().extend(extras["files"].as_object().unwrap().clone());
        let snapshot = components::ModelSets::fixture(ACEMUSIC, table);
        let set = snapshot.sets().unwrap()[0].clone();
        let recipe = Recipe::decode(ACEMUSIC, &set, set.recipe.as_ref().unwrap()).unwrap();
        let profile = Profile { engine: ACEMUSIC, set, recipe, snapshot };
        let mut plan = profile.resolve(&dl, Build::Cpu).unwrap();
        plan.exe = Some(std::env::current_exe().unwrap());
        let mut expected = plan.paths.clone();
        let files = profile.flash_extra_assets(&dl, &plan, "tokenizer").unwrap();
        for file in files {
            assert!(add_tokenizer_models(&profile, &dl, &mut plan).is_err());
            assert_eq!(plan.paths, expected);
            let path = dl.path_of(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"abc").unwrap();
        }
        add_tokenizer_models(&profile, &dl, &mut plan).unwrap();
        expected.insert("encoder".into(), dl.path_of(profile.snapshot.asset("ace-flash-am-encoder-bf16").unwrap()));
        expected.insert("tokenizer".into(), dl.path_of(profile.snapshot.asset("ace-flash-am-tokenizer-f32").unwrap()));
        assert_eq!(plan.paths, expected);
        assert!(add_tokenizer_models(&profile, &dl, &mut plan).is_err());
    }

    #[test]
    fn flac_expansion_is_limited_by_decoded_packets_not_streaminfo() {
        let audio = audio_post::Stereo::new(vec![0.25; 4800], vec![-0.25; 4800], 48000);
        let mut flac = audio_post::encode::flac(&audio).unwrap();
        assert_eq!(&flac[..4], b"fLaC");
        let wav_size = 68 + 4800 * 6;
        check_compressed(flac.clone().into(), "flac", RECORDING_SECONDS, wav_size).unwrap();
        let error = check_compressed(flac.clone().into(), "flac", RECORDING_SECONDS, wav_size - 1).unwrap_err();
        assert_eq!(error.to_string(), "Decoded recording too large");
        // The low 36 bits of STREAMINFO's packed rate/channels/depth/count field.
        flac[21] &= 0xf0;
        flac[22..26].copy_from_slice(&1u32.to_be_bytes());
        assert!(check_compressed(flac.into(), "flac", RECORDING_SECONDS, 68 + 6).is_err());
    }

    #[test]
    fn id3_tagged_flac_is_decoded_instead_of_sent_as_mp3() {
        let root = tempfile::tempdir().unwrap();
        let library = library::Library::open_at(root.path().join("library.sqlite"), root.path().to_owned()).unwrap();
        let audio = audio_post::Stereo::new(vec![0.25; 4800], vec![-0.25; 4800], 48000);
        let mut tagged = b"ID3\x03\x00\x00\x00\x00\x00\x0cTIT2\x00\x00\x00\x02\x00\x00\x00x".to_vec();
        tagged.extend(audio_post::encode::flac(&audio).unwrap());
        let path = root.path().join("tagged.flac");
        std::fs::write(&path, tagged).unwrap();
        let song = library.create_song(serde_json::from_value(json!({
            "title":"Tagged", "engine_id":"manual", "audio_path":path
        })).unwrap()).unwrap();
        let recording = recording_audio(&library, &song.id).unwrap();
        check_wav(&recording).unwrap();
        let decoded = audio_pcm::decode_stereo_bytes(recording, "wav").unwrap();
        assert_eq!((decoded.rate, decoded.left.len()), (48000, 4800));
    }

    #[test]
    fn mp3_packets_in_caf_are_converted_to_wav() {
        // CAF with fixed-size MPEG-1 Layer III packets at 128 kbps, 44.1 kHz.
        let mut frame = vec![0xff, 0xfb, 0x90, 0];
        frame.resize(144000 * 128 / 44100, 0);
        let packets = frame.repeat(3);
        let mut caf = b"caff\x00\x01\x00\x00desc".to_vec();
        caf.extend_from_slice(&32u64.to_be_bytes());
        caf.extend_from_slice(&44100f64.to_be_bytes());
        caf.extend_from_slice(b".mp3");
        for value in [0, frame.len() as u32, 1152, 2, 0] {
            caf.extend_from_slice(&value.to_be_bytes());
        }
        caf.extend_from_slice(b"data");
        caf.extend_from_slice(&(packets.len() as u64 + 4).to_be_bytes());
        caf.extend_from_slice(&0u32.to_be_bytes());
        caf.extend_from_slice(&packets);

        let root = tempfile::tempdir().unwrap();
        let library = library::Library::open_at(root.path().join("library.sqlite"), root.path().to_owned()).unwrap();
        let path = root.path().join("recording.caf");
        std::fs::write(&path, caf).unwrap();
        let song = library.create_song(serde_json::from_value(json!({
            "title":"CAF", "engine_id":"manual", "audio_path":path
        })).unwrap()).unwrap();
        let recording = recording_audio(&library, &song.id).unwrap();
        check_wav(&recording).unwrap();
        let decoded = audio_pcm::decode_stereo_bytes(recording, "wav").unwrap();
        assert_eq!((decoded.rate, decoded.left.len()), (44100, 3 * 1152));
    }

    #[test]
    fn variable_bitrate_mp3_counts_frames_without_a_seek_header() {
        // MPEG-1 Layer III, 44.1 kHz, 1152 samples per silent frame.
        let frame = |bitrate_index: u8, kbps: usize| {
            let mut bytes = vec![0xff, 0xfb, bitrate_index << 4, 0];
            bytes.resize(144000 * kbps / 44100, 0);
            bytes
        };
        let mut mp3 = frame(14, 320);
        let slow = frame(1, 32);
        mp3.extend(slow.repeat(37));
        check_compressed(mp3.clone().into(), "mp3", 1, RECORDING_LIMIT).unwrap();
        let root = tempfile::tempdir().unwrap();
        let library = library::Library::open_at(root.path().join("library.sqlite"), root.path().to_owned()).unwrap();
        let path = root.path().join("padded.mp3");
        let mut padded = vec![0; 128];
        padded.extend_from_slice(&mp3);
        std::fs::write(&path, &padded).unwrap();
        let song = library.create_song(serde_json::from_value(json!({
            "title":"VBR", "engine_id":"manual", "audio_path":path
        })).unwrap()).unwrap();
        assert_eq!(recording_audio(&library, &song.id).unwrap(), padded);
        mp3.extend(slow.repeat(4));
        let error = check_compressed(mp3.into(), "mp3", 1, RECORDING_LIMIT).unwrap_err();
        assert_eq!(error.to_string(), "Recording too long");
    }

    #[test]
    fn float_wav_requires_finite_samples_in_both_channels() {
        let audio = audio_post::Stereo::new(vec![0.25; 2], vec![-0.25; 2], 48000);
        let mut wav = audio_pcm::wav_f32_bytes(&audio).unwrap();
        check_wav(&wav).unwrap();
        let last = wav.len() - 4;
        for invalid in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            wav[last..].copy_from_slice(&invalid.to_le_bytes());
            assert_eq!(check_wav(&wav).unwrap_err().to_string(), "Nonfinite WAV sample");
        }
    }

    #[test]
    fn wav_skips_word_aligned_metadata_before_format_and_data() {
        let audio = audio_post::Stereo::new(vec![0.25; 2], vec![-0.25; 2], 48000);
        let mut wav = audio_pcm::wav24_bytes(&audio).unwrap();
        let junk = b"JUNK\x03\x00\x00\x00abc\x00";
        let data = wav.windows(4).position(|id| id == b"data").unwrap();
        wav.splice(data..data, junk.iter().copied());
        wav.splice(12..12, junk.iter().copied());
        let size = (wav.len() - 8) as u32;
        wav[4..8].copy_from_slice(&size.to_le_bytes());
        check_wav(&wav).unwrap();
        assert!(check_wav(&wav[..wav.len() - 1]).is_err());
    }

    #[test]
    fn wav_chunks_must_fit_inside_the_declared_riff() {
        let audio = audio_post::Stereo::new(vec![0.25; 2], vec![-0.25; 2], 48000);
        let mut wav = audio_pcm::wav24_bytes(&audio).unwrap();
        let size = (wav.len() - 8) as u32;
        for declared in [0, 4, size - 1, size + 1, u32::MAX] {
            wav[4..8].copy_from_slice(&declared.to_le_bytes());
            assert!(check_wav(&wav).is_err());
        }
    }

    #[test]
    fn extensible_wav_requires_the_complete_32_bit_containers() {
        let mut wav = b"RIFF".to_vec();
        wav.extend_from_slice(&76u32.to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&40u32.to_le_bytes());
        wav.extend_from_slice(&[0xfe, 0xff, 2, 0]);
        wav.extend_from_slice(&48000u32.to_le_bytes());
        wav.extend_from_slice(&384000u32.to_le_bytes());
        wav.extend_from_slice(&[8, 0, 32, 0, 22, 0, 24, 0, 3, 0, 0, 0]);
        wav.extend_from_slice(&[1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113]);
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&[0; 16]);
        check_wav(&wav).unwrap();
        assert!(check_wav(&wav[..wav.len() - 4]).is_err());
    }

    #[test]
    fn refuses_missing_empty_invalid_overlong_and_trashed_recordings() {
        let root = tempfile::tempdir().unwrap();
        let media = root.path().join("media");
        let library = library::Library::open_at(root.path().join("library.sqlite"), media.clone()).unwrap();
        let path = media.join("track.wav");
        let song = library.create_song(serde_json::from_value(json!({
            "title":"Recording", "engine_id":"manual", "audio_path":path
        })).unwrap()).unwrap();
        let read = || recording_audio(&library, &song.id);
        assert_eq!(recording_audio(&library, "unknown").unwrap_err().0, StatusCode::NOT_FOUND);
        assert_eq!(read().unwrap_err().0, StatusCode::NOT_FOUND);
        std::fs::create_dir_all(&media).unwrap();
        for bytes in [b"".as_slice(), b"not audio", RECORDING] {
            std::fs::write(&path, bytes).unwrap();
            assert_eq!(read().unwrap_err().0, StatusCode::BAD_REQUEST);
        }
        for frames in [601, 600] {
            let audio = audio_post::Stereo::new(vec![0.25; frames], vec![-0.25; frames], 1);
            let wav = audio_pcm::wav24_bytes(&audio).unwrap();
            std::fs::write(&path, &wav).unwrap();
            if frames > 600 {
                assert_eq!(read().unwrap_err().0, StatusCode::BAD_REQUEST);
            } else {
                assert_eq!(read().unwrap(), wav);
                std::fs::write(&path, &wav[..wav.len() - 1]).unwrap();
                assert_eq!(read().unwrap_err().0, StatusCode::BAD_REQUEST);
                std::fs::write(&path, &wav).unwrap();
            }
        }
        library.set_song_trashed(&song.id, true, None).unwrap();
        assert_eq!(read().unwrap_err().0, StatusCode::CONFLICT);
    }

    struct Mock {
        recording: Vec<u8>,
        vae_id: &'static str,
        vae_status: &'static str,
        latents: Vec<u8>,
        codes: Value,
        calls: Mutex<Vec<String>>,
        synth: Mutex<Option<Value>>,
        stop: AtomicBool,
    }

    async fn am_server(State(mock): State<Arc<Mock>>, request: Request) -> Response {
        let call = format!("{} {}", request.method(), request.uri());
        mock.calls.lock().unwrap().push(call.clone());
        match call.as_str() {
            "POST /synth" if request.headers()["content-type"] == "application/json" => {
                let Json(body) = Json::<Value>::from_request(request, &()).await.unwrap();
                *mock.synth.lock().unwrap() = Some(body);
                Json(json!({"id":"0000000000000001"})).into_response()
            }
            "POST /vae" | "POST /tokenize" | "POST /synth" => {
                let mut form = Multipart::from_request(request, &()).await.unwrap();
                let mut fields = BTreeMap::new();
                while let Some(field) = form.next_field().await.unwrap() {
                    let name = field.name().unwrap().to_owned();
                    assert_eq!(field.file_name().is_some_and(|s| !s.is_empty()),
                        matches!(name.as_str(), "audio" | "src_latents" | "request"));
                    assert!(fields.insert(name, field.bytes().await.unwrap()).is_none());
                }
                if call == "POST /vae" {
                    assert_eq!(fields.len(), 1);
                    assert!(fields["audio"].as_ref() == mock.recording.as_slice());
                    Json(json!({"id":mock.vae_id})).into_response()
                } else if call == "POST /synth" {
                    assert_eq!(fields.len(), 2);
                    assert_eq!(fields["src_latents"].as_ref(), mock.latents.as_slice());
                    *mock.synth.lock().unwrap() = Some(serde_json::from_slice(&fields["request"]).unwrap());
                    Json(json!({"id":"0000000000000001"})).into_response()
                } else {
                    assert_eq!(fields.len(), 3);
                    assert!(fields["src_latents"].as_ref() == mock.latents.as_slice());
                    assert!(fields["caption"].as_ref() == b"instrumental");
                    assert!(fields["lyrics"].as_ref() == "текст\nпесни".as_bytes());
                    Json(json!({"id":"FEDCBA9876543210"})).into_response()
                }
            }
            "GET /job?id=0123456789abcdef" => {
                if mock.vae_status == "running" {
                    mock.stop.store(true, Ordering::SeqCst);
                }
                Json(json!({"status":mock.vae_status})).into_response()
            }
            "POST /job?id=0123456789abcdef&cancel=1" => StatusCode::OK.into_response(),
            "GET /job?id=0123456789abcdef&result=1" => mock.latents.clone().into_response(),
            "GET /job?id=FEDCBA9876543210" => Json(json!({"status":"done"})).into_response(),
            "GET /job?id=FEDCBA9876543210&result=1" => Json(json!({"codes":mock.codes})).into_response(),
            _ => StatusCode::BAD_REQUEST.into_response(),
        }
    }

    async fn spawn_mock(
        recording: &[u8], vae_id: &'static str, vae_status: &'static str, latents: Vec<u8>, codes: Value,
    ) -> (Arc<Mock>, String, tokio::task::JoinHandle<()>) {
        let mock = Arc::new(Mock {
            recording: recording.to_vec(),
            vae_id, vae_status, latents, codes,
            calls: Mutex::new(Vec::new()),
            synth: Mutex::new(None),
            stop: AtomicBool::new(false),
        });
        let app = Router::new().fallback(am_server).with_state(mock.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (mock, url, server)
    }

    async fn run_mock(
        recording: &[u8], vae_id: &'static str, vae_status: &'static str, latents: Vec<u8>, codes: Value,
    ) -> (anyhow::Result<String>, Vec<String>) {
        let (mock, url, server) = spawn_mock(recording, vae_id, vae_status, latents, codes).await;
        let result = tokio::time::timeout(Duration::from_secs(5),
            tokenize_audio(&url, recording.to_vec(), "instrumental", "текст\nпесни", &mock.stop)
        ).await.unwrap();
        server.abort();
        let calls = mock.calls.lock().unwrap().clone();
        (result, calls)
    }

    #[tokio::test]
    async fn synth_uses_json_for_regular_jobs_and_two_complete_files_for_continuation() {
        let codes = "0,2,3,4,5,6,7,8,32767";
        let latents = 0.125f32.to_le_bytes().repeat(128 * 10);
        let (mock, url, server) = spawn_mock(RECORDING, VAE_ID, "done", latents, json!(codes)).await;
        let http = local_client(&url).unwrap();
        let mut body = json!({"caption":"instrumental","lyrics":"текст\nпесни","streaming":true,"seed":9});
        for plan in [None, Some("plan")] {
            let mut ordinary = body.clone();
            ordinary["music_tokens"] = json!("1,2");
            if let Some(plan) = plan {
                ordinary["plan"] = json!(plan);
            }
            submit_synth(&http, &url, ordinary.clone(), None, &mock.stop).await.unwrap();
            assert_eq!(mock.synth.lock().unwrap().take(), Some(ordinary));
        }
        assert_eq!(mock.calls.lock().unwrap().drain(..).collect::<Vec<_>>(), ["POST /synth", "POST /synth"]);
        body["source_start"] = json!(0.12);
        body["source_end"] = json!(0.24);
        body["duration_mode"] = json!("auto");
        let accepted = submit_synth(&http, &url, body.clone(), Some(RECORDING.to_vec()), &mock.stop).await.unwrap();
        assert_eq!(job_id(&accepted).unwrap(), "0000000000000001");
        body["source_tokens"] = json!(codes);
        assert_eq!(mock.synth.lock().unwrap().take(), Some(body));
        assert_eq!(*mock.calls.lock().unwrap(), [
            "POST /vae", "GET /job?id=0123456789abcdef", "GET /job?id=0123456789abcdef&result=1",
            "POST /tokenize", "GET /job?id=FEDCBA9876543210", "GET /job?id=FEDCBA9876543210&result=1",
            "POST /synth",
        ]);
        server.abort();
    }

    #[tokio::test]
    async fn cancelled_invalid_or_too_short_continuations_do_not_synthesize() {
        let two_seconds = vec!["1"; 50].join(",");
        for (status, frames, codes, start, duration) in [
            ("running", 4, "1,2,3,4", 0.0, 60),
            ("failed", 4, "1,2,3,4", 0.0, 60),
            ("done", 4, "1,32768", 0.0, 60),
            ("done", 3, "1,2,3,4", 0.08, 60),
            ("done", 4, "1,2,3", 0.08, 60),
            ("done", 50, two_seconds.as_str(), 0.0, 2),
        ] {
            let (mock, url, server) = spawn_mock(RECORDING, VAE_ID, status, vec![0; frames * FRAME_BYTES], json!(codes)).await;
            let body = json!({"caption":"instrumental","lyrics":"текст\nпесни","streaming":true,
                "source_start":start,"source_end":-1,"duration":duration});
            let error = submit_synth(&local_client(&url).unwrap(), &url, body, Some(RECORDING.to_vec()), &mock.stop)
                .await.unwrap_err();
            let calls = mock.calls.lock().unwrap();
            assert!(!calls.iter().any(|call| call == "POST /synth"));
            if status == "running" {
                assert_eq!(error.to_string(), "Stopped.");
                assert_eq!(calls.last().unwrap(), "POST /job?id=0123456789abcdef&cancel=1");
            }
            server.abort();
        }
    }

    #[test]
    fn continuation_rounds_float_seconds_to_complete_frame_pairs() {
        let frames = |start: f64, end: f64| source_frames(&json!({"source_start":start,"source_end":end}), 9);
        assert_eq!(frames(0.12, 0.24).unwrap(), 4);
        assert_eq!(frames(0.12, -1.0).unwrap(), 6);
        assert_eq!(frames(0.0, 600.0).unwrap(), 8);
        assert_eq!(frames(0.0, 0.0799999999).unwrap(), 2);
        assert!(frames(0.0, 0.079).is_err());
        assert!(frames(0.32, -1.0).is_err());
    }

    #[tokio::test]
    async fn recording_passes_raw_latents_and_text_to_a_second_job() {
        let root = tempfile::tempdir().unwrap();
        let library = library::Library::open_at(root.path().join("library.sqlite"), root.path().join("media")).unwrap();
        let audio = audio_post::Stereo::new(vec![0.25; 4800], vec![-0.25; 4800], 48000);
        let imported = library.import_audio_song(library::AudioImportInput {
            title: "Recording".into(), caption: String::new(), lyrics: String::new(),
            metadata: json!({}), generation_settings: json!({}), engine_id: "manual".into(),
            profile_id: None, source: "import".into(), audio_extension: "flac".into(),
            audio: audio_post::encode::flac(&audio).unwrap(),
        }).unwrap();
        let recording = recording_audio(&library, &imported.song.id).unwrap();
        assert!(recording.starts_with(b"RIFF"));
        let decoded = audio_pcm::decode_stereo_bytes(recording.clone(), "wav").unwrap();
        assert_eq!((decoded.rate, decoded.left.len()), (48000, 4800));
        let latents = (-0.25f32).to_le_bytes().repeat(256);
        let (result, calls) = run_mock(&recording, VAE_ID, "done", latents, json!(" 0,123,32767 ")).await;
        assert_eq!(result.unwrap(), "0,123,32767");
        assert_eq!(calls, [
            "POST /vae", "GET /job?id=0123456789abcdef", "GET /job?id=0123456789abcdef&result=1",
            "POST /tokenize", "GET /job?id=FEDCBA9876543210", "GET /job?id=FEDCBA9876543210&result=1",
        ]);
    }

    #[tokio::test]
    async fn failed_or_cancelled_vae_never_submits_tokenize() {
        let (result, calls) = run_mock(RECORDING, VAE_ID, "failed", vec![], Value::Null).await;
        assert!(result.is_err());
        assert_eq!(calls, ["POST /vae", "GET /job?id=0123456789abcdef"]);
        let (result, calls) = run_mock(RECORDING, VAE_ID, "running", vec![], Value::Null).await;
        assert_eq!(result.unwrap_err().to_string(), "Stopped.");
        assert_eq!(calls, [
            "POST /vae", "GET /job?id=0123456789abcdef", "POST /job?id=0123456789abcdef&cancel=1",
        ]);
    }

    #[tokio::test]
    async fn rejects_invalid_job_ids_and_latents_before_tokenize() {
        for id in ["", "1234", "0123456789abcdeG", "0123456789abcdef&result=1"] {
            let (result, calls) = run_mock(RECORDING, id, "done", vec![], Value::Null).await;
            assert!(result.is_err());
            assert_eq!(calls, ["POST /vae"]);
        }
        for latents in [
            vec![], vec![0; FRAME_BYTES - 1], vec![0; 15001 * FRAME_BYTES],
            f32::NAN.to_le_bytes().repeat(128), f32::INFINITY.to_le_bytes().repeat(128),
        ] {
            let (result, calls) = run_mock(RECORDING, VAE_ID, "done", latents, Value::Null).await;
            assert!(result.is_err());
            assert_eq!(calls, ["POST /vae", "GET /job?id=0123456789abcdef", "GET /job?id=0123456789abcdef&result=1"]);
        }
    }

    #[tokio::test]
    async fn rejects_empty_or_invalid_tokenizer_codes() {
        for codes in [json!(""), json!("  "), json!("1,32768"), json!("1,,2"), json!([1,2])] {
            let (result, calls) = run_mock(RECORDING, VAE_ID, "done", vec![0; FRAME_BYTES], codes).await;
            assert!(result.is_err());
            assert_eq!(calls.last().unwrap(), "GET /job?id=FEDCBA9876543210&result=1");
        }
    }

    #[tokio::test]
    async fn missing_models_and_empty_recording_fail_before_launch() {
        let stop = AtomicBool::new(false);
        let exe = FsPath::new("not-a-server");
        let mut paths = BTreeMap::new();
        for role in SYNTH_MODELS.into_iter().chain(ENCODE_MODELS) {
            let error = tokenize(exe, &paths, Build::Cpu, RECORDING.to_vec(), "", "", &stop).await.unwrap_err();
            assert_eq!(error.to_string(), format!("Missing acemusic.cpp {role} model"));
            paths.insert(role.to_owned(), std::env::current_exe().unwrap());
        }
        let error = tokenize(exe, &paths, Build::Cpu, vec![], "", "", &stop).await.unwrap_err();
        assert_eq!(error.to_string(), "Empty acemusic.cpp recording");
    }

    #[test]
    fn wav_accepts_live_or_complete_headers_but_not_truncated_audio() {
        let mut wav = [0u8; HEADER + 8];
        wav[..4].copy_from_slice(b"RIFF");
        wav[4..8].fill(255);
        wav[8..16].copy_from_slice(b"WAVEfmt ");
        wav[16..20].copy_from_slice(&16u32.to_le_bytes());
        wav[20..24].copy_from_slice(&[1, 0, 2, 0]);
        wav[24..28].copy_from_slice(&48000u32.to_le_bytes());
        wav[28..32].copy_from_slice(&192000u32.to_le_bytes());
        wav[32..36].copy_from_slice(&[4, 0, 16, 0]);
        wav[36..40].copy_from_slice(b"data");
        wav[40..44].fill(255);
        finish_wav(&mut wav).unwrap();
        assert_eq!(wav[40..44], 8u32.to_le_bytes());
        finish_wav(&mut wav).unwrap();
        assert!(finish_wav(&mut wav[..HEADER + 4]).is_err());
        assert!(finish_wav(&mut wav[..HEADER]).is_err());
        wav[4..8].fill(255);
        assert!(finish_wav(&mut wav).is_err());
    }

    #[test]
    fn reads_score_not_latents() {
        let mut body = b"--acemusic-batch-boundary\r\nContent-Type: application/json\r\n\r\n{\"score\":\"K:C\",\"plan\":\"P\"}\r\n--acemusic-batch-boundary\r\n".to_vec();
        body.extend_from_slice(&[255,254,253]);
        assert_eq!(replay_part(&body).unwrap(), json!({"abc":"K:C","flash_plan":"P"}));
        assert!(replay_part(&body[..40]).is_err());
    }

    #[test]
    fn replay_can_keep_a_ten_minute_performance_but_not_out_of_range_codes() {
        let csv = vec!["32767"; 15000].join(",");
        let mut body = json!({});
        parameter(&mut body, "music_tokens", &json!(csv)).unwrap();
        assert_eq!(body["music_tokens"], csv);
        for invalid in ["-1", "32768", "1,,2", "x,1", &format!("{csv},1")] {
            assert!(parameter(&mut body, "music_tokens", &json!(invalid)).is_err());
        }
    }

    #[test]
    fn stages_do_not_overwrite_each_other_or_the_seed() {
        let mut body = json!({"seed":42});
        parameter(&mut body, "music_sampling_top_k", &json!(17)).unwrap();
        parameter(&mut body, "abc_sampling_top_k", &json!(21)).unwrap();
        assert_eq!(body["music_sampling"]["top_k"], 17);
        assert_eq!(body["abc_sampling"]["top_k"], 21);
        assert!(parameter(&mut body, "seed", &json!(7)).is_err());
        assert!(parameter(&mut body, "redo", &json!(15)).is_err());
        assert_eq!(body["seed"],42);
    }
}
