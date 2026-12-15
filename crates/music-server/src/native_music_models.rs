//! Downloading the weights of the native ACE-Step and MiniMax Music3 sets into
//! `models/<engine>/`. The sets and their files come from the component catalogue.

use std::sync::{Arc, OnceLock, Weak};

use anyhow::Context;
use axum::{Json, extract::Path, http::StatusCode, response::{IntoResponse, Response}};
use serde::Deserialize;
use serde_json::Value;

use crate::downloads::{Asset, Downloader};
use crate::{ApiError, api_error, coded_error};

fn native(engine: &str) -> bool {
    engine == crate::ace::ENGINE_ID || engine == crate::native_minimax::ENGINE_ID
}

#[cfg(test)]
tokio::task_local! {
    static TEST_DOWNLOADER: Arc<Downloader>;
}

fn downloader() -> Option<Arc<Downloader>> {
    #[cfg(test)]
    if let Ok(downloader) = TEST_DOWNLOADER.try_with(Arc::clone) {
        return Some(downloader);
    }
    static DOWNLOADER: OnceLock<Option<Arc<Downloader>>> = OnceLock::new();
    DOWNLOADER
        .get_or_init(|| crate::studio_data_root().map(|root| Arc::new(Downloader::new(root))))
        .clone()
}

fn active_set(engine: &str) -> Option<&'static tokio::sync::Mutex<Weak<String>>> {
    static ACE: tokio::sync::Mutex<Weak<String>> = tokio::sync::Mutex::const_new(Weak::new());
    static MINIMAX: tokio::sync::Mutex<Weak<String>> = tokio::sync::Mutex::const_new(Weak::new());
    match engine {
        crate::ace::ENGINE_ID => Some(&ACE),
        crate::native_minimax::ENGINE_ID => Some(&MINIMAX),
        _ => None,
    }
}

fn scope(engine: &str, profile: &str) -> String {
    format!("{engine}:{profile}")
}

/// The catalogue files of a set that are not yet in the studio's own `models/<engine>`;
/// a file an older studio holds is taken from it by the downloader.
fn snapshot(engine: &str) -> anyhow::Result<crate::components::ModelSets> {
    crate::components::model_sets(match engine {
        crate::ace::ENGINE_ID => crate::ace::ENGINE_ID,
        crate::native_minimax::ENGINE_ID => crate::native_minimax::ENGINE_ID,
        _ => anyhow::bail!("Unknown native engine {engine}"),
    })
}

fn set_assets(snapshot: &crate::components::ModelSets, profile: &str) -> anyhow::Result<Vec<&'static Asset>> {
    let set = snapshot.sets()?.iter()
        .find(|set| set.id == profile)
        .with_context(|| format!("the component catalogue has no set {profile}"))?;
    set.roles.values().map(|id| snapshot.asset(id)).collect()
}

async fn missing_assets(snapshot: &crate::components::ModelSets, profile: &str) -> anyhow::Result<Vec<&'static Asset>> {
    let downloader = downloader().context("missing studio data folder")?;
    let assets = set_assets(snapshot, profile)?;
    tokio::task::spawn_blocking(move || {
        let mut missing = Vec::new();
        let mut seen = std::collections::BTreeSet::new();
        for asset in assets {
            if seen.insert(asset.id) && !downloader.is_installed(asset) {
                missing.push(asset);
            }
        }
        Ok(missing)
    }).await.context("the native model check stopped")?
}

/// The memory a set may take: the card's own on a graphics card; on a Mac, whose memory macOS and the studio share,
/// half of it up to 16 GiB and three quarters above.
fn set_budget_gb(hardware: &crate::hardware::Hardware) -> f64 {
    if !cfg!(target_os = "macos") {
        return hardware.total_vram_gb;
    }
    let unified = hardware.total_vram_gb.max(hardware.total_ram_gb);
    unified * if unified <= 16.0 { 0.5 } else { 0.75 }
}

/// The main set the card holds with the most memory to spare for quality: the largest whose video memory fits, the
/// smallest when none does.
fn recommended(sets: &[crate::components::ModelSet], vram_gb: f64) -> Option<String> {
    let main: Vec<_> = sets.iter().filter(|set| !set.advanced && set.vram_gb > 0.0).collect();
    let fits = main.iter().filter(|set| set.vram_gb <= vram_gb).max_by(|a, b| a.vram_gb.total_cmp(&b.vram_gb));
    fits.or_else(|| main.iter().min_by(|a, b| a.vram_gb.total_cmp(&b.vram_gb))).map(|set| set.id.clone())
}

/// Adds what the window needs to offer a download to each profile row of
/// `/v1/music/native/<engine>/profiles`.
pub(crate) async fn describe(engine: &str, profiles: &mut Value) {
    let Some(rows) = profiles.as_array_mut().filter(|_| native(engine)) else { return };
    let Ok(snapshot) = snapshot(engine) else { return };
    let Ok(sets) = snapshot.sets() else { return };
    let recommended = recommended(sets, set_budget_gb(&crate::hardware::hardware()));
    for row in rows {
        let Some(id) = row["id"].as_str().map(str::to_owned) else { continue };
        let set = sets.iter().find(|set| set.id == id);
        row["advanced"] = Value::Bool(set.is_some_and(|set| set.advanced));
        if let Some(set) = set {
            row["labels"] = serde_json::to_value(&set.label).unwrap_or(Value::Null);
            row["roles"] = serde_json::to_value(&set.roles).unwrap_or(Value::Null);
        }
        row["recommended"] = Value::Bool(recommended.as_deref() == Some(id.as_str()));
        let assets = missing_assets(&snapshot, &id).await;
        let download = match downloader() {
            Some(downloader) => downloader.active_for(&scope(engine, &id)).await,
            None => None,
        };
        let busy = download.as_ref().is_some_and(|download| !download.done);
        match &assets {
            Ok(assets) => {
                row["installable"] = Value::Bool(true);
                row["missing_bytes"] = Value::from(assets.iter().map(|asset| asset.bytes).sum::<u64>());
            }
            Err(error) => {
                row["installable"] = Value::Bool(false);
                row["install_error"] = Value::String(format!("{error:#}"));
            }
        }
        row["installing"] = Value::Bool(busy);
        row["download"] = serde_json::to_value(download).unwrap_or(Value::Null);
        row["install_path"] = Value::String(format!("/v1/music/native/{engine}/profiles/install"));
    }
}

#[derive(Deserialize)]
pub(crate) struct InstallRequest {
    model: String,
}

type Failure = (StatusCode, Json<ApiError>);

pub(crate) async fn install(Path(engine): Path<String>, Json(request): Json<InstallRequest>) -> Result<Json<Value>, Response> {
    let Some(active) = active_set(&engine) else {
        return Err(api_error(StatusCode::NOT_FOUND, format!("No native model sets for {engine}.")).into_response());
    };
    let mut active = active.lock().await;
    if let Some(model) = active.upgrade() {
        if *model == request.model {
            return Ok(Json(serde_json::json!({"installing": true})));
        }
        return Err(coded_error(
            StatusCode::CONFLICT,
            "native_set_install_busy",
            format!("The native model set {model} is already installing for {engine}."),
        ).into_response());
    }
    let Some(downloader) = downloader() else {
        return Err(api_error(StatusCode::NOT_FOUND, format!("No native model sets for {engine}.")).into_response());
    };
    let snapshot = snapshot(&engine).map_err(|error| api_error(StatusCode::NOT_FOUND, error.to_string()).into_response())?;
    let assets = missing_assets(&snapshot, &request.model).await
        .map_err(|error| api_error(StatusCode::NOT_FOUND, format!("{error:#}")).into_response())?;
    if assets.is_empty() {
        return Ok(Json(serde_json::json!({"ready": true})));
    }
    let scope = scope(&engine, &request.model);
    downloader.clear_finished(&scope).await;
    let download = downloader.queue_set(scope, assets);
    let model = Arc::new(request.model);
    *active = Arc::downgrade(&model);
    drop(active);
    tokio::spawn(async move {
        let _active_set = model;
        download.await;
        crate::mcp::announce("music_pair");
    });
    Ok(Json(serde_json::json!({"installing": true})))
}

pub(crate) async fn cancel(Path(engine): Path<String>, Json(request): Json<InstallRequest>) -> Result<Json<Value>, Failure> {
    let Some(downloader) = downloader().filter(|_| native(&engine)) else {
        return Err(api_error(StatusCode::NOT_FOUND, format!("No native model sets for {engine}.")));
    };
    let cancelled = downloader.cancel_for(&scope(&engine, &request.model)).await;
    Ok(Json(serde_json::json!({"cancelled": cancelled})))
}

/// The ACE-Step DiT files of the catalogue: a song can render with any of them in place of its set's own.
fn dit_assets() -> Vec<&'static Asset> {
    crate::components::files_under("")
        .into_iter()
        .filter(|(_, file)| file.part.as_deref() == Some("dit") && file.path.starts_with("models/acestep-cpp/"))
        .filter_map(|(id, _)| crate::components::asset(&id).ok())
        .collect()
}

fn dit_scope(file: &str) -> String {
    format!("{}:dit:{file}", crate::ace::ENGINE_ID)
}

/// Every DiT the ACE-Step form offers, whether it is on disk and how its download goes.
pub(crate) async fn dits() -> Result<Json<Value>, Failure> {
    let downloader = downloader().ok_or_else(|| api_error(StatusCode::SERVICE_UNAVAILABLE, "Studio data folder is unavailable.".into()))?;
    let mut rows = Vec::new();
    let installed_dits = tokio::task::spawn_blocking({
        let downloader = downloader.clone();
        move || dit_assets().into_iter().map(|asset| (asset, downloader.is_installed(asset))).collect::<Vec<_>>()
    }).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("The ACE-Step DiT check stopped: {error}")))?;
    for (asset, installed) in installed_dits {
        let download = downloader.active_for(&dit_scope(asset.id)).await;
        rows.push(serde_json::json!({"file": asset.id, "bytes": asset.bytes, "installed": installed, "download": download}));
    }
    Ok(Json(serde_json::json!({"dits": rows})))
}

#[derive(Deserialize)]
pub(crate) struct DitRequest {
    file: String,
}

pub(crate) async fn install_dit(Json(request): Json<DitRequest>) -> Result<Json<Value>, Failure> {
    static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    let downloader = downloader().ok_or_else(|| api_error(StatusCode::SERVICE_UNAVAILABLE, "Studio data folder is unavailable.".into()))?;
    let asset = dit_assets().into_iter().find(|asset| asset.id == request.file)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, format!("The catalogue has no ACE-Step DiT {}.", request.file)))?;
    let scope = dit_scope(asset.id);
    let _install = INSTALL.lock().await;
    if downloader.active_for(&scope).await.is_some_and(|download| !download.done) {
        return Ok(Json(serde_json::json!({"installing": true})));
    }
    let installed = tokio::task::spawn_blocking({
        let downloader = downloader.clone();
        move || downloader.is_installed(asset)
    }).await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("The ACE-Step DiT check stopped: {error}")))?;
    if installed {
        return Ok(Json(serde_json::json!({"ready": true})));
    }
    downloader.clear_finished(&scope).await;
    let download = downloader.queue_set(scope, vec![asset]);
    tokio::spawn(async move {
        download.await;
        crate::mcp::announce("music_pair");
    });
    Ok(Json(serde_json::json!({"installing": true})))
}

pub(crate) async fn cancel_dit(Json(request): Json<DitRequest>) -> Result<Json<Value>, Failure> {
    let downloader = downloader().ok_or_else(|| api_error(StatusCode::SERVICE_UNAVAILABLE, "Studio data folder is unavailable.".into()))?;
    Ok(Json(serde_json::json!({"cancelled": downloader.cancel_for(&dit_scope(&request.file)).await})))
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn dit_acknowledges_one_cancellable_download_for_concurrent_requests() {
        use super::*;

        let root = tempfile::tempdir().unwrap();
        let downloader = Arc::new(Downloader::new(root.path().to_owned()));
        let asset = dit_assets()[0];
        let blocker = downloader.hold_test_download("other-model", asset).await;
        let scope = dit_scope(asset.id);
        let request = || Json(DitRequest { file: asset.id.into() });

        TEST_DOWNLOADER.scope(downloader.clone(), async {
            let (first, second) = tokio::join!(install_dit(request()), install_dit(request()));
            for response in [first, second] {
                assert_eq!(response.unwrap().0, serde_json::json!({"installing": true}));
            }
            let progress = downloader.active_for(&scope).await.unwrap();
            assert_eq!(progress.asset_id, asset.id);
            assert!(!progress.done);

            assert_eq!(cancel_dit(request()).await.unwrap().0, serde_json::json!({"cancelled": true}));
            assert_eq!(cancel_dit(request()).await.unwrap().0, serde_json::json!({"cancelled": false}));
            let result = downloader.active_for(&scope).await.unwrap();
            assert!(result.done);
            assert_eq!(result.error.as_deref(), Some("cancelled"));
        }).await;

        drop(blocker);
        assert!(!root.path().join("models").exists());
    }

    #[tokio::test]
    async fn deleting_immediately_after_start_cancels_the_native_model_before_transfer() {
        use super::*;
        use axum::{Router, body::{Body, to_bytes}, http::{Method, Request}, routing::post};
        use std::time::Duration;
        use tower::ServiceExt;

        let root = tempfile::tempdir().unwrap();
        let downloader = Arc::new(Downloader::new(root.path().to_owned()));
        let engine = crate::native_minimax::ENGINE_ID;
        let model = "quality-q8";
        let scope = scope(engine, model);
        let path = format!("/v1/music/native/{engine}/profiles/install");
        let app = Router::new().route("/v1/music/native/{engine}/profiles/install", post(install).delete(cancel));
        let request = |method| {
            Request::builder()
                .method(method)
                .uri(path.as_str())
                .header("content-type", "application/json")
                .body(Body::from(serde_json::json!({"model": model}).to_string()))
                .unwrap()
        };

        TEST_DOWNLOADER.scope(downloader.clone(), async {
            let started = app.clone().oneshot(request(Method::POST)).await.unwrap();
            assert_eq!(started.status(), StatusCode::OK);
            let body = to_bytes(started.into_body(), 4096).await.unwrap();
            assert_eq!(serde_json::from_slice::<Value>(&body).unwrap(), serde_json::json!({"installing": true}));

            let cancelled = app.oneshot(request(Method::DELETE)).await.unwrap();
            assert_eq!(cancelled.status(), StatusCode::OK);
            let body = to_bytes(cancelled.into_body(), 4096).await.unwrap();
            assert_eq!(serde_json::from_slice::<Value>(&body).unwrap(), serde_json::json!({"cancelled": true}));

            tokio::time::timeout(Duration::from_secs(5), async {
                while active_set(engine).unwrap().lock().await.upgrade().is_some() {
                    tokio::task::yield_now().await;
                }
            }).await.expect("the cancelled worker must exit");
            let result = downloader.active_for(&scope).await.unwrap();
            assert!(result.done);
            assert_eq!(result.error.as_deref(), Some("cancelled"));
            assert!(!root.path().join("models").exists(), "the cancelled worker must not reach the transfer");
        }).await;
    }

    #[tokio::test]
    async fn a_native_music_request_for_a_different_set_conflicts_with_the_active_set() {
        use super::*;

        let engine = crate::ace::ENGINE_ID;
        let model = Arc::new(String::from("balanced"));
        *active_set(engine).unwrap().lock().await = Arc::downgrade(&model);

        let request = |model: &str| install(Path(engine.into()), Json(InstallRequest { model: model.into() }));
        let response = request("quality-q8").await.unwrap_err();
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let body = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["code"], "native_set_install_busy");
        assert!(body["error"].as_str().unwrap().contains(model.as_str()));
        assert_eq!(request("balanced").await.unwrap().0, serde_json::json!({"installing": true}));
    }

    #[test]
    fn the_recommended_set_is_the_largest_main_one_the_card_holds() {
        let ace = crate::components::sets(crate::ace::ENGINE_ID);
        assert_eq!(super::recommended(&ace, 8.0).as_deref(), Some("recommended-light"));
        assert_eq!(super::recommended(&ace, 12.0).as_deref(), Some("balanced"));
        assert_eq!(super::recommended(&ace, 24.0).as_deref(), Some("quality-q8"));
        assert_eq!(super::recommended(&ace, 2.0).as_deref(), Some("minimal"));
        let minimax = crate::components::sets(crate::native_minimax::ENGINE_ID);
        assert_eq!(super::recommended(&minimax, 16.0).as_deref(), Some("quality-q8"));
        assert!(minimax.iter().filter(|set| !set.advanced).count() == 4);
    }

    #[test]
    fn the_form_offers_every_ace_dit_of_the_catalogue_but_full_weights() {
        let dits = super::dit_assets();
        for file in ["acestep-v15-base-Q8_0.gguf", "acestep-v15-xl-base-Q4_K_M.gguf", "acestep-v15-xl-turbo-Q8_0.gguf", "acestep_1.5_xl_turbo_regrind_v1-Q8_0.gguf"] {
            assert!(dits.iter().any(|asset| asset.id == file), "{file}");
        }
        for asset in &dits {
            assert!(!asset.id.contains("BF16"), "{}", asset.id);
            assert!(!asset.url.contains("/resolve/main/") && crate::components::sha256(asset.url).is_some(), "{}", asset.url);
        }
    }

    #[test]
    fn native_model_set_keeps_roles_and_pin_from_its_captured_snapshot() {
        let engine = crate::ace::ENGINE_ID;
        let mut table: serde_json::Value = serde_json::from_str(include_str!(
            "../../../distribution/components-src/native-music-sets.json"
        )).unwrap();
        let before = crate::components::ModelSets::fixture(engine, table.clone());
        let old_dit = table["sets"][engine][0]["roles"]["dit"].as_str().unwrap().to_owned();
        let new_dit = "fixture-refresh-dit.gguf";
        let new_sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let mut revised = table["files"][&old_dit].clone();
        revised["sha256"] = serde_json::json!(new_sha);
        let old_sha = table["files"][&old_dit]["sha256"].as_str().unwrap().to_owned();
        table["files"][new_dit] = revised;
        table["sets"][engine][0]["roles"]["dit"] = serde_json::json!(new_dit);
        let after = crate::components::ModelSets::fixture(engine, table);

        let old_assets = super::set_assets(&before, "minimal").unwrap();
        let new_assets = super::set_assets(&after, "minimal").unwrap();
        let old = old_assets.iter().find(|asset| asset.id == old_dit).unwrap();
        let new = new_assets.iter().find(|asset| asset.id == new_dit).unwrap();
        assert_eq!((old.url, old.bytes, old.relative_path), (new.url, new.bytes, new.relative_path));
        assert_eq!(crate::components::asset_pin(old.url).unwrap().sha256, old_sha);
        assert_eq!(crate::components::asset_pin(new.url).unwrap().sha256, new_sha);
        assert!(!old_assets.iter().any(|asset| asset.id == new_dit));
        assert!(!new_assets.iter().any(|asset| asset.id == old_dit));
    }

    #[test]
    fn every_native_set_has_every_role_with_a_pinned_download() {
        for (engine, roles) in [
            (crate::ace::ENGINE_ID, &crate::ace::ROLES[..]),
            (crate::native_minimax::ENGINE_ID, &crate::native_minimax::ROLES[..]),
        ] {
            let sets = crate::components::sets(engine);
            assert!(!sets.is_empty(), "{engine} has no sets in the catalogue");
            for set in sets {
                for role in roles {
                    let id = set.roles.get(*role).unwrap_or_else(|| panic!("{engine}/{} has no {role}", set.id));
                    let asset = crate::components::asset(id).unwrap();
                    assert!(!asset.url.contains("/resolve/main/"), "{}", asset.url);
                    assert!(crate::components::sha256(asset.url).is_some(), "{}", asset.url);
                    assert!(asset.relative_path.starts_with(&format!("models/{engine}/")), "{}", asset.relative_path);
                }
            }
        }
    }
}
