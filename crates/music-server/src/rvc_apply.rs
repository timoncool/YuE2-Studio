use super::*;
use crate::rvc_quick::{Failure, internal, invalid};
use axum::extract::rejection::JsonRejection;
use serde_json::json;
use std::path::Path as FsPath;
use std::sync::atomic::{AtomicBool, Ordering};

const INSTALL_SCOPE: &str = "rvc-apply";

fn model() -> &'static downloads::Asset {
    crate::components::required("rvc-f16")
}


#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Backend {
    #[default]
    Auto,
    VocalFastRs,
    VocalFastMetal,
    BurnCuda,
    #[serde(rename = "audio.cpp")]
    AudioCpp,
}

#[derive(Default)]
pub(super) struct Installer {
    state: tokio::sync::Mutex<InstallState>,
}

#[derive(Default)]
struct InstallState {
    attempt: Option<Arc<InstallAttempt>>,
    error_code: Option<&'static str>,
}

#[derive(Default)]
struct InstallAttempt {
    cancelled: AtomicBool,
    wake: tokio::sync::Notify,
}

impl InstallAttempt {
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
        self.wake.notify_one();
    }

    fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed)
    }
}

pub(super) async fn setup(State(state): State<AppState>) -> Result<Json<Value>, Failure> {
    Ok(Json(setup_status(&state).await))
}

pub(super) async fn install(State(state): State<AppState>) -> Result<Json<Value>, Failure> {
    let build = selected_build(&state).await?;
    let mut installer = state.rvc_quick.installer.state.lock().await;
    if installer.attempt.is_some() {
        return Ok(Json(json!({"started": false, "installing": true})));
    }
    let downloader = state.separator.downloader();
    downloader.clear_finished(INSTALL_SCOPE).await;
    let request_id = downloader.reserve_attempt();
    let attempt = Arc::new(InstallAttempt::default());
    installer.attempt = Some(attempt.clone());
    installer.error_code = None;
    drop(installer);
    tokio::spawn(async move {
        let outcome = install_components(&state, build, &attempt, request_id).await;
        let mut installer = state.rvc_quick.installer.state.lock().await;
        if let Some((code, detail)) = download_failure(attempt.cancelled(), outcome) {
            state.separator.downloader().fail_attempt(INSTALL_SCOPE, request_id, detail);
            installer.error_code = Some(code);
        }
        installer.attempt = None;
    });
    Ok(Json(json!({"started": true, "installing": true})))
}

async fn install_components(
    state: &AppState, build: acpp_server::asset::Build, attempt: &InstallAttempt,
    request_id: downloads::RequestId,
) -> anyhow::Result<()> {
    anyhow::ensure!(!attempt.cancelled(), "cancelled");
    if !state.acpp.installed(build) {
        let runtime = install_acpp_for_attempt(
            state, build, INSTALL_SCOPE, state.acpp.downloader().reserve_attempt(),
        );
        tokio::pin!(runtime);
        tokio::select! {
            biased;
            result = &mut runtime => result?,
            _ = attempt.wake.notified() => {
                cancel_acpp_download(state, INSTALL_SCOPE).await;
                runtime.await?;
            }
        }
    }
    anyhow::ensure!(!attempt.cancelled(), "cancelled");
    state.separator.downloader().install_all_for_attempt(
        INSTALL_SCOPE, request_id, &[model()], Some(&|| attempt.cancelled()),
    ).await
}

fn download_failure(cancelled: bool, outcome: anyhow::Result<()>) -> Option<(&'static str, String)> {
    if cancelled {
        return Some(("download_cancelled", "Скачивание отменено.".into()));
    }
    let error = outcome.err()?;
    let offline = error.chain().any(|cause| cause.downcast_ref::<reqwest::Error>()
        .is_some_and(reqwest::Error::is_connect));
    Some((if offline { "offline" } else { "download_failed" }, format!("{error:#}")))
}

pub(super) async fn cancel_install(State(state): State<AppState>) -> Json<Value> {
    let installer = state.rvc_quick.installer.state.lock().await;
    if let Some(attempt) = &installer.attempt {
        attempt.cancel();
        state.separator.downloader().cancel_for(INSTALL_SCOPE).await;
        Json(json!({"cancelled": true}))
    } else {
        Json(json!({"cancelled": false}))
    }
}

async fn setup_status(state: &AppState) -> Value {
    let native = fast_status(update_data_root(state), false).await;
    let metal = fast_status(update_data_root(state), true).await;
    let native_ready = native.as_ref().is_ok_and(|ready| *ready);
    let build = selected_build(state).await;
    let model_installed = model_ready(state);
    let audio_ready = build.as_ref().is_ok_and(|build| model_installed && state.acpp.installed(*build));
    let missing_bytes = build.as_ref().ok().map(|build| {
        acpp_missing_bytes(state, *build) + if model_installed { 0 } else { model().bytes }
    });
    let installer = state.rvc_quick.installer.state.lock().await;
    let installing = installer.attempt.is_some();
    let model_progress = state.separator.downloader().active_for(INSTALL_SCOPE).await;
    let runtime_progress = if installing && !build.as_ref().is_ok_and(|build| state.acpp.installed(*build)) {
        acpp_download(state, INSTALL_SCOPE).await
    } else {
        None
    };
    let download = install_progress(installing, installer.error_code, missing_bytes, model_progress, runtime_progress);
    let fallback_error = build.err().map(|(_, Json(error))| error);
    let effective = effective_backend(Backend::Auto, native_ready, audio_ready);
    let burn = crate::rvc_burn::Runtime::discover(state).ready(false);
    json!({
        "effective_backend": effective,
        "installing": installing,
        "download": download,
        "backends": {
            "vocal-fast-rs": { "ready": native_ready, "can_start": native.is_ok(), "reason": native.err(), "runtime": crate::rvc_fast_install::selected_backend(false) },
            "vocal-fast-metal": { "supported": crate::rvc_fast_install::selected_backend(true).is_some(), "ready": metal.as_ref().is_ok_and(|ready| *ready), "can_start": metal.is_ok(), "reason": metal.err() },
            "audio.cpp": {
                "ready": audio_ready, "missing_bytes": missing_bytes,
                "reason": fallback_error.as_ref().and_then(|error| error["error"].as_str()),
                "code": fallback_error.as_ref().and_then(|error| error["code"].as_str()),
            },
            "burn-cuda": { "ready": burn.is_ok(), "reason": burn.err().map(|error| error.to_string()) },
        },
    })
}

fn install_progress(
    installing: bool, code: Option<&str>, missing_bytes: Option<u64>,
    model: Option<downloads::DownloadProgress>, runtime: Option<downloads::DownloadProgress>,
) -> Value {
    let mut progress = json!(separation_download_progress(model, runtime));
    if installing {
        if progress.is_null() {
            progress = json!({
                "asset_id": "audio.cpp", "scope": INSTALL_SCOPE,
                "downloaded_bytes": 0, "total_bytes": missing_bytes, "error": null,
            });
        }
        progress["done"] = json!(false);
        progress["error"] = Value::Null;
    }
    if let Some(code) = code {
        progress["code"] = json!(code);
    }
    progress
}

fn effective_backend(requested: Backend, native_ready: bool, audio_ready: bool) -> Option<Backend> {
    match requested {
        Backend::Auto if native_ready => Some(Backend::VocalFastRs),
        Backend::Auto if audio_ready => Some(Backend::AudioCpp),
        Backend::VocalFastRs | Backend::VocalFastMetal if native_ready => Some(requested),
        Backend::AudioCpp if audio_ready => Some(Backend::AudioCpp),
        _ => None,
    }
}

async fn fast_status(data_root: &FsPath, metal: bool) -> Result<bool, String> {
    let data_root = data_root.to_path_buf();
    tokio::task::spawn_blocking(move || rvc_fast::status(&data_root, metal))
        .await
        .map_err(|error| format!("The vocal-fast-rs status check stopped: {error}"))?
}

async fn fast_availability(data_root: &FsPath, metal: bool) -> Result<(), String> {
    let data_root = data_root.to_path_buf();
    tokio::task::spawn_blocking(move || rvc_fast::availability(&data_root, metal))
        .await
        .map_err(|error| format!("The vocal-fast-rs readiness check stopped: {error}"))?
}

async fn selected_build(
    state: &AppState,
) -> Result<acpp_server::asset::Build, Failure> {
    tool_build(state, "voice")
        .await
        .map_err(|error| coded_error(StatusCode::CONFLICT, "fallback_unavailable", format!("{error:#}")))
}

fn model_ready(state: &AppState) -> bool {
    state.separator.downloader().is_installed(model())
}

fn bad_gateway(error: impl std::fmt::Display) -> Failure {
    coded_error(StatusCode::BAD_GATEWAY, "conversion_failed", error.to_string())
}

#[derive(Deserialize)]
pub(super) struct ApplyRequest {
    pub(super) song_id: String,
    pub(super) voice_id: String,
    #[serde(default)]
    pub(super) backend: Backend,
    #[serde(default)]
    pub(super) semitone_shift: i32,
    #[serde(default)]
    pub(super) retrieval_blend: f64,
}

pub(super) async fn apply(
    State(state): State<AppState>,
    request: Result<Json<ApplyRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), Failure> {
    let Json(request) = request.map_err(|error| invalid(error.body_text()))?;
    apply_with(state, request, None).await
}

pub(super) async fn apply_with(
    state: AppState,
    request: ApplyRequest,
    quick: Option<std::sync::Arc<crate::rvc_quick::Run>>,
) -> Result<(StatusCode, Json<Value>), Failure> {
    process_conversion(state, request, quick, None).await
}

pub(super) async fn process_request(
    state: AppState,
    request: ApplyRequest,
    quick: Option<std::sync::Arc<crate::rvc_quick::Run>>,
    preview: Option<crate::rvc_audition::Range>,
) -> Result<(StatusCode, Json<Value>), rvc_voices::ApiFailure> {
    process_conversion(state, request, quick, preview).await.map_err(|(status, Json(error))| {
        api_error(status, error["error"].as_str().expect("coded error has a message").to_owned())
    })
}

pub(super) fn check_options(shift: i32, blend: f64) -> Result<(), Failure> {
    if !(-24..=24).contains(&shift) || !(0.0..=1.0).contains(&blend) {
        return Err(invalid("Pitch must be within 24 semitones and closeness between 0 and 1."));
    }
    Ok(())
}

async fn process_conversion(
    state: AppState,
    request: ApplyRequest,
    quick: Option<Arc<rvc_quick::Run>>,
    preview: Option<rvc_audition::Range>,
) -> Result<(StatusCode, Json<Value>), Failure> {
    check_options(request.semitone_shift, request.retrieval_blend)?;
    let original = rvc_quick::source_song(&state, &request.song_id)?;
    let source = rvc_quick::source_audio(&state, &original)?;
    let vocal = stem_path(&state, &original.id, "vocals");
    let instrumental = stem_path(&state, &original.id, "instrumental");
    let accompaniment = if instrumental.is_file() {
        vec![instrumental]
    } else {
        separation::STEMS
            .iter()
            .filter(|stem| **stem != "vocals")
            .map(|stem| stem_path(&state, &original.id, stem))
            .collect()
    };
    if !vocal.is_file() || preview.is_none() && !accompaniment.iter().all(|stem| stem.is_file()) {
        return Err(coded_error(
            StatusCode::CONFLICT, "separation_failed",
            "Separate the song into vocals and accompaniment first.",
        ));
    }
    let voice_root = update_data_root(&state).join("rvc/voices");
    let voice = rvc_quick::installed_voice(&state, &request.voice_id)?;
    let burn = (voice.format == rvc_voices::VoiceFormat::BurnSafetensors)
        .then(|| crate::rvc_burn::Runtime::discover(&state));
    if burn.is_some() && !matches!(request.backend, Backend::Auto | Backend::BurnCuda) {
        return Err(invalid("A trained Safetensors voice needs the RVC Burn backend."));
    }
    if burn.is_none() && request.backend == Backend::BurnCuda {
        return Err(invalid("RVC Burn needs a trained Safetensors voice."));
    }
    let burn_lease = if let Some(runtime) = &burn {
        runtime.ready(false).map_err(|error| coded_error(
            StatusCode::CONFLICT,
            if hardware::hardware().card_cuda.is_some() { "burn_components_missing" } else { "voice_needs_nvidia" },
            error.to_string(),
        ))?;
        let lease = if let Some(run) = &quick {
            rvc_quick::wait_for_engine(&state, run).await?
        } else {
            let lease = state.engine_use.clone().try_write_owned().map_err(|_| {
                coded_error(StatusCode::CONFLICT, "conversion_failed", "The local music engine is busy.")
            })?;
            no_song_rendering(&state).await.map_err(|error| {
                coded_error(StatusCode::CONFLICT, "conversion_failed", error)
            })?;
            if state.training.active_run().await.is_some() {
                return Err(coded_error(StatusCode::CONFLICT, "conversion_failed", "Wait for active training."));
            }
            lease
        };
        state.ace_runtime.stop().await.map_err(bad_gateway)?;
        state.minimax.stop().await;
        evict_kept_models(&state, "before RVC Burn conversion").await;
        Some(lease)
    } else { None };
    if let Some(run) = &quick {
        run.converting()?;
    }
    let native = if burn.is_some() || request.backend == Backend::AudioCpp {
        Err("audio.cpp was explicitly requested.".into())
    } else {
        fast_availability(update_data_root(&state), request.backend == Backend::VocalFastMetal).await
    };
    let build = selected_build(&state).await;
    let audio_build = build.as_ref().ok().copied()
        .filter(|build| model_ready(&state) && state.acpp.installed(*build));
    let effective = if burn.is_some() {
        Backend::BurnCuda
    } else if let Some(effective) = effective_backend(request.backend, native.is_ok(), audio_build.is_some()) {
        effective
    } else if matches!(request.backend, Backend::VocalFastRs | Backend::VocalFastMetal) {
        let reason = native.expect_err("a ready explicit native backend would be effective");
        return Err(coded_error(StatusCode::CONFLICT, native_refusal_code(&reason), reason));
    } else {
        build?;
        return Err(coded_error(StatusCode::CONFLICT, "engine_missing", "Install the RVC conversion components first."));
    };
    let model = state.separator.downloader().path_of(model());
    let result = tokio::task::spawn_blocking(move || {
        let _burn_lease = burn_lease;
        let stage = tempfile::tempdir_in(&voice_root)?;
        let folder = voice_root.join(&voice.id);
        let copy = |file: &str| -> anyhow::Result<PathBuf> {
            let source = folder.join(file);
            let destination = stage.path().join(file);
            if fs::hard_link(&source, &destination).is_err() {
                fs::copy(source, &destination)?;
            }
            Ok(destination)
        };
        let weights = copy(voice.weights_file())?;
        let hash = install_record::sha256_of(&weights)?;
        let index = voice.has_index().then(|| copy("retrieval.index")).transpose()?;
        let blend = if index.is_some() { request.retrieval_blend } else { 0.0 };
        // Keep the preview and the take on their source timeline.
        let input = audio_pcm::decode_stereo(&vocal)?;
        anyhow::ensure!(input.left.iter().chain(&input.right).all(|sample| sample.is_finite()), "The source vocal contains invalid audio.");
        let clip = preview.map(|range| range.stage(&input, stage.path())).transpose()?;
        let backend_input = clip.as_ref().map_or(vocal.as_path(), |clip| clip.input.as_path());
        let backing = if clip.is_none() {
            let source_audio = audio_pcm::decode_stereo(&source)?;
            let (frames, rate) = (source_audio.frames(), source_audio.rate);
            let duration_delta = (frames as f64 / rate as f64 - input.frames() as f64 / input.rate as f64).abs();
            if duration_delta > 0.25 {
                return Err(anyhow::Error::new(StemMismatch));
            }
            drop(source_audio);
            let mut backing = audio_post::Stereo::new(vec![0.0; frames], vec![0.0; frames], rate);
            for path in accompaniment {
                let stem = audio_pcm::decode_stereo(&path)?.resampled(rate)?;
                add_aligned(&mut backing, &stem)?;
            }
            Some(backing)
        } else {
            None
        };
        drop(input);
        let cancelled = || quick.as_ref().is_some_and(|run| run.cancelled());
        let audio_cpp = || convert(&state.acpp, audio_build.context("audio.cpp runtime is unavailable")?,
            model, backend_input, &weights, index.as_deref(), request.semitone_shift, blend, &cancelled);
        anyhow::ensure!(!cancelled(), "RVC conversion cancelled.");
        let native_convert = || rvc_fast::convert(update_data_root(&state), effective == Backend::VocalFastMetal, &rvc_fast::Request {
            vocal: backend_input, voice: &weights, index: index.as_deref(),
            semitone_shift: request.semitone_shift, retrieval_blend: blend,
        }, &cancelled);
        let (conversion, effective, fallback_reason) = match effective {
            Backend::VocalFastRs | Backend::VocalFastMetal => match native_convert() {
                Ok(output) => (output, effective, None),
                Err(error) if !cancelled() && request.backend == Backend::Auto && audio_build.is_some()
                    && error.is::<rvc_fast::BackendFailure>() => {
                    (audio_cpp()?, Backend::AudioCpp, Some(format!("{error:#}")))
                }
                Err(error) => return Err(error),
            },
            Backend::BurnCuda => (burn.context("RVC Burn is unavailable")?
                .convert(backend_input, &weights, stage.path(), request.semitone_shift, &cancelled)?, Backend::BurnCuda, None),
            Backend::AudioCpp => (audio_cpp()?, Backend::AudioCpp,
                if request.backend == Backend::Auto { native.err() } else { None }),
            Backend::Auto => unreachable!("Auto resolves to a concrete RVC backend"),
        };
        if let Some(clip) = clip {
            return clip.publish(&state.rvc_auditions, conversion, request.backend, effective, fallback_reason);
        }
        let mut backing = backing.context("The source backing was not prepared.")?;
        let converted = conversion.resampled(backing.rate)?;
        add_aligned(&mut backing, &converted).map_err(|error| anyhow::anyhow!("{error:#}"))?;
        let peak = backing.left.iter().chain(&backing.right).map(|sample| sample.abs()).fold(0.0f32, f32::max);
        let gain = if peak > 1.0 { 0.98 / peak } else { 1.0 };
        if gain < 1.0 {
            for sample in backing.left.iter_mut().chain(&mut backing.right) {
                *sample *= gain;
            }
        }
        let options = json!({
            "voice_id": voice.id, "voice_name": voice.title(), "voice_sha256": hash, "voice_format": voice.format,
            "index_sha256": index.as_deref().map(install_record::sha256_of).transpose()?,
            "semitone_shift": request.semitone_shift, "retrieval_blend": blend,
            "requested_retrieval_blend": request.retrieval_blend, "mix_gain": gain,
            "requested_backend": request.backend, "effective_backend": effective, "fallback_reason": fallback_reason, "quick": quick.is_some()
        });
        let audio = audio_pcm::wav_f32_bytes(&backing)?;
        let commit = quick.as_ref().map(|run| run.commit()).transpose()?;
        let song = state.library.import_audio_song(library::AudioImportInput {
            title: format!("{} · {}", original.title, voice.title()),
            caption: original.caption.clone(),
            lyrics: original.lyrics.clone(),
            metadata: json!({ "derived": derivation(&original, "rvc", options), "duration_seconds": backing.frames() as f64 / backing.rate as f64 }),
            generation_settings: Value::Null,
            engine_id: "rvc".into(),
            profile_id: None,
            source: "rvc".into(),
            audio_extension: "wav".into(),
            audio,
        })?.song;
        if let Err(error) = cover_like(&state, &original, &song.id) {
            studio_log!("[RVC] Could not copy source cover: {error:#}");
        }
        let take = json!({ "song_id": song.id, "audio_url": format!("/v1/library/media/{}", song.id), "requested_backend": request.backend, "effective_backend": effective, "fallback_reason": fallback_reason });
        if let Some(commit) = commit {
            commit.complete(take.clone())?;
        }
        Ok::<_, anyhow::Error>(take)
    }).await.map_err(internal)?.map_err(|error| {
        if error.is::<StemMismatch>() {
            coded_error(StatusCode::CONFLICT, "stem_mismatch", "Вокал отделён от другой версии песни.")
        } else {
            bad_gateway(format!("{error:#}"))
        }
    })?;
    Ok((StatusCode::CREATED, Json(result)))
}

fn native_refusal_code(reason: &str) -> &'static str {
    if reason.contains("Apple Silicon") {
        "engine_needs_apple_silicon"
    } else if reason.contains("requires x86-64") {
        "engine_needs_x86_64"
    } else if reason.contains("requires an NVIDIA RTX GPU") {
        "engine_needs_rtx"
    } else if reason.contains("R580 or newer") {
        "driver_below_580"
    } else if reason.contains("R575 or newer") {
        "driver_below_575"
    } else if reason.contains("Install the native RVC runtime") {
        "engine_missing"
    } else {
        "conversion_failed"
    }
}

#[derive(Debug)]
struct StemMismatch;

impl std::fmt::Display for StemMismatch {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("A stem does not align with the source song's duration.")
    }
}

impl std::error::Error for StemMismatch {}

#[allow(clippy::too_many_arguments)]
fn convert(
    engine: &acpp::Acpp,
    build: acpp_server::asset::Build,
    model: PathBuf,
    vocal: &FsPath,
    weights: &FsPath,
    index: Option<&FsPath>,
    shift: i32,
    blend: f64,
    cancelled: &(impl Fn() -> bool + Sync),
) -> anyhow::Result<audio_post::Stereo> {
    let mut options =
        json!({ "voice_model_path": weights, "semitone_shift": shift, "retrieval_blend": blend });
    if let Some(index) = index {
        options["retrieval_index_file"] = json!(index);
    }
    let entry = acpp_server::ModelEntry {
        id: "rvc".into(),
        family: "rvc".into(),
        path: model,
        task: "vc".into(),
        mode: acpp_server::Mode::Offline,
        load_options: Default::default(),
        session_options: Default::default(),
        default_request_options: Default::default(),
        busy_timeout_ms: None,
        output_rate: None,
    };
    let reply = acpp::run(
        engine,
        build,
        entry,
        json!({ "audio": vocal, "options": options }),
        cancelled,
    )?;
    let audio = acpp_server::task_audio(&reply)?
        .into_iter()
        .next()
        .context("RVC returned no audio")?;
    anyhow::ensure!(
        matches!(audio.channels, 1 | 2)
            && audio.sample_rate > 0
            && !audio.samples.is_empty()
            && audio.samples.len() % audio.channels as usize == 0,
        "RVC returned an invalid audio format."
    );
    let left = audio
        .samples
        .iter()
        .step_by(audio.channels as usize)
        .copied()
        .collect::<Vec<_>>();
    let right = if audio.channels == 1 {
        left.clone()
    } else {
        audio.samples.iter().skip(1).step_by(2).copied().collect()
    };
    Ok(audio_post::Stereo::new(left, right, audio.sample_rate))
}

pub(super) fn add_aligned(mix: &mut audio_post::Stereo, stem: &audio_post::Stereo) -> anyhow::Result<()> {
    // The native model rounds to its analysis hop. Preserve the original song's frame count.
    if mix.rate != stem.rate || mix.frames().abs_diff(stem.frames()) > mix.rate as usize / 4 {
        return Err(StemMismatch.into());
    }
    for (output, input) in [(&mut mix.left, &stem.left), (&mut mix.right, &stem.right)] {
        for (destination, sample) in output.iter_mut().zip(input) {
            let mixed = *destination + sample;
            anyhow::ensure!(mixed.is_finite(), "A stem contains invalid audio samples.");
            *destination = mixed;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(all(
        any(target_os = "windows", target_os = "linux"),
        target_arch = "x86_64"
    ))]
    #[tokio::test]
    async fn catalog_setup_ignores_unverified_worker_without_starting_it() {
        let root = tempfile::tempdir().unwrap();
        let runtime = root.path().join("rvc/native/v1");
        fs::create_dir_all(&runtime).unwrap();
        let executable = format!("vocal-fast{}", std::env::consts::EXE_SUFFIX);
        for name in [&executable, "hubert.vfrm", "rmvpe.vfrm"] {
            fs::write(runtime.join(name), b"fixture, cannot launch").unwrap();
        }
        assert!(fast_status(root.path(), false).await.is_err());
        assert!(!root.path().join("rvc/native/cache-v1").exists());
    }

    #[test]
    fn auto_prefers_vocal_fast_without_overriding_an_explicit_audio_cpp_request() {
        assert!(effective_backend(Backend::Auto, true, true) == Some(Backend::VocalFastRs));
        assert!(effective_backend(Backend::Auto, false, true) == Some(Backend::AudioCpp));
        assert!(effective_backend(Backend::AudioCpp, true, true) == Some(Backend::AudioCpp));
        assert!(effective_backend(Backend::VocalFastRs, false, true).is_none());
        assert_eq!(
            effective_backend(Backend::VocalFastMetal, true, true),
            Some(Backend::VocalFastMetal)
        );
        assert!(effective_backend(Backend::VocalFastMetal, false, true).is_none());
    }

    #[test]
    fn remix_preserves_stereo_backing_and_pads_a_short_analysis_hop() {
        let mut backing = audio_post::Stereo::new(vec![0.1; 11], vec![0.25; 11], 100);
        let voice = audio_post::Stereo::new(vec![0.5; 10], vec![0.5; 10], 100);
        add_aligned(&mut backing, &voice).unwrap();
        assert_eq!(backing.left[..10], [0.6; 10]);
        assert_eq!(backing.right[..10], [0.75; 10]);
        assert_eq!(backing.left[10], 0.1);
        assert_eq!(backing.right[10], 0.25);
        let wrong = audio_post::Stereo::new(vec![0.0; 100], vec![0.0; 100], 100);
        assert!(add_aligned(&mut backing, &wrong).unwrap_err().is::<StemMismatch>());
    }

    #[test]
    fn native_refusals_keep_distinct_codes() {
        for (reason, code) in [
            ("Metal RVC requires Apple Silicon and macOS 13 or newer.", "engine_needs_apple_silicon"),
            ("TensorRT-RTX requires x86-64 Windows or Linux.", "engine_needs_x86_64"),
            ("This TensorRT-RTX component requires an NVIDIA RTX GPU.", "engine_needs_rtx"),
            ("Update the NVIDIA graphics driver to R580 or newer.", "driver_below_580"),
            ("Update the NVIDIA graphics driver to R575 or newer.", "driver_below_575"),
            ("Install the native RVC runtime and acoustic models first.", "engine_missing"),
            ("The worker stopped.", "conversion_failed"),
        ] {
            assert_eq!(native_refusal_code(reason), code);
        }
        assert_eq!(check_options(25, 0.5).unwrap_err().1.0["code"], "invalid_request");
        assert_eq!(check_options(0, -0.1).unwrap_err().1.0["code"], "invalid_request");
    }

    #[tokio::test]
    async fn installer_progress_reports_both_phases_and_cancellation() {
        let phase = |asset: &str, downloaded_bytes, done| downloads::DownloadProgress {
            asset_id: asset.into(),
            scope: Some(INSTALL_SCOPE.into()),
            downloaded_bytes,
            total_bytes: 200,
            done,
            error: None,
            manual_archive: None,
        };
        let pending = install_progress(true, None, Some(400), None, None);
        assert_eq!(pending["total_bytes"], 400);
        assert_eq!(pending["done"], false);

        let runtime = install_progress(true, None, Some(300), None, Some(phase("runtime", 100, false)));
        assert_eq!(runtime["downloaded_bytes"], 100);
        assert_eq!(runtime["asset_id"], "runtime");
        let model = install_progress(true, None, Some(200), Some(phase("model", 175, false)), None);
        assert_eq!(model["downloaded_bytes"], 175);
        assert_eq!(model["asset_id"], "model");

        let attempt = InstallAttempt::default();
        attempt.cancel();
        tokio::time::timeout(std::time::Duration::from_secs(1), attempt.wake.notified()).await.unwrap();
        let (code, detail) = download_failure(attempt.cancelled(), Ok(())).unwrap();
        let mut cancelled = phase("model", 175, true);
        cancelled.error = Some(detail);
        let done = install_progress(false, Some(code), Some(200), Some(cancelled), None);
        assert_eq!(done["code"], "download_cancelled");
        assert_eq!(done["done"], true);
        assert_eq!(download_failure(false, Err(anyhow::anyhow!("checksum"))).unwrap().0, "download_failed");
    }
}
