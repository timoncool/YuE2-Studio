use super::*;
use crate::downloads::{Asset, AssetKind, Downloader};
use sha2::{Digest, Sha256};

const PINS: &str = include_str!("rvc_burn_assets.json");
const SCOPE: &str = "rvc-burn-runtime";

#[derive(Deserialize)]
struct Pin<'a> {
    label: &'a str,
    url: &'a str,
    file: &'a str,
    bytes: u64,
    sha256: &'a str,
    #[serde(borrow)]
    pick: Vec<&'a str>,
    #[serde(default)]
    headers: bool,
}

fn pins() -> &'static std::collections::BTreeMap<&'static str, Pin<'static>> {
    static PINS_LOCK: std::sync::OnceLock<std::collections::BTreeMap<&str, Pin<'static>>> =
        std::sync::OnceLock::new();
    PINS_LOCK.get_or_init(|| serde_json::from_str(PINS).expect("valid Burn component pins"))
}

pub(super) fn sha256(url: &str) -> Option<&'static str> {
    pins()
        .values()
        .find(|pin| pin.url == url)
        .map(|pin| pin.sha256)
}

pub(super) fn is_ort_asset(asset: &Asset) -> bool {
    if asset.kind != AssetKind::Runtime || asset.id != "ort" {
        return false;
    }
    let pin = &pins()["ort"];
    asset.url == pin.url
        && asset.pick == pin.pick.as_slice()
        && [Profile::Cuda12, Profile::Cuda13]
            .into_iter()
            .any(|profile| asset.unzip_into == Some(profile.folder()))
}

fn asset(key: &'static str, folder: Option<&'static str>) -> Asset {
    let pin = &pins()[key];
    Asset {
        id: key,
        label: pin.label,
        kind: AssetKind::Runtime,
        url: pin.url,
        relative_path: folder.map_or(pin.file, |flavour| {
            format!("packages/{flavour}/{}", pin.file).leak()
        }),
        bytes: pin.bytes,
        unzip_into: folder.filter(|_| !pin.headers),
        marker: pin.pick.first().copied().unwrap_or(pin.file),
        pick: &pin.pick,
        vram_gb: None,
        note: "Native RVC Burn component",
    }
}

#[derive(Clone, Copy)]
pub(super) enum Profile {
    Cuda12,
    Cuda13,
}

impl Profile {
    pub(super) fn folder(self) -> &'static str {
        match self {
            Self::Cuda12 => "cuda12",
            Self::Cuda13 => "cuda13",
        }
    }

    pub(super) fn from_folder(folder: &std::path::Path) -> Option<Self> {
        match folder.file_name()?.to_str()? {
            "cuda12" => Some(Self::Cuda12),
            "cuda13" => Some(Self::Cuda13),
            _ => None,
        }
    }

    fn runtime(self) -> &'static [Asset; 7] {
        static CUDA12: std::sync::OnceLock<[Asset; 7]> = std::sync::OnceLock::new();
        static CUDA13: std::sync::OnceLock<[Asset; 7]> = std::sync::OnceLock::new();
        let folder = Some(self.folder());
        match self {
            Self::Cuda12 => CUDA12.get_or_init(|| {
                [
                    "worker12", "nvrtc12", "ort", "ffmpeg", "cudart12", "crt12", "cccl12",
                ]
                .map(|key| asset(key, folder))
            }),
            Self::Cuda13 => CUDA13.get_or_init(|| {
                [
                    "worker13", "nvrtc13", "ort", "ffmpeg", "cudart13", "crt13", "cccl13",
                ]
                .map(|key| asset(key, folder))
            }),
        }
    }

    fn sdk_assets(self) -> impl Iterator<Item = &'static Asset> {
        self.runtime()
            .iter()
            .filter(|asset| pins()[asset.id].headers)
    }

    pub(super) fn sdk_dir(self, worker: &std::path::Path) -> PathBuf {
        sdk_dir(
            worker,
            self.sdk_assets().map(|asset| pins()[asset.id].sha256),
        )
    }

    pub(super) fn assets(self, training: bool) -> impl Iterator<Item = &'static Asset> {
        static MODELS: std::sync::OnceLock<[Asset; 4]> = std::sync::OnceLock::new();
        let models = MODELS.get_or_init(|| {
            ["content", "pitch", "generator", "discriminator"].map(|key| asset(key, None))
        });
        self.runtime()
            .iter()
            .chain(&models[..if training { 4 } else { 2 }])
    }
}

fn sdk_dir<'a>(worker: &std::path::Path, hashes: impl IntoIterator<Item = &'a str>) -> PathBuf {
    let mut digest = Sha256::new();
    for hash in hashes {
        digest.update(hash.as_bytes());
        digest.update([0]);
    }
    let hex: String = digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    worker.join(format!("cuda-sdk-{hex}"))
}

// NVRTC expects the combined SDK layout, including NVIDIA's separate header archives.
pub(super) fn prepare_sdk(profile: Profile, downloader: &Downloader) -> anyhow::Result<()> {
    let worker = downloader.runtime_dir(profile.folder());
    let sdk = profile.sdk_dir(&worker);
    install_sdk(
        &worker,
        &sdk,
        profile.sdk_assets().map(|asset| downloader.path_of(asset)),
    )
}

fn install_sdk(
    worker: &std::path::Path,
    sdk: &std::path::Path,
    archives: impl IntoIterator<Item = PathBuf>,
) -> anyhow::Result<()> {
    static PREPARE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = PREPARE.lock().unwrap_or_else(|error| error.into_inner());
    let complete = |root: &std::path::Path| {
        root.join("include/cuda_runtime.h").is_file()
            && root.join("include/crt/host_config.h").is_file()
            && (root.join("include/cuda/std/type_traits").is_file()
                || root.join("include/cccl/cuda/std/type_traits").is_file())
    };
    if complete(sdk) {
        return Ok(());
    }
    let stage = tempfile::tempdir_in(worker)?;
    for archive in archives {
        use anyhow::Context as _;
        let mut zip = zip::ZipArchive::new(std::fs::File::open(&archive)?)
            .with_context(|| format!("Read CUDA SDK archive {}", archive.display()))?;
        for index in 0..zip.len() {
            let mut entry = zip.by_index(index)?;
            let Some(path) = entry.enclosed_name() else {
                continue;
            };
            let relative: PathBuf = path.components().skip(1).collect();
            if entry.is_dir() || !relative.starts_with("include") {
                continue;
            }
            let path = stage.path().join(relative);
            std::fs::create_dir_all(path.parent().context("CUDA header path")?)?;
            std::io::copy(&mut entry, &mut std::fs::File::create(path)?)?;
        }
    }
    anyhow::ensure!(
        complete(stage.path()),
        "The CUDA Runtime Compilation headers are incomplete.",
    );
    // Use a same-volume temporary directory so only a complete SDK becomes visible.
    if sdk.is_dir() {
        let old = tempfile::tempdir_in(worker)?;
        std::fs::rename(sdk, old.path().join("cuda-sdk"))?;
    }
    match std::fs::rename(stage.path(), sdk) {
        Ok(()) => Ok(()),
        Err(_) if complete(sdk) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

pub(super) fn selected() -> Result<Profile, &'static str> {
    if !cfg!(all(windows, target_arch = "x86_64")) {
        return Err("The managed RVC Burn runtime is available on Windows x64.");
    }
    let hardware = hardware::hardware();
    let Some(compute) = hardware.compute_capability else {
        return Err("RVC Burn needs an NVIDIA CUDA card.");
    };
    if hardware.driver_major.unwrap_or(0) >= 610 && compute >= (7, 5) {
        return Ok(Profile::Cuda13);
    }
    // Burn compiles kernels using NVRTC. Its PTX needs the toolkit's driver,
    // rather than the older minor-version minimum for precompiled kernels.
    if hardware.driver_major.unwrap_or(0) >= 577 && compute >= (5, 2) {
        return Ok(Profile::Cuda12);
    }
    Err("RVC Burn needs an NVIDIA driver from the 577 series or newer.")
}

pub(super) fn downloader(data: &std::path::Path) -> Downloader {
    let root = data.join("rvc/burn");
    Downloader::with_runtimes(root.clone(), root.join("runtime"))
}

pub(super) fn present(downloader: &Downloader, asset: &Asset) -> bool {
    downloader.is_verified_install(asset)
}

fn download_code(error: &str) -> &'static str {
    if error == "cancelled" {
        "download_cancelled"
    } else if error.contains("could not connect to ") {
        "offline"
    } else {
        "download_failed"
    }
}

pub(super) async fn status(state: &AppState, runtime: &rvc_burn::Runtime) -> Value {
    let downloader = &state.rvc_burn_downloads;
    let profile = runtime.install_profile();
    let managed = profile.as_ref().ok().copied().flatten();
    let mut download = serde_json::json!(downloader.active_for(SCOPE).await);
    if let Some(error) = download["error"].as_str() {
        download["code"] = serde_json::json!(download_code(error));
    }
    let missing_bytes = managed.map_or(0, |profile| {
        profile
            .assets(true)
            .filter(|asset| !present(downloader, asset))
            .map(|asset| asset.bytes.saturating_sub(downloader.partial_bytes(asset)))
            .sum()
    });
    serde_json::json!({
        "installable": managed.is_some(),
        "profile": managed.map(Profile::folder),
        "missing_bytes": missing_bytes,
        "install_reason": profile.err(),
        "download": download,
    })
}

pub(super) async fn start(State(state): State<AppState>) -> impl IntoResponse {
    let runtime = rvc_burn::Runtime::discover_for(&state, true);
    let profile = match runtime.install_profile() {
        Ok(Some(profile)) => profile,
        Ok(None) => return Json(serde_json::json!({ "started": false })).into_response(),
        Err(reason) => return coded_error(StatusCode::CONFLICT, "download_failed", reason).into_response(),
    };
    let assets = profile.assets(true).collect();
    match state.rvc_burn_downloads.start_verified(SCOPE, assets).await {
        Ok(true) => (StatusCode::ACCEPTED, Json(serde_json::json!({ "started": true }))).into_response(),
        Ok(false) => Json(serde_json::json!({ "started": false })).into_response(),
        Err(error) => {
            let detail = format!("{error:#}");
            coded_error(StatusCode::CONFLICT, download_code(&detail), detail).into_response()
        }
    }
}

pub(super) async fn cancel(State(state): State<AppState>) -> Json<Value> {
    state.rvc_burn_downloads.cancel_for(SCOPE).await;
    rvc_burn::status(State(state)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    #[test]
    fn rvc_burn_download_results_have_distinct_codes() {
        assert_eq!(download_code("cancelled"), "download_cancelled");
        assert_eq!(download_code("could not connect to example.com (3 attempts)"), "offline");
        assert_eq!(download_code("the file did not match the pinned checksum"), "download_failed");
    }

    #[tokio::test]
    async fn burn_needs_a_verified_onnx_record_even_for_a_correctly_sized_dll() {
        let temp = tempfile::tempdir().unwrap();
        let downloader = downloader(temp.path());
        for profile in [Profile::Cuda12, Profile::Cuda13] {
            let asset = profile.runtime().iter().find(|asset| asset.id == "ort").unwrap();
            let libraries = crate::pin_sha::runtime_libraries(asset.url);
            assert_eq!(asset.pick.len(), libraries.len());
            for (name, _) in libraries {
                assert!(asset.pick.contains(name), "{} must extract {name}", profile.folder());
            }

            let (key, size) = install_record::key_file(asset.url).unwrap();
            assert_eq!(asset.pick[0], key);
            assert_eq!(asset.pick[1], "onnxruntime_providers_shared.dll");
            let destination = downloader.picked_into(asset);
            std::fs::create_dir_all(&destination).unwrap();
            let mut files = Vec::new();
            for &name in asset.pick {
                let path = destination.join(name);
                let file = std::fs::File::create(&path).unwrap();
                file.set_len(if name == key { size } else { 128 }).unwrap();
                files.push(path);
            }
            let record = downloader.record_of(asset);
            std::fs::create_dir_all(record.parent().unwrap()).unwrap();

            assert!(!present(&downloader, asset));
            assert!(!downloader.is_installed(asset), "size alone cannot prove pinned DLL hashes");
            assert!(!record.exists(), "probing readiness must never adopt unverified bytes");

            let root = downloader.root();
            install_record::write(&record, asset.url, "", &files, root).unwrap();
            assert!(!present(&downloader, asset), "an earlier size-only record requires repair");

            let pin = sha256(asset.url).unwrap();
            install_record::write(&record, asset.url, pin, &files, root).unwrap();
            assert!(present(&downloader, asset));
            assert!(!downloader.start_verified(SCOPE, vec![asset]).await.unwrap());
            assert!(downloader.active_for(SCOPE).await.is_none(), "an already verified asset starts no download");

            std::fs::write(&files[1], b"short").unwrap();
            assert!(!present(&downloader, asset), "the provider must match its recorded size");
            std::fs::remove_file(&files[1]).unwrap();
            assert!(!present(&downloader, asset), "the provider is missing");
            install_record::write(&record, asset.url, pin, &files[..1], root).unwrap();
            assert!(!present(&downloader, asset), "a single-DLL install needs repair even with the right pin");
            std::fs::write(&files[1], b"short").unwrap();
            assert!(!present(&downloader, asset), "an unrecorded provider cannot complete the install");
            assert!(!downloader.is_verified_install(asset));

            std::fs::write(&files[1], [0; 128]).unwrap();
            files.reverse();
            install_record::write(&record, asset.url, pin, &files, root).unwrap();
            assert!(present(&downloader, asset));
            assert!(downloader.is_verified_install(asset));
        }
    }

    #[tokio::test]
    async fn burn_retry_publishes_fresh_progress_before_the_worker_runs() {
        let temp = tempfile::tempdir().unwrap();
        let proxy = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let http = reqwest::Client::builder()
            .proxy(reqwest::Proxy::all(format!("http://{}", proxy.local_addr().unwrap())).unwrap())
            .build()
            .unwrap();
        let downloader = downloader(temp.path()).with_test_http(http);
        let asset = Profile::Cuda12.assets(false).find(|asset| asset.id == "content").unwrap();
        downloader.fail_attempt(SCOPE, downloader.reserve_attempt(), "previous failure".into());
        downloader.fail_attempt("other", downloader.reserve_attempt(), "previous failure".into());

        for previous in ["previous failure", "cancelled"] {
            let earlier = downloader.active_for(SCOPE).await.unwrap();
            assert!(earlier.done);
            assert_eq!(earlier.error.as_deref(), Some(previous));

            assert!(downloader.start_verified(SCOPE, vec![asset]).await.unwrap());
            let first = downloader.active_for(SCOPE).await.unwrap();
            assert!(!first.done);
            assert!(first.error.is_none());
            assert_eq!(first.asset_id, asset.id);
            assert_eq!(first.total_bytes, asset.bytes);

            assert!(downloader.start_verified(SCOPE, vec![asset]).await.unwrap());
            assert_eq!(
                downloader.active_for("other").await.unwrap().error.as_deref(),
                Some(previous),
            );
            assert!(downloader.start_verified("other", vec![asset]).await.unwrap());
            let queued = downloader.active_for("other").await.unwrap();
            assert!(!queued.done);
            assert!(queued.error.is_none());
            assert_eq!(queued.asset_id, asset.id);
            assert_eq!(queued.downloaded_bytes, 0);
            assert_eq!(queued.total_bytes, 0);

            assert!(downloader.cancel_for("other").await);
            assert!(!downloader.cancel_for("other").await);
            assert!(!downloader.active_for(SCOPE).await.unwrap().done);
            assert!(downloader.cancel_for(SCOPE).await);
            let cancelled = tokio::time::timeout(std::time::Duration::from_secs(3), async {
                loop {
                    let status = downloader.active_for(SCOPE).await.unwrap();
                    if status.done {
                        break status;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
            assert_eq!(cancelled.error.as_deref(), Some("cancelled"));
        }
    }

    #[test]
    fn sdk_uses_current_pins_and_survives_concurrent_starts() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let make_archive = |name: &str, marker: &str| {
            let path = root.join(name);
            let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
            for header in [
                "cuda_runtime.h",
                "crt/host_config.h",
                "cccl/cuda/std/type_traits",
            ] {
                zip.start_file(
                    format!("vendor/include/{header}"),
                    zip::write::SimpleFileOptions::default(),
                )
                .unwrap();
                zip.write_all(marker.as_bytes()).unwrap();
            }
            zip.finish().unwrap();
            path
        };
        let old_archive = make_archive("old.zip", "old");
        let new_archive = make_archive("new.zip", "new");
        let old_pin = install_record::sha256_of(&old_archive).unwrap();
        let new_pin = install_record::sha256_of(&new_archive).unwrap();
        let old_sdk = sdk_dir(root, [old_pin.as_str(), "crt", "cccl"]);
        let new_sdk = sdk_dir(root, [new_pin.as_str(), "crt", "cccl"]);
        install_sdk(root, &old_sdk, [old_archive]).unwrap();
        std::thread::scope(|scope| {
            let first = scope.spawn(|| install_sdk(root, &new_sdk, [new_archive.clone()]));
            let second = scope.spawn(|| install_sdk(root, &new_sdk, [new_archive.clone()]));
            first.join().unwrap().unwrap();
            second.join().unwrap().unwrap();
        });
        assert_ne!(old_sdk, new_sdk);
        assert_eq!(
            std::fs::read_to_string(old_sdk.join("include/cuda_runtime.h")).unwrap(),
            "old"
        );
        assert_eq!(
            std::fs::read_to_string(new_sdk.join("include/cuda_runtime.h")).unwrap(),
            "new"
        );
    }
}
