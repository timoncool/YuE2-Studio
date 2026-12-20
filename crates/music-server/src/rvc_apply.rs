use super::*;
use crate::rvc_fast_install::RuntimeBackend;
use crate::rvc_quick::{Failure, internal, invalid};
use crate::tool_device::Device;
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

impl Installer {
    pub(super) async fn cancel(&self, downloader: &downloads::Downloader) -> Json<Value> {
        let installer = self.state.lock().await;
        if let Some(attempt) = &installer.attempt {
            let newly_cancelled = attempt.cancel();
            downloader.cancel_for(INSTALL_SCOPE).await;
            Json(json!({"cancelled": true, "newly_cancelled": newly_cancelled}))
        } else {
            Json(json!({"cancelled": false, "newly_cancelled": false}))
        }
    }

    #[cfg(test)]
    pub(super) async fn set_mock_install(&self, installing: bool) {
        self.state.lock().await.attempt = installing.then(|| Arc::new(InstallAttempt::default()));
    }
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
    fn cancel(&self) -> bool {
        let newly_cancelled = !self.cancelled.swap(true, Ordering::Relaxed);
        self.wake.notify_one();
        newly_cancelled
    }

    fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed)
    }
}

pub(super) async fn setup(State(state): State<AppState>) -> Result<Json<Value>, Failure> {
    Ok(Json(setup_status(&state).await))
}

pub(super) async fn install(State(state): State<AppState>) -> Result<Json<Value>, Failure> {
    let build = selected_build(tool_device_of(&state, "voice").await)?;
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
    state.rvc_quick.installer.cancel(state.separator.downloader()).await
}

async fn setup_status(state: &AppState) -> Value {
    let device = tool_device_of(state, "voice").await;
    let native_runtime = rvc_fast_install::selected_backend(false);
    let (native_runtime, native) = match backend_device_refusal(device, Backend::VocalFastRs, native_runtime) {
        Some(reason) => (None, Err(reason.to_owned())),
        None => (native_runtime, fast_status(update_data_root(state), false).await),
    };
    let metal = match backend_device_refusal(device, Backend::VocalFastMetal, None) {
        Some(reason) => Err(reason.to_owned()),
        None => fast_status(update_data_root(state), true).await,
    };
    let native_ready = native.as_ref().is_ok_and(|ready| *ready);
    let build = selected_build(device);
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
    let burn = match backend_device_refusal(device, Backend::BurnCuda, None) {
        Some(reason) => Err(reason.to_owned()),
        None => crate::rvc_burn::Runtime::discover(state).ready(false).map_err(|error| error.to_string()),
    };
    json!({
        "effective_backend": effective,
        "installing": installing,
        "download": download,
        "backends": {
            "vocal-fast-rs": { "ready": native_ready, "can_start": native.is_ok(), "reason": native.err(), "runtime": native_runtime },
            "vocal-fast-metal": { "supported": crate::rvc_fast_install::selected_backend(true).is_some(), "ready": metal.as_ref().is_ok_and(|ready| *ready), "can_start": metal.is_ok(), "reason": metal.err() },
            "audio.cpp": {
                "ready": audio_ready, "missing_bytes": missing_bytes,
                "reason": fallback_error.as_ref().and_then(|error| error["error"].as_str()),
                "code": fallback_error.as_ref().and_then(|error| error["code"].as_str()),
            },
            "burn-cuda": { "ready": burn.is_ok(), "reason": burn.err() },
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

fn backend_device_refusal(device: Device, backend: Backend, runtime: Option<RuntimeBackend>) -> Option<&'static str> {
    if device != Device::Cpu {
        return None;
    }
    match backend {
        Backend::VocalFastRs if runtime != Some(RuntimeBackend::CpuGraph) => {
            Some("vocal-fast-rs has no CPU runtime on this machine.")
        }
        Backend::VocalFastMetal => Some("vocal-fast-metal requires the GPU."),
        Backend::BurnCuda => Some("RVC Burn requires an NVIDIA CUDA GPU and cannot run on the processor."),
        _ => None,
    }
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

async fn fast_availability(
    data_root: &FsPath,
    metal: bool,
    run: Option<Arc<rvc_quick::Run>>,
) -> Result<(), String> {
    let data_root = data_root.to_path_buf();
    tokio::task::spawn_blocking(move || {
        rvc_fast::availability(&data_root, metal, &|| run.as_ref().is_some_and(|run| run.cancelled()))
    })
    .await
    .map_err(|error| format!("The vocal-fast-rs readiness check stopped: {error}"))?
}

fn selected_build(device: Device) -> Result<acpp_server::asset::Build, Failure> {
    tool_device::build("voice", device)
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
    let publication = STEM_PUBLICATION.read().await;
    let mut active = stems_on_disk(&state, &original.id);
    let backing = rvc_quick::active_backing(&active, preview.is_none())
        .ok_or_else(|| coded_error(
            StatusCode::CONFLICT, "separation_failed",
            "Separate the song into vocals and accompaniment first.",
        ))?;
    if preview.is_some() {
        active.retain(|name| name == "vocals");
    }
    let snapshot = capture_stems(&state.library, &original.id, &active, publication).await.map_err(internal)?;
    let accompaniment: Vec<_> = backing.into_iter()
        .map(|stem| snapshot.path().join(format!("{stem}.wav")))
        .collect();
    let vocal = StemInput {
        input: snapshot.path().join("vocals.wav"),
        _snapshot: Some(snapshot),
    };
    let voice_root = update_data_root(&state).join("rvc/voices");
    let voice = rvc_quick::installed_voice(&state, &request.voice_id)?;
    let trained = voice.format == rvc_voices::VoiceFormat::BurnSafetensors;
    if trained && !matches!(request.backend, Backend::Auto | Backend::BurnCuda) {
        return Err(invalid("A trained Safetensors voice needs the RVC Burn backend."));
    }
    if !trained && request.backend == Backend::BurnCuda {
        return Err(invalid("RVC Burn needs a trained Safetensors voice."));
    }
    let device = tool_device_of(&state, "voice").await;
    let preferred = match request.backend {
        Backend::Auto if trained => Backend::BurnCuda,
        Backend::Auto => Backend::VocalFastRs,
        explicit => explicit,
    };
    let native_runtime = if device == Device::Cpu && preferred == Backend::VocalFastRs {
        rvc_fast_install::selected_backend(false)
    } else {
        None
    };
    let device_refusal = backend_device_refusal(device, preferred, native_runtime);
    if let Some(reason) = device_refusal
        && (trained || request.backend != Backend::Auto)
    {
        return Err(coded_error(StatusCode::CONFLICT, "backend_device_mismatch", reason));
    }
    let burn = trained.then(|| crate::rvc_burn::Runtime::discover(&state));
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
    let native = if let Some(reason) = device_refusal {
        Err(reason.to_owned())
    } else if burn.is_some() || request.backend == Backend::AudioCpp {
        Err("audio.cpp was explicitly requested.".into())
    } else {
        fast_availability(
            update_data_root(&state),
            request.backend == Backend::VocalFastMetal,
            quick.clone(),
        ).await
    };
    if quick.as_ref().is_some_and(|run| run.cancelled()) {
        return Err(bad_gateway("RVC conversion cancelled."));
    }
    let build = selected_build(device);
    let audio_build = build.as_ref().ok().copied()
        .filter(|build| model_ready(&state) && state.acpp.installed(*build));
    let effective = if burn.is_some() {
        Backend::BurnCuda
    } else if let Some(effective) = effective_backend(request.backend, native.is_ok(), audio_build.is_some()) {
        effective
    } else if matches!(request.backend, Backend::VocalFastRs | Backend::VocalFastMetal) {
        let reason = native.expect_err("a ready explicit native backend would be effective");
        let code = native_refusal_code(update_data_root(&state), request.backend == Backend::VocalFastMetal);
        return Err(coded_error(StatusCode::CONFLICT, code, reason));
    } else {
        build?;
        let reason = if device == Device::Cpu {
            "Install the audio.cpp CPU runtime and RVC model to convert on the processor."
        } else {
            "Install the RVC conversion components first."
        };
        return Err(coded_error(StatusCode::CONFLICT, "engine_missing", reason));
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
        let voice_sha256 = install_record::sha256_of(&weights)?;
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
        let uses_native = matches!(effective, Backend::VocalFastRs | Backend::VocalFastMetal);
        let full_native_vocal = if clip.is_none() && uses_native {
            Some(input)
        } else {
            drop(input);
            None
        };
        let cancelled = || quick.as_ref().is_some_and(|run| run.cancelled());
        let audio_cpp = || convert(&state.acpp, audio_build.context("audio.cpp runtime is unavailable")?,
            model, backend_input, &weights, index.as_deref(), request.semitone_shift, blend, &cancelled);
        anyhow::ensure!(!cancelled(), "RVC conversion cancelled.");
        let index_snapshot = if uses_native || clip.is_none() {
            index.as_deref().map(|path| {
                install_record::sha256_of(path).map(|sha256| (path, sha256))
            }).transpose()?
        } else {
            None
        };
        let indexed_asset = index_snapshot.as_ref().map(|(path, sha256)| (*path, sha256.as_str()));
        let queued_take = quick.as_ref().filter(|_| clip.is_none());
        let report_progress = |fraction| {
            if let Some(run) = queued_take {
                run.set_conversion_progress(fraction)?;
            }
            Ok(())
        };
        let native_convert = || rvc_fast::with_worker(
            update_data_root(&state), effective == Backend::VocalFastMetal, &cancelled,
            |convert_chunk| convert_native(
                full_native_vocal, backend_input, stage.path(), &cancelled,
                |fraction| report_progress(Some(fraction)),
                |vocal| {
                    convert_chunk(&rvc_fast::Request {
                        vocal, voice: (&weights, &voice_sha256), index: indexed_asset,
                        semitone_shift: request.semitone_shift, retrieval_blend: blend,
                    })
                },
            ),
        );
        let (conversion, effective, fallback_reason) = match effective {
            Backend::VocalFastRs | Backend::VocalFastMetal => match native_convert() {
                Ok(output) => (output, effective, None),
                Err(error) if !cancelled() && request.backend == Backend::Auto && audio_build.is_some()
                    && error.is::<rvc_fast::BackendFailure>() => {
                    report_progress(None)?;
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
            "voice_id": voice.id, "voice_name": voice.title(), "voice_sha256": voice_sha256, "voice_format": voice.format,
            "index_sha256": indexed_asset.map(|(_, sha256)| sha256),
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
        } else if error.is::<rvc_audition::NearEnd>() {
            coded_error(StatusCode::BAD_REQUEST, "preview_near_end", error.to_string())
        } else {
            bad_gateway(format!("{error:#}"))
        }
    })?;
    Ok((StatusCode::CREATED, Json(result)))
}

pub(super) fn convert_native(
    full_vocal: Option<audio_post::Stereo>,
    backend_input: &FsPath,
    stage: &FsPath,
    cancelled: &impl Fn() -> bool,
    mut report_progress: impl FnMut(f64) -> anyhow::Result<()>,
    mut convert_file: impl FnMut(&FsPath) -> anyhow::Result<audio_post::Stereo>,
) -> anyhow::Result<audio_post::Stereo> {
    let Some(input) = full_vocal else {
        return convert_file(backend_input);
    };
    let rate = input.rate as usize;
    let frames = input.frames();
    let single_request_limit = rate.checked_mul(35).context("Invalid source vocal sample rate.")?;
    anyhow::ensure!(
        rate > 0 && frames > 0 && input.right.len() == frames,
        "The source vocal has an invalid stereo format."
    );
    if frames <= single_request_limit {
        drop(input);
        return convert_file(backend_input);
    }

    let half_overlap = rate / 8;
    let context = rate / 4;
    anyhow::ensure!(
        half_overlap > 0 && input.rate <= u32::MAX / 4,
        "Invalid source vocal sample rate for staged native RVC."
    );
    let mut output = audio_post::Stereo::new(vec![0.0; frames], vec![0.0; frames], input.rate);
    let mut core_start = 0;
    let mut chunk = 0;
    while core_start < frames {
        chunk += 1;
        let core_end = native_core_end(&input, core_start);
        let usable_start = core_start.saturating_sub(half_overlap);
        let usable_end = core_end.saturating_add(half_overlap).min(frames);
        let request_start = usable_start.saturating_sub(context);
        let request_end = usable_end.saturating_add(context).min(frames);
        let request_frames = request_end - request_start;
        anyhow::ensure!(
            request_frames < single_request_limit && request_frames <= (u32::MAX as usize - 36) / 4,
            "Native RVC chunk {chunk} exceeds the staged WAV limit."
        );
        let path = stage.join(format!("native-vocal-{chunk}.wav"));
        anyhow::ensure!(!cancelled(), "Native RVC conversion cancelled.");
        stage_native_window(&input, &path, request_start..request_end)
            .with_context(|| format!("Stage native RVC chunk {chunk}"))?;
        let reply = if cancelled() {
            Err(anyhow::anyhow!("Native RVC conversion cancelled."))
        } else {
            convert_file(&path).with_context(|| format!("Convert native RVC chunk {chunk}"))
        };
        let removed = fs::remove_file(&path);
        let reply = reply?;
        removed.with_context(|| format!("Remove staged native RVC chunk {chunk}"))?;
        anyhow::ensure!(!cancelled(), "Native RVC conversion cancelled.");
        validate_native_reply(&reply).with_context(|| format!("Native RVC chunk {chunk}"))?;
        let reply = if reply.rate == input.rate {
            reply
        } else {
            let resampled = reply.resampled(input.rate)
                .with_context(|| format!("Resample native RVC chunk {chunk}"))?;
            validate_native_reply(&resampled)
                .with_context(|| format!("Resampled native RVC chunk {chunk}"))?;
            resampled
        };
        anyhow::ensure!(
            reply.frames().abs_diff(request_frames) <= context,
            "Native RVC chunk {chunk} does not align with its input ({} frames returned, expected {request_frames}).",
            reply.frames()
        );

        let overlap_end = if core_start == 0 { 0 } else { core_start + half_overlap };
        let received_end = request_start + reply.frames().min(request_frames);
        let required_end = if core_end < frames { usable_end } else { overlap_end };
        anyhow::ensure!(
            received_end >= required_end,
            "Native RVC chunk {chunk} does not cover its full overlap."
        );
        let copy_end = usable_end.min(received_end);
        // The outgoing overlap is already at its absolute source coordinates in output.
        for (destination, source) in [(&mut output.left, &reply.left), (&mut output.right, &reply.right)] {
            for frame in usable_start..overlap_end {
                let incoming = (frame - usable_start) as f64 / (overlap_end - usable_start - 1) as f64;
                let outgoing = f64::from(destination[frame]) * (1.0 - incoming);
                destination[frame] = (outgoing + f64::from(source[frame - request_start]) * incoming) as f32;
            }
            destination[overlap_end..copy_end]
                .copy_from_slice(&source[overlap_end - request_start..copy_end - request_start]);
        }
        report_progress(core_end as f64 / frames as f64)?;
        core_start = core_end;
    }
    anyhow::ensure!(!cancelled(), "Native RVC conversion cancelled.");
    Ok(output)
}

fn native_core_end(input: &audio_post::Stereo, start: usize) -> usize {
    let frames = input.frames();
    let rate = input.rate as usize;
    if frames - start <= 34 * rate {
        return frames;
    }
    let earliest = start + 30 * rate;
    let latest = (start + 34 * rate).min(frames - rate);
    let nominal = (start + 32 * rate).clamp(earliest, latest);
    let window = rate / 4;
    let score = |cut: usize| {
        let begin = cut - window / 2;
        let end = begin + window;
        let energy = input.left[begin..end].iter().zip(&input.right[begin..end])
            .map(|(&left, &right)| f64::from(left).powi(2) + f64::from(right).powi(2))
            .sum::<f64>();
        (energy / window as f64, cut.abs_diff(nominal), cut)
    };
    let mut best = score(nominal);
    let grid = (0..=400)
        .map(|step| earliest + (step * u64::from(input.rate) / 100) as usize)
        .take_while(|&cut| cut <= latest);
    for cut in grid {
        let candidate = score(cut);
        if candidate < best {
            best = candidate;
        }
    }
    best.2
}

fn stage_native_window(
    input: &audio_post::Stereo,
    path: &FsPath,
    window: std::ops::Range<usize>,
) -> anyhow::Result<()> {
    // Like audition inputs, native chunks must use plain PCM, not WAVE_FORMAT_EXTENSIBLE.
    let mut wav = hound::WavWriter::create(
        path,
        hound::WavSpec {
            channels: 2,
            sample_rate: input.rate,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )?;
    for frame in window {
        for sample in [input.left[frame], input.right[frame]] {
            wav.write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16)?;
        }
    }
    wav.finalize()?;
    Ok(())
}

fn validate_native_reply(reply: &audio_post::Stereo) -> anyhow::Result<()> {
    anyhow::ensure!(
        reply.rate > 0 && reply.frames() > 0 && reply.right.len() == reply.frames()
            && reply.left.iter().chain(&reply.right).all(|sample| sample.is_finite()),
        "Native RVC returned invalid stereo audio."
    );
    Ok(())
}

fn native_refusal_code(data_root: &FsPath, metal: bool) -> &'static str {
    if let Some(code) = crate::rvc_fast_install::refusal_code(metal) {
        return code;
    }
    match crate::rvc_fast_install::installed_worker(data_root, metal) {
        Ok(None) => "engine_missing",
        _ => "conversion_failed",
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
    fn voice_cpu_excludes_rtx_even_if_ready_and_uses_the_audio_cpp_cpu_build() {
        let rtx = Some(RuntimeBackend::TensorRtRtx);
        let refusal = backend_device_refusal(Device::Cpu, Backend::VocalFastRs, rtx);
        assert!(refusal.unwrap().contains("no CPU runtime"));
        assert_eq!(backend_device_refusal(Device::Auto, Backend::VocalFastRs, rtx), None);
        let native_ready = true;
        let eligible_native = native_ready && refusal.is_none();
        assert_eq!(effective_backend(Backend::Auto, eligible_native, true), Some(Backend::AudioCpp));
        assert_eq!(effective_backend(Backend::Auto, eligible_native, false), None);
        assert_eq!(selected_build(Device::Cpu).unwrap(), acpp_server::asset::Build::Cpu);

        let cpu_graph = Some(RuntimeBackend::CpuGraph);
        assert_eq!(backend_device_refusal(Device::Cpu, Backend::VocalFastRs, cpu_graph), None);
        assert!(backend_device_refusal(Device::Cpu, Backend::VocalFastMetal, None).is_some());
        assert!(backend_device_refusal(Device::Cpu, Backend::BurnCuda, None).is_some());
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
    fn native_chunks_cut_at_low_stereo_energy_and_keep_source_coordinates() {
        let stage = tempfile::tempdir().unwrap();
        let original = stage.path().join("source.wav");
        let rate = 1_000;
        let frames = 47_137;
        let quiet_cut = 30_730;
        let left: Vec<_> = (0..frames)
            .map(|frame| {
                if (quiet_cut - 125..quiet_cut + 125).contains(&frame) {
                    0.0
                } else {
                    0.3 + 0.2 * (frame as f32 * 0.073).sin()
                }
            })
            .collect();
        let right = left.iter().enumerate().map(|(frame, &sample)| {
            if (29_000..35_000).contains(&frame) {
                -sample
            } else {
                -0.4 + 0.15 * (frame as f32 * 0.091).cos()
            }
        }).collect();
        let source = audio_post::Stereo::new(left, right, rate);
        let mut requests = Vec::new();
        let output = convert_native(Some(source.clone()), &original, stage.path(), &|| false, |_| Ok(()), |path| {
            assert_ne!(path, original);
            assert_eq!(path.parent(), Some(stage.path()));
            assert_eq!(fs::read_dir(stage.path())?.count(), 1);
            let bytes = fs::read(path)?;
            assert_eq!(&bytes[..4], b"RIFF");
            assert_eq!(&bytes[8..12], b"WAVE");
            assert_eq!(&bytes[20..22], &[1, 0]);
            let wav = hound::WavReader::open(path)?;
            assert_eq!(wav.spec(), hound::WavSpec {
                channels: 2,
                sample_rate: rate,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            });
            assert!(wav.duration() < 35 * rate);
            requests.push(wav.duration() as usize);
            audio_pcm::decode_stereo(path)
        }).unwrap();

        assert_eq!(fs::read_dir(stage.path()).unwrap().count(), 0);
        assert_eq!(requests, [quiet_cut + 375, frames - quiet_cut + 375]);
        assert_eq!(output.rate, rate);
        assert_eq!((output.left.len(), output.right.len()), (frames, frames));
        for (actual, expected) in output.left.iter().chain(&output.right)
            .zip(source.left.iter().chain(&source.right))
        {
            assert!(actual.is_finite() && (actual - expected).abs() <= 1.5 / 32_768.0);
        }
    }

    #[test]
    fn native_chunks_blend_both_channels_only_in_the_shared_overlap() {
        let stage = tempfile::tempdir().unwrap();
        let source = audio_post::Stereo::new(vec![0.3; 96_137], vec![-0.4; 96_137], 1_000);
        let levels = [(0.25, -0.5), (0.75, -0.25), (0.5, -0.75)];
        let mut requests = Vec::new();
        let mut fractions = Vec::new();
        let output = convert_native(
            Some(source), FsPath::new("source.wav"), stage.path(), &|| false,
            |fraction| {
                fractions.push(fraction);
                Ok(())
            },
            |path| {
                let frames = hound::WavReader::open(path)?.duration() as usize;
                let (left, right) = levels[requests.len()];
                requests.push(frames);
                Ok(audio_post::Stereo::new(vec![left; frames], vec![right; frames], 1_000))
            },
        ).unwrap();

        assert_eq!(requests, [32_375, 32_750, 32_512]);
        assert_eq!(fractions, [32_000.0 / 96_137.0, 64_000.0 / 96_137.0, 1.0]);
        assert_eq!(output.frames(), 96_137);
        for (frame, (&left, &right)) in output.left.iter().zip(&output.right).enumerate() {
            let expected = match frame {
                ..31_875 => levels[0],
                31_875..32_125 => {
                    let incoming = (frame - 31_875) as f32 / 249.0;
                    (0.25 + 0.5 * incoming, -0.5 + 0.25 * incoming)
                }
                32_125..63_875 => levels[1],
                63_875..64_125 => {
                    let incoming = (frame - 63_875) as f32 / 249.0;
                    (0.75 - 0.25 * incoming, -0.25 - 0.5 * incoming)
                }
                _ => levels[2],
            };
            assert!((left - expected.0).abs() < 1e-7, "left frame {frame}");
            assert!((right - expected.1).abs() < 1e-7, "right frame {frame}");
        }
    }

    #[test]
    fn short_native_vocals_pass_the_original_path_and_reply_through() {
        let stage = tempfile::tempdir().unwrap();
        let original = stage.path().join("source.wav");
        for frames in [29_107, 35_000] {
            let source = audio_post::Stereo::new(vec![0.2; frames], vec![0.3; frames], 1_000);
            let mut calls = 0;
            let output = convert_native(
                Some(source), &original, stage.path(), &|| false,
                |_| panic!("a short request must not report chunk progress"),
                |path| {
                    calls += 1;
                    assert_eq!(path, original);
                    Ok(audio_post::Stereo::new(vec![0.25, 0.5], vec![-0.5, -0.75], 800))
                },
            ).unwrap();
            assert_eq!(calls, 1);
            assert_eq!(output.rate, 800);
            assert_eq!(output.left, [0.25, 0.5]);
            assert_eq!(output.right, [-0.5, -0.75]);
        }
        assert_eq!(fs::read_dir(stage.path()).unwrap().count(), 0);
    }

    #[test]
    fn native_chunks_resample_and_absorb_bounded_hop_rounding_at_fixed_offsets() {
        let stage = tempfile::tempdir().unwrap();
        let frames = 160_137;
        let source = audio_post::Stereo::new(vec![0.25; frames], vec![-0.5; frames], 2_000);
        let mut calls = 0;
        let output = convert_native(Some(source), FsPath::new("source.wav"), stage.path(), &|| false, |_| Ok(()), |path| {
            let frames = hound::WavReader::open(path)?.duration() as usize / 2;
            let rounded = match calls {
                0 => frames + 13,
                1 => frames - 200,
                2 => frames - 11,
                _ => panic!("unexpected native request"),
            };
            calls += 1;
            Ok(audio_post::Stereo::new(vec![0.25; rounded], vec![-0.5; rounded], 1_000))
        }).unwrap();

        assert_eq!(calls, 3);
        assert_eq!(output.rate, 2_000);
        assert_eq!((output.left.len(), output.right.len()), (frames, frames));
        for frame in [63_750, 64_000, 64_249, 127_750, 128_000, 128_249, frames - 50] {
            assert!((output.left[frame] - 0.25).abs() < 0.02, "left frame {frame}");
            assert!((output.right[frame] + 0.5).abs() < 0.02, "right frame {frame}");
        }
        assert_eq!(output.left[frames - 23..], [0.0; 23]);
        assert_eq!(output.right[frames - 23..], [0.0; 23]);
    }

    #[test]
    fn native_chunks_stop_on_misaligned_or_invalid_replies() {
        let stage = tempfile::tempdir().unwrap();
        let source = audio_post::Stereo::new(vec![0.2; 47_137], vec![-0.3; 47_137], 1_000);
        for (rate, left_frames, right_frames, sample, message) in [
            (1_000, 32_124, 32_124, 0.1, "does not align"),
            (1_000, 0, 0, 0.1, "invalid stereo audio"),
            (1_000, 32_375, 32_374, 0.1, "invalid stereo audio"),
            (0, 32_375, 32_375, 0.1, "invalid stereo audio"),
            (1_000, 32_375, 32_375, f32::NAN, "invalid stereo audio"),
        ] {
            let mut calls = 0;
            let result = convert_native(
                Some(source.clone()), FsPath::new("source.wav"), stage.path(), &|| false,
                |_| panic!("an invalid reply must not report chunk progress"),
                |_| {
                    calls += 1;
                    Ok(audio_post::Stereo {
                        left: vec![sample; left_frames],
                        right: vec![-0.1; right_frames],
                        rate,
                    })
                },
            );
            let error = result.unwrap_err();
            assert!(format!("{error:#}").contains(message), "{error:#}");
            assert!(!error.is::<rvc_fast::BackendFailure>());
            assert_eq!(calls, 1);
        }
    }

    #[test]
    fn native_chunks_stop_when_cancelled_between_requests() {
        let stage = tempfile::tempdir().unwrap();
        let source = audio_post::Stereo::new(vec![0.2; 47_137], vec![-0.3; 47_137], 1_000);
        let cancelled = std::cell::Cell::new(false);
        let mut calls = 0;
        let mut fractions = Vec::new();
        let result = convert_native(
            Some(source), FsPath::new("source.wav"), stage.path(), &|| cancelled.get(),
            |fraction| {
                fractions.push(fraction);
                Ok(())
            },
            |path| {
                calls += 1;
                let reply = audio_pcm::decode_stereo(path)?;
                cancelled.set(calls == 2);
                Ok(reply)
            },
        );
        assert!(result.unwrap_err().to_string().contains("cancelled"));
        assert_eq!(calls, 2);
        assert_eq!(fractions, [32_000.0 / 47_137.0]);
        assert_eq!(fs::read_dir(stage.path()).unwrap().count(), 0);
    }

    #[test]
    fn native_chunks_remove_the_staged_input_on_worker_error() {
        let stage = tempfile::tempdir().unwrap();
        let source = audio_post::Stereo::new(vec![0.2; 47_137], vec![-0.3; 47_137], 1_000);
        let mut calls = 0;
        let mut fractions = Vec::new();
        let error = convert_native(
            Some(source), FsPath::new("source.wav"), stage.path(), &|| false,
            |fraction| {
                fractions.push(fraction);
                Ok(())
            },
            |path| {
                calls += 1;
                assert!(path.is_file());
                if calls == 2 {
                    anyhow::bail!("Worker could not read its input.");
                }
                audio_pcm::decode_stereo(path)
            },
        ).unwrap_err();
        assert!(format!("{error:#}").contains("Worker could not read its input."));
        assert_eq!(calls, 2);
        assert_eq!(fractions, [32_000.0 / 47_137.0]);
        assert_eq!(fs::read_dir(stage.path()).unwrap().count(), 0);
    }

    #[test]
    fn native_refusals_keep_distinct_codes() {
        let empty = tempfile::tempdir().unwrap();
        if cfg!(target_os = "macos") {
            assert_eq!(crate::rvc_fast_install::refusal_code(true), None);
        } else {
            assert_eq!(native_refusal_code(empty.path(), true), "engine_needs_apple_silicon");
        }
        let plain = native_refusal_code(empty.path(), false);
        assert!(matches!(
            plain,
            "engine_missing" | "engine_needs_rtx" | "engine_needs_x86_64" | "engine_needs_apple_silicon"
                | "driver_below_580" | "driver_below_575"
        ), "{plain}");
        assert_eq!(check_options(25, 0.5).unwrap_err().1.0["code"], "invalid_request");
        assert_eq!(check_options(0, -0.1).unwrap_err().1.0["code"], "invalid_request");
    }

    #[tokio::test]
    async fn rvc_install_cancel_reports_progress_for_both_phases() {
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
        assert!(attempt.cancel());
        assert!(!attempt.cancel());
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
