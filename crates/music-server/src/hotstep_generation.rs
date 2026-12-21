//! Shared generation jobs for the classic HOT-Step routes.
use super::*;
use crate::{hotstep_cover_assets as runtime, hotstep_runtime};
use anyhow::{Context, ensure};
use std::path::Path as FsPath;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub(super) const PROFILE: &str = "hotstep-minimax-music3";
pub(super) const YUE_PROFILE: &str = "hotstep-yue2-q4-k-m";
pub(super) const ACE_PROFILE: &str = "hotstep-ace-step-1.5";

#[derive(Clone, Copy)]
pub(super) enum Family {
    MiniMax,
    Ace,
    Yue,
}

impl Family {
    fn id(self) -> &'static str {
        match self {
            Self::MiniMax => PROFILE,
            Self::Ace => ACE_PROFILE,
            Self::Yue => YUE_PROFILE,
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::MiniMax => "MiniMax Music3",
            Self::Ace => "ACE-Step 1.5",
            Self::Yue => "YuE2",
        }
    }
    fn family(self) -> &'static str {
        match self {
            Self::MiniMax => "minimax_music3",
            Self::Ace => "ace_step",
            Self::Yue => "yue2",
        }
    }
    fn folder(self) -> &'static str {
        match self {
            Self::MiniMax => "minimax-music3",
            Self::Ace => "ace-step-1.5",
            Self::Yue => "yue2",
        }
    }
    fn telemetry(self) -> &'static str {
        match self {
            Self::MiniMax => "hotstep.minimax",
            Self::Ace => "hotstep.ace",
            Self::Yue => "hotstep.yue2",
        }
    }
    fn label(self) -> &'static str {
        match self {
            Self::MiniMax => "MiniMax Music3 · HOT-Step · Compact (experimental)",
            Self::Ace => "ACE-Step 1.5 Turbo · HOT-Step · Q8_0 (experimental)",
            Self::Yue => "YuE2 · HOT-Step · Q4_K_M imatrix (experimental)",
        }
    }
    fn license(self) -> &'static str {
        match self {
            Self::MiniMax => {
                "https://huggingface.co/scragnog/MiniMax-Music3-GGUF/blob/67b48c3028544e4ad9c26946b7c7c840f355ec2b/LICENSE"
            }
            Self::Yue => "https://huggingface.co/scragnog/YuE2-GGUF/blob/eb7de0903bf4dfbd14a2384ae0c0d14150cfa2c7/LICENSE",
            Self::Ace => {
                "https://huggingface.co/Serveurperso/ACE-Step-1.5-GGUF/tree/666ac70204440867d8c01ba4b119cc79c95b370a"
            }
        }
    }
    /// The weights of this family: a HOT-Step set of the component catalogue.
    fn assets(self) -> Vec<(&'static downloads::Asset, &'static str)> {
        crate::hotstep_cover_assets::set(match self {
            Self::MiniMax => "minimax-music3",
            Self::Ace => "ace-step-1.5",
            Self::Yue => "yue2",
        })
    }
    fn lock(self, state: &AppState) -> Arc<tokio::sync::Mutex<()>> {
        match self {
            Self::MiniMax => state.hotstep_minimax_install.clone(),
            Self::Ace => state.hotstep_ace_install.clone(),
            Self::Yue => state.hotstep_yue_install.clone(),
        }
    }
    fn supported(self, server: &runtime::Server) -> bool {
        match self {
            Self::MiniMax => server.path.as_ref().is_some_and(|p| p.is_file()) || server.revision.is_some(),
            Self::Ace | Self::Yue => server.revision.is_some(),
        }
    }
}
const ENGINE: &str = hotstep_cover::ENGINE;


fn missing(downloader: &downloads::Downloader, family: Family, server: &runtime::Server) -> Vec<&'static downloads::Asset> {
    server.missing(downloader)
        .into_iter()
        .chain(
            family
                .assets()
                .into_iter()
                .filter(|(asset, sha)| {
                    let path = downloader.path_of(asset);
                    !std::fs::metadata(&path)
                        .is_ok_and(|file| file.is_file() && file.len() == asset.bytes)
                        || ((matches!(family, Family::Yue) || asset.marker.ends_with(".lua"))
                            && !crate::pin_sha::holds(&path, sha))
                })
                .map(|(asset, _)| asset),
        )
        .collect()
}

pub(super) async fn profile(state: &AppState, server: &runtime::Server, family: Family) -> Value {
    let downloader = &state.hotstep_cover;
    let engine_installed = server.ready(state);
    let mut missing = missing(downloader, family, server);
    missing.extend(state.engine_runtime.missing(server.cuda));
    let installing = family.lock(state).try_lock().is_err();
    let installable = family.supported(server);
    serde_json::json!({
        "id": family.id(), "label": family.label(),
        "lyrics_guidance": matches!(family, Family::Yue) && server.supports_lyrics_guidance(),
        "status": "experimental", "ready": installable && engine_installed && missing.is_empty() && !installing,
        "installable": installable,
        "install_path": installable.then(|| format!("/v1/music/native/hotstep/{}/install", family.folder())),
        "installing": installing,
        "download": runtime::progress(state, family.id()).await,
        "missing": missing.iter().map(|asset| asset.label).collect::<Vec<_>>(),
        "missing_bytes": missing.iter().map(|asset| asset.bytes).sum::<u64>(),
        "license_url": family.license(),
    })
}

pub(super) async fn install(
    State(state): State<AppState>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    install_family(state, Family::MiniMax).await
}
pub(super) async fn install_ace(
    State(state): State<AppState>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    install_family(state, Family::Ace).await
}
pub(super) async fn install_yue(
    State(state): State<AppState>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    install_family(state, Family::Yue).await
}
async fn install_family(
    state: AppState,
    family: Family,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let scope = family.id();
    let downloader = state.hotstep_cover.clone();
    let Ok(lease) = family.lock(&state).try_lock_owned() else {
        return Ok(Json(serde_json::json!({"installing": true})));
    };
    let server = runtime::prepare(&state, scope).await?;
    if !family.supported(&server) {
        return Err(api_error(StatusCode::SERVICE_UNAVAILABLE, "This profile requires the managed HOT-Step server.".into()));
    }
    let missing = missing(&downloader, family, &server);
    if missing.is_empty() {
        return Ok(Json(serde_json::json!({"ready": true})));
    }
    downloader.clear_finished(scope).await;
    tokio::spawn(async move {
        let _lease = lease;
        let request_id = downloader.reserve_attempt();
        let result = async {
            let assets = downloader.clone();
            let repair = missing.clone();
            tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
                for asset in repair.into_iter().filter(|a| a.kind == downloads::AssetKind::Model) {
                    if let Some(sha) = crate::pin_sha::sha256(asset.url) {
                        audio_cpp_music::repair_managed_file(&assets.path_of(asset), asset, sha)?;
                    }
                }
                Ok(())
            })
            .await??;
            downloader.install_all_for_attempt(scope, request_id, &missing, None).await
        }
        .await;
        if let Err(error) = result {
            downloader.fail_attempt(scope, request_id, format!("{error:#}"));
        }
    });
    Ok(Json(serde_json::json!({"installing": true})))
}

fn payload(request: &mut CreateMusicJobRequest) -> anyhow::Result<Value> {
    ensure!(
        !request.style.trim().is_empty() || !request.lyrics.trim().is_empty(),
        "Enter a style or lyrics."
    );
    ensure!(
        request.adapters.is_empty()
            && request
                .abc
                .as_deref()
                .is_none_or(|abc| abc.trim().is_empty())
            && request.cover_of.is_none(),
        "This HOT-Step MiniMax profile accepts style and lyrics for generation."
    );
    let duration = request.duration_seconds.unwrap_or(30.0);
    let steps = request.steps.unwrap_or(15);
    let seed = request.seed.unwrap_or(424242);
    let cfg = request.cfg_scale.unwrap_or(1.7);
    ensure!(
        (1.0..=300.0).contains(&duration),
        "MiniMax Music3 duration must be between 1 and 300 seconds."
    );
    ensure!(
        (1..=200).contains(&steps),
        "MiniMax Music3 needs between 1 and 200 steps."
    );
    ensure!(
        seed >= 0 && cfg.is_finite() && cfg > 0.0,
        "Enter a nonnegative seed and positive guidance."
    );
    request.duration_seconds = Some(duration);
    request.steps = Some(steps);
    request.seed = Some(seed);
    request.cfg_scale = Some(cfg);
    Ok(
        serde_json::json!({"caption": request.style, "lyrics": request.lyrics, "duration": duration,
        "steps": steps, "seed": seed, "ar_seed": seed, "cfg_flow": cfg, "get_wav_bits": 16}),
    )
}

fn ace_payload(request: &mut CreateMusicJobRequest) -> anyhow::Result<Value> {
    ensure!(
        !request.style.trim().is_empty() || !request.lyrics.trim().is_empty(),
        "Enter a style or lyrics."
    );
    ensure!(
        request.ace.is_none()
            && request.adapters.is_empty()
            && request.cover_of.is_none()
            && request
                .abc
                .as_deref()
                .is_none_or(|abc| abc.trim().is_empty()),
        "HOT-Step ACE-Step Turbo accepts style and lyrics for text-to-music."
    );
    let duration = request.duration_seconds.unwrap_or(30.0);
    let seed = request.seed.unwrap_or(42);
    let steps = request.steps.unwrap_or(8);
    let cfg = request.cfg_scale.unwrap_or(1.0);
    ensure!(
        (1.0..=300.0).contains(&duration),
        "HOT-Step ACE-Step duration must be between 1 and 300 seconds."
    );
    ensure!(
        (1..=100).contains(&steps) && seed >= 0 && cfg > 0.0 && cfg.is_finite(),
        "Enter 1–100 steps, a nonnegative seed and positive guidance."
    );
    request.duration_seconds = Some(duration);
    request.seed = Some(seed);
    request.steps = Some(steps);
    request.cfg_scale = Some(cfg);
    let lyrics = if request.lyrics.trim().is_empty() {
        "[Instrumental]"
    } else {
        &request.lyrics
    };
    Ok(
        serde_json::json!({"task_type":"text2music","caption":request.style,"lyrics":lyrics,
        "duration":duration,"seed":seed,"inference_steps":steps,"guidance_scale":cfg,
        "shift":3,"solver":"euler","output_format":"wav16"}),
    )
}

pub(super) async fn submit(
    state: AppState,
    request: CreateMusicJobRequest,
    attempt: u32,
) -> (StatusCode, Json<MusicJob>) {
    submit_from(state, request, attempt, None, Family::MiniMax).await
}

pub(super) async fn submit_ace(
    state: AppState,
    request: CreateMusicJobRequest,
    attempt: u32,
) -> (StatusCode, Json<MusicJob>) {
    submit_from(state, request, attempt, None, Family::Ace).await
}

pub(super) async fn submit_yue(
    state: AppState,
    request: CreateMusicJobRequest,
    attempt: u32,
) -> (StatusCode, Json<MusicJob>) {
    submit_from(state, request, attempt, None, Family::Yue).await
}

pub(super) fn family_for_replay(song: &library::Song) -> Option<Family> {
    if song.engine_id != ENGINE {
        return None;
    }
    match song.generation_settings["profile_id"].as_str()? {
        PROFILE => Some(Family::MiniMax),
        ACE_PROFILE => Some(Family::Ace),
        YUE_PROFILE => Some(Family::Yue),
        _ => None,
    }
}

pub(super) async fn replay(
    state: AppState,
    song: library::Song,
    options: ReplayMusicJobRequest,
    attempt: u32,
    family: Family,
) -> Result<(StatusCode, Json<MusicJob>), (StatusCode, Json<ApiError>)> {
    if options.extend_seconds.is_some()
        || options.solver.is_some()
        || options.synth_batch_size.is_some()
    {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "This HOT-Step profile replays one whole song with its saved request.".into(),
        ));
    }
    let mut request: CreateMusicJobRequest =
        serde_json::from_value(song.generation_settings.clone()).map_err(|error| {
            api_error(
                StatusCode::BAD_REQUEST,
                format!("Invalid saved HOT-Step settings: {error}"),
            )
        })?;
    request.style = song.caption.clone();
    request.lyrics = song.lyrics.clone();
    request.title = options.title.or_else(|| Some(song.title.clone()));
    request.client_ref = options.client_ref;
    request.steps = options.steps.or(request.steps);
    request.seed = options.seed.or(request.seed);
    request.output_format = options.output_format.or(request.output_format);
    request.mp3_bitrate = options.mp3_bitrate.or(request.mp3_bitrate);
    Ok(submit_from(state, request, attempt, Some(&song), family).await)
}

async fn submit_from(
    state: AppState,
    mut request: CreateMusicJobRequest,
    attempt: u32,
    source: Option<&library::Song>,
    family: Family,
) -> (StatusCode, Json<MusicJob>) {
    let submitted = Instant::now();
    let reject = |request: &CreateMusicJobRequest, status, reason| {
        (
            status,
            Json(failed_request_job(request.clone(), ENGINE.into(), reason)),
        )
    };
    let downloader = &state.hotstep_cover;
    let server = match runtime::Server::resolve(&state).await {
        Ok(value) => value,
        Err(error) => return reject(&request, StatusCode::SERVICE_UNAVAILABLE, error.to_string()),
    };
    let Some(exe) = server.path.clone().filter(|_| {
        family.supported(&server) && server.ready(&state) && missing(downloader, family, &server).is_empty()
    }) else {
        return reject(
            &request,
            StatusCode::SERVICE_UNAVAILABLE,
            format!("Install the HOT-Step {} profile in Create.", family.name()),
        );
    };
    let device = match server.launch_device(&state).await {
        Ok(device) => device,
        Err(error) => return reject(&request, StatusCode::SERVICE_UNAVAILABLE, error.to_string()),
    };
    let models = runtime::model_folder(downloader).join(family.folder());
    if request.parameters.contains_key("cfg_lyrics")
        && (!matches!(family, Family::Yue) || !server.supports_lyrics_guidance())
    {
        return reject(&request, StatusCode::BAD_REQUEST, "This HOT-Step server does not support separate lyrics guidance.".into());
    }
    let native = match family {
        Family::MiniMax => payload(&mut request),
        Family::Ace => ace_payload(&mut request),
        Family::Yue => crate::hotstep_yue2::payload(&mut request),
    };
    let body = match native {
        Ok(value) => value,
        Err(error) => return reject(&request, StatusCode::BAD_REQUEST, error.to_string()),
    };
    let format = request
        .output_format
        .as_deref()
        .unwrap_or("flac")
        .to_owned();
    if let Err(error) = validate_output_format(&format) {
        return reject(&request, StatusCode::BAD_REQUEST, error);
    }
    let Ok(lease) = state.engine_use.clone().try_write_owned() else {
        return reject(
            &request,
            StatusCode::CONFLICT,
            "The local music engine is busy.".into(),
        );
    };
    if state.jobs.read().await.values().any(song_in_engine)
        || state.training.active_run().await.is_some()
    {
        return reject(
            &request,
            StatusCode::CONFLICT,
            "Wait for active generation or training to finish.".into(),
        );
    }
    if let Err(error) = state.ace_runtime.stop().await {
        return reject(
            &request,
            StatusCode::CONFLICT,
            format!("ACE-Step is busy: {error:#}"),
        );
    }
    state.minimax.stop().await;
    evict_kept_models(&state, "before HOT-Step generation").await;
    let job = MusicJob {
        id: format!("{}-{}", family.id(), uuid_suffix()),
        client_ref: request.client_ref.clone(),
        submitted_at: unix_millis(),
        engine_id: ENGINE.into(),
        title: Some(titled(&request, &state.adapters)),
        cover_prompt: request.cover_prompt.clone(),
        status: MusicJobStatus::Running,
        dispatch: MusicJobDispatch::Local,
        phase: MusicJobPhase::Running,
        style: request.style.clone(),
        lyrics: request.lyrics.clone(),
        duration_seconds: request.duration_seconds.unwrap_or_default(),
        generation_settings: serde_json::json!({"music_source": request.music_source,
            "family":family.family(), "profile_id":family.id(), "model":family.name(), "output_format":format,
            "runtime_revision":server.revision, "native_request":body,
            "parameters":request.parameters,
            "duration_seconds":request.duration_seconds, "seed":request.seed, "steps":request.steps,
            "abc":request.abc, "cot":request.cot, "semantic_tokens":request.semantic_tokens,
            "semantic_sampling":request.semantic_sampling,
            "cfg_scale":request.cfg_scale, "fade_in":request.fade_in, "fade_out":request.fade_out,
            "mp3_bitrate":request.mp3_bitrate}),
        song: None,
        songs: vec![],
        message: format!("{} is generating through HOT-Step.", family.name()),
        code: None,
        params: None,
        playlist_id: request.playlist_id.clone(),
        laid: None,
        card_memory_short: false,
        tracks_asked: None,
        derived: source.map(|song| {
            derivation(
                song,
                "replay",
                serde_json::json!({"seed":request.seed,"steps":request.steps}),
            )
        }),
    };
    if let Err(error) =
        state
            .library
            .save_music_job(&stored_job(&job, serde_json::json!(request), attempt))
    {
        return reject(
            &request,
            StatusCode::INTERNAL_SERVER_ERROR,
            error.to_string(),
        );
    }
    let stop = Arc::new(AtomicBool::new(false));
    state
        .audio_cpp_music_stops
        .write()
        .await
        .insert(job.id.clone(), stop.clone());
    state.jobs.write().await.insert(job.id.clone(), job.clone());
    let accepted = job.clone();
    tokio::spawn(async move {
        let _lease = lease;
        let outcome = async {
            let plugins = if matches!(family, Family::Ace) && !server.has_bundled_plugins() {
                Some(ace_plugins(&state.hotstep_cover)?)
            } else {
                None
            };
            let audio = render(&exe, &models, body, &stop, family, plugins.as_ref().map(|dir| dir.path()), device).await?;
            let fades = (
                request.fade_in.unwrap_or_default(),
                request.fade_out.unwrap_or_default(),
            );
            tokio::task::spawn_blocking(move || {
                native_music_jobs::shape_output(audio, &format, request.mp3_bitrate, fades)
            })
            .await?
        }
        .await;
        audio_cpp_music::complete_local(
            &state,
            &job.id,
            family.name(),
            family.id(),
            family.telemetry(),
            submitted,
            outcome,
        )
        .await;
        state.audio_cpp_music_stops.write().await.remove(&job.id);
    });
    (StatusCode::ACCEPTED, Json(accepted))
}

// The original CPU package stored the plugins beside its executable.
// New managed packages share the same pinned scripts across backends.
// Expose only the two verified files, never an unfiltered user directory.
fn ace_plugins(dl: &downloads::Downloader) -> anyhow::Result<tempfile::TempDir> {
    use sha2::{Digest, Sha256};
    let assets = Family::Ace.assets();
    let dir = tempfile::Builder::new().prefix("ace-plugins-").tempdir_in(dl.root())?;
    for (folder, name) in [("solvers", "euler.lua"), ("guidance", "apg.lua")] {
        let (asset, digest) = assets.iter().find(|(asset, _)| asset.marker == name)
            .with_context(|| format!("Missing ACE-Step plugin: {name}"))?;
        let target = dir.path().join(folder);
        std::fs::create_dir(&target)?;
        let file = target.join(name);
        let bytes = std::fs::read(dl.path_of(asset))?;
        let actual: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
        ensure!(actual == *digest, "Invalid ACE-Step plugin: {name}");
        std::fs::write(file, bytes)?;
    }
    Ok(dir)
}

#[test]
fn changed_ace_plugin_is_rejected_and_staging_is_removed() {
    let root = tempfile::tempdir().unwrap();
    let dl = downloads::Downloader::new(root.path().to_owned());
    let (solver, _) = Family::Ace.assets().into_iter()
        .find(|(asset, _)| asset.marker == "euler.lua").unwrap();
    let path = dl.path_of(solver);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, vec![b' '; solver.bytes as usize]).unwrap();
    assert!(ace_plugins(&dl).unwrap_err().to_string().contains("Invalid ACE-Step plugin: euler.lua"));
    assert!(root.path().read_dir().unwrap().all(|file|
        !file.unwrap().file_name().to_string_lossy().starts_with("ace-plugins-")));
}

fn check_yue_tag_support(body: &Value, props: &Value) -> anyhow::Result<()> {
    ensure!(
        body["plan_follow_tags"] != true || props["plan_follow_tags"] == true,
        "This HOT-Step YuE2 server does not support plan_follow_tags. Update the server or disable section planning from lyrics tags."
    );
    Ok(())
}

#[test]
fn yue_tag_planning_requires_explicit_server_support_only_when_enabled() {
    let old_server = serde_json::json!({"synth_ready":true});
    check_yue_tag_support(&serde_json::json!({}), &old_server).unwrap();
    check_yue_tag_support(&serde_json::json!({"plan_follow_tags":false}), &old_server).unwrap();

    let body = serde_json::json!({"plan_follow_tags":true});
    let error = check_yue_tag_support(&body, &old_server).unwrap_err();
    assert!(error.to_string().contains("plan_follow_tags"));
    for value in [Value::Bool(false), Value::from("true"), Value::from(1)] {
        assert!(check_yue_tag_support(&body, &serde_json::json!({"plan_follow_tags":value})).is_err());
    }
    check_yue_tag_support(&body, &serde_json::json!({"plan_follow_tags":true})).unwrap();
}

async fn render(
    exe: &FsPath,
    models: &FsPath,
    body: Value,
    stop: &AtomicBool,
    family: Family,
    plugins: Option<&FsPath>,
    device: hotstep_runtime::LaunchDevice,
) -> anyhow::Result<Vec<u8>> {
    let prefix = match family {
        Family::MiniMax => "/mm3",
        Family::Ace => "",
        Family::Yue => "/yue2",
    };
    let mut command = tokio::process::Command::new(exe);
    command.arg("--models").arg(models);
    if let Some(root) = plugins {
        command.arg("--user-plugins").arg(root);
    }
    let (_child, http, url, props) = hotstep_runtime::start_server(
        exe, command, "HOT-Step", &format!("{prefix}/props"), stop, device,
    ).await?;
    if matches!(family, Family::MiniMax | Family::Yue) {
        ensure!(
            props["synth_ready"] == true,
            "HOT-Step {} weights are incompatible.", family.name()
        );
    }
    if matches!(family, Family::Yue) {
        check_yue_tag_support(&body, &props)?;
    }
    let accepted = hotstep_runtime::json_response(
        http.post(format!("{url}{prefix}/synth"))
            .json(&body)
            .send()
            .await?,
    )
    .await?;
    let id = accepted["id"]
        .as_str()
        .or_else(|| accepted["job_id"].as_str())
        .filter(|id| !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .context("HOT-Step did not return a valid job ID")?;
    let job_route = if matches!(family, Family::MiniMax) { "/mm3/job" } else { "/job" };
    let deadline = Instant::now() + Duration::from_secs(1800);
    loop {
        ensure!(!stop.load(Ordering::SeqCst), "Stopped.");
        ensure!(Instant::now() < deadline, "HOT-Step generation timed out.");
        let state = hotstep_runtime::json_response(
            http.get(format!("{url}{job_route}"))
                .query(&[("id", id)])
                .send()
                .await?,
        )
        .await?;
        match state["status"].as_str() {
            Some("done" | "completed") => break,
            Some("failed" | "error" | "cancelled") => {
                anyhow::bail!("HOT-Step generation failed: {state}")
            }
            _ => tokio::time::sleep(Duration::from_millis(300)).await,
        }
    }
    ensure!(!stop.load(Ordering::SeqCst), "Stopped.");
    let (result, query) = match family {
        Family::MiniMax => ("/mm3/take", [("id", id), ("take", "0")]),
        Family::Ace | Family::Yue => ("/job", [("id", id), ("result", "1")]),
    };
    let response = http
        .get(format!("{url}{result}"))
        .query(&query)
        .send()
        .await?
        .error_for_status()?;
    Ok(response.bytes().await?.to_vec())
}
