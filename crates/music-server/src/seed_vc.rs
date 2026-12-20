//! Convert an isolated vocal using a short target-voice sample.
use super::*;
use axum::extract::rejection::JsonRejection;
use serde_json::json;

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

#[derive(Default)]
struct InstallState {
    converter: Option<Converter>,
    cancel: Option<tokio::sync::watch::Sender<bool>>,
    code: Option<&'static str>,
}

impl InstallState {
    fn progress(
        &self,
        progress: Option<downloads::DownloadProgress>,
        total_bytes: u64,
    ) -> Value {
        let mut progress = json!(progress);
        if self.cancel.is_some() {
            if progress.is_null() {
                progress = json!({
                    "asset_id": "set", "scope": SCOPE, "downloaded_bytes": 0, "total_bytes": total_bytes,
                });
            }
            progress["done"] = json!(false);
            progress["error"] = Value::Null;
        }
        if let Some(code) = self.code {
            progress["code"] = json!(code);
        }
        progress
    }
}

static INSTALL: std::sync::LazyLock<tokio::sync::Mutex<InstallState>> =
    std::sync::LazyLock::new(|| tokio::sync::Mutex::new(InstallState::default()));

async fn build(state: &AppState) -> Result<acpp_server::asset::Build, rvc_quick::Failure> {
    tool_build(state, "voice").await.map_err(|error| {
        coded_error(StatusCode::CONFLICT, "fallback_unavailable", format!("{error:#}"))
    })
}

pub(super) async fn status(State(state): State<AppState>) -> Json<Value> {
    let model = model(&state);
    let seed_ready = Converter::SeedVc.model_ready(&state.acpp);
    let soulx_ready = Converter::SoulX.model_ready(&state.acpp);
    let soxr_ready = state.acpp.soxr_ready();
    let build = build(&state).await;
    let runtime_ready = build.as_ref().is_ok_and(|build| state.acpp.installed(*build));
    let runtime_bytes = build.as_ref().ok().filter(|_| !runtime_ready)
        .map_or(0, |build| acpp_missing_bytes(&state, *build));
    let soxr_bytes = build.as_ref().ok().filter(|build| {
        let included_in_runtime = !runtime_ready
            && state.acpp.missing(**build).iter().any(|asset| asset.url == acpp::SOXR_URL);
        !soxr_ready && !included_in_runtime
    }).and_then(|build| soxr_asset(*build)).map_or(0, |asset| asset.bytes);
    let seed_bytes = runtime_bytes + if seed_ready { 0 } else { BYTES };
    let soulx_weight_bytes = Converter::SoulX.asset().bytes;
    let soulx_bytes = runtime_bytes + soxr_bytes + if soulx_ready { 0 } else { soulx_weight_bytes };
    let installer = INSTALL.lock().await;
    let installing = installer.cancel.is_some();
    let download = if installing {
        acpp_download(&state, SCOPE).await
    } else {
        state.acpp.downloader().active_for(SCOPE).await
    };
    let soulx_install = installer.converter == Some(Converter::SoulX);
    let download = installer.progress(download, if soulx_install { soulx_bytes } else { seed_bytes });
    let download_model = installer.converter.map(Converter::id);
    let build_error = build.err().map(|(_, Json(error))| error);
    Json(json!({
        "id": SET,
        "ready": seed_ready && runtime_ready,
        "runtime_ready": runtime_ready,
        "model_ready": seed_ready,
        "model_path": plain_path(&model),
        "model_source_url": "https://huggingface.co/Plachta/Seed-VC",
        "bytes": BYTES,
        "missing_bytes": seed_bytes,
        "installable": build_error.is_none(),
        "installing": installing,
        "install_path": "/v1/seed-vc/install",
        "download_model": download_model,
        "download": download,
        "code": build_error.as_ref().map(|error| &error["code"]),
        "reason": build_error.as_ref().map(|error| &error["error"]),
        "soulx": {
            "id": audio_cpp_soulx::CONVERSION,
            "ready": soulx_ready && runtime_ready && soxr_ready,
            "runtime_ready": runtime_ready,
            "model_ready": soulx_ready,
            "soxr_ready": soxr_ready,
            "bytes": soulx_weight_bytes,
            "missing_bytes": soulx_bytes,
            "installable": build_error.is_none() && (soxr_ready || cfg!(windows)),
            "installing": installing && soulx_install,
            "install_path": "/v1/seed-vc/install",
            "download": if soulx_install { download } else { Value::Null },
        },
    }))
}

#[derive(Deserialize)]
pub(super) struct Install {
    model: Option<String>,
}

pub(super) async fn install(
    State(state): State<AppState>,
    input: Result<Option<Json<Install>>, JsonRejection>,
) -> Result<Json<Value>, rvc_quick::Failure> {
    let model = input.map_err(|error| rvc_quick::invalid(error.body_text()))?
        .and_then(|Json(input)| input.model);
    let converter = Converter::parse(model.as_deref())
        .ok_or_else(|| rvc_quick::invalid("Choose Seed-VC or SoulX-Singer."))?;
    let build = build(&state).await?;
    if converter == Converter::SoulX && !state.acpp.soxr_ready() && soxr_asset(build).is_none() {
        return Err(coded_error(StatusCode::CONFLICT, "sample_component_missing",
            "libsoxr must be provided by the system."));
    }
    let mut installer = INSTALL.lock().await;
    if installer.cancel.is_some() {
        return Ok(Json(json!({"started": false, "installing": true})));
    }
    state.acpp.downloader().clear_finished(SCOPE).await;
    state.engine_runtime.downloader().clear_finished(SCOPE).await;
    let request_id = state.acpp.downloader().reserve_attempt();
    let (cancel, mut cancelled) = tokio::sync::watch::channel(false);
    *installer = InstallState { converter: Some(converter), cancel: Some(cancel), code: None };
    tokio::spawn(async move {
        let downloader = state.acpp.downloader();
        let stop = cancelled.clone();
        let stopping = || *stop.borrow();
        let work = async {
            anyhow::ensure!(!stopping(), "cancelled");
            if !state.acpp.installed(build) {
                install_acpp_for_attempt(&state, build, SCOPE, request_id)
                    .await.context("Installing audio.cpp runtime")?;
            }
            anyhow::ensure!(!stopping(), "cancelled");
            let mut assets = vec![converter.asset()];
            if converter == Converter::SoulX && !state.acpp.soxr_ready() {
                assets.push(soxr_asset(build).context("libsoxr is unavailable")?);
            }
            downloader.install_all_for_attempt(SCOPE, request_id, &assets, Some(&stopping)).await?;
            anyhow::ensure!(converter.model_ready(&state.acpp), "{} weights are unavailable", converter.name());
            anyhow::ensure!(state.acpp.installed(build), "The voice tool runtime is unavailable");
            anyhow::ensure!(converter != Converter::SoulX || state.acpp.soxr_ready(), "libsoxr is unavailable");
            Ok(())
        };
        tokio::pin!(work);
        let result = tokio::select! {
            biased;
            result = &mut work => result,
            _ = async {
                cancelled.wait_for(|cancelled| *cancelled).await
                    .expect("installation keeps its cancellation sender");
            } => {
                cancel_acpp_download(&state, SCOPE).await;
                work.await
            }
        };
        let mut installer = INSTALL.lock().await;
        if let Some((code, detail)) = download_failure(stopping(), result) {
            downloader.fail_attempt(SCOPE, request_id, detail);
            installer.code = Some(code);
        }
        installer.cancel = None;
        crate::mcp::announce("seed_vc");
    });
    Ok(Json(json!({"started": true, "installing": true})))
}

pub(super) async fn cancel_install() -> Json<Value> {
    let installer = INSTALL.lock().await;
    let newly_cancelled = installer.cancel.as_ref().is_some_and(|cancel| !cancel.send_replace(true));
    Json(json!({"cancelled": installer.cancel.is_some(), "newly_cancelled": newly_cancelled}))
}

#[cfg(test)]
pub(super) static MOCK_INSTALL_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[cfg(test)]
pub(super) async fn set_mock_install(attempt: Option<(Converter, tokio::sync::watch::Sender<bool>)>) {
    *INSTALL.lock().await = match attempt {
        Some((converter, cancel)) => InstallState { converter: Some(converter), cancel: Some(cancel), code: None },
        None => InstallState::default(),
    };
}

fn download_failure(cancelled: bool, result: anyhow::Result<()>) -> Option<(&'static str, String)> {
    if cancelled {
        return Some(("download_cancelled", "Скачивание отменено.".into()));
    }
    let error = result.err()?;
    let offline = error.chain().any(|cause| cause.downcast_ref::<reqwest::Error>()
        .is_some_and(reqwest::Error::is_connect));
    Some((if offline { "offline" } else { "download_failed" }, format!("{error:#}")))
}

fn soxr_asset(build: acpp_server::asset::Build) -> Option<&'static downloads::Asset> {
    acpp::assets(build).into_iter().find(|asset| asset.url == acpp::SOXR_URL)
}

#[derive(Deserialize)]
pub(super) struct Apply {
    song_id: String,
    upload_id: String,
    /// `seed_vc`, or `soulx_singer_svc` for SoulX-Singer's singing conversion; Seed-VC when absent.
    #[serde(default)]
    model: Option<String>,
}

impl Apply {
    pub(super) fn new(song_id: String, upload_id: String, model: &str) -> Self {
        Self { song_id, upload_id, model: Some(model.to_owned()) }
    }
}

/// A conversion run by the queue: the job that owns the cancel/commit boundary and the take's name and sample key.
pub(super) struct Queued {
    pub(super) run: Arc<rvc_quick::Run>,
    pub(super) label: String,
    pub(super) reference: Value,
}

/// A converter of a vocal to the voice of a sample: the model the studio runs and how it is asked.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Converter {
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

    fn asset(self) -> &'static downloads::Asset {
        match self {
            Self::SeedVc => weights().0,
            Self::SoulX => audio_cpp_soulx::Variant::Conversion.asset().0,
        }
    }

    fn model_ready(self, acpp: &acpp::Acpp) -> bool {
        let path = acpp.downloader().path_of(self.asset());
        match self {
            Self::SeedVc => audio_cpp_music::matches_gguf_package(&path, BYTES, 6025, 16),
            Self::SoulX => audio_cpp_soulx::Variant::Conversion
                .missing(path.parent().expect("the SoulX model has a directory"))
                .is_empty(),
        }
    }
}

#[derive(Debug, Deserialize)]
pub(super) struct ConversionError {
    pub(super) error: String,
    pub(super) code: String,
}

pub(super) async fn apply(
    State(state): State<AppState>,
    input: Result<Json<Apply>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), rvc_quick::Failure> {
    let Json(input) = input.map_err(|error| rvc_quick::invalid(error.body_text()))?;
    convert_inner(state, input, None).await
}

pub(super) async fn convert(
    state: AppState,
    input: Apply,
    queued: Option<Queued>,
) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<ConversionError>)> {
    convert_inner(state, input, queued).await.map_err(|(status, Json(error))| {
        (status, Json(serde_json::from_value(error).expect("coded voice conversion error")))
    })
}

async fn conversion_stems(
    library: &library::Library,
    song_id: &str,
) -> Result<(tempfile::TempDir, Vec<&'static str>), rvc_quick::Failure> {
    let publication = STEM_PUBLICATION.read().await;
    let names = separation::active::names(library.media_dir(), song_id);
    let Some(backing) = rvc_quick::active_backing(&names, true) else {
        return Err(coded_error(
            StatusCode::CONFLICT,
            "separation_failed",
            "Separate the song into vocals and accompaniment first.",
        ));
    };
    let snapshot = capture_stems(library, song_id, &names, publication).await.map_err(rvc_quick::internal)?;
    Ok((snapshot, backing))
}

async fn convert_inner(
    state: AppState,
    input: Apply,
    queued: Option<Queued>,
) -> Result<(StatusCode, Json<Value>), rvc_quick::Failure> {
    let run = queued.as_ref().map(|queued| queued.run.clone());
    let original = rvc_quick::source_song(&state, &input.song_id)?;
    let source = rvc_quick::source_audio(&state, &original)?;
    let (snapshot, stems) = conversion_stems(&state.library, &original.id).await?;
    let reference = input
        .upload_id
        .starts_with("reference-")
        .then(|| processing::workspace_file(state.library.media_dir(), &input.upload_id))
        .flatten()
        .ok_or_else(|| coded_error(StatusCode::BAD_REQUEST, "sample_missing", "Образец пропал."))?;
    let converter = Converter::parse(input.model.as_deref())
        .ok_or_else(|| rvc_quick::invalid("Choose Seed-VC or SoulX-Singer."))?;
    let lease = if let Some(run) = &run {
        rvc_quick::wait_for_engine(&state, run).await?
    } else {
        let lease = state.engine_use.clone().try_write_owned().map_err(|_| {
            coded_error(StatusCode::CONFLICT, "conversion_failed", "The local music engine is busy.")
        })?;
        no_song_rendering(&state).await.map_err(|error| {
            coded_error(StatusCode::CONFLICT, "conversion_failed", error)
        })?;
        lease
    };
    let build = build(&state).await?;
    if !converter.model_ready(&state.acpp) || !state.acpp.installed(build)
        || (converter == Converter::SoulX && !state.acpp.soxr_ready())
    {
        let code = match converter {
            Converter::SeedVc => "engine_missing",
            Converter::SoulX => "sample_component_missing",
        };
        return Err(coded_error(
            StatusCode::CONFLICT,
            code,
            format!("Install the {} model and its runtime components first.", converter.name()),
        ));
    }
    let queue_take = queued;
    let queue_run = run.clone();
    let result = tokio::task::spawn_blocking(move || {
        let _lease = lease;
        let stopped = || queue_run.as_ref().is_some_and(|run| run.cancelled());
        anyhow::ensure!(!stopped(), "cancelled");
        let vocal = snapshot.path().join("vocals.wav");
        let input_audio = audio_pcm::decode_stereo(&vocal)?;
        let source_audio = audio_pcm::decode_stereo(&source)?;
        let (frames, rate) = (source_audio.frames(), source_audio.rate);
        drop(source_audio);
        let reference_audio = loudest_window(audio_pcm::decode_stereo(&reference)?, LONGEST_SAMPLE);
        let seconds = reference_audio.frames() as f64 / f64::from(reference_audio.rate);
        if seconds < 1.0 {
            return Ok(Err(coded_error(
                StatusCode::BAD_REQUEST, "sample_too_short", "Образец короче секунды.",
            )));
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
                    path: model(&state),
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
                let path = state.acpp.downloader().path_of(converter.asset());
                let dir = path.parent().context("The SoulX model has no directory.")?.to_path_buf();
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
        let reply = acpp::run(&state.acpp, build, entry, request, &stopped)?;
        anyhow::ensure!(!stopped(), "cancelled");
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
            let path = snapshot.path().join(format!("{stem}.wav"));
            rvc_apply::add_aligned(
                &mut backing,
                &audio_pcm::decode_stereo(&path)?.resampled(rate)?,
            )?;
        }
        let (protected, levels) = mix_protecting_pauses(&mut backing, &vocals, &converted)?;
        studio_log!("[{}] vocal mix: reference={seconds:.2}s, sample_rate={rate}, original_stem_rate={}, original_reference_rate={}, returned_rate={}, protected={protected}/{frames}, {}",
            converter.name(), input_audio.rate, reference_audio.rate, artifact.sample_rate, levels.summary());
        let audio = audio_pcm::wav_f32_bytes(&backing)?;
        let (song, commit) = save_take(
            &state.library, &original, converter, queue_take.as_ref(),
            audio, frames as f64 / f64::from(rate), seconds, protected,
        )?;
        if let Err(error) = cover_like(&state, &original, &song.id) {
            studio_log!("[{}] Could not copy the cover: {error:#}", converter.name());
        }
        let mut take = json!({
            "song_id": song.id, "audio_url": format!("/v1/library/media/{}", song.id),
        });
        if let Some(commit) = commit {
            take["requested_backend"] = Value::Null;
            take["effective_backend"] = json!(rvc_apply::Backend::AudioCpp);
            take["fallback_reason"] = Value::Null;
            commit.complete(take.clone())?;
        }
        Ok::<_, anyhow::Error>(Ok((StatusCode::CREATED, Json(take))))
    })
    .await
    .map_err(rvc_quick::internal)?;
    result.map_err(|error| {
        if run.as_ref().is_some_and(|run| run.cancelled()) {
            coded_error(StatusCode::CONFLICT, "cancelled", "Отменено. Оригинал не тронут.")
        } else {
            coded_error(StatusCode::BAD_GATEWAY, "conversion_failed", format!("{error:#}"))
        }
    })?
}

/// Writes the converted song into the library. A queued conversion passes the queue's commit boundary first and
/// returns it still held, so the caller completes the job only after the take is fully written.
pub(super) fn save_take<'a>(
    library: &library::Library,
    original: &library::Song,
    converter: Converter,
    queued: Option<&'a Queued>,
    audio: Vec<u8>,
    duration_seconds: f64,
    reference_seconds: f64,
    protected_frames: usize,
) -> anyhow::Result<(library::Song, Option<rvc_quick::Commit<'a>>)> {
    let mut options = json!({
        "model": converter.name(), "reference_seconds": reference_seconds, "protected_frames": protected_frames,
    });
    let label = if let Some(queued) = queued {
        options["quick"] = json!(true);
        options["reference"] = queued.reference.clone();
        options["effective_backend"] = json!(rvc_apply::Backend::AudioCpp);
        queued.label.as_str()
    } else {
        converter.name()
    };
    let commit = queued.map(|queued| queued.run.commit()).transpose()?;
    let song = library.import_audio_song(library::AudioImportInput {
        title: format!("{} · {}", original.title, label),
        caption: original.caption.clone(),
        lyrics: original.lyrics.clone(),
        metadata: json!({
            "derived": derivation(original, converter.id(), options),
            "duration_seconds": duration_seconds
        }),
        generation_settings: Value::Null,
        engine_id: converter.id().into(),
        profile_id: Some(match converter { Converter::SeedVc => PROFILE, Converter::SoulX => audio_cpp_soulx::PROFILE }.into()),
        source: converter.id().into(),
        audio_extension: "wav".into(),
        audio,
    })?.song;
    Ok((song, commit))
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
    while at + length < energy.len() {
        let step = rate.min(energy.len() - at - length);
        sum += energy[at + length..at + length + step].iter().sum::<f64>() - energy[at..at + step].iter().sum::<f64>();
        at += step;
        if sum > best {
            (best, best_at) = (sum, at);
        }
    }
    best_at
}

/// Compare identical active windows, excluding the backing from the output
/// measurement. A quiet converter and a loud backing clipping the wet signal
/// are different problems. Never compensate gain based on these diagnostics.
#[derive(Default)]
struct VocalLevels {
    samples: usize,
    source: f64,
    converted: f64,
    added: f64,
}

impl VocalLevels {
    fn summary(&self) -> String {
        if self.samples == 0 {
            return "no overlapping active vocal frames".to_owned();
        }
        let db = |energy: f64| {
            if energy == 0.0 {
                "silent".to_owned()
            } else {
                format!("{:.1}", 10.0 * (energy / self.samples as f64).log10())
            }
        };
        format!("active RMS dBFS: source={}, converted={}, added={}",
            db(self.source), db(self.converted), db(self.added))
    }
}

/// Use the original vocal's activity on its original timeline. Keep note tails
/// and fade into long pauses while preserving the backing at its existing gain.
fn mix_protecting_pauses(
    backing: &mut audio_post::Stereo,
    vocal: &audio_post::Stereo,
    converted: &audio_post::Stereo,
) -> anyhow::Result<(usize, VocalLevels)> {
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
    for (audio, role) in [(&*backing, "backing"), (vocal, "source vocal"), (converted, "converted vocal")] {
        anyhow::ensure!(
            audio.left.len() == audio.right.len()
                && audio.left.iter().chain(&audio.right).all(|sample| sample.is_finite()),
            "Voice conversion cannot mix invalid {role} samples."
        );
    }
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
        .iter().copied()
        .enumerate()
        .filter(|(_, has_voice)| *has_voice)
    {
        for offset in index.saturating_sub(7)..(index + 8).min(gains.len()) {
            let gain = (8 - index.abs_diff(offset)).min(3) as f32 / 3.0;
            gains[offset] = gains[offset].max(gain);
        }
    }
    let mut protected = 0;
    let mut levels = VocalLevels::default();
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
            for (mix, wet, original) in [
                (&mut backing.left[index], left, vocal.left.get(index)),
                (&mut backing.right[index], right, vocal.right.get(index)),
            ] {
                let before = *mix;
                *mix += (wet * gain).clamp((-1.0 - *mix).min(0.0), (1.0 - *mix).max(0.0));
                if let Some(&source) = original && active.get(block) == Some(&true) {
                    levels.samples += 1;
                    levels.source += f64::from(source).powi(2);
                    levels.converted += f64::from(wet).powi(2);
                    levels.added += f64::from(*mix - before).powi(2);
                }
            }
        }
    }
    Ok((protected, levels))
}

#[cfg(test)]
pub(super) struct StemFixture {
    pub(super) library: library::Library,
    revisions: StemRevisions,
    pub(super) root: tempfile::TempDir,
}

#[cfg(test)]
impl StemFixture {
    pub(super) fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let media = root.path().join("media");
        std::fs::create_dir(&media).unwrap();
        let library = library::Library::open_at(root.path().join("library.sqlite"), media.clone()).unwrap();
        let mix = audio_post::Stereo::new(vec![0.9; 480], vec![-0.9; 480], 48_000);
        audio_pcm::write_wav_f32(&media.join("mix.wav"), &mix).unwrap();
        Self { library, revisions: StemRevisions::default(), root }
    }

    pub(super) async fn publish(&self, family: &'static [&'static str], level: f32) {
        let library = self.library.clone();
        let revisions = self.revisions.clone();
        tokio::task::spawn_blocking(move || {
            let wanted: Vec<_> = family.iter().map(|&name| name.to_owned()).collect();
            let stems = family.iter().enumerate().map(|(index, &name)| {
                let sample = level + index as f32 / 128.0;
                separation::Stem { name, samples: [sample, -sample].repeat(480) }
            }).collect();
            publish_song_stems(&library, &revisions, "song", &library.media_dir().join("mix.wav"),
                &wanted, stems, &|| false).unwrap();
        }).await.unwrap();
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn fractional_tail_can_have_the_loudest_voice_window() {
        let audio = audio_post::Stereo::new(vec![0.,0.,0.,0.,0.,0.,1.], vec![0.;7], 4);
        assert_eq!(super::loudest_start(&audio, 1.), 3);
        let silence = audio_post::Stereo::new(vec![0.;11],vec![0.;11],4);
        assert_eq!(super::loudest_start(&silence, 1.), 0);
    }
    use super::*;

    #[tokio::test]
    async fn conversion_keeps_the_active_vocal_and_complete_backing_together() {
        let fixture = StemFixture::new();
        let media = fixture.library.media_dir();
        let published = |name: &str| std::fs::read(media.join(format!("song-{name}.wav"))).unwrap();
        fixture.publish(&separation::ROFORMER_STEMS, 0.125).await;
        let instrumental = published("instrumental");
        let families: [&'static [&'static str]; 4] = [
            &separation::ROFORMER_STEMS, &separation::STEMS, &separation::DEFORMER_STEMS, &["vocals"],
        ];
        for (index, pair) in families.windows(2).enumerate() {
            let (snapshot, backing) = conversion_stems(&fixture.library, "song").await.unwrap();
            let expected: Vec<_> = pair[0].iter().copied().filter(|&name| name != "vocals").collect();
            assert_eq!(backing, expected);
            let before: Vec<_> = pair[0].iter().map(|&name| (name, published(name))).collect();
            let folder = snapshot.path().to_owned();
            fixture.publish(pair[1], (index + 1) as f32 / 4.0).await;
            assert_eq!(published("instrumental"), instrumental);
            tokio::task::spawn_blocking(move || {
                for (name, bytes) in before {
                    assert_eq!(std::fs::read(snapshot.path().join(format!("{name}.wav"))).unwrap(), bytes);
                }
            }).await.unwrap();
            assert!(!folder.exists());
        }
        let (status, Json(error)) = conversion_stems(&fixture.library, "song").await.unwrap_err();
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(error["code"], "separation_failed");
    }

    #[tokio::test]
    async fn install_cancel_stops_the_job_even_before_the_first_transfer() {
        let _fixture = MOCK_INSTALL_LOCK.lock().await;
        let (cancel, receiver) = tokio::sync::watch::channel(false);
        set_mock_install(Some((Converter::SoulX, cancel))).await;
        let progress = INSTALL.lock().await.progress(None, Converter::SoulX.asset().bytes);
        assert_eq!(progress["done"], false);
        assert_eq!(progress["scope"], SCOPE);
        assert_eq!(progress["total_bytes"], Converter::SoulX.asset().bytes);

        assert_eq!(cancel_install().await.0, json!({"cancelled": true, "newly_cancelled": true}));
        assert!(*receiver.borrow());
        assert_eq!(download_failure(true, Ok(())).unwrap().0, "download_cancelled");
        set_mock_install(None).await;
        assert_eq!(cancel_install().await.0["cancelled"], false);
    }

    #[test]
    fn completed_runtime_transfer_does_not_mark_a_soulx_job_done() {
        let (cancel, _) = tokio::sync::watch::channel(false);
        let mut installer = InstallState {
            converter: Some(Converter::SoulX),
            cancel: Some(cancel),
            code: None,
        };
        let mut runtime = downloads::DownloadProgress {
            scope: Some(SCOPE.into()),
            asset_id: "audiocpp".into(),
            downloaded_bytes: 10,
            total_bytes: 10,
            done: true,
            error: None,
            manual_archive: None,
        };
        assert_eq!(installer.progress(Some(runtime.clone()), 20)["done"], false);
        installer.cancel = None;
        installer.code = Some("download_cancelled");
        runtime.error = Some("Скачивание отменено.".into());
        let progress = installer.progress(Some(runtime), 20);
        assert_eq!(progress["done"], true);
        assert_eq!(progress["code"], "download_cancelled");
    }

    #[cfg(windows)]
    #[test]
    fn soulx_has_the_model_and_a_resampler_for_the_voice_build() {
        let build = tool_device::build("voice", tool_device::Device::Cpu).unwrap();
        assert!(acpp::assets(build).iter().any(|asset| {
            asset.marker == "audiocpp_server.exe" && asset.unzip_into == Some(build.folder())
        }));
        assert_eq!(soxr_asset(build).unwrap().marker, "soxr.dll");
        assert!(Converter::SoulX.asset().relative_path.ends_with("soulx-singer-svc-q8_0.gguf"));
    }

    #[test]
    fn a_long_pause_keeps_the_instrumental_samples_and_the_source_length() {
        let rate = 1000;
        let mut vocal = vec![0.0; 1000];
        vocal[200..400].fill(0.2);
        vocal[700..900].fill(0.2);
        let vocal = audio_post::Stereo::new(vocal.clone(), vocal, rate);
        let converted = audio_post::Stereo::new(vec![0.4; 990], vec![0.4; 990], rate);
        let mut backing = audio_post::Stereo::new(vec![0.25; 1000], vec![-0.2; 1000], rate);
        assert!(mix_protecting_pauses(&mut backing, &vocal, &converted).unwrap().0 > 200);
        assert_eq!(backing.frames(), 1000);
        assert_eq!(&backing.left[500..600], &[0.25; 100]);
        assert_eq!(&backing.right[500..600], &[-0.2; 100]);
        assert!(backing.left[300] > 0.5);
    }

    #[test]
    fn vocal_diagnostics_distinguish_quiet_conversion_from_no_headroom() {
        let stereo = |value| audio_post::Stereo::new(vec![value; 1000], vec![value; 1000], 1000);
        let mut backing = stereo(0.25);
        let (_, levels) = mix_protecting_pauses(&mut backing, &stereo(0.5), &stereo(0.001)).unwrap();
        assert_eq!(levels.summary(), "active RMS dBFS: source=-6.0, converted=-60.0, added=-60.0");
        assert_eq!(backing.left[100], 0.25f32 + 0.001);
        let mut full = stereo(1.0);
        let (_, levels) = mix_protecting_pauses(&mut full, &stereo(0.5), &stereo(0.5)).unwrap();
        assert_eq!(levels.summary(), "active RMS dBFS: source=-6.0, converted=-6.0, added=silent");
        let mut quiet = stereo(0.25);
        let (_, levels) = mix_protecting_pauses(&mut quiet, &stereo(0.003), &stereo(0.003)).unwrap();
        assert_eq!(levels.summary(), "active RMS dBFS: source=-50.5, converted=-50.5, added=-50.5");
        assert_eq!(quiet.left[100], 0.25f32 + 0.003, "do not amplify quiet input");
        let (_, levels) = mix_protecting_pauses(&mut full, &stereo(0.0), &stereo(0.5)).unwrap();
        assert_eq!(levels.samples, 0);
    }

    #[test]
    fn vocal_levels_compare_resampled_signals_without_changing_mix_length() {
        let stereo = |sample, rate| {
            audio_post::Stereo::new(vec![sample; rate as usize], vec![sample; rate as usize], rate)
        };
        let rate = 44_100;
        let mut backing = stereo(0.2, rate);
        let vocal = stereo(0.1, 24_000).resampled(rate).unwrap();
        let mut converted = stereo(0.01, 48_000).resampled(rate).unwrap();
        let (_, levels) = mix_protecting_pauses(&mut backing, &vocal, &converted).unwrap();
        assert_eq!(backing.frames(), rate as usize);
        assert!(levels.samples > 0);
        assert!([levels.source, levels.converted, levels.added].into_iter().all(f64::is_finite));
        assert!(levels.source > 50.0 * levels.converted);
        assert!((backing.left[22_050] - (0.2 + converted.left[22_050])).abs() < 1e-6);

        // Check a late invalid sample is rejected before any mixing occurs.
        let mut untouched = stereo(0.2, rate);
        converted.right[44_000] = f32::NAN;
        let err = mix_protecting_pauses(&mut untouched, &vocal, &converted).err().unwrap();
        assert!(err.to_string().contains("invalid converted vocal samples"));
        assert!(untouched.left.iter().chain(&untouched.right).all(|sample| *sample == 0.2));
    }
}
