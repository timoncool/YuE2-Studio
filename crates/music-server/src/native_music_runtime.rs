use std::collections::BTreeMap;
use std::fs;
use std::path::{Path as FsPath, PathBuf};
use std::sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}};

use anyhow::{Context, Result, ensure};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    AppState, api_error, coded_error,
    downloads::{Asset, AssetKind, Downloader, ManualArchive, RequestId},
    engine_runtime::EngineRuntime, hardware::CudaBuild, install_record, native_music_models, update_screen,
};

pub(super) type SetJobs = BTreeMap<String, SetJob>;

#[derive(Clone)]
pub(super) struct SetJob {
    model: String,
    stage: SetStage,
}

#[derive(Clone)]
enum SetStage {
    Runtime(Arc<AtomicBool>),
    StartingWeights(Arc<tokio::sync::Mutex<()>>),
    Failed(String),
}

#[derive(Clone, Deserialize)]
struct Pin<'a> {
    #[serde(borrow)]
    engine: &'a str,
    platform: &'a str,
    revision: &'a str,
    directory: &'a str,
    archive: &'a str,
    url: &'a str,
    bytes: u64,
    sha256: &'a str,
    executable: &'a str,
    #[serde(default)]
    broken_windows_adapter_paths: bool,
    #[serde(borrow)]
    required: std::collections::BTreeMap<&'a str, &'a str>,
}

struct Runtime {
    pin: Pin<'static>,
    asset: Asset,
}

// The downloader's verification callbacks resolve pins by URL, including from
// its background and blocking workers. A live install takes priority over the catalogue.
static INSTALL_PINS: Mutex<BTreeMap<&'static str, &'static Runtime>> = Mutex::new(BTreeMap::new());

struct InstallPin(&'static str);

impl InstallPin {
    fn register(runtime: &'static Runtime) -> Result<Self> {
        let url = runtime.asset.url;
        let mut pins = INSTALL_PINS.lock().expect("native runtime install pins");
        ensure!(!pins.contains_key(url), "A native music runtime installation is already using {url}.");
        pins.insert(url, runtime);
        Ok(Self(url))
    }
}

impl Drop for InstallPin {
    fn drop(&mut self) {
        INSTALL_PINS.lock().expect("native runtime install pins").remove(self.0);
    }
}

fn verification_runtime(url: &str) -> Option<&'static Runtime> {
    let pinned = INSTALL_PINS.lock().expect("native runtime install pins").get(url).copied();
    pinned.or_else(|| runtimes().iter().find(|runtime| runtime.asset.url == url))
}

/// The engine builds of the component catalogue in use (`distribution/components-src/engines.json`), read once per
/// catalogue.
fn runtimes() -> &'static [Runtime] {
    static MADE: std::sync::Mutex<Option<(u64, &'static [Runtime])>> = std::sync::Mutex::new(None);
    let Some((sequence, json)) = crate::components::engines() else { return &[] };
    let mut made = MADE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some((seen, runtimes)) = *made {
        if seen == sequence {
            return runtimes;
        }
    }
    let json: &'static str = Box::leak(json.into_boxed_str());
    let pins: Vec<Pin<'static>> = match serde_json::from_str(json) {
        Ok(pins) => pins,
        Err(error) => {
            crate::studio_log!("[ERROR] the engine builds of component catalogue {sequence} were not read: {error}");
            Vec::new()
        }
    };
    let runtimes: Vec<Runtime> = pins
        .into_iter()
        .map(|pin| Runtime {
            asset: Asset {
                id: pin.engine,
                label: match pin.engine {
                    crate::PRIMARY_MUSIC_ENGINE_ID => "YuE2 runtime",
                    "acestep-cpp" => "ACE-Step runtime",
                    _ => "MiniMax runtime",
                },
                kind: AssetKind::Runtime,
                url: pin.url,
                relative_path: pin.archive,
                bytes: pin.bytes,
                unzip_into: Some(pin.directory),
                marker: pin.executable,
                pick: &[],
                vram_gb: None,
                note: "Native music engine",
            },
            pin,
        })
        .collect();
    let runtimes: &'static [Runtime] = Box::leak(runtimes.into_boxed_slice());
    *made = Some((sequence, runtimes));
    runtimes
}

fn host_runtimes(engine: &str) -> impl Iterator<Item = &'static Runtime> + '_ {
    let platform = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
    let bundled = (engine == crate::PRIMARY_MUSIC_ENGINE_ID).then(bundled_yue_revision);
    runtimes()
        .iter()
        .filter(move |runtime| runtime.pin.engine == engine && runtime.pin.platform == platform)
        // The catalogue lists newest first. Never prefer an older downloaded
        // generation to a newer one already shipped with the application.
        .take_while(move |runtime| Some(runtime.pin.revision) != bundled)
}

fn selected(engine: &str) -> Option<&'static Runtime> {
    host_runtimes(engine).next()
}

pub(super) fn has_host_package(engine: &str) -> bool {
    selected(engine).is_some()
}

pub(super) fn sha256(url: &str) -> Option<&'static str> {
    verification_runtime(url).map(|runtime| runtime.pin.sha256)
}

pub(super) fn downloader(data_root: &FsPath) -> Downloader {
    Downloader::new(data_root.join("native-music-runtimes"))
}

fn installed_by(downloader: &Downloader, runtime: &Runtime) -> Option<PathBuf> {
    let record_path = downloader.record_of(&runtime.asset);
    if install_record::matches(&record_path, runtime.asset.url, downloader.root()) != Some(true)
        || install_record::read(&record_path)?.sha256 != runtime.pin.sha256
    {
        return None;
    }
    let folder = downloader.picked_into(&runtime.asset);
    if runtime.pin.required.iter().any(|(path, expected)| {
        let path = folder.join(path);
        !fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_file() && meta.len() > 0)
            || !crate::pin_sha::holds(&path, expected)
    }) {
        return None;
    }
    Some(folder.join(runtime.pin.executable))
}

// Use the same captured pin for preflight and the downloader's final check.
pub(super) fn verified_install(downloader: &Downloader, asset: &Asset, sha256: Option<&str>) -> Option<bool> {
    let runtime = verification_runtime(asset.url)?;
    Some(sha256 == Some(runtime.pin.sha256)
        && asset.bytes > 0
        && asset.bytes == runtime.asset.bytes
        && asset.relative_path == runtime.asset.relative_path
        && asset.unzip_into == runtime.asset.unzip_into
        && installed_by(downloader, runtime).is_some())
}

pub(super) fn installed(data_root: &FsPath, engine: &str) -> Option<PathBuf> {
    let downloader = downloader(data_root);
    installed_runtime(&downloader, engine).map(|(_, executable)| executable)
}

fn installed_runtime(downloader: &Downloader, engine: &str) -> Option<(&'static Runtime, PathBuf)> {
    // Keep earlier pins in the table behind the current pin. An app upgrade
    // can then run the previous verified install before the user downloads.
    installed_from(downloader, host_runtimes(engine))
}

fn installed_from(
    downloader: &Downloader,
    mut runtimes: impl Iterator<Item = &'static Runtime>,
) -> Option<(&'static Runtime, PathBuf)> {
    runtimes.find_map(|runtime| installed_by(downloader, runtime).map(|executable| (runtime, executable)))
}

fn bundled_yue_revision() -> &'static str {
    #[derive(Deserialize)]
    struct Source<'a> { commit: &'a str }
    serde_json::from_str::<Source<'static>>(include_str!("../../../engines/yue2-cpp-source.json"))
        .expect("invalid bundled YuE2 source pin").commit
}

fn available_update(downloader: &Downloader, engine: &str) -> Option<(&'static str, &'static Runtime)> {
    update_from(downloader, host_runtimes(engine))
}

fn update_from(
    downloader: &Downloader,
    mut runtimes: impl Iterator<Item = &'static Runtime>,
) -> Option<(&'static str, &'static Runtime)> {
    let current = runtimes.next()?;
    if installed_by(downloader, current).is_some() {
        return None;
    }
    // YuE2 ships with the application, so its first update has no download receipt.
    let previous = installed_from(downloader, runtimes).map(|(runtime, _)| runtime.pin.revision)
        .or_else(|| (current.pin.engine == crate::PRIMARY_MUSIC_ENGINE_ID).then(bundled_yue_revision))?;
    if previous == current.pin.revision {
        return None;
    }
    Some((previous, current))
}

pub(super) fn update_available(downloader: &Downloader, engine: &str) -> bool {
    available_update(downloader, engine).is_some()
}

pub(super) fn update_candidate(downloader: &Downloader, engine: &str) -> Option<update_screen::Candidate> {
    candidate_for(downloader, available_update(downloader, engine))
}

fn candidate_for(
    downloader: &Downloader,
    update: Option<(&'static str, &'static Runtime)>,
) -> Option<update_screen::Candidate> {
    let (previous, current) = update?;
    Some(update_screen::Candidate {
        part: update_screen::Part::NativeMusicRuntime,
        id: current.pin.engine,
        label: current.asset.label,
        model: false,
        relative_path: current.asset.relative_path,
        to: current.pin.revision.to_owned(),
        bytes: current.asset.bytes,
        downloaded: downloader.partial_bytes(&current.asset),
        from: Some(previous.to_owned()),
    })
}

pub(super) fn arrived_bytes(downloader: &Downloader, engine: &str, revision: &str) -> Option<u64> {
    let runtime = host_runtimes(engine).find(|runtime| runtime.pin.revision == revision)?;
    Some(if installed_by(downloader, runtime).is_some() {
        runtime.asset.bytes
    } else {
        downloader.partial_bytes(&runtime.asset)
    })
}

pub(super) fn selected_executable(data_root: &FsPath, engine: &str, executable: Option<&FsPath>) -> Option<serde_json::Value> {
    let path = executable?;
    let downloads = downloader(data_root);
    let revision = host_runtimes(engine)
        .find(|runtime| {
            downloads.picked_into(&runtime.asset).join(runtime.pin.executable) == path
                && installed_by(&downloads, runtime).is_some()
        })
        .map(|runtime| runtime.pin.revision);
    Some(serde_json::json!({
        "path": path, "source": if revision.is_some() { "managed" } else { "local" }, "revision": revision,
    }))
}

pub(super) fn requires_adapter_update(data_root: &FsPath, engine: &str, executable: &FsPath) -> bool {
    let downloader = downloader(data_root);
    host_runtimes(engine).any(|runtime| {
        runtime.pin.broken_windows_adapter_paths
            && downloader.picked_into(&runtime.asset).join(runtime.pin.executable) == executable
    })
}

pub(super) fn cuda_build() -> Option<crate::hardware::CudaBuild> {
    if cfg!(target_os = "macos") {
        return None;
    }
    let machine = crate::hardware::hardware();
    crate::hardware::cuda_build(machine.compute_capability?, machine.driver_major?)
}

pub(super) fn cuda_backend(executable: &FsPath) -> Option<PathBuf> {
    let build = cuda_build()?;
    let library = if cfg!(windows) {
        "ggml-cuda.dll"
    } else {
        "libggml-cuda.so"
    };
    let backend = executable.parent()?.join(build.folder()).join(library);
    backend.is_file().then_some(backend)
}

/// Put the native engine's own libraries first. The CUDA dependencies are
/// shared with YuE2, and the Windows writable bundle may keep them app-local.
pub(super) fn runtime_paths(executable: &FsPath, data_root: &FsPath) -> Vec<PathBuf> {
    let mut paths = executable
        .parent()
        .into_iter()
        .map(FsPath::to_owned)
        .collect::<Vec<_>>();
    let shared = data_root.join("engine-runtime");
    if cfg!(target_os = "linux") {
        paths.push(shared.join("cuda"));
    } else if cfg!(windows) {
        paths.push(shared);
        paths.push(crate::engine_bundle_root());
    }
    paths
}

/// Only our native runtime archive pins take this path. Older downloads use
/// their existing flat extractor and update records.
pub(super) fn install_tree(
    url: &str,
    source: &FsPath,
    destination: &FsPath,
    record: &FsPath,
    root: &FsPath,
    cancel: &AtomicBool,
) -> Option<Result<()>> {
    let runtime = verification_runtime(url)?;
    Some((|| {
        let pin = &runtime.pin;
        ensure!(
            fs::metadata(source)?.len() == pin.bytes,
            "native runtime archive size does not match its pin"
        );
        ensure!(
            install_record::sha256_of(source)? == pin.sha256,
            "native runtime archive hash does not match its pin"
        );
        let parent = destination
            .parent()
            .context("native runtime has no staging directory")?;
        fs::create_dir_all(parent)?;
        let staged = tempfile::tempdir_in(parent)?;
        let extracted = super::native_runtime_archive::unpack(source, staged.path())?;
        for (name, expected) in &pin.required {
            let path = staged.path().join(name);
            ensure!(
                install_record::sha256_of(&path)
                    .with_context(|| format!("verify runtime file {name}"))?
                    == *expected,
                "native runtime file {name} does not match its pin"
            );
        }
        super::downloads::make_programs_executable(pin.executable, &extracted)?;
        let paths: Vec<_> = extracted
            .iter()
            .map(|path| Ok(destination.join(path.strip_prefix(staged.path())?)))
            .collect::<Result<_>>()?;
        // A corrupt reinstall is staged beside the same pinned version. Move
        // its directory aside only after the new archive and files pass checks.
        let old = tempfile::tempdir_in(parent)?;
        let backup = old.path().join("previous");
        let had_old = fs::symlink_metadata(destination).is_ok();
        ensure!(!cancel.load(Ordering::Relaxed), "cancelled");
        if had_old {
            fs::rename(destination, &backup)?;
        }
        if let Err(error) = fs::rename(staged.path(), destination) {
            if had_old {
                fs::rename(&backup, destination)?;
            }
            return Err(error.into());
        }
        if let Err(error) = install_record::write(record, url, pin.sha256, &paths, root) {
            fs::rename(destination, staged.path())?;
            if had_old {
                fs::rename(&backup, destination)?;
            }
            return Err(error);
        }
        Ok(())
    })())
}

pub(super) async fn status(
    State(state): State<AppState>,
    Path(engine): Path<String>,
) -> impl IntoResponse {
    let Some(runtime) = selected(&engine) else {
        return Json(serde_json::json!({ "supported": false })).into_response();
    };
    let downloader = &state.native_music_downloads;
    let installed_pin = installed_runtime(downloader, &engine).map(|(installed, _)| &installed.pin);
    let installed = installed_pin.is_some_and(|pin| pin.url == runtime.pin.url && pin.sha256 == runtime.pin.sha256);
    let installed_revision = installed_pin.map(|pin| pin.revision);
    let shared = state.engine_runtime.missing(cuda_build());
    let common_bytes: u64 = shared.iter().map(|asset| asset.bytes).sum();
    let archive_bytes = if installed { 0 } else { runtime.pin.bytes };
    let shared_download = state.engine_runtime.downloader().active_for(&engine).await;
    let download = if shared_download
        .as_ref()
        .is_some_and(|download| !download.done)
    {
        shared_download
    } else {
        downloader.active_for(&engine).await.or(shared_download)
    };
    Json(serde_json::json!({
        "supported": true, "installed": installed && shared.is_empty(),
        "revision": runtime.pin.revision, "installed_revision": installed_revision, "bytes": archive_bytes + common_bytes,
        "download": download,
    }))
    .into_response()
}

pub(super) async fn start(
    State(state): State<AppState>,
    Path(engine): Path<String>,
) -> impl IntoResponse {
    let Some(runtime) = selected(&engine) else {
        return api_error(
            StatusCode::NOT_FOUND,
            "No native runtime for this engine and platform.".into(),
        )
        .into_response();
    };
    let (guard, pin) = match prepare_runtime(&state, &engine, runtime).await {
        Ok(prepared) => prepared,
        Err(error) => return api_error(StatusCode::CONFLICT, error.to_string()).into_response(),
    };
    tokio::spawn(async move {
        let _guard = guard;
        let _pin = pin;
        let cuda = cuda_build().map(|build| (state.engine_runtime.as_ref(), build));
        let _ = install_standalone(&state.native_music_downloads, cuda, runtime, None, &mut None).await;
    });
    (
        StatusCode::ACCEPTED,
        Json(serde_json::json!({ "started": true })),
    )
        .into_response()
}

pub(super) async fn apply_update(state: &AppState, engine: &str, revision: &str, hint: &mut Option<ManualArchive>) -> Result<()> {
    let runtime = selected(engine).filter(|runtime| runtime.pin.revision == revision)
        .with_context(|| format!("The runtime pin for {engine} changed; reload the update plan."))?;
    let (_guard, _pin) = prepare_runtime(state, engine, runtime).await?;
    let cancelled = Arc::new(AtomicBool::new(false));
    state.update_job.write().await.as_mut().expect("running update job").active_native_runtime =
        Some(update_screen::ActiveNativeRuntime { engine: engine.to_owned(), cancelled: cancelled.clone() });
    let is_cancelled = || cancelled.load(Ordering::Relaxed);
    let cuda = cuda_build().map(|build| (state.engine_runtime.as_ref(), build));
    let result = install_standalone(&state.native_music_downloads, cuda, runtime, Some(&is_cancelled), hint).await;
    let mut job = state.update_job.write().await;
    job.as_mut().expect("running update job").active_native_runtime = None;
    if is_cancelled() {
        *hint = None;
        anyhow::bail!("cancelled");
    }
    result
}

async fn prepare_runtime(
    state: &AppState, engine: &str, runtime: &'static Runtime,
) -> Result<(tokio::sync::OwnedMutexGuard<()>, InstallPin)> {
    let guard = state.native_music_setup.clone().try_lock_owned()
        .map_err(|_| anyhow::anyhow!("A native music runtime installation is already running."))?;
    let pin = InstallPin::register(runtime)?;
    state.native_music_downloads.clear_finished(engine).await;
    state.engine_runtime.downloader().clear_finished(engine).await;
    Ok((guard, pin))
}

async fn install_standalone(
    downloader: &Downloader, cuda: Option<(&EngineRuntime, CudaBuild)>, runtime: &'static Runtime,
    cancelled: Option<&(dyn Fn() -> bool + Sync)>, hint: &mut Option<ManualArchive>,
) -> Result<()> {
    let engine = runtime.pin.engine;
    let request_id = downloader.reserve_attempt();
    let result = install(downloader, cuda, runtime, request_id, cancelled).await;
    if let Err(error) = &result {
        downloader.fail_attempt(engine, request_id, format!("{error:#}"));
        *hint = downloader.active_for(engine).await.and_then(|download| download.manual_archive);
    }
    result
}

async fn install(
    downloader: &Downloader, cuda: Option<(&EngineRuntime, CudaBuild)>, runtime: &'static Runtime, request_id: RequestId,
    cancelled: Option<&(dyn Fn() -> bool + Sync)>,
) -> Result<()> {
    let engine = runtime.pin.engine;
    if let Some((shared_runtime, build)) = cuda {
        shared_runtime.install_missing_with_cancel(Some(build), engine, cancelled).await?;
    }
    ensure!(!cancelled.is_some_and(|check| check()), "cancelled");
    let cache = std::env::var_os("STUDIO_NATIVE_RUNTIME_CACHE")
        .map(PathBuf::from)
        .map(|dir| dir.join(runtime.pin.archive))
        .filter(|path| path.is_file());
    match cache {
        Some(path) => {
            downloader
                .install_local_archive_for_attempt(engine, request_id, &runtime.asset, &path, cancelled)
                .await
        }
        None => downloader.install_all_for_attempt(engine, request_id, &[&runtime.asset], cancelled).await,
    }
}

fn set_request(body: &Value) -> Result<(&str, Json<native_music_models::InstallRequest>), Response> {
    let model = body.get("model").and_then(Value::as_str).ok_or_else(|| {
        api_error(StatusCode::UNPROCESSABLE_ENTITY, "A native model set ID is required.".into()).into_response()
    })?;
    let request = serde_json::from_value(body.clone())
        .map_err(|error| api_error(StatusCode::UNPROCESSABLE_ENTITY, error.to_string()).into_response())?;
    Ok((model, Json(request)))
}

pub(super) async fn start_set(
    State(state): State<AppState>,
    Path(engine): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, Response> {
    let (model, request) = set_request(&body)?;
    let root = crate::native_profile_root().map_err(IntoResponse::into_response)?;
    let installed = match engine.as_str() {
        crate::ace::ENGINE_ID => crate::ace::resolve_installation(&root).engine_installed(),
        crate::native_minimax::ENGINE_ID => crate::native_minimax::Runtime::resolve_installation(&root).engine_installed(),
        _ => return Err(api_error(StatusCode::NOT_FOUND, format!("No native model sets for {engine}.")).into_response()),
    };
    let mut jobs = state.native_music_set_jobs.lock().await;
    if let Some(job) = jobs.get(&engine).filter(|job| !matches!(job.stage, SetStage::Failed(_))) {
        if matches!(&job.stage, SetStage::Runtime(cancelled) if cancelled.load(Ordering::Relaxed)) {
            return Err(api_error(StatusCode::CONFLICT, "The previous native model set installation is still stopping.".into()).into_response());
        }
        if job.model == model {
            let stage = if matches!(job.stage, SetStage::Runtime(_)) { "engine" } else { "model" };
            return Ok(Json(json!({"installing": true, "install_stage": stage})));
        }
        return Err(coded_error(
            StatusCode::CONFLICT,
            "native_set_install_busy",
            format!("The native model set {} is already installing for {engine}.", job.model),
        ).into_response());
    }
    if installed {
        let Json(mut response) = native_music_models::install(Path(engine.clone()), request).await?;
        jobs.remove(&engine);
        if response["installing"] == true {
            response["install_stage"] = json!("model");
        }
        return Ok(Json(response));
    }
    if !crate::components::sets(&engine).iter().any(|set| set.id == model) {
        return Err(api_error(StatusCode::NOT_FOUND, format!("The component catalogue has no {engine} set {model}.")).into_response());
    }
    let runtime = selected(&engine).ok_or_else(|| {
        api_error(StatusCode::NOT_FOUND, "No native runtime for this engine and platform.".into()).into_response()
    })?;
    let (guard, pin) = prepare_runtime(&state, &engine, runtime).await
        .map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()).into_response())?;
    let model = model.to_owned();
    let cancelled = Arc::new(AtomicBool::new(false));
    jobs.insert(engine.clone(), SetJob { model: model.clone(), stage: SetStage::Runtime(cancelled.clone()) });
    drop(jobs);

    tokio::spawn(async move {
        let request_id = state.native_music_downloads.reserve_attempt();
        let is_cancelled = || cancelled.load(Ordering::Relaxed);
        let cuda = cuda_build().map(|build| (state.engine_runtime.as_ref(), build));
        let result = install(&state.native_music_downloads, cuda, runtime, request_id, Some(&is_cancelled)).await;
        let mut jobs = state.native_music_set_jobs.lock().await;
        let result = if is_cancelled() { Err(anyhow::anyhow!("cancelled")) } else { result };
        if let Err(error) = result {
            let error = format!("{error:#}");
            state.native_music_downloads.fail_attempt(&engine, request_id, error.clone());
            jobs.insert(engine, SetJob { model, stage: SetStage::Failed(error) });
            return;
        }

        // Keep the set reserved until the weights downloader has published its own scoped state.
        let handoff = Arc::new(tokio::sync::Mutex::new(()));
        let publishing = handoff.clone().lock_owned().await;
        jobs.insert(engine.clone(), SetJob { model: model.clone(), stage: SetStage::StartingWeights(handoff) });
        drop(jobs);
        drop(pin);
        drop(guard);

        let response = native_music_models::install(Path(engine.clone()), request).await;
        let error = match response {
            Ok(Json(response)) if response["ready"] == true => None,
            Ok(Json(response)) if response["installing"] == true => {
                let mut profile = json!([{ "id": model }]);
                loop {
                    native_music_models::describe(&engine, &mut profile).await;
                    if !profile[0]["download"].is_null() {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
                None
            }
            Ok(_) => Some("Invalid native model installation response".into()),
            Err(response) => {
                let status = response.status();
                let error = match axum::body::to_bytes(response.into_body(), 4096).await {
                    Ok(body) => format!("{status}: {}", String::from_utf8_lossy(&body)),
                    Err(error) => format!("{status}: {error}"),
                };
                Some(error)
            }
        };
        let mut jobs = state.native_music_set_jobs.lock().await;
        if let Some(error) = error {
            jobs.insert(engine, SetJob { model, stage: SetStage::Failed(error) });
        } else {
            jobs.remove(&engine);
        }
        drop(jobs);
        drop(publishing);
    });
    Ok(Json(json!({"installing": true, "install_stage": "engine"})))
}

pub(super) async fn describe_sets(state: &AppState, engine: &str, profiles: &mut Value) {
    let job = state.native_music_set_jobs.lock().await.get(engine).cloned();
    native_music_models::describe(engine, profiles).await;
    let Some(job) = job else { return };
    let Some(row) = profiles.as_array_mut()
        .and_then(|rows| rows.iter_mut().find(|row| row["id"] == job.model))
    else { return };
    match &job.stage {
        SetStage::Runtime(_) => {
            row["installing"] = Value::Bool(true);
            row["install_stage"] = json!("engine");
            row["download"] = Value::Null;
        }
        SetStage::StartingWeights(_) => {
            row["installing"] = Value::Bool(true);
            row["install_stage"] = json!("model");
            row["download"] = Value::Null;
        }
        SetStage::Failed(error) => {
            row["download"] = json!({"downloaded_bytes": 0, "total_bytes": 0, "done": true, "error": error});
        }
    }
}

pub(super) async fn cancel_set(
    State(state): State<AppState>,
    Path(engine): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, Response> {
    let (model, request) = set_request(&body)?;
    let mut jobs = state.native_music_set_jobs.lock().await;
    if let Some(job) = jobs.get(&engine).filter(|job| job.model == model) {
        match &job.stage {
            SetStage::Runtime(cancelled) => {
                cancelled.store(true, Ordering::Relaxed);
                cancel_runtime_transfers(&state, &engine).await;
                return Ok(Json(json!({"cancelled": true})));
            }
            SetStage::StartingWeights(handoff) => {
                let handoff = handoff.clone();
                drop(jobs);
                let _published = handoff.lock().await;
                jobs = state.native_music_set_jobs.lock().await;
            }
            SetStage::Failed(_) => {}
        }
    }
    let result = native_music_models::cancel(Path(engine), request).await.map_err(IntoResponse::into_response);
    drop(jobs);
    result
}

pub(super) async fn cancel(
    State(state): State<AppState>,
    Path(engine): Path<String>,
) -> impl IntoResponse {
    let jobs = state.native_music_set_jobs.lock().await;
    let set_cancelled = if let Some(SetJob { stage: SetStage::Runtime(cancelled), .. }) = jobs.get(&engine) {
        cancelled.store(true, Ordering::Relaxed);
        true
    } else {
        false
    };
    let update = state.update_job.read().await;
    let update_cancelled = if let Some(runtime) = update.as_ref().and_then(|job| job.active_native_runtime.as_ref())
        .filter(|runtime| runtime.engine == engine)
    {
        runtime.cancelled.store(true, Ordering::Relaxed);
        true
    } else {
        false
    };
    let cancelled = cancel_runtime_transfers(&state, &engine).await;
    Json(json!({ "cancelled": cancelled || set_cancelled || update_cancelled }))
}

async fn cancel_runtime_transfers(state: &AppState, engine: &str) -> bool {
    let cancelled_runtime = state.native_music_downloads.cancel_for(engine).await;
    let cancelled_shared = state.engine_runtime.downloader().cancel_for(engine).await;
    cancelled_runtime || cancelled_shared
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[tokio::test]
    async fn native_runtime_network_failure_returns_the_manual_archive_to_the_updater() {
        let root = tempfile::tempdir().unwrap();
        let proxy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http = reqwest::Client::builder()
            .proxy(reqwest::Proxy::all(format!("http://{}", proxy.local_addr().unwrap())).unwrap())
            .timeout(std::time::Duration::from_millis(250))
            .build().unwrap();
        let downloader = downloader(root.path()).with_test_http(http);
        let url = "https://example.invalid/native-runtime-updater-fixture.zip";
        let archive = "native-runtime-updater-fixture.zip";
        let runtime = Box::leak(Box::new(Runtime {
            pin: Pin {
                engine: "minimaxmusic-cpp",
                platform: "fixture",
                revision: "fixture",
                directory: "updater-fixture",
                archive,
                url,
                bytes: 100,
                sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                executable: "fixture-engine",
                broken_windows_adapter_paths: false,
                required: BTreeMap::new(),
            },
            asset: Asset {
                id: "minimaxmusic-cpp",
                label: "Fixture runtime",
                kind: AssetKind::Runtime,
                url,
                relative_path: archive,
                bytes: 100,
                unzip_into: Some("updater-fixture"),
                marker: "fixture-engine",
                pick: &[],
                vram_gb: None,
                note: "Fixture runtime",
            },
        }));
        let _pin = InstallPin::register(runtime).unwrap();
        let mut hint = None;
        install_standalone(&downloader, None, runtime, None, &mut hint).await.unwrap_err();

        let download = downloader.active_for(runtime.pin.engine).await.unwrap();
        assert!(download.done && download.error.is_some());
        assert!(download.manual_archive.is_some(), "the downloader should record the recovery archive");
        let hint = serde_json::to_value(hint.expect("the updater should receive the recorded archive")).unwrap();
        assert_eq!(hint, json!({ "url": url, "path": downloader.path_of(&runtime.asset) }));
    }

    #[tokio::test]
    async fn native_music_install_keeps_verifying_a_pin_removed_by_catalogue_refresh() {
        let directory = tempfile::tempdir().unwrap();
        let archive_path = directory.path().join("fixture.zip");
        let mut zip = zip::ZipWriter::new(fs::File::create(&archive_path).unwrap());
        zip.start_file("fixture-engine", zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(b"unapproved runtime member").unwrap();
        zip.finish().unwrap();
        let bytes = fs::metadata(&archive_path).unwrap().len();
        let expected_archive = Box::leak(install_record::sha256_of(&archive_path).unwrap().into_boxed_str());
        let url = "https://example.invalid/removed-runtime-pin-fixture.zip";
        let runtime = Box::leak(Box::new(Runtime {
            pin: Pin {
                engine: "acestep-cpp",
                platform: "fixture",
                revision: "fixture",
                directory: "fixture",
                archive: "fixture.zip",
                url,
                bytes,
                sha256: expected_archive,
                executable: "fixture-engine",
                broken_windows_adapter_paths: false,
                required: BTreeMap::from([("fixture-engine", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")]),
            },
            asset: Asset {
                id: "acestep-cpp",
                label: "Fixture runtime",
                kind: AssetKind::Runtime,
                url,
                relative_path: "fixture.zip",
                bytes,
                unzip_into: Some("fixture"),
                marker: "fixture-engine",
                pick: &[],
                vram_gb: None,
                note: "Fixture runtime",
            },
        }));
        let live_install = InstallPin::register(runtime).unwrap();
        // The synthetic release represents the selected snapshot; the current
        // catalogue does not contain its URL.
        assert!(!runtimes().iter().any(|current| current.asset.url == url));
        assert_eq!(crate::pin_sha::sha256(url), Some(runtime.pin.sha256));
        let corrupt = directory.path().join("corrupt.zip");
        let mut changed = fs::read(&archive_path).unwrap();
        changed[0] ^= 1;
        fs::write(&corrupt, changed).unwrap();
        assert!(crate::pin_sha::check(url, &corrupt).unwrap_err().to_string().contains("differs from the pinned"));

        let downloads = downloader(directory.path());
        let error = downloads.install_local_archive_for_attempt(
            runtime.pin.engine, downloads.reserve_attempt(), &runtime.asset, &archive_path, None,
        ).await.unwrap_err();
        assert!(format!("{error:#}").contains("native runtime file fixture-engine does not match its pin"));
        assert!(!downloads.record_of(&runtime.asset).exists());
        assert!(!downloads.picked_into(&runtime.asset).exists());
        drop(live_install);
        assert_eq!(sha256(url), None);
    }

    #[test]
    fn runtime_pins_include_two_windows_and_linux_backends() {
        for runtime in runtimes() {
            let pin = &runtime.pin;
            assert_eq!(pin.revision.len(), 40);
            assert_eq!(pin.sha256.len(), 64);
            assert_eq!(sha256(pin.url), Some(pin.sha256));
            assert!(pin.required.contains_key(pin.executable));
            if !pin.platform.starts_with("macos-") {
                let library = if pin.platform.starts_with("windows-") {
                    "ggml-cuda.dll"
                } else {
                    "libggml-cuda.so"
                };
                for backend in ["cuda12", "cuda13"] {
                    assert!(
                        pin.required
                            .contains_key(format!("{backend}/{library}").as_str())
                    );
                }
            }
        }
    }

    #[cfg(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "macos", target_arch = "aarch64"),
    ))]
    #[test]
    fn bundled_yue_updates_without_an_old_receipt_and_rechecks_the_executable() {
        let root = tempfile::tempdir().unwrap();
        let downloads = downloader(root.path());
        let template = fixture_member_hashes(selected(crate::ace::ENGINE_ID).unwrap());
        let make = |revision: &'static str| -> &'static Runtime {
            let mut pin = template.pin.clone();
            pin.engine = crate::PRIMARY_MUSIC_ENGINE_ID;
            pin.revision = revision;
            let asset = Asset { id: pin.engine, label: "YuE2 runtime", ..template.asset };
            Box::leak(Box::new(Runtime { pin, asset }))
        };
        let bundled = make(bundled_yue_revision());
        assert!(update_from(&downloads, [bundled].into_iter()).is_none());
        let current = make("abcdef0123456789abcdef0123456789abcdef01");
        let plan = || candidate_for(&downloads, update_from(&downloads, [current].into_iter()));
        let row = plan().unwrap();
        assert_eq!(row.id, crate::PRIMARY_MUSIC_ENGINE_ID);
        assert_eq!(row.from.as_deref(), Some(bundled_yue_revision()));
        assert_eq!(row.to, current.pin.revision);
        let file = write_runtime_fixture(&downloads, current);
        assert!(plan().is_none());
        fs::write(&file, b"corrupted").unwrap();
        assert!(installed_by(&downloads, current).is_none());
        assert!(plan().is_some());
    }

    #[cfg(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "macos", target_arch = "aarch64"),
    ))]
    #[test]
    fn previous_native_runtime_is_offered_until_the_current_pin_is_installed() {
        for engine in [
            crate::ace::ENGINE_ID,
            #[cfg(windows)]
            crate::native_minimax::ENGINE_ID,
        ] {
            let root = tempfile::tempdir().unwrap();
            let downloads = downloader(root.path());
            let current = fixture_member_hashes(selected(engine).unwrap());
            let previous = fixture_member_hashes(host_runtimes(engine).nth(1).unwrap());
            let runtimes = || [current, previous].into_iter();
            let installed = || installed_from(&downloads, runtimes()).map(|(_, file)| file);
            let update = || update_from(&downloads, runtimes())
                .map(|(from, to)| (from, to.pin.revision));

            let plan = || update_screen::plan(
                candidate_for(&downloads, update_from(&downloads, runtimes())).into_iter().collect(),
                Vec::new(), Vec::new(), root.path(), "9.9.9",
            );
            assert!(update().is_none());
            assert!(plan().is_empty());
            let fallback = write_runtime_fixture(&downloads, previous);
            assert_eq!(installed().as_ref(), Some(&fallback));
            assert_eq!(update(), Some((previous.pin.revision, current.pin.revision)));
            if engine == crate::ace::ENGINE_ID {
                assert!(!requires_adapter_update(root.path(), engine, &fallback));
            }

            let pending = plan();
            assert_eq!(pending.updated.len(), 1);
            let row = &pending.updated[0];
            assert_eq!(row.part, update_screen::Part::NativeMusicRuntime);
            assert_eq!(row.id, engine);
            assert_eq!(row.from.as_deref(), Some(previous.pin.revision));
            assert_eq!(row.to, current.pin.revision);
            assert_eq!((row.bytes, row.download, pending.download), (current.pin.bytes, current.pin.bytes, current.pin.bytes));
            assert!(pending.show);

            let executable = write_runtime_fixture(&downloads, current);
            assert!(update().is_none());
            assert!(plan().is_empty());
            assert_eq!(installed().as_ref(), Some(&executable));
            assert!(fallback.is_file());

            // An unchanged URL and correct installed bytes cannot authenticate a
            // receipt that names a different archive.
            let record = downloads.record_of(&current.asset);
            let mut receipt: serde_json::Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
            receipt["sha256"] = serde_json::json!("0".repeat(64));
            fs::write(&record, serde_json::to_vec(&receipt).unwrap()).unwrap();
            assert!(installed_by(&downloads, current).is_none());
            assert_eq!(installed().as_ref(), Some(&fallback));
        }
    }

    #[cfg(any(
        windows,
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "macos", target_arch = "aarch64"),
    ))]
    fn fixture_member_hashes(runtime: &Runtime) -> &'static Runtime {
        let mut pin = runtime.pin.clone();
        pin.required.values_mut().for_each(|hash| *hash = FIXTURE_MEMBER_SHA);
        Box::leak(Box::new(Runtime { pin, asset: runtime.asset }))
    }

    const FIXTURE_MEMBER_SHA: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    #[cfg(any(
        windows,
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "macos", target_arch = "aarch64"),
    ))]
    fn write_runtime_fixture(downloads: &Downloader, runtime: &Runtime) -> PathBuf {
        let folder = downloads.picked_into(&runtime.asset);
        let files: Vec<_> = runtime.pin.required.keys().map(|name| folder.join(name)).collect();
        for file in &files {
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, b"abc").unwrap();
        }
        install_record::write(
            &downloads.record_of(&runtime.asset), runtime.pin.url, runtime.pin.sha256, &files, downloads.root(),
        ).unwrap();
        folder.join(runtime.pin.executable)
    }

    #[cfg(windows)]
    #[test]
    fn windows_ace_fallback_stays_available_for_requests_without_adapters() {
        assert_windows_adapter_fallback("acestep-cpp");
    }

    #[cfg(windows)]
    #[test]
    fn windows_minimax_fallback_stays_available_for_requests_without_adapters() {
        assert_windows_adapter_fallback(crate::native_minimax::ENGINE_ID);
    }

    #[cfg(windows)]
    fn assert_windows_adapter_fallback(engine: &str) {
        let root = tempfile::tempdir().unwrap();
        let downloads = downloader(root.path());
        let current = selected(engine).unwrap();
        assert!(!current.pin.broken_windows_adapter_paths);
        let previous = host_runtimes(engine)
            .find(|runtime| runtime.pin.broken_windows_adapter_paths)
            .unwrap();
        let previous = fixture_member_hashes(previous);
        let fallback = write_runtime_fixture(&downloads, previous);
        let (reported, actual) = installed_from(&downloads, [current, previous].into_iter()).unwrap();
        assert_eq!(actual, fallback);
        assert_eq!(reported.pin.revision, previous.pin.revision);
        assert_ne!(reported.pin.revision, current.pin.revision);
        let external = root.path().join("external").join(current.pin.executable);
        let selected = selected_executable(root.path(), engine, Some(&external)).unwrap();
        assert_eq!(selected["source"], "local");
        assert!(selected["revision"].is_null());
        assert!(requires_adapter_update(root.path(), engine, &fallback));
        let executable = downloads.picked_into(&current.asset).join(current.pin.executable);
        assert!(!requires_adapter_update(root.path(), engine, &executable));
    }

    #[tokio::test]
    async fn native_runtime_reinstalls_a_corrupted_same_length_member_from_the_same_pin() {
        let root = tempfile::tempdir().unwrap();
        let archive = root.path().join("source.zip");
        let mut zip = zip::ZipWriter::new(fs::File::create(&archive).unwrap());
        for name in ["native-server", "backend.dll"] {
            zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(b"abc").unwrap();
        }
        zip.finish().unwrap();

        let url = "https://example.invalid/native-runtime-same-length-fixture.zip";
        let archive_name = "native-runtime-same-length-fixture.zip";
        let bytes = fs::metadata(&archive).unwrap().len();
        let runtime = Box::leak(Box::new(Runtime {
            pin: Pin {
                engine: crate::ace::ENGINE_ID,
                platform: "fixture",
                revision: "fixture",
                directory: "native-runtime-same-length-fixture",
                archive: archive_name,
                url,
                bytes,
                sha256: Box::leak(install_record::sha256_of(&archive).unwrap().into_boxed_str()),
                executable: "native-server",
                broken_windows_adapter_paths: false,
                required: BTreeMap::from([
                    ("native-server", FIXTURE_MEMBER_SHA),
                    ("backend.dll", FIXTURE_MEMBER_SHA),
                ]),
            },
            asset: Asset {
                id: crate::ace::ENGINE_ID,
                label: "Fixture runtime",
                kind: AssetKind::Runtime,
                url,
                relative_path: archive_name,
                bytes,
                unzip_into: Some("native-runtime-same-length-fixture"),
                marker: "native-server",
                pick: &[],
                vram_gb: None,
                note: "Fixture runtime",
            },
        }));
        let _pin = InstallPin::register(runtime).unwrap();
        let downloads = downloader(root.path());
        let directory = downloads.picked_into(&runtime.asset);
        let record = downloads.record_of(&runtime.asset);
        let dll = directory.join("backend.dll");

        downloads.install_local_archive(runtime.pin.engine, &runtime.asset, &archive).await.unwrap();
        assert!(downloads.is_installed(&runtime.asset));
        let old_receipt = fs::read(&record).unwrap();
        let cancelled = install_tree(url, &archive, &directory, &record, downloads.root(), &AtomicBool::new(true))
            .unwrap().unwrap_err();
        assert_eq!(cancelled.to_string(), "cancelled");
        assert_eq!(fs::read(&record).unwrap(), old_receipt);
        assert_eq!(fs::read(&dll).unwrap(), b"abc");
        assert!(downloads.is_installed(&runtime.asset));

        let modified = fs::metadata(&dll).unwrap().modified().unwrap();
        fs::write(&dll, b"xyz").unwrap();
        fs::File::options().write(true).open(&dll).unwrap()
            .set_modified(modified + std::time::Duration::from_secs(5)).unwrap();
        assert_eq!(fs::metadata(&dll).unwrap().len(), 3);
        assert_eq!(install_record::matches(&record, url, downloads.root()), Some(true));
        assert!(installed_by(&downloads, runtime).is_none());
        assert!(!downloads.is_installed(&runtime.asset));

        downloads.install_local_archive(runtime.pin.engine, &runtime.asset, &archive).await.unwrap();
        assert_eq!(fs::read(&dll).unwrap(), b"abc");
        assert!(downloads.is_installed(&runtime.asset));
        assert_eq!(install_record::read(&record).unwrap().sha256, runtime.pin.sha256);
        assert!(archive.is_file());
    }

    #[tokio::test]
    #[ignore = "uses the pinned release archive or local runtime cache"]
    async fn pinned_runtime_installs_its_verified_members() {
        let cache = std::env::var_os("STUDIO_NATIVE_RUNTIME_CACHE").map(PathBuf::from);
        let engine = std::env::var("STUDIO_NATIVE_RUNTIME_TEST_ENGINE")
            .unwrap_or_else(|_| "acestep-cpp".into());
        let temporary = tempfile::tempdir().unwrap();
        let downloads = downloader(temporary.path());
        let runtime = selected(&engine).expect("supported host and test engine");
        if let Some(cache) = cache {
            let archive = cache.join(runtime.pin.archive);
            let destination = downloads.picked_into(&runtime.asset);
            let record = downloads.record_of(&runtime.asset);
            let rejected = install_tree(runtime.pin.url, &archive, &destination,
                &record, downloads.root(), &AtomicBool::new(true)).unwrap().unwrap_err();
            assert_eq!(rejected.to_string(), "cancelled");
            assert!(!destination.exists() && !record.exists());
            assert!(archive.is_file());
            downloads
                .install_local_archive(&engine, &runtime.asset, &archive)
                .await
                .unwrap();
            assert!(archive.is_file());
        } else {
            downloads
                .install_all(&engine, &[&runtime.asset])
                .await
                .unwrap();
        }
        let executable = installed_by(&downloads, runtime).unwrap();
        let folder = executable.parent().unwrap();
        for (member, sha) in &runtime.pin.required {
            assert_eq!(
                install_record::sha256_of(&folder.join(member)).unwrap(),
                *sha
            );
        }
        // A rejected reinstall must leave the good generation untouched.
        let corrupt = temporary.path().join("damaged.zip");
        fs::write(&corrupt, b"damaged").unwrap();
        assert!(
            install_tree(
                runtime.pin.url,
                &corrupt,
                folder,
                &downloads.record_of(&runtime.asset),
                downloads.root(), &AtomicBool::new(false)
            )
            .unwrap()
            .is_err()
        );
        assert_eq!(
            installed_by(&downloads, runtime).as_deref(),
            Some(executable.as_path())
        );
    }
}
