use super::*;
use adapters::{AdapterLibrary, AdapterMeta, Patch};
use serde_json::json;

type ApiResult<T> = Result<T, (StatusCode, Json<ApiError>)>;

// AdapterLibrary reads the index synchronously during listing and install planning.
// Pin the same snapshot for the family check and the operation, never across an await.
tokio::task_local! {
    static FAMILY_INDEX: Option<Arc<adapters::AdapterIndex>>;
}

pub(crate) fn adapter_index() -> Option<Arc<adapters::AdapterIndex>> {
    FAMILY_INDEX.try_with(Clone::clone)
        .unwrap_or_else(|_| component_store::components::adapter_index())
}

struct Family {
    engine: &'static str,
    library: Arc<AdapterLibrary>,
}

fn check_path(path: &std::path::Path, directory: bool) -> anyhow::Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if directory && error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        anyhow::ensure!(metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0, "Invalid adapter link");
    }
    anyhow::ensure!(
        if directory { metadata.is_dir() } else { metadata.is_file() },
        "Invalid adapter path"
    );
    Ok(())
}

impl Family {
    fn open(main: &Arc<AdapterLibrary>, family: &str) -> ApiResult<Self> {
        let engine = match family {
            native_minimax::ENGINE_ID => native_minimax::ENGINE_ID,
            ace::ENGINE_ID => ace::ENGINE_ID,
            _ => return Err(api_error(StatusCode::BAD_REQUEST, "unknown adapter family".into())),
        };
        let conflict = |error: anyhow::Error| api_error(StatusCode::CONFLICT, error.to_string());
        check_path(main.root(), true).map_err(conflict)?;
        let library = main.hub_target(engine, None).map_err(conflict)?;
        check_path(library.root(), true).map_err(conflict)?;
        Ok(Self { engine, library })
    }

    fn with_catalogue<T>(&self, operation: impl FnOnce(&Arc<AdapterLibrary>) -> T) -> T {
        let signed = adapter_index();
        if self.engine == native_minimax::ENGINE_ID && signed.is_some()
            && FAMILY_INDEX.sync_scope(signed.clone(), || self.library.offered().is_empty())
        {
            // None selects AdapterLibrary's validated embedded catalogue only for this call.
            return FAMILY_INDEX.sync_scope(None, || operation(&self.library));
        }
        FAMILY_INDEX.sync_scope(signed, || operation(&self.library))
    }

    fn begin_install(&self, ids: &[String]) -> anyhow::Result<()> {
        self.with_catalogue(|library| library.begin_install(ids))
    }

    async fn catalogue(&self) -> Value {
        let mut slots = Vec::new();
        if self.engine == native_minimax::ENGINE_ID {
            slots.push(json!({"id":"lm", "role":"composition"}));
        }
        slots.push(json!({"id":"dit", "role":"sound"}));
        json!({
            "family": self.engine,
            "slots": slots,
            "installed": self.library.installed(None),
            "catalog": self.with_catalogue(|library| library.offered()),
            "hub_families": adapters::hub_families(),
            "catalogue_sequence": components::sequence(),
            "model": Value::Null,
            "engine_checked": false,
            "download": self.library.downloader().active_for(adapters::SCOPE).await,
            "installing": self.library.installing(),
        })
    }

    fn metadata(&self, id: &str) -> ApiResult<(PathBuf, AdapterMeta)> {
        if id.is_empty() || id.starts_with('.') || id.ends_with(['.', ' '])
            || id.contains(['/', '\\', ':']) || id.chars().any(char::is_control)
        {
            return Err(api_error(StatusCode::BAD_REQUEST, "Invalid adapter id".into()));
        }
        let missing = || api_error(StatusCode::NOT_FOUND, format!("no adapter {id}"));
        let folder = self.library.root().join(id);
        let path = folder.join("adapter.json");
        check_path(&folder, true).map_err(|_| missing())?;
        check_path(&path, false).map_err(|_| missing())?;
        let file = fs::File::open(&path).map_err(|_| missing())?;
        let meta: AdapterMeta = serde_json::from_reader(file).map_err(|_| missing())?;
        if meta.id != id || meta.engine != self.engine {
            return Err(missing());
        }
        Ok((path, meta))
    }

    fn update(&self, id: &str, patch: Patch) -> ApiResult<AdapterMeta> {
        let (path, mut meta) = self.metadata(id)?;
        if let Some(scales) = patch.scales {
            for (slot, &scale) in &scales {
                let supported = slot == "dit" || (self.engine == native_minimax::ENGINE_ID && slot == "lm");
                if !supported || !meta.slots.contains(slot) || !(scale as f32).is_finite()
                    || meta.range.is_some_and(|[min, max]| !(min..=max).contains(&scale))
                {
                    return Err(api_error(StatusCode::BAD_REQUEST, format!("Invalid adapter scale for {slot}")));
                }
            }
            meta.scales = scales;
        }
        if let Some(name) = patch.name {
            if !name.trim().is_empty() {
                meta.name = adapters::Text::Plain(name.trim().to_owned());
            }
        }
        if let Some(trigger) = patch.trigger {
            meta.trigger = (!trigger.trim().is_empty()).then(|| trigger.trim().to_owned());
        }
        // Keep the validated snapshot and destination together; update() rereads the id from disk.
        let conflict = |error: std::io::Error| api_error(StatusCode::CONFLICT, error.to_string());
        let mut temporary = tempfile::NamedTempFile::new_in(self.library.root().join(id)).map_err(conflict)?;
        serde_json::to_writer_pretty(&mut temporary, &meta)
            .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
        temporary.persist(path).map_err(|error| conflict(error.error))?;
        Ok(meta)
    }

    fn remove(&self, id: &str) -> ApiResult<StatusCode> {
        self.metadata(id)?;
        self.library.remove(id).map_err(|error| api_error(StatusCode::NOT_FOUND, error.to_string()))?;
        Ok(StatusCode::NO_CONTENT)
    }
}

pub(super) fn routes() -> Router<Arc<AdapterLibrary>> {
    Router::new()
        .route("/v1/adapters/families/{family}", get(list))
        .route("/v1/adapters/families/{family}/install", post(install).patch(update).delete(remove))
        .route("/v1/adapters/families/{family}/{id}", axum::routing::patch(update).delete(remove))
}

async fn list(State(main): State<Arc<AdapterLibrary>>, Path(family): Path<String>) -> ApiResult<Json<Value>> {
    Ok(Json(Family::open(&main, &family)?.catalogue().await))
}

async fn install(
    State(main): State<Arc<AdapterLibrary>>,
    Path(family): Path<String>,
    Json(input): Json<InstallAdaptersRequest>,
) -> ApiResult<Json<Value>> {
    let target = Family::open(&main, &family)?;
    target.begin_install(&input.ids).map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?;
    Ok(Json(json!({"started": true})))
}

#[derive(Deserialize)]
struct AdapterPath {
    family: String,
    // Axum matches the literal install route before the parameterized adapter route.
    #[serde(default = "install_id")]
    id: String,
}

fn install_id() -> String {
    "install".into()
}

async fn update(
    State(main): State<Arc<AdapterLibrary>>,
    Path(AdapterPath { family, id }): Path<AdapterPath>,
    Json(patch): Json<Patch>,
) -> ApiResult<Json<AdapterMeta>> {
    Family::open(&main, &family)?.update(&id, patch).map(Json)
}

async fn remove(
    State(main): State<Arc<AdapterLibrary>>,
    Path(AdapterPath { family, id }): Path<AdapterPath>,
) -> ApiResult<StatusCode> {
    Family::open(&main, &family)?.remove(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(root: &std::path::Path, id: &str, engine: &str, model: Option<&str>) {
        let folder = root.join(id);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("adapter.json"), json!({
            "id": id, "name": id, "engine": engine, "model": model,
            "slots": ["dit"], "scales": {"dit": 1.0}, "range": [-1, 1],
            "origin": {"type": "imported"}
        }).to_string()).unwrap();
        fs::write(folder.join("weights.safetensors"), b"weights").unwrap();
    }

    #[tokio::test]
    async fn adapter_install_path_supports_all_three_methods() {
        use axum::{body::Body, http::Request};
        let temp = tempfile::tempdir().unwrap();
        let main = Arc::new(AdapterLibrary::new(temp.path(), crate::model_manager::ENGINE_ID));
        let app: Router = routes().with_state(main.clone());
        for engine in [native_minimax::ENGINE_ID, ace::ENGINE_ID] {
            let family = Family::open(&main, engine).unwrap();
            fixture(family.library.root(), "install", engine, None);
            let path = format!("/v1/adapters/families/{engine}/install");
            for (method, body, status) in [
                ("POST", r#"{"ids":["not-in-catalogue"]}"#, StatusCode::CONFLICT),
                ("PATCH", r#"{"scales":{"dit":0.25}}"#, StatusCode::OK),
                ("DELETE", "", StatusCode::NO_CONTENT),
            ] {
                let request = Request::builder().uri(path.as_str()).method(method)
                    .header("content-type", "application/json").body(Body::from(body)).unwrap();
                assert_eq!(app.clone().oneshot(request).await.unwrap().status(), status);
                if method == "PATCH" {
                    assert_eq!(family.metadata("install").unwrap().1.scales["dit"], 0.25);
                }
            }
            assert!(!family.library.root().join("install").exists());
        }
    }

    #[tokio::test]
    async fn adapter_supplement_depends_on_signed_family_entries_not_component_sequence() {
        let temp = tempfile::tempdir().unwrap();
        let main = Arc::new(AdapterLibrary::new(temp.path(), crate::model_manager::ENGINE_ID));
        let mm = Family::open(&main, native_minimax::ENGINE_ID).unwrap();
        for engine in [crate::model_manager::ENGINE_ID, mm.engine] {
            let data: adapters::CatalogFileFormat = serde_json::from_value(json!({
                "version": 1,
                "adapters": [{
                    "id": "signed-only", "engine": engine, "kind": "other",
                    "name": "Signed", "description": "Test", "scales": {"dit": 1},
                    "files": [{
                        "url": "https://huggingface.co/test/repo/resolve/0000000000000000000000000000000000000000/main.safetensors",
                        "file": "main.safetensors", "bytes": 3
                    }]
                }]
            })).unwrap();
            data.validate().unwrap();
            FAMILY_INDEX.scope(Some(Arc::new(data.into_index())), async {
                let view = mm.catalogue().await;
                let entries = view["catalog"].as_array().unwrap();
                if engine == mm.engine {
                    assert_eq!(entries.len(), 1);
                    assert_eq!(entries[0]["id"], "signed-only");
                } else {
                    assert_eq!(entries.len(), 16);
                    assert_eq!(main.offered()[0].id, "signed-only");
                }
                let id = entries[0]["id"].as_str().unwrap();
                let error = mm.begin_install(&[id.into(), "absent".into()]).unwrap_err();
                assert_eq!(error.to_string(), "no catalogue adapter absent");
            }).await;
        }
    }

    #[tokio::test]
    async fn native_adapter_catalogues_and_install_batches_are_family_scoped() {
        let temp = tempfile::tempdir().unwrap();
        let main = Arc::new(AdapterLibrary::new(temp.path(), crate::model_manager::ENGINE_ID));
        for family in ["", "../bad", crate::model_manager::ENGINE_ID, "MiniMaxMusic-cpp", "ace-music-v1-flash"] {
            assert!(Family::open(&main, family).is_err());
        }
        let mm = Family::open(&main, native_minimax::ENGINE_ID).unwrap();
        let ace = Family::open(&main, ace::ENGINE_ID).unwrap();
        fixture(mm.library.root(), "shared", mm.engine, None);
        fixture(ace.library.root(), "shared", ace.engine, Some("2b"));
        fixture(ace.library.root(), "large", ace.engine, Some("xl"));
        let view = mm.catalogue().await;
        assert_eq!(view["family"], mm.engine);
        assert_eq!(view["engine_checked"], false);
        assert_eq!(view["installed"][0]["id"], "shared");
        assert_eq!(view["slots"], json!([{"id":"lm","role":"composition"},{"id":"dit","role":"sound"}]));
        let signed: Value = serde_json::from_str(include_str!("../../../docs/components/1/components.json")).unwrap();
        let expected: Vec<_> = signed["adapter_catalog"]["adapters"].as_array().unwrap().iter()
            .filter(|item| item["engine"] == crate::model_manager::ENGINE_ID)
            .map(|item| item["id"].as_str().unwrap()).collect();
        let sliders: Vec<_> = view["catalog"].as_array().unwrap().iter()
            .map(|item| item["id"].as_str().unwrap())
            .filter(|id| id.starts_with("mm3-slider-")).collect();
        assert_eq!(sliders.len(), 16);
        let yue = main.offered();
        assert_eq!(yue.iter().map(|entry| entry.id.as_str()).collect::<Vec<_>>(), expected);
        let foreign = yue[0].id.clone();
        assert!(mm.begin_install(std::slice::from_ref(&foreign)).is_err());
        // Planning reaches the final, foreign id only if every slider resolved. No download starts.
        let mut batch: Vec<String> = sliders.iter().map(|id| id.to_string()).collect();
        batch.push(foreign.clone());
        let error = mm.begin_install(&batch).unwrap_err();
        assert_eq!(error.to_string(), format!("no catalogue adapter {foreign}"));
        assert!(main.begin_install(&[foreign, sliders[0].into()]).is_err());
        assert!(ace.begin_install(&[sliders[0].into()]).is_err());
        assert!(main.installing().is_empty());

        let view = ace.catalogue().await;
        assert_eq!(view["slots"], json!([{"id":"dit","role":"sound"}]));
        let entries = view["installed"].as_array().unwrap();
        assert_eq!(entries.len(), 2);
        for model in ["2b", "xl"] {
            assert!(entries.iter().any(|entry| entry["model"] == model));
        }
        assert_eq!(ace.remove("shared").unwrap(), StatusCode::NO_CONTENT);
        assert!(ace.metadata("shared").is_err());
        assert!(ace.metadata("large").is_ok());
        assert!(mm.metadata("shared").is_ok());
    }

    #[test]
    fn native_adapter_changes_require_matching_metadata_and_valid_scales() {
        let temp = tempfile::tempdir().unwrap();
        let main = Arc::new(AdapterLibrary::new(temp.path(), crate::model_manager::ENGINE_ID));
        let mm = Family::open(&main, native_minimax::ENGINE_ID).unwrap();
        fixture(main.root(), "shared", crate::model_manager::ENGINE_ID, None);
        let original = main.root().join("shared/adapter.json");
        let before = fs::read(&original).unwrap();
        let root = mm.library.root();
        fixture(root, "shared", mm.engine, None);
        fixture(root, "foreign", ace::ENGINE_ID, Some("xl"));
        fixture(root, "forged", mm.engine, None);
        fs::copy(root.join("shared/adapter.json"), root.join("forged/adapter.json")).unwrap();
        let patch = |slot: &str, scale| Patch {
            scales: Some([(slot.to_owned(), scale)].into()),
            ..Default::default()
        };
        for id in ["../shared", "foreign", "forged"] {
            assert!(mm.update(id, patch("dit", 0.5)).is_err());
            assert!(mm.remove(id).is_err());
        }
        for (slot, scale) in [("lm", 0.5), ("dit", f64::NAN), ("dit", f64::MAX), ("dit", -1.1), ("dit", 1.1)] {
            assert!(mm.update("shared", patch(slot, scale)).is_err());
        }
        assert_eq!(mm.metadata("shared").unwrap().1.scales["dit"], 1.0);
        mm.update("shared", patch("dit", -0.5)).unwrap();
        assert_eq!(mm.metadata("shared").unwrap().1.scales["dit"], -0.5);
        assert_eq!(fs::read(root.join("shared/weights.safetensors")).unwrap(), b"weights");
        assert_eq!(fs::read(&original).unwrap(), before);
        mm.remove("shared").unwrap();
        assert!(!root.join("shared").exists());
        assert_eq!(fs::read(original).unwrap(), before);
    }
}
