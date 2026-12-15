//! Serveurperso's am-server protocol. The audio is a single WAV stream;
//! the job result is multipart JSON + latents and is NOT the track.
use super::*;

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

pub(super) async fn render(
    recipe: &Recipe,
    exe: &FsPath,
    paths: &BTreeMap<String, PathBuf>,
    build: Build,
    mut body: Value,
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
    let add_paths = |cmd: &mut tokio::process::Command, cwd: &FsPath| {
        for role in ["lm", "dit", "decoder"] {
            let model = paths.get(role).context("Missing acemusic.cpp model")?;
            cmd.arg(format!("--{role}")).arg(model_argument(cwd, model));
        }
        Ok(())
    };
    if let Some(language) = body.as_object_mut().and_then(|o| o.remove("language")) {
        let code = language.as_str().context("Expected lyrics language")?;
        ensure!((2..=12).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_alphabetic() || b == b'-'),
            "Invalid lyrics language");
        command.env("ACEMUSIC_LYRICS_LANGUAGE", code);
    }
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
    let accepted = hotstep_runtime::json_response(http.post(format!("{url}/synth")).json(&body).send().await?).await?;
    let id = accepted["id"].as_str().filter(|s| s.len() == 16 && s.bytes().all(|c| c.is_ascii_hexdigit()))
        .context("Invalid acemusic.cpp job ID")?;
    let job = format!("{url}/job?id={id}");
    let listen = async {
        let reply = http.get(format!("{job}&stream=0")).timeout(Duration::from_secs(3600))
            .send().await?.error_for_status()?;
        audio(reply, preview).await
    };
    let result = async {
        loop {
            let status = hotstep_runtime::json_response(http.get(&job).send().await?).await?;
            match status["status"].as_str() {
                Some("done") => break,
                Some("running") => tokio::time::sleep(Duration::from_millis(300)).await,
                _ => anyhow::bail!("acemusic.cpp: {}", status["status"]),
            }
        }
        let reply = http.get(format!("{job}&result=1")).send().await?.error_for_status()?;
        replay_part(&reply.bytes().await?)
    };
    let (audio, details) = tokio::try_join!(listen, result)?;
    Ok((audio, details, process.dit_backend()))
}

#[cfg(test)]
mod tests {
    use super::*;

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
