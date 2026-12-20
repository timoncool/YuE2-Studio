//! HOT-Step's native MuLaCover job, conditioned by the selected song's lead sheet.
use super::*;
use crate::{hotstep_cover_assets as assets, hotstep_cover_rolls as rolls};
use crate::hotstep_generation::{self, Family};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

pub(super) const ENGINE: &str = "hotstep";
pub(super) const PROFILE: &str = "heartmula-mulacover";
const MODEL: &str = "MuLaCover";
const INSTALL_SCOPE: &str = "hotstep-mulacover";

fn install_scope(model: &str) -> Option<&str> {
    match model {
        PROFILE => Some(INSTALL_SCOPE),
        crate::hotstep_sa3::PROFILE => Some(crate::hotstep_sa3::INSTALL_SCOPE),
        crate::hotstep_heartmula::PROFILE => Some(crate::hotstep_heartmula::SCOPE),
        hotstep_generation::PROFILE | hotstep_generation::ACE_PROFILE | hotstep_generation::YUE_PROFILE => Some(model),
        _ => None,
    }
}

pub(super) async fn cancel_install(
    State(state): State<AppState>,
    Json(request): Json<audio_cpp_music::InstallModel>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if let Some(profile) = music_recipes::find(ENGINE, &request.model) {
        return Ok(profile.cancel(&state).await);
    }
    let scope = install_scope(&request.model)
        .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "Unknown managed HOT-Step model.".into()))?;
    let shared = state.engine_runtime.downloader().cancel_for(scope).await;
    let local = downloader(&state).cancel_for(scope).await;
    Ok(Json(serde_json::json!({"cancelled": shared || local})))
}

fn runtime_supported(server: bool, managed_revision: Option<&str>) -> bool {
    server || managed_revision.is_some()
}

#[cfg(test)]
mod install_tests {
    use super::*;

    fn lead_sheet() -> String {
        let [voice, instrument] = crate::score::abc::VOICE_LINES;
        format!(
            "X:1\nT:\nM:4/4\nL:1/4\nQ:1/4=120\n{voice}\n{instrument}\nK:C\nV: Vocal\n\"C\"C E G c|\nV: Ins\nZ|\n"
        )
    }

    #[test]
    fn payload_requires_style_tags_before_parsing_abc() {
        for style in ["", " \t\u{2003}\n"] {
            let request = CreateMusicJobRequest {
                style: style.into(),
                lyrics: "Verse".into(),
                ..CreateMusicJobRequest::default()
            };
            let error = payload(&request, "invalid ABC").unwrap_err();
            assert!(error.to_string().contains("style tags"));
        }
    }

    #[test]
    fn payload_trims_only_outer_tag_whitespace_and_allows_empty_lyrics() {
        let request = CreateMusicJobRequest {
            style: "\u{2003}рок,  блюз \n".into(),
            seed: Some(42),
            ..CreateMusicJobRequest::default()
        };
        let body = payload(&request, &lead_sheet()).unwrap();
        assert_eq!(body["tags"], "рок,  блюз");
        assert_eq!(body["lyrics"], "");
        assert_eq!(body["seed"], 42);
    }

    #[test]
    fn payload_limits_utf8_bytes_and_preserves_lyric_paragraphs() {
        let tags = "я".repeat(2048);
        let mut request = CreateMusicJobRequest {
            style: format!(" {tags} "),
            lyrics: format!(" {}\n\nя ", "я".repeat(16381)),
            ..CreateMusicJobRequest::default()
        };
        assert_eq!(request.lyrics.len(), 32768);
        let body = payload(&request, &lead_sheet()).unwrap();
        assert_eq!(body["tags"], tags);
        assert_eq!(body["lyrics"], request.lyrics);

        request.lyrics.push('!');
        let error = payload(&request, "invalid ABC").unwrap_err();
        assert!(error.to_string().contains("lyrics to 32768"));

        request.lyrics.clear();
        request.style = format!("{tags}!");
        let error = payload(&request, "invalid ABC").unwrap_err();
        assert!(error.to_string().contains("style tags to 4096"));
    }

    #[test]
    fn mulacover_requires_a_discovered_server_or_supported_runtime() {
        assert!(!runtime_supported(false, None));
        assert!(runtime_supported(true, None));
        assert!(runtime_supported(false, Some("known")));
    }

    #[test]
    fn model_cancel_targets_the_install_scope() {
        assert_eq!(install_scope(PROFILE), Some(INSTALL_SCOPE));
        assert_eq!(install_scope(hotstep_generation::ACE_PROFILE), Some(hotstep_generation::ACE_PROFILE));
        assert_eq!(install_scope(crate::hotstep_sa3::PROFILE), Some(crate::hotstep_sa3::INSTALL_SCOPE));
        assert_eq!(install_scope("midi"), None);
    }
}

fn downloader(state: &AppState) -> Arc<downloads::Downloader> {
    state.hotstep_cover.clone()
}

pub(super) async fn profiles(State(state): State<AppState>) -> Json<Value> {
    let downloader = downloader(&state);
    let resolved = assets::Server::resolve(&state).await;
    let error = resolved.as_ref().err().map(ToString::to_string);
    let runtime = resolved.unwrap_or_default();
    let server = runtime.ready(&state);
    let missing_assets = assets::missing(&downloader, &runtime);
    let mut missing: Vec<_> = missing_assets
        .iter()
        .map(|asset| asset.label)
        .collect();
    if !server {
        missing.push("HOT-Step server");
    }
    let download = assets::progress(&state, INSTALL_SCOPE).await;
    let installing = download.as_ref().is_some_and(|progress| !progress.done);
    let mut catalogue = serde_json::json!({
        "engine": ENGINE, "engine_installed": server, "runtime_error": error,
        "profiles": [{"id": PROFILE, "label": "MuLaCover · HOT-Step · BF16", "ready": missing.is_empty(), "missing": missing,
            "missing_bytes": missing_assets.iter().filter(|a| a.kind == downloads::AssetKind::Model).map(|a| a.bytes).sum::<u64>() + runtime.missing_bytes(&state), "installing": installing, "download": download,
            "install_path": runtime_supported(server, runtime.revision.as_deref()).then_some("/v1/music/native/hotstep/install")},
            crate::hotstep_sa3::profile(&state, &runtime).await, crate::hotstep_heartmula::profile(&state, &runtime).await,
            hotstep_generation::profile(&state, &runtime, Family::MiniMax).await,
            hotstep_generation::profile(&state, &runtime, Family::Ace).await,
            hotstep_generation::profile(&state, &runtime, Family::Yue).await]
    });
    catalogue["profiles"].as_array_mut().unwrap().extend(music_recipes::profiles(&state, ENGINE).await);
    Json(catalogue)
}

pub(super) async fn install(
    State(state): State<AppState>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let downloader = downloader(&state);
    let runtime = assets::prepare(&state, INSTALL_SCOPE).await?;
    let missing = assets::missing(&downloader, &runtime);
    downloader
        .install_all(INSTALL_SCOPE, &missing)
        .await
        .map_err(|error| api_error(StatusCode::SERVICE_UNAVAILABLE, format!("{error:#}")))?;
    Ok(Json(
        serde_json::json!({"ready": runtime.ready(&state) && assets::missing(&downloader, &runtime).is_empty()}),
    ))
}

fn payload(request: &CreateMusicJobRequest, abc: &str) -> anyhow::Result<Value> {
    let tags = request.style.trim();
    anyhow::ensure!(
        !tags.is_empty(),
        "Enter style tags for HOT-Step MuLaCover."
    );
    anyhow::ensure!(
        tags.len() <= 4096,
        "Shorten the MuLaCover style tags to 4096 UTF-8 bytes or fewer."
    );
    anyhow::ensure!(
        request.lyrics.len() <= 32768,
        "Shorten the MuLaCover lyrics to 32768 UTF-8 bytes or fewer."
    );
    let duration = request.duration_seconds.unwrap_or(20.0);
    let steps = request.steps.unwrap_or(10);
    let seed = request.seed.unwrap_or(1234);
    let cfg = request.cfg_scale.unwrap_or(1.5);
    anyhow::ensure!(
        (1.0..=300.0).contains(&duration),
        "HOT-Step cover duration must be between 1 and 300 seconds."
    );
    anyhow::ensure!(seed >= 0, "The HOT-Step seed must be nonnegative.");
    anyhow::ensure!(steps > 0, "The HOT-Step codec needs at least one step.");
    anyhow::ensure!(
        cfg.is_finite() && cfg > 0.0,
        "The HOT-Step guidance scale must be positive."
    );
    let rolls = rolls::from_abc(abc)?;
    Ok(serde_json::json!({
        "variant": MODEL, "lyrics": request.lyrics, "tags": tags, "seed": seed,
        "duration_s": duration.round(), "cfg_scale": cfg, "codec_steps": steps, "rolls": rolls,
    }))
}

pub(super) async fn submit(
    state: AppState,
    request: CreateMusicJobRequest,
    model: String,
    attempt: u32,
) -> (StatusCode, Json<MusicJob>) {
    let submitted = std::time::Instant::now();
    let reject = |status, reason: String| {
        (
            status,
            Json(failed_request_job(request.clone(), ENGINE.into(), reason)),
        )
    };
    if model != PROFILE {
        return reject(
            StatusCode::BAD_REQUEST,
            "Choose the HOT-Step MuLaCover profile.".into(),
        );
    }
    let Some(source) = request.cover_of.as_deref() else {
        return reject(
            StatusCode::BAD_REQUEST,
            "Choose the original song from the library.".into(),
        );
    };
    let original = match cover_source(&state.library, source, attempt > 0) {
        Ok(song) => song,
        Err((status, reason)) => return reject(status, reason),
    };
    if !state
        .library
        .media_path_for_song(&original)
        .is_some_and(|path| path.is_file())
    {
        return reject(
            StatusCode::BAD_REQUEST,
            "The original song has no audio.".into(),
        );
    }
    let abc = request
        .abc
        .as_deref()
        .or_else(|| original.generation_settings["abc"].as_str())
        .unwrap_or_default();
    let body = match payload(&request, abc) {
        Ok(body) => body,
        Err(error) => return reject(StatusCode::BAD_REQUEST, format!("{error:#}")),
    };
    let format = request.output_format.as_deref().unwrap_or("flac");
    if let Err(error) = validate_output_format(format) {
        return reject(StatusCode::BAD_REQUEST, error);
    }
    let downloader = downloader(&state);
    let runtime = match assets::Server::resolve(&state).await {
        Ok(value) => value,
        Err(error) => return reject(StatusCode::SERVICE_UNAVAILABLE, error.to_string()),
    };
    if !runtime.ready(&state) || !assets::missing(&downloader, &runtime).is_empty() {
        return reject(
            StatusCode::SERVICE_UNAVAILABLE,
            "Install the HOT-Step runtime and MuLaCover weights in Create.".into(),
        );
    }
    let device = match runtime.launch_device(&state).await {
        Ok(device) => device,
        Err(error) => return reject(StatusCode::SERVICE_UNAVAILABLE, error.to_string()),
    };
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
            "Wait for active generation or training to finish.".into(),
        );
    }
    if let Err(error) = state.ace_runtime.stop().await {
        return reject(StatusCode::CONFLICT, format!("ACE-Step is busy: {error:#}"));
    }
    state.minimax.stop().await;
    evict_kept_models(&state, "before HOT-Step cover generation").await;
    let job = MusicJob {
        derived: Some(derivation(
            &original,
            "cover",
            serde_json::json!({"model": MODEL}),
        )),
        id: format!("hotstep-{}", uuid_suffix()),
        client_ref: request.client_ref.clone(),
        submitted_at: unix_millis(),
        engine_id: ENGINE.into(),
        cover_prompt: request.cover_prompt.clone(),
        title: Some(titled(&request, &state.adapters)),
        status: MusicJobStatus::Running,
        dispatch: MusicJobDispatch::Local,
        phase: MusicJobPhase::Running,
        style: request.style.clone(),
        lyrics: request.lyrics.clone(),
        duration_seconds: body["duration_s"].as_f64().unwrap_or_default(),
        generation_settings: serde_json::json!({
            "music_source":request.music_source, "family":"mulacover", "profile_id": PROFILE,
            "quantization":"LM BF16 / Flow Q8_0", "runtime_revision": runtime.revision,
            "cover_of":source, "abc":abc, "roll_version":1, "roll_length":body["rolls"]["length"],
            "duration_seconds":body["duration_s"], "steps":body["codec_steps"], "seed":body["seed"],
            "guidance_scale":body["cfg_scale"], "output_format":format,
        }),
        song: None,
        songs: vec![],
        message: "MuLaCover is generating through HOT-Step.".into(),
        code: None,
        params: None,
        playlist_id: request.playlist_id.clone(),
        laid: None,
        card_memory_short: false,
        tracks_asked: None,
    };
    let mut stored = serde_json::json!(request);
    stored["abc"] = Value::String(abc.into());
    if let Err(error) = state
        .library
        .save_music_job(&stored_job(&job, stored, attempt))
    {
        return reject(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    let stop = Arc::new(AtomicBool::new(false));
    state
        .audio_cpp_music_stops
        .write()
        .await
        .insert(job.id.clone(), stop.clone());
    state.jobs.write().await.insert(job.id.clone(), job.clone());
    let accepted = job.clone();
    let exe = runtime.path.expect("readiness checks the executable");
    let directory = assets::model_folder(&downloader);
    let format = format.to_owned();
    tokio::spawn(async move {
        let _lease = lease;
        let outcome = match render(&exe, &directory, body, &stop, false, device).await {
            Ok(wav) => tokio::task::spawn_blocking(move || {
                native_music_jobs::shape_output(wav, &format, None, (0.0, 0.0))
            })
            .await
            .context("HOT-Step output worker stopped")
            .and_then(|result| result),
            Err(error) => Err(error),
        };
        audio_cpp_music::complete_local(&state, &job.id, MODEL, PROFILE, "hotstep.mulacover", submitted, outcome).await;
        state.audio_cpp_music_stops.write().await.remove(&job.id);
    });
    (StatusCode::ACCEPTED, Json(accepted))
}

use crate::hotstep_runtime::json_response;

pub(super) async fn render(
    exe: &std::path::Path,
    models: &std::path::Path,
    request: Value,
    stop: &AtomicBool,
    synth: bool,
    device: crate::hotstep_runtime::LaunchDevice,
) -> anyhow::Result<Vec<u8>> {
    let (_child, http, url, props) =
        crate::hotstep_runtime::start_on(exe, models, "/heartmula/props", stop, device).await?;
    anyhow::ensure!(
        props[if synth { "synth_ready" } else { "cover_ready" }] == true,
        "HOT-Step HeartMuLa profile is unavailable: {}",
        props["cover_error"]
    );
    let route = if synth { "synth" } else { "cover" };
    let accepted = json_response(
        http.post(format!("{url}/heartmula/{route}?format=wav16"))
            .json(&request)
            .send()
            .await?,
    )
    .await?;
    let id = accepted["id"]
        .as_str()
        .filter(|id| !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .context("HOT-Step returned no valid job ID.")?;
    loop {
        anyhow::ensure!(!stop.load(Ordering::SeqCst), "Stopped.");
        let job = json_response(
            http.get(format!("{url}/heartmula/job"))
                .query(&[("id", id)])
                .send()
                .await?,
        )
        .await?;
        match job["status"].as_str() {
            Some("done") => {
                if synth && request["adapter"].is_string() {
                    anyhow::ensure!(job["pick"]["adapter"].as_str().zip(request["adapter"].as_str()).is_some_and(|(actual, expected)|
                        std::path::Path::new(actual) == std::path::Path::new(expected)),
                        "HOT-Step did not report the requested HeartMuLa adapter.");
                }
                break;
            },
            Some("queued" | "running" | "pending") => {}
            _ => anyhow::bail!("HOT-Step cover failed: {job}"),
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    let audio = http
        .get(format!("{url}/job"))
        .query(&[("id", id), ("result", "1")])
        .send()
        .await?
        .error_for_status()?
        .bytes()
        .await?;
    anyhow::ensure!(
        audio.starts_with(b"RIFF"),
        "HOT-Step returned no WAV audio."
    );
    Ok(audio.to_vec())
}
