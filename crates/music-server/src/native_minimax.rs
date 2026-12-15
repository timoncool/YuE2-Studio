use std::{
    env, fs,
    io::{Read, Seek, SeekFrom},
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::Duration,
};

use tokio::sync::Mutex;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{EngineClient, engine_result};

pub(crate) const ENGINE_ID: &str = "minimaxmusic-cpp";

#[derive(Debug, Serialize)]
pub(crate) struct Profile {
    pub id: &'static str,
    pub label: &'static str,
    pub vram_gb: f64,
    pub total_bytes: u64,
    pub requires_cuda13: bool,
    #[serde(skip)]
    files: [&'static str; 5],
    #[serde(skip)]
    sizes: [u64; 5],
    #[serde(skip)]
    pins: [Option<&'static str>; 5],
}

#[derive(Debug, Serialize)]
pub(crate) struct ProfileStatus {
    #[serde(flatten)]
    pub profile: &'static Profile,
    pub ready: bool,
    pub missing: Vec<&'static str>,
    pub native_adapters: Vec<crate::adapters::Installed>,
}

/// The roles of a MiniMax Music3 set, in the order of `PROFILE_FILE_FIELDS`.
pub(crate) const ROLES: [&str; 5] = ["lm", "depth", "cond", "dit", "vae"];
pub(super) const PROFILE_FILE_FIELDS: [&str; 5] = [
    "lm_model",
    "depth_model",
    "cond_model",
    "dit_model",
    "vae_model",
];

#[derive(Deserialize)]
pub(crate) struct ComponentQuery {
    profile: Option<String>,
}

/// The files of every catalogue set by role, and whether the chosen set's launch root holds each.
pub(crate) async fn components(
    axum::extract::Query(query): axum::extract::Query<ComponentQuery>,
) -> std::result::Result<axum::Json<Value>, (axum::http::StatusCode, axum::Json<crate::ApiError>)> {
    let root = crate::studio_data_root()
        .ok_or_else(|| crate::api_error(axum::http::StatusCode::SERVICE_UNAVAILABLE, "Studio data folder is unavailable.".into()))?;
    let catalogue = profiles().map_err(crate::native_profile_error)?;
    let launch_profiles = match query.profile {
        Some(id) => {
            let profile = catalogue.iter().find(|profile| profile.id == id).ok_or_else(|| {
                crate::api_error(axum::http::StatusCode::NOT_FOUND, format!("Unknown MiniMax profile {id}."))
            })?;
            std::slice::from_ref(profile)
        }
        None => catalogue,
    };
    let roles = tokio::task::spawn_blocking(move || {
        Runtime::installation(&root).component_options(catalogue, launch_profiles)
    }).await.map_err(|error| crate::api_error(axum::http::StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(axum::Json(json!({ "roles": roles })))
}

/// The model sets of the component catalogue in use, built once per catalogue.
pub(crate) fn profiles() -> Result<&'static [Profile]> {
    use crate::components::{self, ModelSets};
    static CACHE: std::sync::Mutex<Option<(ModelSets, &'static [Profile])>> = std::sync::Mutex::new(None);
    let mut cache = CACHE.lock().map_err(|_| anyhow::anyhow!("MiniMax set cache is poisoned"))?;
    let snapshot = components::model_sets(ENGINE_ID)?;
    if let Some((seen, list)) = cache.as_ref() {
        if seen.same_snapshot(&snapshot) {
            return Ok(*list);
        }
    }
    let leak = |text: &str| -> &'static str { Box::leak(text.to_owned().into_boxed_str()) };
    let list = snapshot.sets()?
        .iter()
        .map(|set| {
            let label = set.label.get("en").with_context(|| format!("MiniMax set {} has no English name", set.id))?;
            let [lm, depth, cond, dit, vae] = ROLES.map(|role| snapshot.role_file(set, role));
            let entries = [lm?, depth?, cond?, dit?, vae?];
            let files = entries.map(|file| leak(file.path.rsplit('/').next().unwrap_or(&file.path)));
            let sizes = entries.map(|file| file.bytes);
            let pins = entries.map(|file| Some(leak(&file.sha256.to_ascii_lowercase())));
            Ok(Profile {
                id: leak(&set.id),
                label: leak(label),
                vram_gb: set.vram_gb,
                total_bytes: sizes.iter().sum(),
                requires_cuda13: set.requires.iter().any(|need| need == "cuda13"),
                files,
                sizes,
                pins,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    let list: &'static [Profile] = Box::leak(list.into_boxed_slice());
    *cache = Some((snapshot, list));
    Ok(list)
}

pub(super) fn profile(id: &str) -> Result<&'static Profile> {
    profiles()?.iter().find(|profile| profile.id == id)
        .with_context(|| format!("unknown MiniMax profile {id}"))
}

pub(crate) fn saved_profile(id: Option<&str>, replay: &Value) -> Result<&'static str> {
    replay_models(id, replay).map(|(profile, _)| profile.id)
}

pub(super) fn replay_models<'a>(id: Option<&str>, replay: &'a Value) -> Result<(&'static Profile, [&'a str; 5])> {
    let profiles = profiles()?;
    let declared = profiles.iter().find(|profile| Some(profile.id) == id);
    if PROFILE_FILE_FIELDS.iter().all(|field| replay.get(*field).is_none()) {
        let profile = declared.context("The MiniMax replay needs a recorded profile when model files are absent")?;
        return Ok((profile, profile.files));
    }
    let files = model_files(replay)?;
    let profile = declared.or_else(|| profiles.iter().find(|profile| profile.files == files))
        .context("The original MiniMax model files do not match an available profile")?;
    Ok((profile, files))
}

fn valid_model_file(file: &str) -> bool {
    file.ends_with(".gguf") && !file.contains(['/', '\\', ':']) && !file.chars().any(char::is_control)
}

pub(super) fn model_files(body: &Value) -> Result<[&str; 5]> {
    let [lm, depth, cond, dit, vae] = PROFILE_FILE_FIELDS.map(|field| {
        body.get(field).and_then(Value::as_str).filter(|file| valid_model_file(file))
            .with_context(|| format!("MiniMax model field {field} needs a GGUF filename"))
    });
    Ok([lm?, depth?, cond?, dit?, vae?])
}

pub(super) fn write_model_files(body: &mut Value, files: [&str; 5]) {
    for (field, file) in PROFILE_FILE_FIELDS.into_iter().zip(files) {
        body[field] = json!(file);
    }
}

#[derive(Debug, Deserialize)]
struct Props {
    models: ModelBuckets,
}

#[derive(Debug, Deserialize)]
struct ModelBuckets {
    lm: Vec<String>,
    depth: Vec<String>,
    cond: Vec<String>,
    dit: Vec<String>,
    vae: Vec<String>,
}

impl Profile {
    fn status_on_disk(&'static self, roots: &[PathBuf]) -> ProfileStatus {
        let missing = roots
            .iter()
            .map(|root| self.missing_at(root))
            .min_by_key(Vec::len)
            .unwrap_or_else(|| self.files.to_vec());
        ProfileStatus {
            profile: self,
            native_adapters: Vec::new(),
            ready: missing.is_empty(),
            missing,
        }
    }

    fn missing_at(&self, root: &Path) -> Vec<&'static str> {
        self.files_at(root).filter_map(|(file, exists)| (!exists).then_some(file)).collect()
    }

    fn files_at<'a>(&'a self, root: &'a Path) -> impl Iterator<Item = (&'static str, bool)> + 'a {
        // Receipts and the file-state cache avoid rehashing unchanged models.
        self.files
            .into_iter()
            .zip(self.sizes)
            .zip(self.pins)
            .map(move |((file, expected), pin)| {
                let exists = crate::downloads::model_file_matches(expected, pin, &root.join(file));
                (file, exists)
            })
    }
}

impl Props {
    fn missing_files<'a>(&self, files: [&'a str; 5]) -> Vec<&'a str> {
        let buckets = [
            &self.models.lm,
            &self.models.depth,
            &self.models.cond,
            &self.models.dit,
            &self.models.vae,
        ];
        files.into_iter()
            .zip(buckets)
            .filter_map(|(file, bucket)| {
                (!bucket.iter().any(|candidate| candidate == file)).then_some(file)
            })
            .collect()
    }

    fn profile_status(&self, profile: &'static Profile) -> ProfileStatus {
        let missing = self.missing_files(profile.files);
        ProfileStatus {
            profile,
            native_adapters: Vec::new(),
            ready: missing.is_empty(),
            missing,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Sampling {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lm_cfg: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lm_top_k: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dit_cfg: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub adapters: Vec<AdapterRef>,
    /// The file of each of the five roles this song loads in place of its set's, by role; all five or none.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub components: std::collections::BTreeMap<String, String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AdapterRef {
    pub name: String,
    pub lm_scale: f64,
    pub dit_scale: f64,
}

impl Sampling {
    fn validate(&self) -> Result<()> {
        for (label, value) in [("LM CFG", self.lm_cfg), ("DiT CFG", self.dit_cfg)] {
            if value.is_some_and(|value| value < 0.0 || !(value as f32).is_finite()) {
                bail!("MiniMax {label} must be finite and nonnegative");
            }
        }
        if self.lm_top_k.is_some_and(|value| value < 1) {
            bail!("MiniMax LM Top-K must be a positive integer");
        }
        if !self.components.is_empty() {
            if self.components.len() != ROLES.len() || !ROLES.iter().all(|role| self.components.contains_key(*role)) {
                bail!("MiniMax components name all five roles ({}) or none: the engine refuses a partial set", ROLES.join(", "));
            }
            if self.components.values().any(|file| !valid_model_file(file)) {
                bail!("MiniMax components are GGUF file names of the model folder");
            }
        }
        for adapter in &self.adapters {
            if adapter.name.is_empty() || adapter.name.starts_with('.') || adapter.name.contains(['/', '\\', ':'])
                || ![adapter.lm_scale, adapter.dit_scale].into_iter().all(|scale| (scale as f32).is_finite())
            {
                bail!("MiniMax adapter needs a folder name and finite scales");
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct SongRequest<'a> {
    pub caption: &'a str,
    pub lyrics: &'a str,
    pub duration_seconds: Option<f64>,
    pub steps: Option<u32>,
    pub seed: Option<i64>,
    pub lm_seed: Option<i64>,
    pub sampling: Sampling,
}

pub(super) fn request_body(profile: &Profile, request: &SongRequest<'_>) -> Result<Value> {
    if request.caption.trim().is_empty() || request.lyrics.trim().is_empty() {
        bail!("MiniMax requires both a style description and lyrics");
    }
    let duration = request.duration_seconds.unwrap_or(60.0);
    if !duration.is_finite() || duration <= 0.0 {
        bail!("MiniMax duration must be greater than zero");
    }
    let steps = request.steps.unwrap_or(30);
    if steps < 2 {
        bail!("MiniMax needs at least two inference steps");
    }
    let mut body = json!({
        "caption": request.caption,
        "lyrics": request.lyrics,
        "duration": duration,
        "steps": steps,
    });
    if let Some(seed) = request.seed {
        body["seed"] = json!(seed);
    }
    if let Some(seed) = request.lm_seed {
        body["lm_seed"] = json!(seed);
    }
    request.sampling.validate()?;
    if let Value::Object(mut parameters) = serde_json::to_value(&request.sampling)? {
        // the engine takes the components as its own model fields, set below
        parameters.remove("components");
        body.as_object_mut().expect("MiniMax request object").extend(parameters);
    }
    write_model_files(&mut body, profile.files);
    for (field, role) in PROFILE_FILE_FIELDS.into_iter().zip(ROLES) {
        if let Some(file) = request.sampling.components.get(role) {
            body[field] = json!(file);
        }
    }
    Ok(body)
}

#[derive(Clone)]
pub(crate) struct Client(EngineClient);

impl Client {
    /// Explicit loopback listener chosen by the MiniMax supervisor.
    pub(crate) fn new(port: u16) -> Result<Self> {
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .pool_max_idle_per_host(0)
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(30))
            .build()?;
        Ok(Self(EngineClient {
            base_url: format!("http://127.0.0.1:{port}"),
            http,
            health_cache: Default::default(),
        }))
    }

    async fn props(&self) -> Result<Props> {
        serde_json::from_value(self.0.props().await?)
            .context("MiniMax server did not return its model buckets")
    }

    /// The prompt length of a caption and lyrics, counted by the engine's own tokenizer.
    pub(crate) async fn tokenize(&self, caption: &str, lyrics: &str) -> Result<u64> {
        self.0.tokenize(caption, lyrics).await
    }

    pub(crate) async fn profiles(&self) -> Result<Vec<ProfileStatus>> {
        let props = self.props().await?;
        Ok(profiles()?
            .iter()
            .map(|profile| props.profile_status(profile))
            .collect())
    }

    pub(super) async fn submit(&self, profile_id: &str, mut body: Value) -> Result<String> {
        let missing = self.props().await?.missing_files(model_files(&body)?);
        if !missing.is_empty() {
            bail!("MiniMax profile {profile_id} is missing {}", missing.join(", "));
        }
        body["lm_batch_size"] = json!(1);
        body["synth_batch_size"] = json!(1);
        // Keep unencoded audio for the library importer.
        body["output_format"] = json!("wav32");
        let id = self.0.submit(body).await?.id;
        if id.is_empty() {
            bail!("MiniMax server returned an empty job id");
        }
        Ok(id)
    }

    pub(crate) async fn status(&self, job_id: &str) -> Result<String> {
        Ok(self.0.job(job_id).await?.status)
    }

    pub(crate) async fn cancel(&self, job_id: &str) -> Result<String> {
        Ok(self.0.cancel(job_id).await?.status)
    }

    pub(crate) async fn result(&self, job_id: &str) -> Result<Vec<engine_result::ResultTrack>> {
        let result = self.0.result(job_id).await?;
        let tracks = engine_result::parse_multipart_result(&result.content_type, &result.body)?;
        for track in &tracks {
            engine_result::audio_extension(&track.audio_content_type)?;
            if track.audio.is_empty() {
                bail!("MiniMax returned an empty audio track");
            }
        }
        Ok(tracks)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_engine_gets_the_planned_card_and_its_backend() {
        use crate::gpu_plan_fixtures::{UUID, args, cuda, env, vulkan};
        use crate::hardware::CudaBuild;
        use std::ffi::OsStr;
        let folder = tempfile::tempdir().unwrap();
        let library = if cfg!(windows) { "ggml-cuda.dll" } else { "libggml-cuda.so" };
        fs::create_dir(folder.path().join("cuda12")).unwrap();
        fs::write(folder.path().join("cuda12").join(library), b"backend").unwrap();

        let mut command = Command::new("minimax");
        Device::from_plan(&cuda((8, 9), Some(CudaBuild::Cuda12))).unwrap()
            .apply(&mut command, folder.path()).unwrap();
        assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), Some(OsStr::new(UUID)));
        assert_eq!(env(&command, "CUDA_DEVICE_ORDER"), Some(OsStr::new("PCI_BUS_ID")));
        assert_eq!(env(&command, "MM3_CUDA_BACKEND"), Some(folder.path().join("cuda12").join(library).as_os_str()));
        assert_eq!(args(&command), ["--device", "CUDA0"]);

        let mut command = Command::new("minimax");
        Device::from_plan(&cuda((7, 5), Some(CudaBuild::Cuda12))).unwrap()
            .apply(&mut command, folder.path()).unwrap();
        assert_eq!(args(&command), ["--device", "CUDA0", "--clamp-fp16"]);

        let mut command = Command::new("minimax");
        let error = Device::from_plan(&cuda((8, 9), Some(CudaBuild::Cuda13))).unwrap()
            .apply(&mut command, folder.path()).unwrap_err();
        assert!(error.to_string().contains("cuda13 backend is missing"), "{error}");
        let error = Device::from_plan(&cuda((8, 9), None)).unwrap_err();
        assert!(error.to_string().contains("no CUDA build"), "{error}");

        let mut command = Command::new("minimax");
        Device::from_plan(&vulkan()).unwrap().apply(&mut command, folder.path()).unwrap();
        assert_eq!(args(&command), ["--device", "Vulkan1"]);
        assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), None);

        let mut command = Command::new("minimax");
        Device::Default.apply(&mut command, folder.path()).unwrap();
        assert_eq!(args(&command), if cfg!(target_os = "macos") { Vec::<String>::new() } else { vec!["--device".to_owned(), "CPU".to_owned()] });
    }

    use axum::{
        Json, Router,
        extract::Query,
        http::header,
        routing::{get, post},
    };
    use std::{
        collections::HashMap,
        sync::{Arc, Mutex},
    };

    #[test]
    fn startup_diagnosis_only_uses_the_current_mini_max_run() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("engine.log");
        let old = "CUDA error: out of memory\n";
        fs::write(&path, format!("{old}listener unavailable\n")).unwrap();
        assert!(
            startup_failure_context(&path, old.len() as u64).starts_with("MiniMax did not start.")
        );
        assert!(startup_failure_context(&path, 0).starts_with("MiniMax ran out of GPU memory"));
    }

    #[test]
    fn startup_memory_diagnosis_distinguishes_host_device_and_unknown_allocations() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("engine.log");
        for (diagnostic, expected) in [
            (
                "[Load] Device backend: CPU\nfailed to allocate 4096 MB",
                "out of system memory",
            ),
            ("failed to allocate 4096 MB", "could not allocate memory"),
            ("cudaMalloc failed: out of memory", "out of GPU memory"),
            ("VK_ERROR_OUT_OF_DEVICE_MEMORY", "out of GPU memory"),
            (
                "[Load] Device backend: CUDA0\nVK_ERROR_OUT_OF_HOST_MEMORY",
                "out of system memory",
            ),
            (
                "[Load] Device backend: Vulkan0\nfailed to allocate 4096 MB",
                "out of GPU memory",
            ),
        ] {
            fs::write(&path, diagnostic).unwrap();
            let message = startup_failure_context(&path, 0);
            assert!(message.contains(expected), "{diagnostic}: {message}");
        }
    }

    #[test]
    fn minimax_missing_engine_and_truncated_profile_are_rejected_before_start() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path();
        let mut installation = Installation {
            executable: None,
            roots: vec![path.to_path_buf()],
            runtime_dirs: vec![],
            adapters_root: None,
        };
        let profile = &profiles().unwrap()[0];
        assert!(!installation.engine_installed());
        assert!(
            installation
                .for_profile(profile, None)
                .unwrap_err()
                .to_string()
                .contains("mm-server is missing")
        );
        let executable = path.join("mm-server");
        let shown_file = path.join(profile.files[0]);
        fs::write(&executable, []).unwrap();
        fs::write(shown_file, b"GGUF").unwrap();
        installation.executable = Some(executable);
        assert!(installation.engine_installed());
        assert_eq!(installation.profiles().unwrap()[0].missing, profile.files);
        assert!(
            installation
                .for_profile(profile, None)
                .unwrap_err()
                .to_string()
                .contains("profile minimal is incomplete")
        );
    }

    #[test]
    fn native_music_minimax_readiness_requires_a_complete_set_in_one_root() {
        static PROFILE: Profile = Profile {
            id: "fixture",
            label: "Fixture",
            vram_gb: 0.0,
            total_bytes: 15,
            requires_cuda13: false,
            files: ["lm", "depth", "cond", "dit", "vae"],
            sizes: [3; 5],
            pins: [None; 5],
        };
        let directory = tempfile::tempdir().unwrap();
        let preferred = directory.path().join("preferred");
        let other = directory.path().join("other");
        for (root, dit) in [(&preferred, &b"xy"[..]), (&other, &b"abc"[..])] {
            fs::create_dir(root).unwrap();
            for file in PROFILE.files {
                fs::write(root.join(file), if file == "dit" { dit } else { b"abc" }).unwrap();
            }
        }
        let invalid = PROFILE.status_on_disk(std::slice::from_ref(&preferred));
        assert!(!invalid.ready);
        assert_eq!(invalid.missing, ["dit"]);
        fs::remove_file(other.join("lm")).unwrap();
        let roots = [preferred, other];
        assert!(!PROFILE.status_on_disk(&roots).ready);
        fs::write(roots[1].join("lm"), b"abc").unwrap();
        assert!(PROFILE.status_on_disk(&roots).ready);
    }

    #[test]
    fn native_minimax_component_overrides_are_listed_for_the_base_sets_launch_root() {
        static PROFILES: [Profile; 2] = [
            Profile {
                id: "base",
                label: "Base",
                vram_gb: 0.0,
                total_bytes: 15,
                requires_cuda13: false,
                files: ["base-lm.gguf", "depth.gguf", "cond.gguf", "dit.gguf", "vae.gguf"],
                sizes: [3; 5],
                pins: [None; 5],
            },
            Profile {
                id: "other",
                label: "Other",
                vram_gb: 0.0,
                total_bytes: 15,
                requires_cuda13: false,
                files: ["other-lm.gguf", "depth.gguf", "cond.gguf", "dit.gguf", "vae.gguf"],
                sizes: [3; 5],
                pins: [None; 5],
            },
        ];
        let directory = tempfile::tempdir().unwrap();
        let roots = vec![directory.path().join("first"), directory.path().join("second")];
        for (root, profile) in roots.iter().zip(&PROFILES) {
            fs::create_dir(root).unwrap();
            for file in profile.files {
                fs::write(root.join(file), b"abc").unwrap();
            }
        }
        fs::write(roots[1].join("base-lm.gguf"), b"abc").unwrap();
        let executable = directory.path().join("mm-server");
        fs::write(&executable, []).unwrap();
        let first_root = fs::canonicalize(&roots[0]).unwrap();
        let installation = Installation { executable: Some(executable), roots, runtime_dirs: vec![], adapters_root: None };
        assert_eq!(installation.for_profile(&PROFILES[0], None).unwrap().models_root, first_root);
        let base = installation.component_options(&PROFILES, &PROFILES[..1]);
        assert_eq!(base["lm"][0], json!({"file": "base-lm.gguf", "installed": true}));
        assert_eq!(base["lm"][1], json!({"file": "other-lm.gguf", "installed": false}));
        let other = installation.component_options(&PROFILES, &PROFILES[1..]);
        assert_eq!(other["lm"][1]["installed"], true);
        let all = installation.component_options(&PROFILES, &PROFILES);
        assert_eq!(all["lm"][1]["installed"], false);

        fs::remove_file(installation.roots[1].join("base-lm.gguf")).unwrap();
        let replay_files = PROFILES[1].files.map(str::to_owned);
        assert_eq!(
            installation.for_profile(&PROFILES[0], Some(&replay_files)).unwrap().models_root,
            fs::canonicalize(&installation.roots[1]).unwrap(),
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn minimax_fixture_child() {
        let Ok(port) = env::var("YUE_MINIMAX_TEST_CHILD_PORT") else {
            return;
        };
        let listener = tokio::net::TcpListener::bind(format!("127.0.0.1:{port}"))
            .await
            .unwrap();
        let app = Router::new()
            .route("/health", get(|| async { "ok" }))
            .route(
                "/props",
                get(|| async {
                    Json(json!({"models": {"lm":[],"depth":[],"cond":[],"dit":[],"vae":[]}}))
                }),
            );
        axum::serve(listener, app).await.unwrap();
    }

    #[tokio::test]
    async fn minimax_reuses_an_owned_http_process_only_on_the_same_device() {
        use crate::{gpu_plan_fixtures::cuda, hardware::CudaBuild};

        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut command = Command::new(env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "native_minimax::tests::minimax_fixture_child",
                "--nocapture",
            ])
            .env("YUE_MINIMAX_TEST_CHILD_PORT", port.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        drop(listener);
        let mut child = Running::spawn(command, port).unwrap();
        child.wait_ready(Duration::from_secs(10)).await.unwrap();

        let folder = tempfile::tempdir().unwrap();
        let launch = Launch {
            executable: folder.path().join("mm-server"),
            models_root: folder.path().to_owned(),
            runtime_dirs: Vec::new(),
            adapters_root: None,
        };
        let plan = cuda((8, 9), Some(CudaBuild::Cuda12));
        let mut other_plan = plan.clone();
        other_plan.resolved_cuda_gpu.as_mut().unwrap().uuid =
            "GPU-00000000-0000-0000-0000-000000000003".into();
        child.launch = Some((launch.clone(), Device::from_plan(&plan).unwrap()));
        let runtime = Runtime::default();
        *runtime.running.lock().await = Some(child);

        runtime.start_with_device(launch.clone(), folder.path(), || Device::from_plan(&plan))
            .await.unwrap();
        assert!(runtime.healthy().await);

        let error = runtime.start_with_device(launch, folder.path(), || Device::from_plan(&other_plan))
            .await.err().unwrap();
        assert!(error.to_string().contains("cuda12 backend is missing"), "{error}");
        assert!(runtime.running.lock().await.is_none());
        assert!(!runtime.healthy().await);
        assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok());
    }

    #[tokio::test]
    async fn minimax_profile_dispatches_the_five_weight_files_and_returns_native_result() {
        let profile = &profiles().unwrap()[0];
        let overrides = ROLES.map(|role| format!("own-{role}.gguf"));
        let props = json!({"models": ROLES.into_iter().zip(profile.files).zip(&overrides)
            .map(|((role, filename), alternative)| (role.to_owned(), json!([filename, alternative])))
            .collect::<serde_json::Map<_, _>>()});
        let seen = Arc::new(Mutex::new(Vec::<Value>::new()));
        let synth = {
            let seen = seen.clone();
            move |Json(body): Json<Value>| async move {
                seen.lock().unwrap().push(body);
                Json(json!({"id": "fixture"}))
            }
        };
        let app = Router::new()
            .route("/props", get(move || async move { Json(props) }))
            .route("/synth", post(synth))
            .route("/job", get(|Query(query): Query<HashMap<String, String>>| async move {
                assert_eq!(query["id"], "fixture");
                if query.contains_key("result") {
                    ([(header::CONTENT_TYPE, "multipart/mixed; boundary=fixture")],
                     "--fixture\r\nContent-Type: application/json\r\n\r\n{\"seed\":42}\r\n--fixture\r\nContent-Type: audio/wav\r\n\r\naudio\r\n--fixture--\r\n")
                } else {
                    ([(header::CONTENT_TYPE, "application/json")], r#"{"status":"done"}"#)
                }
            }).post(|Query(query): Query<HashMap<String, String>>| async move {
                assert_eq!(query["id"], "fixture");
                assert_eq!(query["cancel"], "1");
                Json(json!({"status": "cancelled"}))
            }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client = Client::new(listener.local_addr().unwrap().port()).unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let profiles = client.profiles().await.unwrap();
        assert!(profiles[0].ready);
        assert!(!profiles[1].ready);

        let request = SongRequest {
            caption: "folk",
            lyrics: "[verse]\nThe morning light",
            duration_seconds: Some(3.2),
            steps: Some(2),
            seed: Some(42),
            ..Default::default()
        };
        assert!(super::profile("not-a-profile").is_err());
        let unavailable = profiles[1].profile;
        assert!(
            client
                .submit(unavailable.id, request_body(unavailable, &request).unwrap())
                .await
                .is_err()
        );
        assert!(
            request_body(profile, &SongRequest { lyrics: "", ..request.clone() }).is_err()
        );
        let old_body = request_body(profile, &request).unwrap();
        for key in ["lm_cfg", "lm_top_k", "dit_cfg"] {
            assert!(old_body.get(key).is_none());
        }
        let invalid = SongRequest { sampling: Sampling { lm_top_k: Some(0), ..Default::default() }, ..request.clone() };
        assert!(request_body(profile, &invalid).is_err());
        let chosen: std::collections::BTreeMap<String, String> = ROLES.iter().map(|role| (role.to_string(), format!("own-{role}.gguf"))).collect();
        let overridden = request_body(profile, &SongRequest { sampling: Sampling { components: chosen.clone(), ..Default::default() }, ..request.clone() }).unwrap();
        for (field, role) in PROFILE_FILE_FIELDS.into_iter().zip(ROLES) {
            assert_eq!(overridden[field], format!("own-{role}.gguf"), "the song loads its own {role}");
        }
        assert!(overridden.get("components").is_none(), "the engine gets its model fields, not the form's map");
        let partial: std::collections::BTreeMap<String, String> = chosen.into_iter().take(4).collect();
        assert!(request_body(profile, &SongRequest { sampling: Sampling { components: partial, ..Default::default() }, ..request.clone() }).is_err(), "the engine refuses a partial set");
        let request = SongRequest {
            sampling: Sampling { lm_cfg: Some(1.3), lm_top_k: Some(41), dit_cfg: Some(2.2),
                adapters: vec![AdapterRef { name: "test-dit".into(), lm_scale: 0.0, dit_scale: 0.65 }], ..Default::default() },
            ..request
        };
        let id = client.submit(profile.id, request_body(profile, &request).unwrap()).await.unwrap();
        assert_eq!(client.status(&id).await.unwrap(), "done");
        assert_eq!(client.cancel(&id).await.unwrap(), "cancelled");
        let result = client.result(&id).await.unwrap();
        assert_eq!(result[0].audio, b"audio");
        assert_eq!(result[0].replay_request["seed"], 42);
        let codes = "1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16";
        let legacy = json!({"caption":"folk","lyrics":"verse","audio_codes":codes,"seed":42});
        let mut custom = json!({"caption":"folk","lyrics":"verse","audio_codes":codes,"seed":43});
        write_model_files(&mut custom, overrides.each_ref().map(String::as_str));
        for mut saved in [legacy, custom] {
            let (profile, files) = replay_models(Some(profile.id), &saved).unwrap();
            let files = files.map(str::to_owned);
            write_model_files(&mut saved, files.each_ref().map(String::as_str));
            client.submit(profile.id, saved).await.unwrap();
        }
        let requests = seen.lock().unwrap();
        assert_eq!(requests.len(), 3);
        assert_eq!(requests[1]["audio_codes"], codes);
        assert_eq!(requests[2]["audio_codes"], codes);
        assert_eq!(requests[1]["seed"], 42);
        assert_eq!(requests[2]["seed"], 43);
        assert_eq!(requests[2]["output_format"], "wav32");
        assert_eq!(requests[0]["output_format"], "wav32");
        assert_eq!(requests[0]["lm_cfg"], 1.3);
        assert_eq!(requests[0]["lm_top_k"], 41);
        assert_eq!(requests[0]["dit_cfg"], 2.2);
        assert_eq!(requests[0]["adapters"], json!([{"name":"test-dit","lm_scale":0.0,"dit_scale":0.65}]));
        for ((field, file), alternative) in PROFILE_FILE_FIELDS.into_iter().zip(profile.files).zip(overrides) {
            assert_eq!(requests[0][field], file);
            assert_eq!(requests[1][field], file);
            assert_eq!(requests[2][field], alternative);
        }
        server.abort();
    }
}

/// An AppState can keep one of these. The caller holds the shared music-engine
/// lease through polling and import, so a backend switch waits for that job.
#[derive(Default)]
pub(crate) struct Runtime {
    running: Mutex<Option<Running>>,
}

impl Runtime {
    /// Search the current installation and the old registered MiniMax
    /// installations. Merely reading the catalogue never starts a process.
    pub(crate) fn installation(data_root: &Path) -> Installation {
        Installation::discover(data_root)
    }

    pub(crate) fn resolve_installation(data_root: &Path) -> Installation {
        Self::installation(data_root)
    }

    pub(crate) async fn start(&self, profile_id: &str, data_root: &Path) -> Result<Client> {
        let install = Self::resolve_installation(data_root);
        self.start_selected(profile(profile_id)?, data_root, install, None).await
    }

    pub(crate) async fn start_selected(
        &self,
        profile: &'static Profile,
        data_root: &Path,
        install: Installation,
        replay_files: Option<[String; 5]>,
    ) -> Result<Client> {
        let launch = tokio::task::spawn_blocking(move || install.for_profile(profile, replay_files.as_ref()))
            .await.context("the MiniMax model check stopped")??;
        self.start_with_device(launch, data_root, || {
            let plan = crate::cached_engine_gpu().map_err(anyhow::Error::msg)?;
            Device::from_plan(&plan)
        }).await
    }

    async fn start_with_device(
        &self,
        launch: Launch,
        data_root: &Path,
        select_device: impl FnOnce() -> Result<Device>,
    ) -> Result<Client> {
        let mut running = self.running.lock().await;
        let device = select_device()?;
        if let Some(current) = running.as_mut() {
            let same_launch = current.launch.as_ref().is_some_and(|(old_launch, old_device)| {
                old_launch == &launch && old_device == &device
            });
            if same_launch && current.child.try_wait()?.is_none() {
                // A long decode may briefly delay HTTP. Let the caller surface
                // the health failure; never spawn over an owned live process.
                if current.client.0.health().await {
                    return Ok(current.client.clone());
                }
                bail!("The MiniMax process is running but its health endpoint did not respond");
            }
            current.stop()?;
            running.take();
        }

        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .context("reserve a loopback port for MiniMax")?;
        let port = listener.local_addr()?.port();
        let log = data_root.join("minimax-engine.log");
        let log_start = fs::metadata(&log).map_or(0, |meta| meta.len());
        let command = launch.command(port, data_root, &device)?;
        drop(listener);
        let mut current = Running::spawn(command, port)?;
        if let Err(error) = current.wait_ready(Duration::from_secs(30)).await {
            drop(current);
            let context = startup_failure_context(&log, log_start);
            return Err(error).context(context);
        }
        current.launch = Some((launch, device));
        let client = current.client.clone();
        *running = Some(current);
        Ok(client)
    }

    /// The client of the engine already running and answering, without starting one.
    pub(crate) async fn running_client(&self) -> Option<Client> {
        let mut running = self.running.lock().await;
        let current = running.as_mut()?;
        (matches!(current.child.try_wait(), Ok(None)) && current.client.0.health().await).then(|| current.client.clone())
    }

    /// Only checks the loopback listener of our own child.
    pub(crate) async fn healthy(&self) -> bool {
        let mut running = self.running.lock().await;
        let Some(current) = running.as_mut() else {
            return false;
        };
        matches!(current.child.try_wait(), Ok(None)) && current.client.0.health().await
    }

    pub(crate) async fn stop(&self) {
        self.running.lock().await.take();
    }
}

fn startup_failure_context(log: &Path, start: u64) -> String {
    let diagnostic = (|| -> std::io::Result<String> {
        let mut file = fs::File::open(log)?;
        let tail = file.metadata()?.len().saturating_sub(64 * 1024);
        file.seek(SeekFrom::Start(start.max(tail)))?;
        let mut bytes = Vec::new();
        file.take(64 * 1024).read_to_end(&mut bytes)?;
        Ok(String::from_utf8_lossy(&bytes).to_lowercase())
    })()
    .unwrap_or_default();
    let backend = diagnostic.lines().rev().find_map(|line| {
        line.split_once("device backend:")
            .or_else(|| line.split_once("lm backend:"))
            .map(|(_, backend)| backend.trim_start())
    });
    let host_allocation = crate::describes_exhausted_ram(&diagnostic)
        || diagnostic.contains("vk_error_out_of_host_memory")
        || diagnostic.contains("failed to allocate host memory");
    let gpu_allocation = diagnostic.lines().any(|line| {
        line.contains("vk_error_out_of_device_memory")
            || (line.contains("cuda") || line.contains("vulkan"))
                && crate::describes_exhausted_memory(line)
    });
    let reason = if host_allocation {
        "MiniMax ran out of system memory while loading."
    } else if gpu_allocation {
        "MiniMax ran out of GPU memory while loading."
    } else if crate::describes_exhausted_memory(&diagnostic) {
        match backend {
            Some(name) if name.starts_with("cpu") => {
                "MiniMax ran out of system memory while loading."
            }
            Some(name)
                if ["cuda", "vulkan", "metal"]
                    .iter()
                    .any(|prefix| name.starts_with(prefix)) =>
            {
                "MiniMax ran out of GPU memory while loading."
            }
            _ => "MiniMax could not allocate memory while loading.",
        }
    } else {
        "MiniMax did not start."
    };
    format!("{reason} See {}", log.display())
}

/// Same resource and model-folder conventions as the native MiniMax manager.
/// An explicit override is authoritative, even if its target is missing.
pub(crate) struct Installation {
    executable: Option<PathBuf>,
    roots: Vec<PathBuf>,
    runtime_dirs: Vec<PathBuf>,
    adapters_root: Option<PathBuf>,
}

#[cfg(test)]
#[test]
fn native_adapter_inventory_requires_matching_engine_and_weights() {
    let root = tempfile::tempdir().unwrap();
    let install = Installation {
        executable: None, roots: Vec::new(), runtime_dirs: Vec::new(), adapters_root: Some(root.path().to_owned()),
    };
    for (id, engine, weights) in [("valid", ENGINE_ID, true), ("missing", ENGINE_ID, false), ("foreign", "acestep-cpp", true)] {
        let directory = root.path().join(id);
        fs::create_dir(&directory).unwrap();
        fs::write(directory.join("adapter.json"), json!({
            "id": id, "name": id, "engine": engine, "slots": ["dit"], "origin": {"type":"imported"}
        }).to_string()).unwrap();
        if weights { fs::write(directory.join("model.safetensors"), b"fixture").unwrap(); }
    }
    let adapters = install.native_adapters();
    assert_eq!(adapters.len(), 1);
    assert_eq!(adapters[0].meta.id, "valid");
}

impl Installation {
    fn discover(data_root: &Path) -> Self {
        let neighbors: Vec<_> = studio_hub_client::neighbors::others(data_root)
            .into_iter()
            .filter(|entry| entry.app == "minimax")
            .collect();
        let data_dirs: Vec<_> = std::iter::once(data_root.to_path_buf())
            .chain(neighbors.into_iter().map(|entry| entry.data_dir))
            .collect();
        let mut binaries = Vec::new();
        if let Ok(current) = env::current_exe() {
            if let Some(parent) = current.parent() {
                binaries.push(parent.join("resources/minimaxmusic-cpp"));
                if let Some(bundle) = parent.parent() {
                    binaries.push(bundle.join("Resources/resources/minimaxmusic-cpp"));
                    binaries.push(bundle.join("lib/YuE2 Studio/resources/minimaxmusic-cpp"));
                }
            }
        }
        for root in &data_dirs {
            if let Some(parent) = root.parent() {
                binaries.push(parent.join("resources/minimaxmusic-cpp"));
            }
        }
        if cfg!(target_os = "linux") {
            binaries.push(PathBuf::from(
                "/usr/lib/MiniMax Music3 Studio/resources/minimaxmusic-cpp",
            ));
        }
        if cfg!(target_os = "macos") {
            binaries.push(PathBuf::from("/Applications/MiniMax Music3 Studio.app/Contents/Resources/resources/minimaxmusic-cpp"));
        }
        for key in ["ProgramFiles", "LOCALAPPDATA"] {
            if cfg!(windows) {
                if let Some(root) = env::var_os(key) {
                    let mut root = PathBuf::from(root);
                    if key == "LOCALAPPDATA" {
                        root.push("Programs");
                    }
                    binaries.push(root.join("MiniMax Music3 Studio/resources/minimaxmusic-cpp"));
                }
            }
        }
        let bundle = env::var_os("MINIMAX_MM_SERVER_ROOT").map(PathBuf::from);
        let name = if cfg!(windows) {
            "mm-server.exe"
        } else {
            "mm-server"
        };
        let executable = override_path("YUE_MINIMAX_MM_SERVER_BIN", "MINIMAX_MM_SERVER_BIN")
            .or_else(|| match &bundle {
                Some(dir) => Some(dir.join(name)),
                None => {
                    crate::native_music_runtime::installed(data_root, ENGINE_ID).or_else(|| {
                        binaries
                            .into_iter()
                            .map(|dir| dir.join(name))
                            .find(|file| file.is_file())
                    })
                }
            });
        let roots = override_path("YUE_MINIMAX_MODELS_ROOT", "MINIMAX_MUSIC_MODELS_ROOT")
            .map(|root| vec![root])
            .unwrap_or_else(|| {
                data_dirs
                    .iter()
                    .map(|dir| dir.join("models").join(ENGINE_ID))
                    .chain(
                        executable
                            .as_deref()
                            .and_then(Path::parent)
                            .map(|dir| dir.join("models")),
                    )
                    .collect()
            });
        let runtime_dirs = data_dirs
            .iter()
            .map(|dir| {
                let runtime = dir.join("engine-runtime");
                if cfg!(target_os = "linux") {
                    runtime.join("cuda")
                } else {
                    runtime
                }
            })
            .collect();
        let adapters_root = std::iter::once(data_root.join("adapters").join(ENGINE_ID))
            .chain(data_dirs.iter().skip(1).map(|dir| dir.join("adapters")))
            .filter_map(|dir| dir.canonicalize().ok())
            .find(|dir| !native_adapters_at(dir).is_empty());
        Self { executable, roots, runtime_dirs, adapters_root }
    }

    pub(crate) fn engine_installed(&self) -> bool {
        self.executable.as_ref().is_some_and(|file| file.is_file())
    }

    pub(crate) fn executable(&self) -> Option<&Path> {
        self.executable.as_deref()
    }

    pub(crate) fn adapter_runtime_update(&self, data_root: &Path) -> bool {
        self.executable().is_some_and(|executable| {
            crate::native_music_runtime::requires_adapter_update(data_root, ENGINE_ID, executable)
        })
    }

    pub(crate) fn profiles(&self) -> Result<Vec<ProfileStatus>> {
        let adapters = self.native_adapters();
        Ok(profiles()?.iter().map(|profile| {
            let mut status = profile.status_on_disk(&self.roots);
            if status.ready && self.engine_installed() {
                status.native_adapters = adapters.clone();
            }
            status
        }).collect())
    }

    pub(crate) fn native_adapters(&self) -> Vec<crate::adapters::Installed> {
        let Some(root) = self.adapters_root.as_ref() else { return Vec::new() };
        native_adapters_at(root)
    }

    fn launch_root(&self, profile: &Profile) -> Option<&Path> {
        self.roots.iter()
            .find(|root| profile.files_at(root).all(|(_, exists)| exists))
            .map(PathBuf::as_path)
    }

    fn component_options(&self, catalogue: &[Profile], launch_profiles: &[Profile]) -> serde_json::Map<String, Value> {
        // A caller without a profile can only rely on files shared by every possible launch root.
        let roots: std::collections::BTreeSet<_> = launch_profiles.iter()
            .filter_map(|profile| self.launch_root(profile))
            .collect();
        ROLES.into_iter().enumerate().map(|(index, role)| {
            let files: std::collections::BTreeSet<_> = catalogue.iter().map(|profile| profile.files[index]).collect();
            let rows = files.into_iter().map(|file| {
                let installed = !roots.is_empty() && roots.iter().all(|root| root.join(file).is_file());
                json!({ "file": file, "installed": installed })
            }).collect();
            (role.into(), Value::Array(rows))
        }).collect()
    }

    fn for_profile(&self, profile: &'static Profile, replay_files: Option<&[String; 5]>) -> Result<Launch> {
        let executable = self.executable.as_ref().filter(|file| file.is_file())
            .context("MiniMax mm-server is missing. Install the runtime in Create or set YUE_MINIMAX_MM_SERVER_BIN to its executable.")?;
        let models_root = if let Some(files) = replay_files {
            self.roots.iter().find(|root| {
                files.iter().zip(profile.files).zip(profile.sizes).zip(profile.pins).all(|(((file, default), size), pin)| {
                    let path = root.join(file);
                    if file == default {
                        crate::downloads::model_file_matches(size, pin, &path)
                    } else {
                        // Independently selected components can come from a different
                        // set. Keep user-supplied, uncatalogued GGUFs usable as before.
                        profiles().is_ok_and(|list| {
                            let expected = list.iter().find_map(|p| {
                                p.files.iter().position(|&name| name == file).map(|i| (p.sizes[i],p.pins[i]))
                            });
                            expected.map_or_else(|| path.is_file(), |(size, pin)| crate::downloads::model_file_matches(size, pin, &path))
                        })
                    }
                })
            }).map(PathBuf::as_path)
                .with_context(|| format!("MiniMax replay needs these files together: {}", files.join(", ")))?
        } else {
            self.launch_root(profile)
                .with_context(|| {
                    format!(
                        "MiniMax profile {} is incomplete: {}",
                        profile.id,
                        profile.status_on_disk(&self.roots).missing.join(", ")
                    )
                })?
        };
        Ok(Launch {
            executable: fs::canonicalize(executable)
                .context("resolve the installed MiniMax engine")?,
            models_root: fs::canonicalize(models_root)
                .context("resolve the installed MiniMax model folder")?,
            runtime_dirs: self.runtime_dirs.clone(),
            adapters_root: self.adapters_root.clone(),
        })
    }
}

fn native_adapters_at(root: &Path) -> Vec<crate::adapters::Installed> {
    let library = crate::adapters::AdapterLibrary::at(root.to_owned(), ENGINE_ID);
    library.installed(None).into_iter().filter(|entry| {
        let id = &entry.meta.id;
        entry.error.is_none() && !id.is_empty() && !id.starts_with('.') && !id.contains(['/', '\\', ':'])
            && entry.meta.slots.iter().any(|slot| matches!(slot.as_str(), "lm" | "dit"))
            && fs::read_dir(root.join(id)).is_ok_and(|files| files.flatten().any(|file|
                file.path().is_file() && file.path().extension().is_some_and(|extension| extension == "safetensors")))
    }).collect()
}

fn override_path(primary: &str, legacy: &str) -> Option<PathBuf> {
    env::var_os(primary)
        .or_else(|| env::var_os(legacy))
        .map(PathBuf::from)
}

#[derive(Debug, PartialEq, Eq)]
enum Device {
    Cuda {
        uuid: String,
        build: crate::hardware::CudaBuild,
        clamp_fp16: bool,
    },
    Vulkan {
        index: u32,
        identity: String,
    },
    Default,
}

impl Device {
    fn from_plan(plan: &crate::EngineOptions) -> Result<Self> {
        if let Some(card) = &plan.resolved_cuda_gpu {
            Ok(Self::Cuda {
                uuid: card.uuid.clone(),
                build: card.build.context("MiniMax has no CUDA build for the selected card")?,
                clamp_fp16: card.compute < (8, 0),
            })
        } else if let Some(card) = &plan.resolved_vulkan_gpu {
            Ok(Self::Vulkan {
                index: card.index,
                identity: card.identity.clone(),
            })
        } else {
            Ok(Self::Default)
        }
    }

    fn apply(&self, command: &mut Command, folder: &Path) -> Result<()> {
        use music_engine::yue_server::{ChildGpu, apply_child_gpu};
        match self {
            Self::Cuda { uuid, build, clamp_fp16 } => {
                let library = if cfg!(windows) {
                    "ggml-cuda.dll"
                } else {
                    "libggml-cuda.so"
                };
                let backend = folder.join(build.folder()).join(library);
                if backend.is_file() {
                    command.env("MM3_CUDA_BACKEND", backend);
                } else if !folder.join(library).is_file() {
                    bail!(
                        "MiniMax {} backend is missing from {}",
                        build.folder(),
                        folder.display()
                    );
                }
                apply_child_gpu(command, ChildGpu::Cuda(uuid));
                command.args(["--device", "CUDA0"]);
                if *clamp_fp16 {
                    command.arg("--clamp-fp16");
                }
            }
            Self::Vulkan { index, .. } => {
                apply_child_gpu(command, ChildGpu::Vulkan(&format!("Vulkan{index}")));
            }
            Self::Default if !cfg!(target_os = "macos") => {
                command.args(["--device", "CPU"]);
            }
            Self::Default => {}
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Launch {
    executable: PathBuf,
    models_root: PathBuf,
    runtime_dirs: Vec<PathBuf>,
    adapters_root: Option<PathBuf>,
}

impl Launch {
    fn command(&self, port: u16, data_root: &Path, device: &Device) -> Result<Command> {
        let folder = self
            .executable
            .parent()
            .context("MiniMax engine has no containing folder")?;
        let mut command = Command::new(&self.executable);
        command
            .current_dir(folder)
            .arg("--models")
            .arg(&self.models_root)
            .args([
                "--host",
                "127.0.0.1",
                "--port",
                &port.to_string(),
                "--max-batch",
                "1",
            ])
            .env_remove("MM3_CUDA_BACKEND")
            .stdin(Stdio::null());
        if let Some(root) = &self.adapters_root {
            command.arg("--adapters").arg(root);
        }
        device.apply(&mut command, folder)?;

        // Use the engine bundle and its installed runtime before inherited
        // search paths, without borrowing the YuE2 AppImage libraries.
        dub_core::proc::outside_appimage(&mut command);
        let mut dirs = vec![folder.to_path_buf()];
        dirs.extend(self.runtime_dirs.iter().filter(|dir| dir.is_dir()).cloned());
        if cfg!(windows) {
            dirs.push(crate::engine_bundle_root());
        }
        if cfg!(target_os = "linux") {
            command.env("LD_LIBRARY_PATH", env::join_paths(dirs)?);
        } else if cfg!(windows) {
            if let Some(path) = env::var_os("PATH") {
                dirs.extend(env::split_paths(&path));
            }
            command.env("PATH", env::join_paths(dirs)?);
        }

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        fs::create_dir_all(data_root)?;
        let log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(data_root.join("minimax-engine.log"))?;
        command
            .stdout(Stdio::from(log.try_clone()?))
            .stderr(Stdio::from(log));
        Ok(command)
    }
}

struct Running {
    child: Child,
    client: Client,
    launch: Option<(Launch, Device)>,
}

impl Running {
    fn spawn(command: Command, port: u16) -> Result<Self> {
        let client = Client::new(port)?;
        let child = music_core::process::spawn_dying_with_parent(command)
            .context("start MiniMax mm-server")?;
        music_core::process::adopt(&child);
        Ok(Self {
            child,
            client,
            launch: None,
        })
    }

    async fn wait_ready(&mut self, timeout: Duration) -> Result<()> {
        tokio::time::timeout(timeout, async {
            loop {
                if let Some(status) = self.child.try_wait()? {
                    bail!("MiniMax mm-server exited with {status}");
                }
                if self.client.0.health().await {
                    self.client.props().await?;
                    if let Some(status) = self.child.try_wait()? {
                        bail!("MiniMax mm-server exited with {status}");
                    }
                    return Ok(());
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .context("waiting for the MiniMax loopback listener timed out")?
    }

    fn stop(&mut self) -> Result<()> {
        if self.child.try_wait().context("check the MiniMax process")?.is_none() {
            self.child.kill().context("stop MiniMax")?;
            self.child.wait().context("wait for MiniMax to stop")?;
        }
        Ok(())
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}
