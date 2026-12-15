use super::*;
use tokio::sync::{mpsc, oneshot};

#[derive(Deserialize)]
pub(super) struct PromptCheckRequest {
    #[serde(default)]
    caption: String,
    #[serde(default)]
    lyrics: String,
    #[serde(default)]
    instrumental: bool,
}

/// What MiniMax Music3 would do with a caption and lyrics before it is asked to sing them: the lyrics lines whose
/// words it drops, a song that never names its singer's gender, and the prompt against the 5000-token budget. A
/// running engine counts the tokens itself; without one the count is an estimate and says so.
pub(super) async fn check_prompt(
    State(state): State<AppState>,
    Json(request): Json<PromptCheckRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let (tokens, exact) = match state.minimax.running_client().await {
        Some(client) => (
            client.tokenize(&request.caption, &request.lyrics).await
                .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("{error:#}")))?,
            true,
        ),
        None => (prompt_check::estimate_tokens(&request.caption, &request.lyrics), false),
    };
    let found = prompt_check::check(&request.caption, &request.lyrics, request.instrumental, tokens, exact);
    Ok(Json(serde_json::to_value(found).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?))
}

type CancelReply = oneshot::Sender<Result<(), String>>;
pub(super) type CancelSender = mpsc::Sender<CancelReply>;

/// Only these stage codes can be sent for failed Flash jobs. The error chain
/// stays local and can contain prompts, server replies and filesystem paths.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum RecipeFailure {
    Runtime,
    Model,
    Timeout,
    Render,
    Output,
    Import,
}

impl std::fmt::Display for RecipeFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Runtime => "flash_runtime",
            Self::Model => "flash_model",
            Self::Timeout => "flash_timeout",
            Self::Render => "flash_render",
            Self::Output => "flash_output",
            Self::Import => "flash_import",
        })
    }
}

impl std::error::Error for RecipeFailure {}

impl RecipeFailure {
    pub(super) fn from_error(error: &anyhow::Error) -> Self {
        error.downcast_ref::<Self>().copied().unwrap_or(Self::Render)
    }
}

pub(super) struct ReportModel {
    engine: &'static str,
    set: Option<String>,
    parts: Vec<String>,
}

impl ReportModel {
    fn legacy(engine: &'static str, set: &'static str) -> Self {
        Self { engine, set: Some(set.to_owned()), parts: vec![engine.to_owned()] }
    }

    /// The profile and roles come from the signed catalogue snapshot used to
    /// launch this job, not from the request or the current Studio selection.
    pub(super) fn recipe(engine: &'static str, profile: &str, primary: &'static str, roles: &Value) -> Self {
        let report_id = |id: &str| {
            (1..=80).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
        };
        let mut parts = vec![engine.to_owned()];
        if let Some(roles) = roles.as_object() {
            parts.extend(roles.values().filter_map(Value::as_str).filter(|id| report_id(id)).map(str::to_owned));
        }
        if report_id(primary) && !parts.iter().any(|part| part.as_str() == primary) {
            parts.push(primary.to_owned());
        }
        Self { engine, set: report_id(profile).then(|| profile.to_owned()), parts }
    }
}

/// Capture the terminal state before releasing the job lock. Audio duration
/// comes from tracks already imported, including every member of a batch.
#[derive(Debug, PartialEq)]
pub(super) enum SongReport {
    Done { tracks: u64, seconds: f64 },
    Failed,
    Cancelled,
    None,
}

impl SongReport {
    pub(super) fn from_job(job: &MusicJob) -> Self {
        Self::from_status(&job.status, job.songs.len() as u64, songs_seconds(&job.songs))
    }

    fn from_status(status: &MusicJobStatus, tracks: u64, seconds: f64) -> Self {
        match status {
            MusicJobStatus::Completed if tracks > 0 => Self::Done { tracks, seconds },
            MusicJobStatus::Failed => Self::Failed,
            MusicJobStatus::Cancelled => Self::Cancelled,
            _ => Self::None,
        }
    }

    pub(super) async fn record(self, state: &AppState, engine: &'static str, set: &'static str, elapsed: std::time::Duration) {
        self.record_on(state, ReportModel::legacy(engine, set), elapsed, None, None).await;
    }

    pub(super) async fn record_on(
        self, state: &AppState, model: ReportModel,
        elapsed: std::time::Duration, backend: Option<&'static str>, failure: Option<RecipeFailure>,
    ) {
        let Some(hub) = state.hub.as_ref().map(|hub| hub.for_scheduled_report()) else { return };
        let engine = model.engine;
        if let Err(error) = tokio::task::spawn_blocking(move || {
            self.write_hub(&hub, &model, elapsed, backend, failure);
        }).await {
            studio_log!("[ERROR] recording {engine} job outcome: {error}");
        }
    }

    fn write_hub(
        self, hub: &studio_hub_client::Hub, model: &ReportModel,
        elapsed: std::time::Duration, backend: Option<&str>, failure: Option<RecipeFailure>,
    ) {
        match self {
            Self::Done { tracks, seconds } => {
                hub.count("songs", tracks);
                hub.count("song_done", 1);
                if hub.telemetry_on() {
                    if let Some(backend @ ("cpu" | "cuda" | "vulkan" | "metal" | "rocm")) = backend {
                        hub.computes_on(backend);
                    }
                    hub.used_models(model.set.as_deref(), &model.parts, tracks);
                    hub.worked_on("song", model.set.as_deref(), seconds, elapsed);
                }
            }
            Self::Failed => {
                hub.count("song_failed", 1);
                if let Some(reason) = failure.filter(|_| hub.telemetry_on()) {
                    hub.failed("song", &reason.to_string());
                }
            }
            Self::Cancelled => hub.count("song_cancelled", 1),
            Self::None => {}
        }
    }
}

#[test]
fn only_a_completed_track_produces_speed_and_failure_details_are_allowlisted() {
    assert_eq!(SongReport::from_status(&MusicJobStatus::Completed, 1, 12.0),
        SongReport::Done { tracks: 1, seconds: 12.0 });
    assert_eq!(SongReport::from_status(&MusicJobStatus::Completed, 0, 12.0), SongReport::None);
    assert_eq!(SongReport::from_status(&MusicJobStatus::Failed, 1, 12.0), SongReport::Failed);
    assert_eq!(SongReport::from_status(&MusicJobStatus::Cancelled, 0, 0.0), SongReport::Cancelled);

    let error = anyhow::anyhow!("private raw error").context(RecipeFailure::Model);
    assert_eq!(RecipeFailure::from_error(&error).to_string(), "flash_model");
}

#[cfg(test)]
mod report_tests {
    use super::*;
    use serde_json::json;
    use std::time::Duration;
    use studio_hub_client::{Hub, HubConfig};

    fn hub_at(path: &std::path::Path) -> Hub {
        Hub::new(HubConfig {
            app: PROGRAM_ID.into(),
            version: "6.0.0".into(),
            data_dir: path.to_path_buf(),
            http: reqwest::Client::new(),
            os_label: "test".into(),
            gpu: hub_gpu("nvidia", 24.0, "cuda", Some((8, 9))),
            ui_lang: "en".into(),
            urls: vec![],
        }).unwrap().for_scheduled_report()
    }

    fn today() -> String {
        chrono::Utc::now().format("%Y-%m-%d").to_string()
    }

    #[test]
    fn flash_report_uses_the_profile_parts_measured_seconds_and_observed_device() {
        for (engine, profile, primary, roles, backend) in [
            (audio_cpp_music::ENGINE, "ace_music_q8_0", "ace-music-flash-q8_0",
                json!({"model":"ace-music-flash-q8_0"}), None),
            (hotstep_cover::ENGINE, "hotstep-flash-q8_0", "ace-music-flash-dit-q8_0",
                json!({"dit":"ace-music-flash-dit-q8_0", "lm":"ace-music-flash-lm-q8_0", "decoder":"ace-music-flash-decoder-f16"}), Some("cpu")),
            (music_recipes::ACEMUSIC, "acemusic-flash-bf16", "ace-flash-am-dit-bf16",
                json!({"dit":"ace-flash-am-dit-bf16", "lm":"ace-flash-am-lm-bf16", "decoder":"ace-flash-am-decoder-f32"}), Some("cuda")),
        ] {
            let root = tempfile::tempdir().unwrap();
            let hub = hub_at(root.path());
            hub.acknowledge(true);
            let model = ReportModel::recipe(engine, profile, primary, &roles);
            SongReport::Done { tracks: 2, seconds: 61.25 }
                .write_hub(&hub, &model, Duration::from_millis(20_250), backend, None);
            let report = hub.report_for(&today()).unwrap();
            assert_eq!(report.schema, 1);
            assert_eq!(report.gpu.backend, "cuda");
            assert_eq!(report.gpu.active.as_deref(), backend);
            assert_eq!(report.counts["songs"], 2);
            assert_eq!(report.counts["song_done"], 1);
            assert_eq!(report.counts["song_media_s"], 61);
            assert_eq!(report.counts["song_work_s"], 20);
            assert_eq!(report.model_sets.len(), 1);
            let mut components: Vec<_> = roles.as_object().unwrap().values().map(|id| id.as_str().unwrap()).collect();
            components.push(engine);
            components.sort_unstable();
            let set = &report.model_sets[0];
            assert_eq!(set.set.as_deref(), Some(profile));
            assert_eq!(set.count, 2);
            assert_eq!(set.components.iter().map(String::as_str).collect::<Vec<_>>(), components);
            assert_eq!(report.speed.len(), 1);
            let speed = &report.speed[0];
            assert_eq!(speed.set.as_deref(), Some(profile));
            assert_eq!((speed.kind.as_str(), speed.media_s, speed.work_s), ("song", 61, 20));
        }
    }

    #[test]
    fn flash_report_keeps_only_fixed_failure_reasons_and_counts_cancel_separately() {
        let root = tempfile::tempdir().unwrap();
        let hub = hub_at(root.path());
        hub.acknowledge(true);
        let model = ReportModel::recipe(hotstep_cover::ENGINE, "hotstep-flash-q8_0", "dit-q8", &Value::Null);
        let raw = anyhow::anyhow!("private-canary: prompt, lyrics, ABC and C:/user/file.wav")
            .context(RecipeFailure::Output);
        SongReport::Failed.write_hub(&hub, &model, Duration::from_secs(20), Some("cuda"), Some(RecipeFailure::from_error(&raw)));
        SongReport::Cancelled.write_hub(&hub, &model, Duration::from_secs(10), Some("cuda"), None);
        let report = hub.report_for(&today()).unwrap();
        assert_eq!(report.counts["song_failed"], 1);
        assert_eq!(report.counts["song_cancelled"], 1);
        assert!(!report.counts.contains_key("song_done"));
        assert!(report.speed.is_empty() && report.model_sets.is_empty() && report.gpu.active.is_none());
        assert_eq!(report.failures.len(), 1);
        assert_eq!(report.failures[0].reason, "flash_output");
        let sent = serde_json::to_string(&report).unwrap();
        assert!(!sent.contains("private-canary") && !sent.contains("C:/user/file.wav"));
        assert_eq!(RecipeFailure::from_error(&anyhow::anyhow!("private-canary")).to_string(), "flash_render");
    }

    #[test]
    fn flash_report_does_not_export_unacknowledged_or_opted_out_jobs() {
        let root = tempfile::tempdir().unwrap();
        let hub = hub_at(root.path());
        let model = ReportModel::recipe(music_recipes::ACEMUSIC, "acemusic-flash-bf16", "dit-bf16", &Value::Null);
        let record = || SongReport::Done { tracks: 1, seconds: 60.0 }
            .write_hub(&hub, &model, Duration::from_secs(20), Some("cuda"), None);
        record();
        assert!(hub.report_for(&today()).is_none());

        hub.acknowledge(true);
        record();
        assert_eq!(hub.report_for(&today()).unwrap().counts["songs"], 1);
        hub.set_telemetry(false);
        record();
        SongReport::Failed.write_hub(&hub, &model, Duration::ZERO, None, Some(RecipeFailure::Render));
        SongReport::Cancelled.write_hub(&hub, &model, Duration::ZERO, None, None);
        assert!(hub.report_for(&today()).is_none());

        hub.set_telemetry(true);
        hub.count("fixture", 1);
        let report = hub.report_for(&today()).unwrap();
        assert_eq!(report.counts.len(), 1);
        assert_eq!(report.counts["fixture"], 1);
        assert!(report.speed.is_empty() && report.model_sets.is_empty() && report.failures.is_empty() && report.gpu.active.is_none());
    }

    #[test]
    fn flash_report_does_not_invent_backends_or_publish_paths_and_preserves_legacy_sets() {
        let root = tempfile::tempdir().unwrap();
        let hub = hub_at(root.path());
        hub.acknowledge(true);
        let model = ReportModel::recipe(audio_cpp_music::ENGINE, "ace_music_test", "primary-q8",
            &json!({"model":"primary-q8", "not_a_catalogue_id":"private-canary/caption", "invalid":42}));
        SongReport::Done { tracks: 1, seconds: 12.0 }
            .write_hub(&hub, &model, Duration::from_secs(3), Some("private-canary"), None);
        let legacy = ReportModel::legacy(hotstep_cover::ENGINE, "hotstep.minimax");
        SongReport::Done { tracks: 1, seconds: 30.0 }
            .write_hub(&hub, &legacy, Duration::from_secs(10), None, None);

        let report = hub.report_for(&today()).unwrap();
        assert!(report.gpu.active.is_none());
        assert_eq!(report.speed.len(), 2, "unknown device does not suppress speed");
        assert_eq!(report.speed[1].set.as_deref(), Some("hotstep.minimax"));
        assert_eq!(report.model_sets[1].components, [hotstep_cover::ENGINE]);
        assert!(!serde_json::to_string(&report).unwrap().contains("private-canary"));
    }
}

pub(super) async fn submit_minimax(
    state: AppState,
    request: CreateMusicJobRequest,
    profile: String,
    attempt: u32,
) -> (StatusCode, Json<MusicJob>) {
    submit(state, request, profile, attempt, None).await
}

struct Replay {
    profile: &'static native_minimax::Profile,
    body: Value,
    runtime: Value,
    derived: Value,
    request: ReplayMusicJobRequest,
}

pub(super) async fn replay(
    state: AppState,
    song: library::Song,
    mut request: ReplayMusicJobRequest,
    attempt: u32,
) -> Result<(StatusCode, Json<MusicJob>), (StatusCode, Json<ApiError>)> {
    if attempt == 0 {
        refuse_trashed(&song)?;
    }
    request.song_id = Some(song.id.clone());
    let (render, replay) = replay_inputs(&song, request)
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    Ok(submit(state, render, replay.profile.id.to_owned(), attempt, Some(replay)).await)
}

fn replay_inputs(
    song: &library::Song,
    request: ReplayMusicJobRequest,
) -> anyhow::Result<(CreateMusicJobRequest, Replay)> {
    anyhow::ensure!(
        song.engine_id == native_minimax::ENGINE_ID,
        "This song is not a native MiniMax take"
    );
    anyhow::ensure!(
        request.solver.is_none() && request.extend_seconds.is_none(),
        "MiniMax replay does not support a custom solver or extending the saved audio codes"
    );
    anyhow::ensure!(
        request.synth_batch_size.is_none_or(|size| size == 1),
        "MiniMax replay currently renders one take"
    );
    let saved = song
        .replay_request
        .as_ref()
        .filter(|value| value.is_object())
        .context("The MiniMax song has no stored replay request")?;
    let (profile, files) = native_minimax::replay_models(song.profile_id.as_deref(), saved)?;
    let codes = saved["audio_codes"]
        .as_str()
        .or_else(|| song.audio_codes.as_ref().and_then(Value::as_str))
        .filter(|codes| !codes.trim().is_empty())
        .context("The MiniMax song has no stored audio codes")?;
    let unsigned = |key| {
        saved[key]
            .as_u64()
            .and_then(|value| u32::try_from(value).ok())
    };
    let steps = request
        .steps
        .or_else(|| unsigned("steps"))
        .or_else(|| {
            song.generation_settings["steps"]
                .as_u64()
                .and_then(|steps| u32::try_from(steps).ok())
        })
        .unwrap_or(30);
    anyhow::ensure!(steps >= 2, "MiniMax needs at least two inference steps");
    // Never draw a fresh seed implicitly: repeat the original acoustic take.
    let seed = request
        .seed
        .or_else(|| saved["seed"].as_i64().filter(|seed| *seed != -1))
        .or_else(|| {
            song.generation_settings["seed"]
                .as_i64()
                .filter(|seed| *seed != -1)
        })
        .context("The MiniMax song has no stored acoustic seed")?;
    let text = |key, fallback: &str| {
        saved[key]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(fallback)
            .to_owned()
    };
    let caption = text("caption", &song.caption);
    let lyrics = text("lyrics", &song.lyrics);
    anyhow::ensure!(
        !caption.trim().is_empty() && !lyrics.trim().is_empty(),
        "The MiniMax replay needs a style and lyrics"
    );
    let duration = saved["duration"]
        .as_f64()
        .or_else(|| song.generation_settings["duration_seconds"].as_f64());
    let mut body = serde_json::json!({"caption":caption,"lyrics":lyrics,"steps":steps,"seed":seed,"audio_codes":codes});
    native_minimax::write_model_files(&mut body, files);
    if let Some(duration) = duration.filter(|value| *value > 0.0) {
        body["duration"] = Value::from(duration);
    }
    for field in ["lm_seed", "dit_cfg", "flow_shift", "peak_clip", "adapters"] {
        if let Some(value) = saved.get(field) {
            body[field] = value.clone();
        }
    }
    let render = CreateMusicJobRequest {
        music_source: Some(MusicSource::Native {
            engine: native_minimax::ENGINE_ID.into(),
            model: profile.id.to_owned(),
        }),
        client_ref: request.client_ref.clone(),
        title: request
            .title
            .as_deref()
            .map(str::trim)
            .filter(|title| !title.is_empty())
            .map(str::to_owned)
            .or_else(|| Some(song.title.clone())),
        cover_prompt: song.metadata["cover_prompt"].as_str().map(str::to_owned),
        style: caption,
        lyrics,
        steps: Some(steps),
        seed: Some(seed),
        lm_seed: saved["lm_seed"].as_i64(),
        duration_seconds: duration,
        output_format: request
            .output_format
            .clone()
            .or_else(|| saved["output_format"].as_str().map(str::to_owned)),
        mp3_bitrate: request.mp3_bitrate.or_else(|| unsigned("mp3_bitrate")),
        fade_in: saved["fade_in"].as_f64().map(|value| value as f32),
        fade_out: saved["fade_out"].as_f64().map(|value| value as f32),
        ..Default::default()
    };
    let derived = derivation(
        song,
        "replay",
        serde_json::json!({
            "steps":request.steps, "seed":request.seed,"output_format":request.output_format,"mp3_bitrate":request.mp3_bitrate,
        }),
    );
    Ok((
        render,
        Replay {
            profile,
            body,
            runtime: song.generation_settings["native_runtime"].clone(),
            derived,
            request,
        },
    ))
}

async fn submit(
    state: AppState,
    request: CreateMusicJobRequest,
    profile: String,
    attempt: u32,
    replay: Option<Replay>,
) -> (StatusCode, Json<MusicJob>) {
    let engine = native_minimax::ENGINE_ID;
    let started = std::time::Instant::now();
    let reject = |status, reason: String| {
        (
            status,
            Json(failed_request_job(request.clone(), engine.into(), reason)),
        )
    };
    let format = request.output_format.as_deref().unwrap_or("flac");
    if let Err(error) = validate_output_format(format) {
        return reject(StatusCode::BAD_REQUEST, error);
    }
    if let Some(bitrate) = request.mp3_bitrate {
        if let Err(error) = validate_mp3_bitrate(bitrate) {
            return reject(StatusCode::BAD_REQUEST, error);
        }
    }
    let Ok(lease) = state.engine_use.clone().try_write_owned() else {
        return reject(
            StatusCode::CONFLICT,
            "The local music engine is busy.".into(),
        );
    };
    if state.jobs.read().await.values().any(song_in_engine)
        || state.training.active_run().await.is_some()
    {
        return reject(
            StatusCode::CONFLICT,
            "Wait for the active generation or training run to finish.".into(),
        );
    }
    let Some(root) = studio_data_root() else {
        return reject(
            StatusCode::SERVICE_UNAVAILABLE,
            "Studio data folder is unavailable.".into(),
        );
    };
    let profile_model = match &replay {
        Some(replay) => replay.profile,
        None => match native_minimax::profile(&profile) {
            Ok(profile) => profile,
            Err(error) => return reject(StatusCode::SERVICE_UNAVAILABLE, format!("{error:#}")),
        },
    };
    let body = match &replay {
        Some(replay) => replay.body.clone(),
        None => match native_minimax::request_body(profile_model, &native_minimax::SongRequest {
            caption: &request.style,
            lyrics: &request.lyrics,
            duration_seconds: request.duration_seconds,
            steps: request.steps,
            seed: request.seed,
            lm_seed: request.lm_seed,
            sampling: request.minimax.clone().unwrap_or_default(),
        }) {
            Ok(body) => body,
            Err(error) => return reject(StatusCode::BAD_REQUEST, format!("{error:#}")),
        },
    };
    let files = match native_minimax::model_files(&body) {
        Ok(files) => files.map(str::to_owned),
        Err(error) => return reject(StatusCode::BAD_REQUEST, format!("{error:#}")),
    };
    let installation = native_minimax::Runtime::resolve_installation(&root);
    let adapters = request
        .minimax
        .as_ref()
        .filter(|options| !options.adapters.is_empty());
    let replay_has_adapters = replay.as_ref().is_some_and(|replay| {
        replay.body["adapters"].as_array().is_some_and(|items| !items.is_empty())
    });
    if (adapters.is_some() || replay_has_adapters) && installation.adapter_runtime_update(&root) {
        return reject(
            StatusCode::SERVICE_UNAVAILABLE,
            "Update the MiniMax runtime in Create before using LoRA adapters on Windows.".into(),
        );
    }
    if let Some(options) = adapters {
        let available = installation.native_adapters();
        for adapter in &options.adapters {
            let compatible = available.iter().any(|entry| {
                entry.meta.id == adapter.name
                    && (adapter.lm_scale == 0.0 || entry.meta.slots.iter().any(|slot| slot == "lm"))
                    && (adapter.dit_scale == 0.0
                        || entry.meta.slots.iter().any(|slot| slot == "dit"))
            });
            if !compatible {
                return reject(
                    StatusCode::BAD_REQUEST,
                    format!(
                        "MiniMax adapter {} is unavailable for the requested slots",
                        adapter.name
                    ),
                );
            }
        }
    }
    if let Err(error) = state.ace_runtime.stop().await {
        return reject(StatusCode::CONFLICT, format!("ACE-Step is busy: {error:#}"));
    }
    evict_kept_models(&state, "before MiniMax generation").await;
    let client = match state
        .minimax
        .start_selected(profile_model, &root, installation, replay.as_ref().map(|_| files.clone()))
        .await
    {
        Ok(client) => client,
        Err(error) => return reject(StatusCode::SERVICE_UNAVAILABLE, format!("{error:#}")),
    };
    if replay.is_none() {
        match client.tokenize(&request.style, &request.lyrics).await {
            Ok(tokens) if tokens > prompt_check::MAX_PROMPT_TOKENS => {
                return (StatusCode::BAD_REQUEST, Json(failed_request_job(request.clone(), engine.into(), prompt_check::too_long_message(tokens))));
            }
            Ok(_) => {}
            // the engine enforces the same budget at submit; only the message a person can act on is lost
            Err(error) => studio_log!("[ERROR] the MiniMax prompt length was not counted before submitting: {error:#}"),
        }
    }
    let remote = match client.submit(&profile, body).await {
        Ok(id) => id,
        Err(error) => return reject(StatusCode::BAD_REQUEST, format!("{error:#}")),
    };
    let mut settings = serde_json::json!({"music_source": request.music_source, "steps": request.steps.unwrap_or(30),
        "duration_seconds":request.duration_seconds.unwrap_or(60.0), "seed":request.seed, "lm_seed":request.lm_seed,
        "output_format":format, "fade_in":request.fade_in.unwrap_or(0.0).max(0.0),
        "fade_out":request.fade_out.unwrap_or(0.0).max(0.0)});
    if let Some(sampling) = &request.minimax {
        if let Value::Object(parameters) = serde_json::json!(sampling) {
            settings
                .as_object_mut()
                .expect("MiniMax job settings object")
                .extend(parameters);
        }
    }
    native_minimax::write_model_files(&mut settings, files.each_ref().map(String::as_str));
    if format == "mp3" {
        settings["mp3_bitrate"] = Value::from(audio_post::encode::mp3_bitrate(
            request.mp3_bitrate.unwrap_or(DEFAULT_MP3_KBPS),
        ));
    }
    let job = MusicJob {
        derived: replay.as_ref().map(|replay| replay.derived.clone()),
        id: format!("minimax-{}", uuid_suffix()),
        client_ref: request.client_ref.clone(),
        submitted_at: unix_millis(),
        engine_id: engine.into(),
        cover_prompt: request.cover_prompt.clone(),
        title: Some(titled(&request, &state.adapters)),
        status: MusicJobStatus::Queued,
        dispatch: MusicJobDispatch::Local,
        phase: MusicJobPhase::Queued,
        style: request.style.clone(),
        lyrics: request.lyrics.clone(),
        duration_seconds: request.duration_seconds.unwrap_or_default(),
        generation_settings: settings,
        song: None,
        songs: vec![],
        message: String::new(),
        code: None,
        params: None,
        playlist_id: request.playlist_id.clone(),
        laid: None,
        card_memory_short: false,
        tracks_asked: None,
    };
    let stored_request = match replay {
        Some(replay) => serde_json::json!({"replay":replay.request}),
        None => serde_json::json!(request),
    };
    if let Err(error) = state
        .library
        .save_music_job(&stored_job(&job, stored_request, attempt))
    {
        let _ = client.cancel(&remote).await;
        return reject(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    let (tx, rx) = mpsc::channel(1);
    state
        .minimax_cancellations
        .write()
        .await
        .insert(job.id.clone(), tx);
    state.jobs.write().await.insert(job.id.clone(), job.clone());
    let accepted = job.clone();
    tokio::spawn(async move {
        let _lease = lease;
        let outcome = watch(&state, &job, &profile, &client, &remote, rx).await;
        let completed = matches!(outcome, Ok(Some(_)));
        if !completed {
            state.minimax.stop().await;
        }
        let mut jobs = state.jobs.write().await;
        let Some(active) = jobs.get_mut(&job.id) else {
            drop(jobs);
            state.minimax_cancellations.write().await.remove(&job.id);
            return;
        };
        match outcome {
            Ok(Some(song)) => {
                active.duration_seconds = song.song.metadata["duration_seconds"]
                    .as_f64()
                    .unwrap_or(active.duration_seconds);
                active.generation_settings = song.song.generation_settings.clone();
                active.song = Some(song.clone());
                active.songs = vec![song];
                active.status = MusicJobStatus::Completed;
                active.phase = MusicJobPhase::Completed;
                active.message = "MiniMax music was saved to the library.".into();
            }
            Ok(None) => stop_on_request(active),
            Err(error) => {
                active.status = MusicJobStatus::Failed;
                active.phase = MusicJobPhase::Failed;
                active.message = format!("MiniMax generation failed: {error:#}");
            }
        }
        if let Err(error) = state.library.set_music_job_status(
            &job.id,
            job_status_name(&active.status),
            &active.message,
        ) {
            studio_log!("[ERROR] saving MiniMax job state: {error:#}");
        }
        let report = SongReport::from_job(active);
        let elapsed = started.elapsed();
        drop(_lease);
        drop(jobs);
        state.minimax_cancellations.write().await.remove(&job.id);
        report.record(&state, engine, "native.minimax_music3", elapsed).await;
    });
    (StatusCode::ACCEPTED, Json(accepted))
}

async fn watch(
    state: &AppState,
    job: &MusicJob,
    profile: &str,
    client: &native_minimax::Client,
    remote: &str,
    mut rx: mpsc::Receiver<CancelReply>,
) -> anyhow::Result<Option<CompletedSong>> {
    let mut interval = tokio::time::interval(std::time::Duration::from_millis(400));
    loop {
        tokio::select! {
            biased;
            Some(reply) = rx.recv() => {
                match client.cancel(remote).await {
                    Ok(status) if status == "done" => { let _ = reply.send(Err("MiniMax already finished rendering.".into())); }
                    Ok(_) => {
                        if let Some(active) = state.jobs.write().await.get_mut(&job.id) { stop_on_request(active); }
                        let _ = reply.send(Ok(()));
                        return Ok(None);
                    }
                    Err(error) => { let _ = reply.send(Err(error.to_string())); }
                }
            }
            _ = interval.tick() => {
                match client.status(remote).await?.as_str() {
                    "done" => break,
                    "cancelled" => return Ok(None),
                    "queued" => {},
                    "running" => {
                        if let Some(active) = state.jobs.write().await.get_mut(&job.id) {
                            active.status = MusicJobStatus::Running;
                            active.phase = MusicJobPhase::Synthesizing;
                            active.message.clear();
                        }
                    }
                    other => anyhow::bail!("MiniMax job {remote} reported {other}"),
                }
            }
        }
    }
    let mut tracks = client.result(remote).await?;
    anyhow::ensure!(
        tracks.len() == 1,
        "MiniMax returned {} takes for a single take request",
        tracks.len()
    );
    let track = tracks.pop().unwrap();
    anyhow::ensure!(
        engine_result::audio_extension(&track.audio_content_type)? == "wav",
        "MiniMax returned an unexpected audio format"
    );
    let format = output_format(&job.generation_settings).to_owned();
    let bitrate = job.generation_settings["mp3_bitrate"]
        .as_u64()
        .map(|rate| rate as u32);
    let fade = |key| job.generation_settings[key].as_f64().unwrap_or(0.0) as f32;
    let fades = (fade("fade_in"), fade("fade_out"));
    let target = format.clone();
    let output =
        tokio::task::spawn_blocking(move || shape_output(track.audio, &target, bitrate, fades))
            .await
            .context("the MiniMax audio encoder stopped")??;
    let mut replay = track.replay_request;
    let codes = replay
        .get("audio_codes")
        .filter(|v| v.as_str().is_some_and(|s| !s.is_empty()))
        .context("MiniMax result has no audio codes")?
        .clone();
    let mut settings = job.generation_settings.clone();
    native_minimax::write_model_files(&mut replay, native_minimax::model_files(&settings)?);
    for (key, value) in replay
        .as_object()
        .context("MiniMax replay settings are missing")?
    {
        if !matches!(
            key.as_str(),
            "audio_codes"
                | "music_source"
                | "output_format"
                | "mp3_bitrate"
                | "fade_in"
                | "fade_out"
        ) {
            settings[key] = value.clone();
        }
    }
    for record in [&mut settings, &mut replay] {
        record["output_format"] = Value::from(format.as_str());
        record["fade_in"] = Value::from(output.fades.0);
        record["fade_out"] = Value::from(output.fades.1);
        if let Some(bitrate) = bitrate {
            record["mp3_bitrate"] = Value::from(bitrate);
        } else {
            record
                .as_object_mut()
                .expect("validated settings record")
                .remove("mp3_bitrate");
        }
    }
    let imported = state.library.import_generated_song(library::GeneratedSongInput {
        title: job.title.clone(), metadata: serde_json::json!({"duration_seconds":output.duration,"job_id":job.id,"cover_prompt":job.cover_prompt,"output_format":format,"derived":job.derived}),
        caption: replay["caption"].as_str().unwrap_or(&job.style).to_owned(),
        lyrics: replay["lyrics"].as_str().unwrap_or(&job.lyrics).to_owned(),
        generation_settings: settings, replay_request: Some(replay), audio_codes: Some(codes),
        engine_id: job.engine_id.clone(), profile_id: Some(profile.into()), source: "local_generation".into(),
        audio_extension: output.extension, audio: output.audio,
    })?;
    let id = imported.song.id.clone();
    if let Some(playlist) = &job.playlist_id {
        if let Err(error) = add_to_playlist(&state.library, playlist, std::iter::once(id.clone())) {
            studio_log!("[ERROR] adding MiniMax song to playlist: {error:#}");
        }
    }
    tag_stored_song(state, &id).await;
    after_import(state, &id);
    Ok(Some(CompletedSong {
        audio_url: format!("/v1/library/media/{id}"),
        id,
        song: imported.song,
    }))
}

pub(super) struct ShapedOutput {
    pub(super) audio: Vec<u8>,
    pub(super) extension: &'static str,
    pub(super) duration: f64,
    pub(super) fades: (f32, f32),
}

pub(super) fn shape_output(
    audio: Vec<u8>,
    format: &str,
    bitrate: Option<u32>,
    fades: (f32, f32),
) -> anyhow::Result<ShapedOutput> {
    let duration = openrouter_stream::wav_duration(&audio).context("MiniMax WAV is incomplete")?;
    if format == "wav32"
        && fades == (0.0, 0.0)
        && hound::WavReader::new(audio.as_slice())?
            .spec()
            .sample_format
            == hound::SampleFormat::Float
    {
        let audio = std::sync::Arc::new(audio);
        if let Some(problem) = audio_pcm::output_problem(audio.clone(), "wav")? {
            anyhow::bail!("MiniMax returned {problem} instead of a song");
        }
        let audio = std::sync::Arc::try_unwrap(audio)
            .map_err(|_| anyhow::anyhow!("MiniMax audio is still held by its validation"))?;
        return Ok(ShapedOutput {
            audio,
            extension: "wav",
            duration,
            fades,
        });
    }

    let mut stereo = audio_pcm::decode_stereo_bytes(audio, "wav")?;
    if let Some(problem) = audio_pcm::stereo_problem(&stereo) {
        anyhow::bail!("MiniMax returned {problem} instead of a song");
    }
    audio_post::encode::fade(&mut stereo, fades.0, fades.1);
    let (extension, audio) = match format {
        "wav32" => ("wav", audio_pcm::wav_f32_bytes(&stereo)?),
        "mp3" => (
            "mp3",
            audio_post::encode::mp3(&stereo, bitrate.unwrap_or(DEFAULT_MP3_KBPS))?,
        ),
        _ => ("flac", audio_post::encode::flac(&stereo)?),
    };
    let duration = library::audio_duration_seconds(&audio, extension, bitrate).unwrap_or(duration);
    let applied = |seconds: f32| {
        let rate = stereo.rate as f32;
        ((seconds * rate) as usize).min(stereo.frames()) as f32 / rate
    };
    let fades = (applied(fades.0), applied(fades.1));
    Ok(ShapedOutput {
        audio,
        extension,
        duration,
        fades,
    })
}

pub(super) async fn cancel_minimax(
    state: &AppState,
    job: MusicJob,
) -> Result<Json<MusicJob>, (StatusCode, Json<ApiError>)> {
    let sender = state
        .minimax_cancellations
        .read()
        .await
        .get(&job.id)
        .cloned();
    if let Some(sender) = sender {
        let (reply, result) = oneshot::channel();
        if sender.send(reply).await.is_ok() {
            if let Ok(Err(reason)) = result.await {
                return Err(api_error(StatusCode::CONFLICT, reason));
            }
        }
    }
    let current = state.jobs.read().await.get(&job.id).cloned().unwrap_or(job);
    if matches!(
        current.status,
        MusicJobStatus::Queued | MusicJobStatus::Running
    ) {
        return Err(api_error(
            StatusCode::CONFLICT,
            "MiniMax is finishing the take.".into(),
        ));
    }
    Ok(Json(current))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minimax_replays_the_original_acoustic_seed_or_overrides_it_without_changing_codes() {
        let codes = "1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16";
        let mut song: library::Song = serde_json::from_value(serde_json::json!({
            "id":"original", "title":"Original", "audio_path":"original.wav",
            "caption":"folk", "lyrics":"[verse]\nEarly morning", "source":"local_generation",
            "engine_id":native_minimax::ENGINE_ID,"profile_id":"minimal",
            "metadata":{},"generation_settings":{"music_source":{"kind":"native","engine":native_minimax::ENGINE_ID,"model":"minimal"}},
            "created_at":"0","updated_at":"0","audio_codes":codes,
            "replay_request":{"audio_codes":codes,"seed":42,"lm_seed":17,"steps":4,"duration":3.2,"dit_cfg":2.0,
                "output_format":"flac","fade_out":0.25}
        })).unwrap();
        let request: ReplayMusicJobRequest =
            serde_json::from_value(serde_json::json!({"song_id":"original"})).unwrap();
        let (render, original) = replay_inputs(&song, request.clone()).unwrap();
        let (rerender, changed) = replay_inputs(
            &song,
            ReplayMusicJobRequest {
                seed: Some(43),
                ..request.clone()
            },
        )
        .unwrap();

        assert_eq!(original.profile.id, "minimal");
        assert_eq!(render.seed, Some(42));
        assert_eq!(rerender.seed, Some(43));
        assert_eq!(original.body["seed"], 42);
        assert_eq!(changed.body["seed"], 43);
        assert_eq!(original.body["audio_codes"], codes);
        assert_eq!(changed.body["audio_codes"], codes);
        assert_eq!(changed.body["dit_cfg"], 2.0);
        assert_eq!(changed.body["lm_seed"], 17);
        assert_eq!(changed.derived["from"], "original");
        assert_eq!(changed.derived["tool"], "replay");
        assert_eq!(changed.derived["settings"]["seed"], 43);
        assert_eq!(
            serde_json::to_value(rerender.music_source).unwrap(),
            song.generation_settings["music_source"]
        );
        assert_eq!(rerender.output_format.as_deref(), Some("flac"));
        assert_eq!(rerender.fade_out, Some(0.25));
        assert_eq!(song.replay_request.as_ref().unwrap()["seed"], 42);
        for field in native_minimax::PROFILE_FILE_FIELDS {
            assert!(original.body[field].as_str().is_some());
        }

        // Legacy takes may store the step count only in generation_settings.
        song.generation_settings["steps"] = serde_json::json!(12);
        song.replay_request
            .as_mut()
            .unwrap()
            .as_object_mut()
            .unwrap()
            .remove("steps");
        let (render, replay) = replay_inputs(&song, request.clone()).unwrap();
        assert_eq!(render.steps, Some(12));
        assert_eq!(replay.body["steps"], 12);
        let (_, replay) = replay_inputs(
            &song,
            ReplayMusicJobRequest {
                steps: Some(8),
                ..request
            },
        )
        .unwrap();
        assert_eq!(replay.body["steps"], 8);
    }

    #[test]
    fn minimax_replay_retains_five_saved_overrides_and_rejects_an_incomplete_set() {
        let files = native_minimax::ROLES.map(|role| format!("custom-{role}.gguf"));
        let mut saved = serde_json::json!({"audio_codes":"1,2,3", "seed":42});
        native_minimax::write_model_files(&mut saved, files.each_ref().map(String::as_str));
        let mut song: library::Song = serde_json::from_value(serde_json::json!({
            "id":"original", "title":"Original", "audio_path":"original.wav",
            "caption":"folk", "lyrics":"verse", "source":"local_generation",
            "engine_id":native_minimax::ENGINE_ID, "profile_id":"minimal", "metadata":{},
            "generation_settings":{}, "created_at":"0", "updated_at":"0", "replay_request":saved,
        })).unwrap();
        let request: ReplayMusicJobRequest =
            serde_json::from_value(serde_json::json!({"song_id":"original"})).unwrap();
        let (_, replay) = replay_inputs(&song, request.clone()).unwrap();
        assert_eq!(replay.profile.id, "minimal");
        assert_eq!(native_minimax::model_files(&replay.body).unwrap(), files.each_ref().map(String::as_str));

        let mut unsafe_file = song.replay_request.take().unwrap();
        unsafe_file["dit_model"] = serde_json::json!("../other.gguf");
        song.replay_request = Some(unsafe_file);
        assert!(replay_inputs(&song, request.clone()).err().unwrap().to_string().contains("dit_model"));
        song.replay_request.as_mut().unwrap().as_object_mut().unwrap().remove("dit_model");
        assert!(replay_inputs(&song, request).err().unwrap().to_string().contains("dit_model"));
    }
}
