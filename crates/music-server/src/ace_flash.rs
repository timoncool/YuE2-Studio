//! Isolated official ACE Music V1 Flash runtime. Never replace the shared
//! audio.cpp binary or download unverified executable code.
use super::*;
use std::{path::{Path, PathBuf}, sync::{Mutex, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};
use serde_json::json;

pub(super) const MODEL: &str = "ace_music_flash";
pub(super) const NAME: &str = "ACE Music V1 Flash";
pub(super) const PROFILE: &str = "official-v0.1.1";
const LICENSE: &str = "https://huggingface.co/ACE-Music/ACE-Music-V1-Flash/blob/main/LICENSE";
const VERSION: &str = "v0.1.1";
const GGUF_REVISION: &str = "9ab4e8fcc2805b9525dfe24807c79d0b76e9cf58";
const GGUF_PACKAGE: &str = "https://huggingface.co/audio-cpp/ACE-Music-V1-Flash-GGUF";
const GGUF_WEIGHT_REVISION: &str = "64e7b49ec800af688b0c7d7670d9274eb51fd8ec";
#[derive(Clone, Copy)]
pub(super) struct Gguf {
    pub id: &'static str,
    pub label: &'static str,
    pub quant: &'static str,
    file: &'static str,
    bytes: u64,
    sha: &'static str,
}
const GGUF: [Gguf; 3] = [
    Gguf { id: "ace_music_flash_q8", label: "GGUF Q8_0", quant: "Q8_0", file: "ace-music-v1-flash-q8_0.gguf", bytes: 6772986560, sha: "ba4214d5165a7868c36971936d96da79d521d120c6bbadaa79bf7952400ea485" },
    Gguf { id: "ace_music_flash_q4", label: "GGUF Q4_0", quant: "Q4_0", file: "ace-music-v1-flash-q4_0.gguf", bytes: 4889678528, sha: "6c29a9a25f1f4f4d303f36437f0a7055d4ecffcedb7d6a8885d61370fb66b9b3" },
    Gguf { id: "ace_music_flash_f16", label: "GGUF F16", quant: "F16", file: "ace-music-v1-flash-f16.gguf", bytes: 10301629120, sha: "cc6ab39500275742269dd358fd52e9b02daf8dd08facd5465b8a8ee8ff0efb86" },
];
pub(super) fn gguf(id: &str) -> Option<Gguf> { GGUF.iter().copied().find(|v| v.id == id) }
fn gguf_root(root: &Path) -> PathBuf { root.join("ace-music-flash").join("gguf") }
fn gguf_exe(dir: &Path) -> PathBuf {
    dir.join("source/build/windows-cuda-release/bin/audiocpp_cli.exe")
}
fn gguf_weights_ready(dir: &Path, model: Gguf) -> bool {
    std::fs::metadata(dir.join(model.file)).is_ok_and(|m| m.is_file() && m.len() == model.bytes)
        && std::fs::read_to_string(dir.join(format!("{}.verified", model.file))).is_ok_and(|s| s == model.sha)
}
fn gguf_runtime_ready(dir: &Path) -> bool {
    gguf_exe(dir).is_file() && std::fs::read_to_string(dir.join("build.ok")).is_ok_and(|s| s == GGUF_REVISION)
}
static GGUF_INSTALL: Mutex<Option<(&'static str, Installation)>> = Mutex::new(None);

pub(super) fn gguf_catalog(root: Option<&Path>) -> Vec<Value> {
    let supported = cfg!(all(windows, target_arch = "x86_64")) && hardware::hardware().card_cuda.is_some();
    let status = GGUF_INSTALL.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let other_busy = status.as_ref().is_some_and(|(_, s)| s.stop.is_some());
    GGUF.iter().copied().map(|model| {
        let install = status.as_ref().filter(|(id, _)| *id == model.id).map(|(_, s)| s);
        let busy = install.is_some_and(|s| s.stop.is_some());
        let weights = root.is_some_and(|r| gguf_weights_ready(&gguf_root(r), model));
        let runtime = root.is_some_and(|r| gguf_runtime_ready(&gguf_root(r)));
        let mut missing = Vec::new();
        if !supported { missing.push("Windows x64 NVIDIA CUDA"); }
        if !runtime { missing.push("Private audio.cpp source build (Git, CMake, MSVC and CUDA Toolkit required)"); }
        if !weights { missing.push(model.file); }
        json!({
            "id": model.id, "name": format!("{NAME} {}", model.label), "profile_id": model.label, "quantization": model.quant,
            "ready": supported && runtime && weights && !busy, "status": "experimental", "missing": missing,
            "requires": ["style"], "output_formats": ["flac","mp3","wav32"], "bytes": model.bytes,
            "missing_bytes": if weights { 0 } else { model.bytes },
            "installable": supported && root.is_some() && (!other_busy || busy), "installing": busy,
            "install_path": "/v1/music/audio-cpp/models/install",
            "license_url": format!("{GGUF_PACKAGE}/blob/main/LICENSE"), "package_url": GGUF_PACKAGE,
            "model_directory": "ace-music-flash/gguf", "duration_seconds":{"min":1,"max":600},
            "download": install.map(|s| json!({"asset_id":model.id,"scope":model.id,
                "downloaded_bytes": if s.stage == "model_download" { s.archive_bytes } else { 0 },
                "total_bytes": if s.stage == "model_download" { model.bytes } else { 0 },
                "stage":s.stage,"elapsed_seconds":s.started.map(|t| t.elapsed().as_secs()),"done":s.done,"error":s.error}))
        })
    }).collect()
}
pub(super) fn cancel_gguf(model: Gguf) -> bool {
    GGUF_INSTALL.lock().unwrap_or_else(std::sync::PoisonError::into_inner).as_ref()
        .filter(|(id, _)| *id == model.id).and_then(|(_, s)| s.stop.as_ref())
        .is_some_and(|stop| { stop.store(true, Ordering::SeqCst); true })
}
pub(super) fn install_gguf(model: Gguf, accepted: bool) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if !accepted { return Err(api_error(StatusCode::BAD_REQUEST, "Accept the ACE Music Community License before downloading.".into())); }
    if !cfg!(all(windows, target_arch = "x86_64")) || hardware::hardware().card_cuda.is_none() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Experimental GGUF build requires Windows x64 with NVIDIA CUDA.".into()));
    }
    let root = studio_data_root().ok_or_else(|| api_error(StatusCode::SERVICE_UNAVAILABLE, "Studio data folder unavailable.".into()))?;
    let dir = gguf_root(&root);
    let mut slot = GGUF_INSTALL.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some((id, s)) = slot.as_ref().filter(|(_, s)| s.stop.is_some()) {
        if *id == model.id { return Ok(Json(json!({"installing":true}))); }
        return Err(api_error(StatusCode::CONFLICT, "Finish or cancel the other GGUF install first.".into()));
    }
    if gguf_runtime_ready(&dir) && gguf_weights_ready(&dir, model) { return Ok(Json(json!({"ready":true}))); }
    let stop = Arc::new(AtomicBool::new(false));
    *slot = Some((model.id, Installation { stop:Some(stop.clone()), error:None, done:false, stage:"runtime_setup", archive_bytes:0, started:Some(Instant::now()) }));
    tokio::spawn(async move {
        let cancel = stop.clone();
        let result = tokio::task::spawn_blocking(move || platform::setup_gguf(&dir, model, &stop)).await.context("GGUF installer stopped").and_then(|r| r);
        let mut slot = GGUF_INSTALL.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some((_, s)) = slot.as_mut() {
            s.stop = None;
            s.done = result.is_ok();
            s.error = if cancel.load(Ordering::SeqCst) { Some("cancelled".into()) } else { result.err().map(|e| format!("{e:#}")) };
        }
    });
    Ok(Json(json!({"installing":true,"started":true})))
}
const ARCHIVE: &str = "https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/download/v0.1.1/acemusic-windows-amd64.zip";
const ARCHIVE_BYTES: usize = 4_141_684;
const ARCHIVE_SHA: &str = "1e0a8d0fa4d1ea898d297ab88a7daf48e61bb10fc186f991f806470c2fba3eaa";

#[derive(Default)]
struct Installation {
    stop: Option<Arc<AtomicBool>>,
    error: Option<String>,
    done: bool,
    stage: &'static str,
    archive_bytes: u64,
    started: Option<Instant>,
}
static INSTALL: Mutex<Installation> = Mutex::new(Installation { stop: None, error: None, done: false, stage: "idle", archive_bytes: 0, started: None });

#[cfg(all(windows, target_arch = "x86_64"))]
fn install_stage(stage: &'static str) {
    INSTALL.lock().unwrap_or_else(std::sync::PoisonError::into_inner).stage = stage;
}

// Count only regular files, not links or junctions. This is a disk usage
// observation, not a network transfer count (files may already exist).
fn model_bytes_on_disk(dir: &Path) -> u64 {
    let mut bytes = 0u64;
    let mut pending = vec![dir.to_path_buf()];
    while let Some(folder) = pending.pop() {
        if let Ok(entries) = std::fs::read_dir(folder) {
            for entry in entries.flatten() {
                let Ok(kind) = entry.file_type() else { continue };
                if kind.is_symlink() { continue; }
                if kind.is_dir() { pending.push(entry.path()); }
                else if kind.is_file() {
                    if let Ok(meta) = entry.metadata() { bytes = bytes.saturating_add(meta.len()); }
                }
            }
        }
    }
    bytes
}


fn directory(root: &Path) -> PathBuf { root.join("ace-music-flash").join(VERSION) }
fn has_weights(dir: &Path) -> bool {
    dir.join("config.json").is_file() && std::fs::read_dir(dir).is_ok_and(|entries| {
        entries.filter_map(Result::ok).any(|entry| {
            entry.path().extension().is_some_and(|ext| ext == "safetensors")
                && entry.metadata().is_ok_and(|meta| meta.is_file() && meta.len() > 1024)
        })
    })
}

fn model_files_present(dir: &Path) -> bool {
    let models = dir.join("models");
    has_weights(&models.join("dit")) && has_weights(&models.join("decoder"))
        && std::fs::read_dir(&models).is_ok_and(|entries| entries.filter_map(Result::ok).any(|entry| {
            entry.file_name().to_string_lossy().starts_with("lm") && has_weights(&entry.path())
        }))
        && dir.join("runtime").is_dir()
}

fn installed(dir: &Path) -> bool {
    dir.join("acemusic.exe").is_file() && std::fs::read_to_string(dir.join("setup.ok")).is_ok_and(|version| version == VERSION)
        && model_files_present(dir)
}

pub(super) fn catalog(root: Option<&Path>) -> Value {
    let (busy, stage, archive_bytes, elapsed_seconds, done, error) = {
        let status = INSTALL.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        (status.stop.is_some(), status.stage, status.archive_bytes, status.started.map(|s| s.elapsed().as_secs()), status.done, status.error.clone())
    };
    let observed_bytes = if busy { root.map(|r| model_bytes_on_disk(&directory(r).join("models"))).unwrap_or(0) } else { 0 };
    let log_age_seconds = if busy {
        let log = match stage { "runtime_setup" => Some("setup.log"), "model_download" => Some("download.log"), _ => None };
        root.zip(log).and_then(|(r, log)| std::fs::metadata(directory(r).join(log)).ok())
            .and_then(|m| m.modified().ok()).and_then(|t| t.elapsed().ok()).map(|d| d.as_secs())
    } else { None };
    let supported = cfg!(all(windows, target_arch = "x86_64")) && hardware::hardware().card_cuda.is_some();
    let ready = supported && !busy && root.is_some_and(|root| installed(&directory(root)));
    let missing = if !supported { vec!["Windows x64 with NVIDIA CUDA GPU"] }
        else if ready { vec![] } else { vec!["Official Flash runtime and models"] };
    json!({
        "id": MODEL, "name": NAME, "profile_id": PROFILE, "quantization": "Automatic",
        "ready": ready, "status": "experimental", "missing": missing,
        "requires": ["style"], "output_formats": ["flac", "mp3", "wav32"],
        "bytes": 0, "missing_bytes": 0,
        "installable": supported && root.is_some(), "installing": busy,
        "install_path": "/v1/music/audio-cpp/models/install",
        "license_url": LICENSE, "package_url": "https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/tag/v0.1.1",
        "model_directory": "ace-music-flash/v0.1.1/models",
        "duration_seconds": {"min": 1, "max": 600},
        "download": if busy || done || error.is_some() { json!({
            "asset_id": MODEL, "scope": MODEL,
            "downloaded_bytes": if stage == "archive" { archive_bytes } else { 0 },
            "total_bytes": if stage == "archive" { ARCHIVE_BYTES as u64 } else { 0 },
            "stage": stage, "elapsed_seconds": elapsed_seconds, "model_bytes_on_disk": observed_bytes,
            "log_age_seconds": log_age_seconds,
            "done": done, "error": error
        }) } else { Value::Null }
    })
}

pub(super) fn cancel_install() -> bool {
    let status = INSTALL.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    status.stop.as_ref().is_some_and(|stop| { stop.store(true, Ordering::SeqCst); true })
}

pub(super) fn install(accepted: bool) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if !accepted {
        return Err(api_error(StatusCode::BAD_REQUEST, "Accept the ACE Music V1 Flash Community License before installation.".into()));
    }
    if !cfg!(all(windows, target_arch = "x86_64")) || hardware::hardware().card_cuda.is_none() {
        return Err(api_error(StatusCode::BAD_REQUEST, "This initial Flash integration supports Windows x64 with NVIDIA CUDA.".into()));
    }
    let root = studio_data_root().ok_or_else(|| api_error(StatusCode::SERVICE_UNAVAILABLE, "Studio data folder unavailable.".into()))?;
    let dir = directory(&root);
    let mut status = INSTALL.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if status.stop.is_some() { return Ok(Json(json!({"started":false,"installing":true}))); }
    if installed(&dir) { return Ok(Json(json!({"ready":true,"installing":false}))); }
    let stop = Arc::new(AtomicBool::new(false));
    *status = Installation { stop: Some(stop.clone()), error: None, done: false, stage: "archive", archive_bytes: 0, started: Some(Instant::now()) };
    tokio::spawn(async move {
        let cancel = stop.clone();
        let outcome = tokio::task::spawn_blocking(move || platform::setup(&dir, &stop)).await
            .context("Flash setup task stopped").and_then(|result| result);
        let mut status = INSTALL.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        status.stop = None;
        status.done = outcome.is_ok();
        status.error = if cancel.load(Ordering::SeqCst) { Some("cancelled".into()) }
            else { outcome.err().map(|error| format!("{error:#}")) };
    });
    Ok(Json(json!({"started":true,"installing":true})))
}

/// Loaded Flash workers belong exclusively to Studio. Only idle workers are
/// cached, so evicting cannot kill a song that holds the engine-use lease.
pub(super) fn unload() { platform::unload(); }

pub(super) fn resident() -> bool { platform::resident() }

pub(super) async fn load(state: &AppState, stop: Arc<AtomicBool>) -> anyhow::Result<()> {
    let root = studio_data_root().context("Studio data folder unavailable")?;
    let dir = directory(&root);
    anyhow::ensure!(installed(&dir), "Install ACE Music V1 Flash before loading.");
    state.ace_runtime.stop().await?;
    state.minimax.stop().await;
    state.acpp.evict_idle_card_music();
    evict_native_kept_models(state, "before ACE Music V1 Flash").await;
    state.assistant_runtime.stop().await;
    tokio::task::spawn_blocking(move || platform::load(&dir, &stop))
        .await.context("Flash load task stopped")?
}

const TEXT_LIMIT: usize = 4096;
const EXPERIMENTAL_TEXT_LIMIT: usize = 8192;

fn submitted_lyrics(request: &CreateMusicJobRequest) -> &str {
    if request.instrumental_only == Some(true) { "" } else { request.lyrics.trim() }
}

fn validate(request: &CreateMusicJobRequest) -> anyhow::Result<i64> {
    anyhow::ensure!(!request.style.trim().is_empty(), "ACE Music V1 Flash needs a style description.");
    let characters = request.style.trim().chars().count() + submitted_lyrics(request).chars().count();
    let limit = if request.flash_extended_text == Some(true) { EXPERIMENTAL_TEXT_LIMIT } else { TEXT_LIMIT };
    anyhow::ensure!(characters <= limit,
        "ACE Music V1 Flash allows {limit} characters for style and lyrics combined in this mode. You have {characters}; shorten by {} characters.", characters.saturating_sub(limit));
    anyhow::ensure!(request.duration_seconds.is_none_or(|v| (1.0..=600.0).contains(&v)), "Flash duration must be 1–600 seconds.");
    let score = request.abc.as_deref().unwrap_or("").trim();
    anyhow::ensure!(score.len() <= 65536, "Flash cover score is too long.");
    anyhow::ensure!(request.cover_of.is_none() || !score.is_empty(), "Flash covers need an ABC score from the source song.");
    anyhow::ensure!(request.semantic_tokens.is_none() && request.artist_reference.is_none()
        && request.backing_song_id.is_none() && !request.abc_continue
        && request.adapters.is_empty() && request.rvc_after.is_none() && !request.vocals_only
        && request.steps.is_none() && request.cfg_scale.is_none() && request.lm_seed.is_none()
        && request.lm_batch_size.is_none_or(|n| n == 1) && request.synth_batch_size.is_none_or(|n| n == 1),
        "Flash supports one song per request with style, lyrics, duration, seed and an optional complete ABC score.");
    let seed = request.seed.filter(|seed| *seed >= 0).unwrap_or_else(drawn_seed);
    anyhow::ensure!(seed <= i64::from(u32::MAX), "Flash seed must fit in an unsigned 32-bit integer.");
    Ok(seed)
}

pub(super) async fn replay(state: AppState, song: library::Song, options: ReplayMusicJobRequest, attempt: u32)
    -> Result<(StatusCode, Json<MusicJob>), (StatusCode, Json<ApiError>)> {
    if options.extend_seconds.is_some() || options.solver.is_some() || options.steps.is_some() || options.synth_batch_size.is_some_and(|n| n != 1) {
        return Err(api_error(StatusCode::BAD_REQUEST, "Flash replay accepts seed and output overrides only.".into()));
    }
    let mut request: CreateMusicJobRequest = serde_json::from_value(song.generation_settings.clone())
        .map_err(|e| api_error(StatusCode::BAD_REQUEST, e.to_string()))?;
    let model = song.generation_settings["family"].as_str().filter(|id| *id == MODEL || gguf(id).is_some()).unwrap_or(MODEL);
    request.music_source = Some(MusicSource::AudioCpp { model: model.into() });
    request.style = song.caption.clone();
    request.lyrics = song.lyrics.clone();
    request.title = options.title.or_else(|| Some(song.title.clone()));
    request.client_ref = options.client_ref;
    request.seed = options.seed.or(request.seed);
    request.output_format = options.output_format.or(request.output_format);
    request.mp3_bitrate = options.mp3_bitrate.or(request.mp3_bitrate);
    Ok(submit(state, request, attempt, Some(derivation(&song, "replay", Value::Null))).await)
}

pub(super) async fn submit(state: AppState, mut request: CreateMusicJobRequest, attempt: u32, derived: Option<Value>)
    -> (StatusCode, Json<MusicJob>) {
    let reject = |status, reason: String| (status, Json(failed_request_job(request.clone(), audio_cpp_music::ENGINE.into(), reason)));
    let variant = match request.music_source.as_ref() { Some(MusicSource::AudioCpp { model }) => gguf(model), _ => None };
    let model = variant.map_or(MODEL, |v| v.id);
    let profile = variant.map_or(PROFILE, |v| v.label);
    if variant.is_some() && (request.cover_of.is_some() || request.abc.as_deref().is_some_and(|s| !s.trim().is_empty()) || request.flash_extended_text == Some(true)) {
        return reject(StatusCode::BAD_REQUEST, "This GGUF source build supports vocal and instrumental generation only. Use official Flash for covers and extended lyrics.".into());
    }
    if attempt == 0 && state.music_pair.manually_unloaded(&MusicSource::AudioCpp { model: model.into() }) {
        return reject(StatusCode::CONFLICT, "Load ACE Music V1 Flash before generating.".into());
    }
    let seed = match validate(&request) { Ok(seed) => seed, Err(e) => return reject(StatusCode::BAD_REQUEST, e.to_string()) };
    let derived = if let Some(id) = request.cover_of.as_deref() {
        match cover_source(&state.library, id, attempt > 0) {
            Ok(original) => Some(derivation(&original, "cover", json!({"engine":MODEL,"method":"abc-score"}))),
            Err((status, reason)) => return reject(status, reason),
        }
    } else { derived };
    let format = request.output_format.as_deref().unwrap_or("flac");
    if let Err(e) = validate_output_format(format) { return reject(StatusCode::BAD_REQUEST, e); }
    if let Some(bitrate) = request.mp3_bitrate && let Err(e) = validate_mp3_bitrate(bitrate) {
        return reject(StatusCode::BAD_REQUEST, e);
    }
    let Some(root) = studio_data_root() else { return reject(StatusCode::SERVICE_UNAVAILABLE, "Studio data folder unavailable.".into()); };
    let dir = if variant.is_some() { gguf_root(&root) } else { directory(&root) };
    let available = if let Some(v) = variant {
        gguf_runtime_ready(&dir) && gguf_weights_ready(&dir, v)
    } else {
        installed(&dir) && INSTALL.lock().unwrap_or_else(std::sync::PoisonError::into_inner).stop.is_none()
    };
    if !available {
        return reject(StatusCode::SERVICE_UNAVAILABLE, "Install ACE Music V1 Flash before generation.".into());
    }
    if !cfg!(all(windows, target_arch = "x86_64")) || hardware::hardware().card_cuda.is_none() {
        return reject(StatusCode::SERVICE_UNAVAILABLE, "Flash requires Windows x64 with an NVIDIA GPU in this version.".into());
    }
    let Ok(lease) = state.engine_use.clone().try_write_owned() else { return reject(StatusCode::CONFLICT, "The local music engine is busy.".into()); };
    if state.jobs.read().await.values().any(song_in_engine) || state.training.active_run().await.is_some() {
        return reject(StatusCode::CONFLICT, "Wait for active generation or training to finish.".into());
    }
    if let Err(e) = state.ace_runtime.stop().await { return reject(StatusCode::CONFLICT, e.to_string()); }
    state.minimax.stop().await;
    if variant.is_some() { unload(); }
    state.acpp.evict_idle_card_music();
    evict_native_kept_models(&state, "before ACE Music V1 Flash").await;
    state.assistant_runtime.stop().await;
    let bitrate = (format == "mp3").then(|| audio_post::encode::mp3_bitrate(request.mp3_bitrate.unwrap_or(DEFAULT_MP3_KBPS)));
    let settings = json!({
        "music_source": {"kind":"audio_cpp","model":model}, "family":model, "profile_id":profile,
        "backend": if variant.is_some() { "gguf-flash" } else { "official-flash" },
        "flash_memory_saver":request.flash_memory_saver, "seed":seed, "duration_seconds":request.duration_seconds,
        "output_format":format, "mp3_bitrate":request.mp3_bitrate,
        "instrumental_only":request.instrumental_only,
        "flash_extended_text":request.flash_extended_text,
        "abc":request.abc,
        "cover_of":request.cover_of,
        "fade_in":request.fade_in.unwrap_or_default().max(0.0), "fade_out":request.fade_out.unwrap_or_default().max(0.0)
    });
    let job = MusicJob {
        derived,
        id: format!("audio-cpp-flash-{}", uuid_suffix()), client_ref: request.client_ref.clone(),
        submitted_at: unix_millis(), engine_id: audio_cpp_music::ENGINE.into(),
        cover_prompt: None, title: Some(titled(&request, &state.adapters)),
        status: MusicJobStatus::Running, dispatch: MusicJobDispatch::Local, phase: MusicJobPhase::Preparing,
        style: request.style.clone(), lyrics: request.lyrics.clone(), duration_seconds: request.duration_seconds.unwrap_or_default(),
        generation_settings: settings, song: None, songs: vec![],
        message: format!("ACE Music V1 Flash: preparing {profile}."), code: None, params: None,
        playlist_id: request.playlist_id.clone(), laid: None, card_memory_short: false, tracks_asked: None,
    };
    request.seed = Some(seed);
    if let Err(e) = state.library.save_music_job(&stored_job(&job, json!(request), attempt)) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(failed_request_job(request, audio_cpp_music::ENGINE.into(), e.to_string())));
    }
    let stop = Arc::new(AtomicBool::new(false));
    state.audio_cpp_music_stops.write().await.insert(job.id.clone(), stop.clone());
    state.jobs.write().await.insert(job.id.clone(), job.clone());
    let accepted = job.clone();
    let worker_stop = stop.clone();
    let format = job.generation_settings["output_format"].as_str().unwrap_or("flac").to_owned();
    let fade = (request.fade_in.unwrap_or_default().max(0.0), request.fade_out.unwrap_or_default().max(0.0));
    tokio::spawn(async move {
        let runtime = tokio::runtime::Handle::current();
        let jobs = state.jobs.clone();
        let job_id = job.id.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            let report = |phase: MusicJobPhase, message: &str| {
                runtime.block_on(async {
                    if let Some(job) = jobs.write().await.get_mut(&job_id) {
                        if matches!(job.status, MusicJobStatus::Running) && !worker_stop.load(Ordering::SeqCst) {
                            job.phase = phase;
                            job.message = message.to_owned();
                        }
                    }
                });
            };
            let (bytes, score) = if let Some(v) = variant {
                (platform::generate_gguf(&dir, v, &request, seed, &worker_stop, &report)?, None)
            } else { platform::generate(&dir, &request, seed, &worker_stop, &report)? };
            if let Some(score) = score {
                runtime.block_on(async {
                    if let Some(job) = jobs.write().await.get_mut(&job_id) {
                        job.generation_settings["flash_generated_score"] = json!(score);
                    }
                });
            }
            report(MusicJobPhase::Encoding, "Encoding audio and preparing library import.");
            native_music_jobs::shape_output(bytes, &format, bitrate, fade)
        }).await.context("Flash generation task stopped").and_then(|result| result);
        audio_cpp_music::complete_flash(&state, &job.id, profile, outcome, &stop).await;
        state.audio_cpp_music_stops.write().await.remove(&job.id);
        drop(lease);
    });
    (StatusCode::ACCEPTED, Json(accepted))
}

#[cfg(all(windows, target_arch = "x86_64"))]
mod platform {
    use super::*;
    use std::{fs, io::{Read, Write, Cursor}, process::{Child, Command, Stdio}, os::windows::{process::CommandExt, io::{AsRawHandle, FromRawHandle, OwnedHandle}}};
    use sha2::{Sha256, Digest};
    use windows_sys::Win32::System::JobObjects::*;

    // Kill all descendants on cancellation or process exit, including model
    // workers. No shell is involved and no external service is stopped.
    struct Process { child: Child, _job: OwnedHandle }
    impl Process {
        fn start(mut cmd: Command, log: &Path) -> anyhow::Result<Self> {
            let out = fs::File::create(log)?;
            cmd.stdin(Stdio::null()).stdout(Stdio::from(out.try_clone()?)).stderr(Stdio::from(out)).creation_flags(0x08000000);
            let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            anyhow::ensure!(!raw.is_null(), "Could not create Flash process job: {}", std::io::Error::last_os_error());
            let job = unsafe { OwnedHandle::from_raw_handle(raw) };
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = unsafe { SetInformationJobObject(job.as_raw_handle(), JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(), std::mem::size_of_val(&limits) as u32) };
            anyhow::ensure!(ok != 0, "Could not configure Flash process job.");
            let mut child = cmd.spawn()?;
            if unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) } == 0 {
                let _ = child.kill(); let _ = child.wait();
                anyhow::bail!("Could not isolate Flash process tree: {}", std::io::Error::last_os_error());
            }
            Ok(Self { child, _job: job })
        }
        fn wait(&mut self, stop: &AtomicBool, limit: Duration, log: &Path) -> anyhow::Result<()> {
            let start = Instant::now();
            loop {
                anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
                if let Some(status) = self.child.try_wait()? {
                    anyhow::ensure!(status.success(), "ACE Music exited with {status}. See {}", log.display());
                    return Ok(());
                }
                anyhow::ensure!(start.elapsed() < limit, "ACE Music timed out. See {}", log.display());
                std::thread::sleep(Duration::from_millis(250));
            }
        }
    }
    impl Drop for Process {
        fn drop(&mut self) {
            unsafe { TerminateJobObject(self._job.as_raw_handle(), 1); }
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    fn command(dir: &Path) -> Command {
        let mut cmd = Command::new(dir.join("acemusic.exe"));
        cmd.current_dir(dir)
            .env("ACEMUSIC_RUNTIME_DIR", dir.join("runtime"))
            .env("XDG_CONFIG_HOME", dir.join("config"))
            .env("XDG_DATA_HOME", dir.join("data"))
            .env("UV_CACHE_DIR", dir.join("uv-cache"))
            .env("HF_HOME", dir.join("hf-cache"))
            .env_remove("ACEMUSIC_HOST").env_remove("ACEMUSIC_PYTHON").env_remove("ACEMUSIC_UV")
            .env_remove("PYTHONPATH").env_remove("PYTHONHOME");
        cmd
    }

    pub(super) fn setup(dir: &Path, stop: &AtomicBool) -> anyhow::Result<()> {
        fs::create_dir_all(dir)?;
        let _ = fs::remove_file(dir.join("setup.ok"));
        anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
        let response = reqwest::blocking::Client::builder().timeout(Duration::from_secs(180)).build()?
            .get(ARCHIVE).send()?.error_for_status()?;
        let mut bytes = Vec::with_capacity(ARCHIVE_BYTES);
        let mut response = response.take((ARCHIVE_BYTES + 1) as u64);
        let mut chunk = [0u8; 64 * 1024];
        loop {
            anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
            let n = response.read(&mut chunk)?;
            if n == 0 { break; }
            bytes.extend_from_slice(&chunk[..n]);
            INSTALL.lock().unwrap_or_else(std::sync::PoisonError::into_inner).archive_bytes = bytes.len() as u64;
        }
        install_stage("verify_archive");
        let digest = Sha256::digest(&bytes).iter().map(|byte| format!("{byte:02x}")).collect::<String>();
        anyhow::ensure!(bytes.len() == ARCHIVE_BYTES && digest == ARCHIVE_SHA,
            "Official Flash executable archive failed size or SHA-256 verification.");
        anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes))?;
        let mut exe = zip.by_name("acemusic.exe")?;
        anyhow::ensure!(exe.size() <= 32 * 1024 * 1024, "Unexpected Flash executable size.");
        let temp = dir.join("acemusic.exe.part");
        { let mut out = fs::File::create(&temp)?; std::io::copy(&mut exe, &mut out)?; out.flush()?; }
        let target = dir.join("acemusic.exe");
        if target.exists() { fs::remove_file(&target)?; }
        fs::rename(temp, target)?;
        install_stage("runtime_setup");
        let mut cmd = command(dir);
        cmd.args(["setup", "--models"]).arg(dir.join("models")).args(["--source", "huggingface"]);
        let log = dir.join("setup.log");
        let mut child = Process::start(cmd, &log)?;
        child.wait(stop, Duration::from_secs(6 * 3600), &log)?;
        drop(child);
        anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
        // The official CLI separates environment setup from model download.
        // Download explicitly; existing weights are reused by the official CLI.
        install_stage("model_download");
        let mut cmd = command(dir);
        cmd.args(["download", "--models"]).arg(dir.join("models")).args(["--source", "huggingface"]);
        let log = dir.join("download.log");
        let mut child = Process::start(cmd, &log)?;
        child.wait(stop, Duration::from_secs(6 * 3600), &log)?;
        drop(child);
        anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
        install_stage("verify_models");
        anyhow::ensure!(model_files_present(dir),
            "Official setup finished but expected Flash model files are missing. See {}", log.display());
        fs::write(dir.join("setup.ok"), VERSION)?;
        Ok(())
    }

    // Isolated source build. Never alter the shared audio.cpp installation.
    pub(super) fn setup_gguf(dir: &Path, model: Gguf, stop: &AtomicBool) -> anyhow::Result<()> {
        fs::create_dir_all(dir)?;
        let update = |stage, bytes| {
            if let Some((_, s)) = GGUF_INSTALL.lock().unwrap_or_else(std::sync::PoisonError::into_inner).as_mut() {
                s.stage = stage; s.archive_bytes = bytes;
            }
        };
        if !gguf_runtime_ready(dir) {
            update("runtime_setup", 0);
            let src = dir.join("source");
            fs::create_dir_all(&src)?;
            let log = dir.join("setup.log");
            let run = |mut cmd: Command, name: &str| -> anyhow::Result<()> {
                anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
                cmd.current_dir(&src);
                let log = dir.join(name);
                let mut process = Process::start(cmd, &log)?;
                process.wait(stop, Duration::from_secs(6 * 3600), &log)
            };
            let mut cmd = Command::new("git"); cmd.args(["init"]); run(cmd, "git-init.log")?;
            let mut cmd = Command::new("git"); cmd.args(["fetch", "--depth", "1", "https://github.com/0xShug0/audio.cpp.git", GGUF_REVISION]); run(cmd, "git-fetch.log")?;
            let mut cmd = Command::new("git"); cmd.args(["checkout", "--detach", GGUF_REVISION]); run(cmd, "git-checkout.log")?;
            let mut cmd = Command::new("git"); cmd.args(["submodule", "update", "--init", "--recursive", "--depth", "1"]); run(cmd, "git-submodules.log")?;
            let mut cmd = Command::new("powershell.exe");
            cmd.args(["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File"])
                .arg(src.join("scripts/build_windows.ps1"))
                .args(["-Preset","windows-cuda-release","-Target","audiocpp_cli","-ModelSet","custom","-Models","ace_music","-DeploymentBuild","-CudaArchitectures","auto"]);
            run(cmd, "setup.log")?;
            anyhow::ensure!(gguf_exe(dir).is_file(), "Build did not produce audiocpp_cli.exe. See {}", log.display());
            fs::write(dir.join("build.ok"), GGUF_REVISION)?;
        }
        if !gguf_weights_ready(dir, model) {
            update("model_download", 0);
            let target = dir.join(model.file);
            let _ = fs::remove_file(dir.join(format!("{}.verified",model.file)));
            let mut file = tempfile::NamedTempFile::new_in(dir)?;
            let url = format!("{GGUF_PACKAGE}/resolve/{GGUF_WEIGHT_REVISION}/{}", model.file);
            let mut response = reqwest::blocking::Client::builder().timeout(Duration::from_secs(6 * 3600)).connect_timeout(Duration::from_secs(30)).build()?
                .get(url).send()?.error_for_status()?.take(model.bytes + 1);
            let mut hash = Sha256::new();
            let mut bytes = 0u64;
            let mut chunk = [0u8; 128 * 1024];
            loop {
                anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
                let n = response.read(&mut chunk)?;
                if n == 0 { break; }
                file.write_all(&chunk[..n])?;
                hash.update(&chunk[..n]);
                bytes += n as u64;
                update("model_download", bytes);
            }
            update("verify_models", bytes);
            let digest = hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect::<String>();
            anyhow::ensure!(bytes == model.bytes && digest == model.sha, "GGUF size or SHA-256 mismatch; upstream file may have changed.");
            anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
            file.as_file().sync_all()?;
            file.persist(target).map_err(|e| e.error)?;
            fs::write(dir.join(format!("{}.verified",model.file)), model.sha)?;
        }
        Ok(())
    }

    pub(super) fn generate_gguf(dir: &Path, model: Gguf, request: &CreateMusicJobRequest, seed: i64, stop: &AtomicBool, report: &dyn Fn(MusicJobPhase, &str)) -> anyhow::Result<Vec<u8>> {
        anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
        let output = tempfile::tempdir_in(dir)?;
        let wav = output.path().join("song.wav");
        let exe = gguf_exe(dir);
        let mut cmd = Command::new(&exe);
        cmd.current_dir(exe.parent().context("GGUF executable directory missing")?)
            .args(["--task","gen","--family","ace_music","--model"]).arg(dir.join(model.file))
            .args(["--backend","cuda","--threads","8","--text"]).arg(request.style.trim())
            .arg("--request-option").arg(format!("lyrics={}", submitted_lyrics(request)))
            .arg("--request-option").arg(format!("duration_sec={}",request.duration_seconds.unwrap_or(30.0)))
            .arg("--seed").arg(seed.to_string()).arg("--out").arg(&wav).arg("--log");
        if request.flash_memory_saver == Some(true) { cmd.args(["--session-option","mem_saver=true"]); }
        let log = dir.join("generation.log");
        report(MusicJobPhase::Synthesizing, "GGUF: loading model and generating audio (generation.log).");
        let mut process = Process::start(cmd, &log)?;
        let began = Instant::now();
        loop {
            anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
            if let Some(status) = process.child.try_wait()? {
                anyhow::ensure!(status.success(), "GGUF generation exited with {status}. See {}", log.display());
                break;
            }
            anyhow::ensure!(began.elapsed() < Duration::from_secs(3600), "GGUF generation timed out");
            report(MusicJobPhase::Synthesizing, &format!("{} · generating · {}s elapsed (generation.log)", model.label, began.elapsed().as_secs()));
            std::thread::sleep(Duration::from_secs(1));
        }
        anyhow::ensure!(fs::metadata(&wav)?.len() <= 300 * 1024 * 1024, "GGUF WAV exceeds import limit");
        let bytes = fs::read(&wav).context("GGUF CLI did not produce a WAV")?;
        anyhow::ensure!(bytes.len() > 44 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE", "Invalid GGUF WAV");
        Ok(bytes)
    }

    // The service and its private library outlive individual songs. A Windows
    // job object still owns every descendant, including Python GPU workers.
    struct Service {
        process: Process,
        host: String,
        root: PathBuf,
        output: tempfile::TempDir,
        extended_text: bool,
    }
    static IDLE: Mutex<Option<Service>> = Mutex::new(None);
    static RESIDENT: AtomicBool = AtomicBool::new(false);

    pub(super) fn resident() -> bool {
        let mut idle = IDLE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if idle.as_mut().is_some_and(|s| !matches!(s.process.child.try_wait(), Ok(None))) {
            RESIDENT.store(false, Ordering::Release);
            let dead = idle.take();
            drop(idle);
            drop(dead);
            return false;
        }
        RESIDENT.load(Ordering::Acquire)
    }

    pub(super) fn unload() {
        let service = {
            let mut idle = IDLE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let service = idle.take();
            if service.is_some() { RESIDENT.store(false, Ordering::Release); }
            service
        };
        drop(service);
    }

    fn take_idle() -> Option<Service> {
        IDLE.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take()
    }

    fn keep(service: Service) {
        let mut idle = IDLE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        *idle = Some(service);
        RESIDENT.store(true, Ordering::Release);
    }

    fn client(seconds: u64) -> anyhow::Result<reqwest::blocking::Client> {
        Ok(reqwest::blocking::Client::builder().no_proxy()
            .timeout(Duration::from_secs(seconds))
            .redirect(reqwest::redirect::Policy::none()).build()?)
    }

    fn get_json(client: &reqwest::blocking::Client, host: &str, route: &str) -> anyhow::Result<Value> {
        Ok(client.get(format!("{host}{route}")).send()?.error_for_status()?.json()?)
    }

    fn post_json(client: &reqwest::blocking::Client, host: &str, route: &str, body: &Value, rejected_input: &mut bool) -> anyhow::Result<Value> {
        let response = client.post(format!("{host}{route}")).json(body).send()?;
        let status = response.status();
        let value: Value = response.json().context("Flash returned a non-JSON API response")?;
        *rejected_input = status == reqwest::StatusCode::BAD_REQUEST && value["error"].is_string();
        anyhow::ensure!(status.is_success(), "Flash API {route} returned {status}: {}", value["error"].as_str().unwrap_or("unknown error"));
        Ok(value)
    }

    fn same_directory(raw: Option<&str>, expected: &Path, base: &Path) -> bool {
        raw.filter(|s| !s.is_empty()).and_then(|s| {
            let path = PathBuf::from(s);
            fs::canonicalize(if path.is_absolute() { path } else { base.join(path) }).ok()
        }).is_some_and(|p| fs::canonicalize(expected).is_ok_and(|expected| expected == p))
    }

    fn diagnostic(dir: &Path, message: &str) {
        if let Ok(mut log) = fs::OpenOptions::new().create(true).append(true).open(dir.join("generation.log")) {
            let _ = writeln!(log, "{message}");
        }
    }

    fn verify_owner(client: &reqwest::blocking::Client, service: &Service, startup: &Value) -> bool {
        // Identity alone is insufficient: another ACE service could have won
        // the port race. Match the private per-service output folder or the
        // configured model directory after normalizing relative Windows paths.
        let Ok(identity) = get_json(client, &service.host, "/api/identity") else { return false };
        if identity["service"] != "acemusic" { return false; }
        let config = get_json(client, &service.host, "/api/service/config").unwrap_or(Value::Null);
        let settings = get_json(client, &service.host, "/api/settings").unwrap_or(Value::Null);
        let models = service.root.join("models");
        let output = service.output.path();
        same_directory(config["out"].as_str(), output, &service.root)
            || same_directory(settings["audio"].as_str(), output, &service.root)
            || same_directory(config["models"].as_str(), &models, &service.root)
            || same_directory(settings["models"].as_str(), &models, &service.root)
            || same_directory(startup["models_root"].as_str(), &models, &service.root)
    }

    // v0.1.1 installs its bundled Python package into revision/venv (uv --no-editable).
    // Patch only that private managed package, only on explicit opt-in, and
    // preserve the exact original for recovery. Never patch a global Python.
    const ORIGINAL_TEXT_CHECK: &str = "len(out[\"caption\"]) + len(out[\"lyrics\"]) > 4096:";
    const PATCHED_TEXT_CHECK: &str = "len(out[\"caption\"]) + len(out[\"lyrics\"]) > 8192:";
    const OLD_TEXT_ERROR: &str = "caption is required and combined text must fit 4096 characters";
    const NEW_TEXT_ERROR: &str = "caption is required and combined text must fit 8192 characters";
    const PATCH_MARKER: &str = "\n# YuE2 Studio experimental text budget v1\n";

    fn managed_options(dir: &Path) -> anyhow::Result<PathBuf> {
        let mut paths = Vec::new();
        for entry in fs::read_dir(dir.join("runtime"))?.filter_map(Result::ok) {
            let root = entry.path();
            if !entry.file_type()?.is_dir() || entry.file_type()?.is_symlink() { continue; }
            let revision = entry.file_name();
            if fs::read_to_string(root.join("ready")).ok().as_deref() != revision.to_str() { continue; }
            let candidate = root.join("venv/Lib/site-packages/acemusic/options.py");
            if candidate.is_file() { paths.push(candidate); }
        }
        anyhow::ensure!(paths.len() == 1, "Experimental Flash text requires exactly one ready managed runtime; found {}. No files changed.", paths.len());
        let path = paths.pop().unwrap();
        let managed_root = fs::canonicalize(dir.join("runtime"))?;
        anyhow::ensure!(fs::canonicalize(&path)?.starts_with(&managed_root), "Flash package is outside its private runtime");
        Ok(path)
    }

    fn patched_source(original: &str) -> String {
        original.replace(ORIGINAL_TEXT_CHECK, PATCHED_TEXT_CHECK).replace(OLD_TEXT_ERROR, NEW_TEXT_ERROR) + PATCH_MARKER
    }

    fn extended_text_installed(dir: &Path) -> bool {
        let Ok(path) = managed_options(dir) else { return false };
        let Ok(source) = fs::read_to_string(&path) else { return false };
        let Ok(original) = fs::read_to_string(path.with_extension("py.yue-original")) else { return false };
        original.matches(ORIGINAL_TEXT_CHECK).count() == 1 && original.matches(OLD_TEXT_ERROR).count() == 1
            && source == patched_source(&original)
    }

    fn prepare_extended_text(dir: &Path) -> anyhow::Result<()> {
        let path = managed_options(dir)?;
        let source = fs::read_to_string(&path)?;
        let backup = path.with_extension("py.yue-original");
        if extended_text_installed(dir) { return Ok(()); }
        anyhow::ensure!(source.matches(ORIGINAL_TEXT_CHECK).count() == 1 && source.matches(OLD_TEXT_ERROR).count() == 1,
            "Flash options.py differs from the expected v0.1.1 text validator; no files changed.");
        if backup.exists() {
            anyhow::ensure!(fs::read_to_string(&backup)? == source, "Flash experimental backup does not match original validator.");
        } else {
            let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&backup)?;
            file.write_all(source.as_bytes())?;
            file.sync_all()?;
        }
        let patched = patched_source(&source);
        let mut temp = tempfile::NamedTempFile::new_in(path.parent().context("Flash package parent missing")?)?;
        temp.write_all(patched.as_bytes())?;
        temp.as_file().sync_all()?;
        temp.persist(&path).map_err(|error| error.error)?;
        diagnostic(dir, "Experimental 8192-character validator applied to managed Flash Python package.");
        Ok(())
    }

    fn acquire(dir: &Path, stop: &AtomicBool, report: &dyn Fn(MusicJobPhase, &str), extended_text: bool) -> anyhow::Result<Service> {
        anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
        let client = client(5)?;
        if let Some(mut service) = take_idle() {
            if service.root == dir && (!extended_text || service.extended_text) && matches!(service.process.child.try_wait(), Ok(None))
                && get_json(&client, &service.host, "/api/info").is_ok_and(|info| info["readiness"] == "ready") {
                return Ok(service);
            }
            drop(service);
        }
        RESIDENT.store(false, Ordering::Release);
        if extended_text { prepare_extended_text(dir)?; }
        let extended_text = extended_text || extended_text_installed(dir);
        let output = tempfile::tempdir_in(dir)?;
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
        let port = listener.local_addr()?.port();
        drop(listener);
        let host = format!("http://127.0.0.1:{port}");
        let port_arg = port.to_string();
        let mut cmd = command(dir);
        cmd.args(["serve", "--port", &port_arg, "--models"]).arg(dir.join("models"))
            .arg("--out").arg(output.path());
        let log = dir.join("generation-service.log");
        report(MusicJobPhase::Preparing, "Starting Flash service and loading GPU models.");
        let mut service = Service { process: Process::start(cmd, &log)?, host, root: dir.to_path_buf(), output, extended_text };
        let began = Instant::now();
        let mut last_report = Instant::now();
        let mut ready_without_owner = 0u32;
        loop {
            anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
            anyhow::ensure!(service.process.child.try_wait()?.is_none(), "Flash service stopped. See {}", log.display());
            anyhow::ensure!(began.elapsed() < Duration::from_secs(1200), "Flash startup timed out. See {} and generation.log", log.display());
            if let Ok(info) = get_json(&client, &service.host, "/api/info") {
                let readiness = info["readiness"].as_str().unwrap_or("unknown");
                if readiness == "ready" || readiness == "failed" {
                    let startup = get_json(&client, &service.host, "/api/startup").unwrap_or(Value::Null);
                    if verify_owner(&client, &service, &startup) {
                        anyhow::ensure!(readiness != "failed", "Flash model startup failed. See {}", log.display());
                        diagnostic(dir, "Flash API reports ready; verified local service.");
                        RESIDENT.store(true, Ordering::Release);
                        return Ok(service);
                    }
                    ready_without_owner += 1;
                    diagnostic(dir, &format!("Flash readiness={readiness}, ownership check failed; startup models_root={:?}", startup["models_root"]));
                    anyhow::ensure!(ready_without_owner < 3, "Flash reports {readiness}, but Studio could not verify its configured model/output folders. See generation.log.");
                }
                if last_report.elapsed() >= Duration::from_secs(2) {
                    report(MusicJobPhase::Preparing, &format!("Flash startup: {readiness} · {}s elapsed", began.elapsed().as_secs()));
                    last_report = Instant::now();
                }
            } else if last_report.elapsed() >= Duration::from_secs(2) {
                report(MusicJobPhase::Preparing, &format!("Waiting for Flash HTTP service · {}s elapsed", began.elapsed().as_secs()));
                last_report = Instant::now();
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    }

    #[cfg(test)]
    #[test]
    fn experimental_patch_is_idempotent_and_retains_original() {
        let dir = tempfile::tempdir().unwrap();
        let revision = dir.path().join("runtime/test-revision");
        let path = revision.join("venv/Lib/site-packages/acemusic/options.py");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(revision.join("ready"), "test-revision").unwrap();
        let original = format!("    if not out[\"caption\"] or {ORIGINAL_TEXT_CHECK}\n        raise ValueError(\"{OLD_TEXT_ERROR}\")\n");
        fs::write(&path, &original).unwrap();
        prepare_extended_text(dir.path()).unwrap();
        assert!(extended_text_installed(dir.path()));
        assert_eq!(fs::read_to_string(path.with_extension("py.yue-original")).unwrap(), original);
        let patched = fs::read_to_string(&path).unwrap();
        assert!(patched.contains(PATCHED_TEXT_CHECK));
        prepare_extended_text(dir.path()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), patched);
        fs::write(&path, "unexpected version").unwrap();
        assert!(prepare_extended_text(dir.path()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "unexpected version");
    }

    pub(super) fn load(dir: &Path, stop: &AtomicBool) -> anyhow::Result<()> {
        let service = acquire(dir, stop, &|_, _| {}, false)?;
        if stop.load(Ordering::SeqCst) {
            RESIDENT.store(false, Ordering::Release);
            anyhow::bail!("cancelled");
        }
        keep(service);
        Ok(())
    }

    pub(super) fn generate(dir: &Path, request: &CreateMusicJobRequest, seed: i64, stop: &AtomicBool, report: &dyn Fn(MusicJobPhase, &str)) -> anyhow::Result<(Vec<u8>, Option<String>)> {
        let _ = fs::write(dir.join("generation.log"), "Studio Flash generation requested.\n");
        let extended = request.flash_extended_text == Some(true)
            && request.style.trim().chars().count() + submitted_lyrics(request).chars().count() > TEXT_LIMIT;
        let mut service = acquire(dir, stop, report, extended)?;
        let mut rejected_input = false;
        let result = (|| -> anyhow::Result<(Vec<u8>, Option<String>)> {
            let api = client(15)?;
            anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
            let mut body = json!({
                "caption": request.style.trim(),
                "lyrics": submitted_lyrics(request),
                "seed": seed
            });
            if let Some(duration) = request.duration_seconds { body["duration"] = json!(duration); }
            if let Some(score) = request.abc.as_deref().filter(|s| !s.trim().is_empty()) { body["score"] = json!(score.trim()); }
            report(MusicJobPhase::Synthesizing, "Flash models ready; submitting song.");
            diagnostic(dir, &format!("Submitting {} style + {} lyric characters", request.style.trim().chars().count(), submitted_lyrics(request).chars().count()));
            let session = post_json(&api, &service.host, "/api/sessions", &body, &mut rejected_input)?;
            let id = session["id"].as_str().context("Flash API did not return a song ID")?;
            anyhow::ensure!(id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()), "Invalid Flash song ID");
            diagnostic(dir, &format!("Accepted Flash session {id}"));
            let began = Instant::now();
            let mut since = 0u64;
            let mut errors = 0;
            let mut last_detail = String::from("Generating music");
            let mut final_score = None;
            loop {
                anyhow::ensure!(!stop.load(Ordering::SeqCst), "cancelled");
                anyhow::ensure!(service.process.child.try_wait()?.is_none(), "Flash service stopped during generation");
                anyhow::ensure!(began.elapsed() < Duration::from_secs(3600), "Flash generation timed out");
                let page = match get_json(&api, &service.host, &format!("/api/sessions/{id}/events?since={since}")) {
                    Ok(page) => { errors = 0; page }
                    Err(error) => {
                        errors += 1;
                        diagnostic(dir, &format!("Flash event poll failed: {error:#}"));
                        anyhow::ensure!(errors < 5, "Flash event polling repeatedly failed: {error:#}");
                        std::thread::sleep(Duration::from_secs(1));
                        continue;
                    }
                };
                if let Some(events) = page["events"].as_array() {
                    for event in events {
                        if let Some(seq) = event["seq"].as_u64() { since = since.max(seq); }
                        match event["event"].as_str() {
                            Some("lm_progress") => {
                                let stage = event["stage"].as_str().unwrap_or("music");
                                let tokens = event["tokens"].as_u64().unwrap_or(0);
                                last_detail = format!("Flash {stage}: {tokens} tokens");
                            }
                            Some("abc_final") => {
                                final_score = event["text"].as_str().filter(|s| !s.trim().is_empty() && s.len() <= 65536).map(str::to_owned);
                            }
                            Some("audio") => {
                                let rate = event["sample_rate"].as_f64().filter(|v| *v > 0.0).unwrap_or(48000.0);
                                last_detail = format!("Flash: {:.1}s of audio rendered", event["end"].as_f64().unwrap_or(0.0) / rate);
                            }
                            Some("error") => anyhow::bail!("Flash generation failed: {}", event["message"].as_str().unwrap_or("unknown error")),
                            _ => {}
                        }
                    }
                }
                let status = page["status"].as_str().unwrap_or("unknown");
                report(MusicJobPhase::Synthesizing, &format!("{last_detail} · {}s elapsed", began.elapsed().as_secs()));
                match status {
                    "complete" if page["events"].as_array().is_some_and(|events| events.len() == 256) => continue,
                    "complete" => break,
                    "stopped" | "failed" | "paused" => anyhow::bail!("Flash song ended with status {status}. See generation-service.log."),
                    _ => {}
                }
                std::thread::sleep(Duration::from_millis(500));
            }
            report(MusicJobPhase::Encoding, "Flash song complete; retrieving WAV audio.");
            let export = client(120)?.get(format!("{}/api/sessions/{id}/wav", service.host)).send()?.error_for_status()?;
            let mut bytes = Vec::new();
            export.take(300 * 1024 * 1024 + 1).read_to_end(&mut bytes)?;
            anyhow::ensure!(bytes.len() > 44 && bytes.len() <= 300 * 1024 * 1024 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE", "Flash returned invalid WAV audio");
            diagnostic(dir, &format!("Imported {} WAV bytes for session {id}", bytes.len()));
            Ok((bytes, final_score))
        })();
        // A definite input rejection creates no song. Preserve a verified idle
        // service in that case; ambiguous or in-flight failures still unload.
        if let Err(error) = &result { diagnostic(dir, &format!("{error:#}")); }
        let safe_rejection = rejected_input && matches!(service.process.child.try_wait(), Ok(None))
            && client(5).and_then(|api| get_json(&api, &service.host, "/api/info"))
                .is_ok_and(|info| info["readiness"] == "ready" && info["busy"] == false);
        if (result.is_ok() || safe_rejection) && !stop.load(Ordering::SeqCst) {
            keep(service);
        } else {
            RESIDENT.store(false, Ordering::Release);
            drop(service);
        }
        result
    }
}
#[cfg(not(all(windows, target_arch = "x86_64")))]
mod platform {
    use super::*;
    pub(super) fn setup_gguf(_: &Path, _: Gguf, _: &AtomicBool) -> anyhow::Result<()> { anyhow::bail!("GGUF Flash requires Windows x64 CUDA.") }
    pub(super) fn generate_gguf(_: &Path, _: Gguf, _: &CreateMusicJobRequest, _: i64, _: &AtomicBool, _: &dyn Fn(MusicJobPhase, &str)) -> anyhow::Result<Vec<u8>> { anyhow::bail!("GGUF Flash requires Windows x64 CUDA.") }
    pub(super) fn unload() {}
    pub(super) fn resident() -> bool { false }
    pub(super) fn load(_: &Path, _: &AtomicBool) -> anyhow::Result<()> { anyhow::bail!("Flash load is Windows x64 only in this integration.") }
    pub(super) fn setup(_: &Path, _: &AtomicBool) -> anyhow::Result<()> { anyhow::bail!("Flash setup is Windows x64 only in this integration.") }
    pub(super) fn generate(_: &Path, _: &CreateMusicJobRequest, _: i64, _: &AtomicBool, _: &dyn Fn(MusicJobPhase, &str)) -> anyhow::Result<(Vec<u8>, Option<String>)> { anyhow::bail!("Flash generation is Windows x64 only in this integration.") }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn model_disk_usage_counts_nested_partial_files() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(model_bytes_on_disk(&dir.path().join("missing")), 0);
        std::fs::create_dir(dir.path().join("lm")).unwrap();
        std::fs::write(dir.path().join("lm/model.part"), vec![0; 4096]).unwrap();
        std::fs::write(dir.path().join("config.json"), b"{}").unwrap();
        assert_eq!(model_bytes_on_disk(dir.path()), 4098);
    }

    #[test]
    fn model_readiness_accepts_official_weight_filenames() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for (folder, file) in [("lm-int4", "model.safetensors"), ("dit", "weights.safetensors"), ("decoder", "decoder.safetensors")] {
            let path = root.join("models").join(folder);
            std::fs::create_dir_all(&path).unwrap();
            std::fs::write(path.join("config.json"), "{}").unwrap();
            std::fs::write(path.join(file), vec![0; 2048]).unwrap();
        }
        std::fs::create_dir_all(root.join("runtime")).unwrap();
        assert!(model_files_present(root));
        assert!(!installed(root));
        std::fs::write(root.join("acemusic.exe"), "test").unwrap();
        std::fs::write(root.join("setup.ok"), VERSION).unwrap();
        assert!(installed(root));
        std::fs::remove_file(root.join("models/decoder/decoder.safetensors")).unwrap();
        assert!(!installed(root));
    }

    #[test]
    fn flash_enforces_combined_text_limit_without_truncation() {
        let mut request = CreateMusicJobRequest { style: "é".repeat(1024), lyrics: "🎵".repeat(3072), seed: Some(0), ..Default::default() };
        assert!(validate(&request).is_ok());
        request.lyrics.push('x');
        assert!(validate(&request).is_err());
        request.flash_extended_text = Some(true);
        assert!(validate(&request).is_ok());
        request.lyrics = "x".repeat(8192);
        assert!(validate(&request).is_err());
        request.flash_extended_text = None;
        request.instrumental_only = Some(true);
        assert!(validate(&request).is_ok());
        request.style = "x".repeat(4097);
        assert!(validate(&request).is_err());
        request.style = "  ".into();
        assert!(validate(&request).is_err());
    }

    #[test]
    fn gguf_catalogue_has_distinct_pinned_variants_and_no_false_readiness() {
        let dir = tempfile::tempdir().unwrap();
        let rows = gguf_catalog(Some(dir.path()));
        assert_eq!(rows.len(), 3);
        for (row, variant) in rows.iter().zip(GGUF) {
            assert_eq!(row["id"], variant.id);
            assert_eq!(row["bytes"], variant.bytes);
            assert_eq!(row["ready"], false);
            assert_eq!(variant.sha.len(), 64);
            assert_eq!(gguf(variant.id).unwrap().file, variant.file);
            assert!(!gguf_weights_ready(&gguf_root(dir.path()), variant));
        }
        assert!(gguf(MODEL).is_none());
        assert!(gguf("unknown").is_none());
    }

    #[test]
    fn flash_cover_requires_a_score() {
        let mut request = CreateMusicJobRequest { style: "folk".into(), seed: Some(0), cover_of: Some("source".into()), ..Default::default() };
        assert!(validate(&request).is_err());
        request.abc = Some("X:1\nM:4/4\nL:1/8\nK:C\nCDEF GABc|".into());
        assert!(validate(&request).is_ok());
        request.abc_continue = true;
        assert!(validate(&request).is_err());
    }

    #[test]
    fn flash_validates_supported_generation_fields() {
        let mut request = CreateMusicJobRequest { style: "folk".into(), seed: Some(0), duration_seconds: Some(90.0), ..Default::default() };
        assert_eq!(validate(&request).unwrap(), 0);
        request.duration_seconds = Some(601.0);
        assert!(validate(&request).is_err());
        request.duration_seconds = None;
        request.synth_batch_size = Some(2);
        assert!(validate(&request).is_err());
    }
}
