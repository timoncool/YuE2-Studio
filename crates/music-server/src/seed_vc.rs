//! Convert an isolated vocal using a short target-voice sample.
use super::*;
use serde_json::json;
use std::path::Path as FsPath;

const FILE: &str = "seed-vc-mlx-q8_0.gguf";
const BYTES: u64 = 3_120_809_440;
const PROFILE: &str = "v1_svc";
/// The component catalogue's set of the weights, and the download progress they report under.
const SET: &str = "seed_vc";
const SCOPE: &str = "seed-vc";

fn weights() -> (&'static downloads::Asset, &'static str) {
    audio_cpp_music::set_file(SET, FILE)
}

fn model(state: &AppState) -> PathBuf {
    state.acpp.downloader().path_of(weights().0)
}

fn install_lock() -> &'static Arc<tokio::sync::Mutex<()>> {
    static LOCK: std::sync::LazyLock<Arc<tokio::sync::Mutex<()>>> = std::sync::LazyLock::new(Arc::default);
    &LOCK
}

fn ready(model: &FsPath) -> bool {
    audio_cpp_music::matches_gguf_package(model, BYTES, 6025, 16)
}

async fn build(state: &AppState) -> anyhow::Result<acpp_server::asset::Build> {
    tool_build(state, "voice").await
}

pub(super) async fn status(State(state): State<AppState>) -> Json<Value> {
    let model = model(&state);
    let model_ready = ready(&model);
    let runtime_ready = build(&state)
        .await
        .is_ok_and(|build| state.acpp.installed(build));
    let installing = install_lock().try_lock().is_err();
    Json(json!({
        "id": SET,
        "ready": model_ready && runtime_ready,
        "runtime_ready": runtime_ready,
        "model_ready": model_ready,
        "model_path": plain_path(&model),
        "model_source_url": "https://huggingface.co/Plachta/Seed-VC",
        "bytes": BYTES,
        "missing_bytes": if model_ready { 0 } else { BYTES },
        "installable": true,
        "installing": installing,
        "install_path": "/v1/seed-vc/install",
        "download": acpp_download(&state, SCOPE).await,
        "soulx": {
            "id": audio_cpp_soulx::CONVERSION,
            "ready": soulx_ready(&state) && runtime_ready,
            "model_ready": studio_data_root().is_some_and(|root| audio_cpp_soulx::Variant::Conversion.missing(&audio_cpp_soulx::model_dir(&root)).is_empty()),
            "soxr_ready": state.acpp.soxr_ready(),
            "bytes": audio_cpp_soulx::Variant::Conversion.asset().0.bytes,
        },
    }))
}

/// Downloads the audio.cpp runtime when it is missing and the Seed-VC weights.
pub(super) async fn install(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let build = build(&state).await.map_err(|error| api_error(StatusCode::SERVICE_UNAVAILABLE, format!("{error:#}")))?;
    let Ok(lease) = install_lock().clone().try_lock_owned() else {
        return Ok(Json(json!({"started": false, "installing": true})));
    };
    state.acpp.downloader().clear_finished(SCOPE).await;
    tokio::spawn(async move {
        let _lease = lease;
        let downloader = state.acpp.downloader();
        let request_id = downloader.reserve_attempt();
        let result = async {
            if !state.acpp.installed(build) {
                install_acpp_for_attempt(&state, build, SCOPE, request_id)
                    .await.context("Installing audio.cpp runtime")?;
            }
            downloader.install_all_for_attempt(SCOPE, request_id, &[weights().0], None).await.context("Installing the Seed-VC weights")
        }.await;
        if let Err(error) = result {
            downloader.fail_attempt(SCOPE, request_id, format!("{error:#}"));
        }
        crate::mcp::announce("seed_vc");
    });
    Ok(Json(json!({"started": true, "installing": true})))
}

#[derive(Deserialize)]
pub(super) struct Apply {
    song_id: String,
    upload_id: String,
    /// `seed_vc`, or `soulx_singer_svc` for SoulX-Singer's singing conversion; Seed-VC when absent.
    #[serde(default)]
    model: Option<String>,
}

/// A converter of a vocal to the voice of a sample: the model the studio runs and how it is asked.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Converter {
    SeedVc,
    SoulX,
}

impl Converter {
    fn parse(id: Option<&str>) -> Option<Self> {
        match id.map(str::trim).filter(|id| !id.is_empty()) {
            None | Some(SET) => Some(Self::SeedVc),
            Some(audio_cpp_soulx::CONVERSION) => Some(Self::SoulX),
            Some(_) => None,
        }
    }

    fn id(self) -> &'static str {
        match self {
            Self::SeedVc => SET,
            Self::SoulX => audio_cpp_soulx::CONVERSION,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::SeedVc => "Seed-VC",
            Self::SoulX => "SoulX-Singer",
        }
    }
}

/// SoulX-Singer SVC's weights in the studio's audio.cpp models, and whether it can run here.
fn soulx_ready(state: &AppState) -> bool {
    studio_data_root().is_some_and(|root| audio_cpp_soulx::Variant::Conversion.missing(&audio_cpp_soulx::model_dir(&root)).is_empty())
        && state.acpp.soxr_ready()
}

pub(super) async fn apply(
    State(state): State<AppState>,
    Json(input): Json<Apply>,
) -> Result<(StatusCode, Json<Value>), rvc_voices::ApiFailure> {
    let original = state
        .library
        .get_song(&input.song_id)
        .map_err(rvc_voices::internal)?
        .ok_or_else(|| {
            api_error(
                StatusCode::NOT_FOUND,
                "The source song was not found.".into(),
            )
        })?;
    refuse_trashed(&original)?;
    let source = state
        .library
        .media_path_for_song(&original)
        .filter(|path| path.is_file())
        .ok_or_else(|| {
            api_error(
                StatusCode::CONFLICT,
                "The source audio is unavailable.".into(),
            )
        })?;
    let vocal = stem_path(&state, &original.id, "vocals");
    let instrumental = stem_path(&state, &original.id, "instrumental");
    let stems = if instrumental.is_file() {
        vec![instrumental]
    } else {
        separation::STEMS
            .iter()
            .filter(|stem| **stem != "vocals")
            .map(|stem| stem_path(&state, &original.id, stem))
            .collect()
    };
    if !vocal.is_file() || !stems.iter().all(|path| path.is_file()) {
        return Err(api_error(
            StatusCode::CONFLICT,
            "Separate the song into vocals and accompaniment first.".into(),
        ));
    }
    let reference = input
        .upload_id
        .starts_with("reference-")
        .then(|| processing::workspace_file(state.library.media_dir(), &input.upload_id))
        .flatten()
        .ok_or_else(|| rvc_voices::invalid("Upload the reference voice audio first."))?;
    let converter = Converter::parse(input.model.as_deref())
        .ok_or_else(|| rvc_voices::invalid("Choose Seed-VC or SoulX-Singer."))?;
    let model = model(&state);
    let build = build(&state).await.map_err(rvc_voices::internal)?;
    let model_ready = match converter {
        Converter::SeedVc => ready(&model),
        Converter::SoulX => soulx_ready(&state),
    };
    if !model_ready || !state.acpp.installed(build) {
        return Err(api_error(
            StatusCode::CONFLICT,
            format!("Install the {} model and audio.cpp runtime first.", converter.name()),
        ));
    }
    let soulx_dir = studio_data_root().map(|root| audio_cpp_soulx::model_dir(&root));
    let lease = state.engine_use.clone().try_write_owned().map_err(|_| {
        api_error(
            StatusCode::CONFLICT,
            "The local music engine is busy.".into(),
        )
    })?;
    no_song_rendering(&state)
        .await
        .map_err(|error| api_error(StatusCode::CONFLICT, error))?;
    let result = tokio::task::spawn_blocking(move || {
        let _lease = lease;
        let input_audio = audio_pcm::decode_stereo(&vocal)?;
        let source_audio = audio_pcm::decode_stereo(&source)?;
        let (frames, rate) = (source_audio.frames(), source_audio.rate);
        drop(source_audio);
        let reference_audio = loudest_window(audio_pcm::decode_stereo(&reference)?, LONGEST_SAMPLE);
        let seconds = reference_audio.frames() as f64 / f64::from(reference_audio.rate);
        if seconds < 1.0 {
            return Ok((
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "error": "The voice sample is shorter than a second: record or choose at least 3 seconds of the voice."
                })),
            ));
        }
        let stage = tempfile::tempdir()?;
        let reference_clip = stage.path().join("reference.wav");
        let (entry, request) = match converter {
            Converter::SeedVc => {
                std::fs::write(&reference_clip, audio_pcm::wav_f32_bytes(&reference_audio)?)?;
                let entry = acpp_server::ModelEntry {
                    id: "seed_vc".into(),
                    family: "seed_vc".into(),
                    task: "svc".into(),
                    mode: acpp_server::Mode::Offline,
                    path: model,
                    load_options: Default::default(),
                    session_options: Default::default(),
                    default_request_options: Default::default(),
                    busy_timeout_ms: None,
                    output_rate: None,
                };
                (entry, json!({
                    "audio": vocal, "voice_ref": reference_clip, "num_inference_steps": 30, "seed": 42,
                    "options": {"route": PROFILE, "duration_scale": "1.0"}
                }))
            }
            Converter::SoulX => {
                let dir = soulx_dir.context("The studio data folder is unavailable.")?;
                let source_clip = stage.path().join("vocals.wav");
                let held = stage.path().join("sample.wav");
                std::fs::write(&held, audio_pcm::wav_f32_bytes(&reference_audio)?)?;
                audio_cpp_soulx::prepare_audio(&held, &reference_clip).context("Preparing the SoulX-Singer voice sample")?;
                audio_cpp_soulx::prepare_audio(&vocal, &source_clip).context("Preparing the vocals for SoulX-Singer")?;
                (audio_cpp_soulx::Variant::Conversion.entry(dir), json!({
                    "audio": source_clip, "voice_ref": reference_clip, "seed": 2026, "options": {"seed": "2026"}
                }))
            }
        };
        let reply = acpp::run(&state.acpp, build, entry, request, &|| false)?;
        let artifact = acpp_server::task_audio(&reply)?
            .into_iter()
            .next()
            .with_context(|| format!("{} returned no audio.", converter.name()))?;
        let channels = artifact.channels as usize;
        anyhow::ensure!(
            (1..=2).contains(&channels)
                && artifact.sample_rate > 0
                && !artifact.samples.is_empty()
                && artifact.samples.len() % channels == 0
                && artifact.samples.iter().all(|sample| sample.is_finite()),
            "{} returned invalid audio.",
            converter.name()
        );
        let left = artifact.samples.iter().step_by(channels).copied().collect();
        let right = artifact
            .samples
            .iter()
            .skip(channels - 1)
            .step_by(channels)
            .copied()
            .collect();
        let converted =
            audio_post::Stereo::new(left, right, artifact.sample_rate).resampled(rate)?;
        let vocals = input_audio.resampled(rate)?;
        let mut backing = audio_post::Stereo::new(vec![0.0; frames], vec![0.0; frames], rate);
        for stem in stems {
            rvc_apply::add_aligned(
                &mut backing,
                &audio_pcm::decode_stereo(&stem)?.resampled(rate)?,
            )?;
        }
        let protected = mix_protecting_pauses(&mut backing, &vocals, &converted)?;
        let song = state.library.import_audio_song(library::AudioImportInput {
            title: format!("{} · {}", original.title, converter.name()),
            caption: original.caption.clone(),
            lyrics: original.lyrics.clone(),
            metadata: json!({
                "derived": derivation(&original, converter.id(), json!({
                    "model": converter.name(), "reference_seconds": seconds, "protected_frames": protected
                })),
                "duration_seconds": frames as f64 / f64::from(rate)
            }),
            generation_settings: Value::Null,
            engine_id: converter.id().into(),
            profile_id: Some(match converter { Converter::SeedVc => PROFILE, Converter::SoulX => audio_cpp_soulx::PROFILE }.into()),
            source: converter.id().into(),
            audio_extension: "wav".into(),
            audio: audio_pcm::wav_f32_bytes(&backing)?,
        })?.song;
        if let Err(error) = cover_like(&state, &original, &song.id) {
            studio_log!("[{}] Could not copy the cover: {error:#}", converter.name());
        }
        Ok::<_, anyhow::Error>((
            StatusCode::CREATED,
            Json(json!({
                "song_id": song.id, "audio_url": format!("/v1/library/media/{}", song.id)
            })),
        ))
    })
    .await
    .map_err(rvc_voices::internal)?;
    result.map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("{error:#}")))
}

pub(super) async fn convert(
    state: AppState,
    input: Apply,
    _run: Option<Arc<crate::rvc_quick::Run>>,
) -> Result<(StatusCode, Json<Value>), rvc_voices::ApiFailure> {
    apply(State(state), Json(input)).await
}

/// The longest voice sample the converters take, in seconds.
pub(super) const LONGEST_SAMPLE: f64 = 25.0;

/// The `seconds` of a recording that sound the most (the loudest by energy, one-second steps); a shorter recording is
/// kept whole. A long sample is held to what the converters take instead of being refused.
pub(super) fn loudest_window(audio: audio_post::Stereo, seconds: f64) -> audio_post::Stereo {
    let start = loudest_start(&audio, seconds);
    let length = ((seconds * audio.rate as f64) as usize).min(audio.frames());
    if start == 0 && length == audio.frames() {
        return audio;
    }
    audio_post::Stereo::new(audio.left[start..start + length].to_vec(), audio.right[start..start + length].to_vec(), audio.rate)
}

/// The first frame of [`loudest_window`]'s piece.
pub(super) fn loudest_start(audio: &audio_post::Stereo, seconds: f64) -> usize {
    let rate = audio.rate as usize;
    let length = (seconds * audio.rate as f64) as usize;
    if audio.frames() <= length || rate == 0 {
        return 0;
    }
    let energy: Vec<f64> = audio.left.iter().zip(&audio.right).map(|(l, r)| f64::from(l * l + r * r)).collect();
    let mut sum: f64 = energy[..length].iter().sum();
    let (mut best, mut best_at) = (sum, 0usize);
    let mut at = 0;
    while at + rate + length <= energy.len() {
        sum += energy[at + length..at + length + rate].iter().sum::<f64>() - energy[at..at + rate].iter().sum::<f64>();
        at += rate;
        if sum > best {
            (best, best_at) = (sum, at);
        }
    }
    best_at
}

/// Use the original vocal's activity on its original timeline. Keep note tails
/// and fade into long pauses while preserving the backing at its existing gain.
fn mix_protecting_pauses(
    backing: &mut audio_post::Stereo,
    vocal: &audio_post::Stereo,
    converted: &audio_post::Stereo,
) -> anyhow::Result<usize> {
    let frames = backing.frames();
    let rate = backing.rate as usize;
    anyhow::ensure!(
        rate >= 100
            && backing.rate == vocal.rate
            && backing.rate == converted.rate
            && frames.abs_diff(vocal.frames()) <= rate / 4
            && frames.abs_diff(converted.frames()) <= rate / 4,
        "The converted vocal does not align with the source song."
    );
    let window = rate / 100;
    let active: Vec<bool> = vocal
        .left
        .chunks(window)
        .zip(vocal.right.chunks(window))
        .map(|(left, right)| {
            left.iter()
                .chain(right)
                .any(|sample| sample.abs() >= 0.0018)
        })
        .collect();
    let mut gains = vec![0.0f32; frames.div_ceil(window) + 1];
    for (index, _) in active
        .into_iter()
        .enumerate()
        .filter(|(_, has_voice)| *has_voice)
    {
        for offset in index.saturating_sub(7)..(index + 8).min(gains.len()) {
            let gain = (8 - index.abs_diff(offset)).min(3) as f32 / 3.0;
            gains[offset] = gains[offset].max(gain);
        }
    }
    let mut protected = 0;
    for index in 0..frames {
        let block = index / window;
        let fraction = (index % window) as f32 / window as f32;
        let gain = gains[block] * (1.0 - fraction) + gains[block + 1] * fraction;
        if gain == 0.0 {
            protected += 1;
            continue;
        }
        if let (Some(&left), Some(&right)) = (converted.left.get(index), converted.right.get(index))
        {
            for (mix, wet) in [
                (&mut backing.left[index], left),
                (&mut backing.right[index], right),
            ] {
                *mix += (wet * gain).clamp((-1.0 - *mix).min(0.0), (1.0 - *mix).max(0.0));
            }
        }
    }
    Ok(protected)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_pause_keeps_the_instrumental_samples_and_the_source_length() {
        let rate = 1000;
        let mut vocal = vec![0.0; 1000];
        vocal[200..400].fill(0.2);
        vocal[700..900].fill(0.2);
        let vocal = audio_post::Stereo::new(vocal.clone(), vocal, rate);
        let converted = audio_post::Stereo::new(vec![0.4; 990], vec![0.4; 990], rate);
        let mut backing = audio_post::Stereo::new(vec![0.25; 1000], vec![-0.2; 1000], rate);
        assert!(mix_protecting_pauses(&mut backing, &vocal, &converted).unwrap() > 200);
        assert_eq!(backing.frames(), 1000);
        assert_eq!(&backing.left[500..600], &[0.25; 100]);
        assert_eq!(&backing.right[500..600], &[-0.2; 100]);
        assert!(backing.left[300] > 0.5);
    }
}
