//! Download state and hardware selection for the optional native RVC worker.

use std::path::{Path, PathBuf};

use axum::{
    Json,
    extract::{Query, State},
    http::StatusCode,
    response::IntoResponse,
};
use serde::Serialize;

use crate::{
    AppState, coded_error,
    downloads::{Asset, AssetKind, DownloadProgress, Downloader},
    hardware, install_record,
};

const SCOPE: &str = "rvc-native";
const METAL_SCOPE: &str = "rvc-native-metal";

static HUBERT: Asset = Asset {
    // These weights are runtime components and use the verified install record.
    id: "rvc-native-hubert",
    label: "HuBERT",
    kind: AssetKind::Runtime,
    url: "https://modelscope.cn/api/v1/models/MosRat/vfrm-models/repo?Revision=9527a1bcf861c70717d4aba619ba92f2b5f42396&FilePath=shared%2Fhubert.vfrm",
    relative_path: "v1/hubert.vfrm",
    bytes: 378_427_648,
    unzip_into: None,
    marker: "hubert.vfrm",
    pick: &[],
    vram_gb: None,
    note: "Acoustic features for native RVC",
};
static RMVPE: Asset = Asset {
    id: "rvc-native-rmvpe",
    label: "RMVPE",
    kind: AssetKind::Runtime,
    url: "https://modelscope.cn/api/v1/models/MosRat/vfrm-models/repo?Revision=9527a1bcf861c70717d4aba619ba92f2b5f42396&FilePath=shared%2Frmvpe.vfrm",
    relative_path: "v1/rmvpe.vfrm",
    bytes: 362_064_656,
    unzip_into: None,
    marker: "rmvpe.vfrm",
    pick: &[],
    vram_gb: None,
    note: "Pitch estimation for native RVC",
};

const RELEASE: &str =
    "https://github.com/timoncool/vocal-fast-rs/releases/download/component-64b4f5dfc088/";
const RELEASE_ROOT: &str = "https://github.com/timoncool/vocal-fast-rs/releases/download/";
const RUNTIME_DATA: &str = include_str!("rvc_fast_assets.json");

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum RuntimeBackend {
    #[serde(rename = "tensorrt-rtx")]
    TensorRtRtx,
    CpuGraph,
    MetalProjections,
}

impl RuntimeBackend {
    pub(crate) fn protocol_name(self) -> &'static str {
        match self {
            Self::TensorRtRtx => "tensorrt-rtx",
            Self::CpuGraph => "cpu-graph",
            Self::MetalProjections => "metal-projections",
        }
    }
}

pub(crate) struct InstalledWorker {
    pub(crate) directory: PathBuf,
    pub(crate) backend: RuntimeBackend,
}

struct RuntimeComponent {
    asset: Asset,
    sha256: &'static str,
    backend: RuntimeBackend,
}

#[derive(serde::Deserialize)]
struct RuntimePin<'a> {
    #[serde(borrow)]
    file: &'a str,
    sha256: &'a str,
    bytes: u64,
    #[serde(borrow)]
    url: Option<&'a str>,
}

#[derive(serde::Deserialize)]
struct RuntimePins<'a> {
    #[serde(borrow)]
    windows: RuntimePin<'a>,
    linux12: RuntimePin<'a>,
    linux13: RuntimePin<'a>,
    #[serde(borrow)]
    macos_cpu: RuntimePin<'a>,
    #[serde(borrow)]
    macos_metal: RuntimePin<'a>,
}

fn runtimes() -> &'static [RuntimeComponent; 5] {
    static RUNTIMES: std::sync::OnceLock<[RuntimeComponent; 5]> = std::sync::OnceLock::new();
    RUNTIMES.get_or_init(|| {
        let pins: RuntimePins<'_> =
            serde_json::from_str(RUNTIME_DATA).expect("valid native RVC asset pins");
        [
            (
                pins.windows,
                "cuda13",
                "vocal-fast.exe",
                RuntimeBackend::TensorRtRtx,
            ),
            (
                pins.linux12,
                "cuda12",
                "vocal-fast",
                RuntimeBackend::TensorRtRtx,
            ),
            (
                pins.linux13,
                "cuda13",
                "vocal-fast",
                RuntimeBackend::TensorRtRtx,
            ),
            (
                pins.macos_cpu,
                "macos-cpu",
                "vocal-fast",
                RuntimeBackend::CpuGraph,
            ),
            (
                pins.macos_metal,
                "macos-metal",
                "vocal-fast",
                RuntimeBackend::MetalProjections,
            ),
        ]
        .map(|(pin, folder, marker, backend)| {
            let url = pin
                .url
                .unwrap_or_else(|| format!("{RELEASE}{}", pin.file).leak());
            let (label, note) = match backend {
                RuntimeBackend::TensorRtRtx => ("TensorRT-RTX", "Native RVC worker for NVIDIA RTX"),
                RuntimeBackend::CpuGraph => ("CPU", "Native RVC worker for macOS on Apple Silicon"),
                RuntimeBackend::MetalProjections => (
                    "Metal (experimental)",
                    "Metal projections with CPU graph operators on Apple Silicon",
                ),
            };
            RuntimeComponent {
                asset: Asset {
                    id: "rvc-native-worker",
                    label,
                    kind: AssetKind::Runtime,
                    url,
                    relative_path: pin.file,
                    bytes: pin.bytes,
                    unzip_into: Some(folder),
                    marker,
                    pick: &[],
                    vram_gb: None,
                    note,
                },
                sha256: pin.sha256,
                backend,
            }
        })
    })
}

pub(crate) fn sha256(url: &str) -> Option<&'static str> {
    if url == HUBERT.url {
        return Some("a84fed477f49a040d53b44b7c27184d711fb246d5f9119c7c046941aaee65c59");
    }
    if url == RMVPE.url {
        return Some("462ee5494525ed1029abfad368abb56ca20285478e24aa846575ed400bff4734");
    }
    if !url.starts_with(RELEASE_ROOT) {
        return None;
    }
    runtimes()
        .iter()
        .find(|runtime| runtime.asset.url == url)
        .map(|runtime| runtime.sha256)
}

fn macos_cpu_supported(apple_silicon: bool, version: Option<&str>) -> bool {
    apple_silicon
        && version
            .and_then(|version| version.split('.').next())
            .and_then(|major| major.parse::<u32>().ok())
            .is_some_and(|major| major >= 13)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Unsupported {
    AppleSilicon,
    X86_64,
    Rtx,
    WindowsDriver,
    LinuxDriver,
}

impl Unsupported {
    fn code(self) -> &'static str {
        match self {
            Self::AppleSilicon => "engine_needs_apple_silicon",
            Self::X86_64 => "engine_needs_x86_64",
            Self::Rtx => "engine_needs_rtx",
            Self::WindowsDriver => "driver_below_580",
            Self::LinuxDriver => "driver_below_575",
        }
    }

    fn detail(self) -> &'static str {
        match self {
            Self::AppleSilicon => "Native macOS RVC requires Apple Silicon and macOS 13 or newer.",
            Self::X86_64 => "TensorRT-RTX requires x86-64 Windows or Linux.",
            Self::Rtx => "This TensorRT-RTX component requires an NVIDIA RTX GPU with compute capability 8.6 or newer.",
            Self::WindowsDriver => "Update the NVIDIA graphics driver to R580 or newer for TensorRT-RTX.",
            Self::LinuxDriver => "Update the NVIDIA graphics driver to R575 or newer for TensorRT-RTX.",
        }
    }
}

fn selected(metal: bool) -> Result<&'static RuntimeComponent, Unsupported> {
    if cfg!(target_os = "macos") {
        if macos_cpu_supported(
            cfg!(target_arch = "aarch64"),
            sysinfo::System::os_version().ok().as_deref(),
        ) {
            return Ok(&runtimes()[if metal { 4 } else { 3 }]);
        }
        return Err(Unsupported::AppleSilicon);
    }
    if metal {
        return Err(Unsupported::AppleSilicon);
    }
    if !cfg!(all(
        target_arch = "x86_64",
        any(target_os = "windows", target_os = "linux")
    )) {
        return Err(Unsupported::X86_64);
    }
    let hardware = hardware::hardware();
    select_rtx(
        cfg!(windows),
        hardware.nvidia,
        hardware.compute_capability,
        hardware.gpu_name.as_deref(),
        hardware.driver_major,
    )
}

fn select_rtx(
    windows: bool,
    nvidia: bool,
    compute_capability: Option<(u32, u32)>,
    gpu_name: Option<&str>,
    driver: Option<u32>,
) -> Result<&'static RuntimeComponent, Unsupported> {
    if !nvidia || compute_capability.is_none_or(|compute| compute < (8, 6))
        || !gpu_name.is_some_and(|name| name.contains("RTX"))
    {
        return Err(Unsupported::Rtx);
    }
    let driver = driver.unwrap_or_default();
    let runtime = if windows {
        if driver < 580 {
            return Err(Unsupported::WindowsDriver);
        }
        0
    } else if driver >= 580 {
        2
    } else if driver >= 575 {
        1
    } else {
        return Err(Unsupported::LinuxDriver);
    };
    Ok(&runtimes()[runtime])
}

pub(crate) fn selected_backend(metal: bool) -> Option<RuntimeBackend> {
    selected(metal).ok().map(|runtime| runtime.backend)
}

/// The code of why the fast engine cannot run on this machine, if it cannot.
pub(crate) fn refusal_code(metal: bool) -> Option<&'static str> {
    selected(metal).err().map(Unsupported::code)
}

fn assets(runtime: &'static RuntimeComponent) -> [&'static Asset; 3] {
    [&runtime.asset, &HUBERT, &RMVPE]
}

pub(crate) fn downloader(data_root: &Path) -> Downloader {
    let root = data_root.join("rvc/native");
    Downloader::with_runtimes(root.clone(), root.join("v1"))
}

pub(crate) fn installed_worker(
    data_root: &Path,
    metal: bool,
) -> Result<Option<InstalledWorker>, String> {
    let runtime = selected(metal).map_err(|reason| reason.detail().to_owned())?;
    let downloader = downloader(data_root);
    if assets(runtime)
        .iter()
        .all(|asset| present(&downloader, asset))
    {
        return Ok(Some(InstalledWorker {
            directory: downloader.picked_into(&runtime.asset),
            backend: runtime.backend,
        }));
    }
    Ok(None)
}

fn present(downloader: &Downloader, asset: &Asset) -> bool {
    let record = downloader.record_of(asset);
    install_record::matches(&record, asset.url, downloader.root()) == Some(true)
        && install_record::read(&record)
            .is_some_and(|record| Some(record.sha256.as_str()) == sha256(asset.url))
}

#[derive(Serialize)]
pub(crate) struct Setup {
    supported: bool,
    backend: Option<RuntimeBackend>,
    installed: bool,
    missing_bytes: u64,
    code: Option<&'static str>,
    reason: Option<String>,
    download: Option<DownloadProgress>,
}

#[derive(Default, serde::Deserialize)]
pub(crate) struct RuntimeQuery {
    #[serde(default)]
    metal: bool,
}

fn download_scope(metal: bool) -> &'static str {
    if metal { METAL_SCOPE } else { SCOPE }
}

pub(crate) async fn get(
    State(state): State<AppState>,
    Query(query): Query<RuntimeQuery>,
) -> Json<Setup> {
    let downloader = &state.rvc_native_downloads;
    let download = downloader.active_for(download_scope(query.metal)).await;
    Json(setup(downloader, selected(query.metal), download))
}

fn setup(
    downloader: &Downloader,
    selection: Result<&'static RuntimeComponent, Unsupported>,
    download: Option<DownloadProgress>,
) -> Setup {
    let runtime = match selection {
        Ok(runtime) => runtime,
        Err(reason) => {
            return Setup {
                supported: false,
                backend: None,
                installed: false,
                missing_bytes: 0,
                code: Some(reason.code()),
                reason: Some(reason.detail().into()),
                download,
            };
        }
    };
    let missing: Vec<_> = assets(runtime)
        .into_iter()
        .filter(|asset| !present(downloader, asset))
        .collect();
    Setup {
        supported: true,
        backend: Some(runtime.backend),
        installed: missing.is_empty(),
        missing_bytes: missing
            .iter()
            .map(|asset| asset.bytes.saturating_sub(downloader.partial_bytes(asset)))
            .sum(),
        code: None,
        reason: None,
        download,
    }
}

pub(crate) async fn start(
    State(state): State<AppState>,
    Query(query): Query<RuntimeQuery>,
) -> impl IntoResponse {
    let assets = match selected(query.metal) {
        Ok(runtime) => assets(runtime),
        Err(reason) => return coded_error(StatusCode::CONFLICT, reason.code(), reason.detail()).into_response(),
    };
    let downloader = state.rvc_native_downloads.clone();
    let scope = download_scope(query.metal);
    let other = download_scope(!query.metal);
    if downloader
        .active_for(other)
        .await
        .is_some_and(|progress| !progress.done)
    {
        return coded_error(
            StatusCode::CONFLICT,
            "download_failed",
            "Another RVC runtime download is already running.",
        )
        .into_response();
    }
    downloader.clear_finished(scope).await;
    tokio::spawn(async move {
        let request_id = downloader.reserve_attempt();
        if let Err(error) = downloader.install_all_for_attempt(scope, request_id, &assets, None).await {
            if downloader
                .active_for(other)
                .await
                .is_some_and(|progress| !progress.done)
            {
                downloader.fail_attempt(scope, request_id, error.to_string());
            }
            eprintln!("Could not install native RVC: {error:#}");
        }
    });
    (
        StatusCode::ACCEPTED,
        Json(serde_json::json!({ "started": true })),
    )
        .into_response()
}

pub(crate) async fn cancel(
    State(state): State<AppState>,
    Query(query): Query<RuntimeQuery>,
) -> Json<Setup> {
    state
        .rvc_native_downloads
        .cancel_for(download_scope(query.metal))
        .await;
    get(State(state), Query(query)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_runtime_has_a_platform_archive_and_sha256_pin() {
        for component in runtimes() {
            let asset = &component.asset;
            let digest = component.sha256;
            assert_eq!(sha256(asset.url), Some(digest));
            assert!(asset.bytes > 0);
            assert_eq!(digest.len(), 64);
            assert!(digest.bytes().all(|byte| byte.is_ascii_hexdigit()));
            assert!(asset.url.ends_with(asset.relative_path));
            assert!(
                asset
                    .relative_path
                    .ends_with(if asset.is_windows_runtime() {
                        ".zip"
                    } else {
                        ".tar.gz"
                    })
            );
        }
    }

    #[test]
    fn cpu_component_requires_apple_silicon_and_macos_13() {
        assert!(macos_cpu_supported(true, Some("13.0")));
        assert!(macos_cpu_supported(true, Some("26.2.1")));
        assert!(!macos_cpu_supported(true, Some("12.7.4")));
        assert!(!macos_cpu_supported(false, Some("15.5")));
        assert!(!macos_cpu_supported(true, None));
        assert!(!macos_cpu_supported(true, Some("unknown")));
        let component = &runtimes()[3];
        assert_eq!(component.backend, RuntimeBackend::CpuGraph);
        assert_eq!(component.asset.unzip_into, Some("macos-cpu"));
        for component in runtimes() {
            assert_eq!(
                serde_json::to_value(component.backend).unwrap(),
                component.backend.protocol_name()
            );
        }
    }

    #[test]
    fn setup_reports_support_independently_from_installation_and_codes_each_refusal() {
        let scratch = tempfile::tempdir().unwrap();
        let downloader = downloader(scratch.path());
        let rtx = |windows, driver| {
            select_rtx(windows, true, Some((8, 6)), Some("RTX 3060"), Some(driver))
        };
        for (selection, code) in [
            (Err(Unsupported::AppleSilicon), "engine_needs_apple_silicon"),
            (Err(Unsupported::X86_64), "engine_needs_x86_64"),
            (select_rtx(false, true, Some((8, 5)), Some("RTX"), Some(580)), "engine_needs_rtx"),
            (rtx(true, 579), "driver_below_580"),
            (rtx(false, 574), "driver_below_575"),
        ] {
            let status = serde_json::to_value(setup(&downloader, selection, None)).unwrap();
            assert_eq!(status["supported"], false);
            assert_eq!(status["installed"], false);
            assert_eq!(status["code"], code);
            assert!(status["reason"].is_string());
        }
        for (selection, folder) in [
            (rtx(true, 580), "cuda13"),
            (rtx(false, 575), "cuda12"),
            (rtx(false, 580), "cuda13"),
        ] {
            assert_eq!(selection.as_ref().unwrap().asset.unzip_into, Some(folder));
            let status = serde_json::to_value(setup(&downloader, selection, None)).unwrap();
            assert_eq!(status["supported"], true);
            assert_eq!(status["installed"], false);
            assert!(status["missing_bytes"].as_u64().unwrap() > 0);
            assert!(status["code"].is_null());
        }
    }

    #[test]
    fn status_requires_the_current_install_pin_and_every_recorded_file() {
        let scratch = tempfile::tempdir().unwrap();
        let downloader = downloader(scratch.path());
        let path = downloader.path_of(&HUBERT);
        let record = downloader.record_of(&HUBERT);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"test weights").unwrap();
        assert!(!present(&downloader, &HUBERT));
        assert!(!record.exists());
        install_record::write(
            &record,
            HUBERT.url,
            "obsolete",
            std::slice::from_ref(&path),
            downloader.root(),
        )
        .unwrap();
        assert!(!present(&downloader, &HUBERT));
        install_record::write(
            &record,
            HUBERT.url,
            sha256(HUBERT.url).unwrap(),
            std::slice::from_ref(&path),
            downloader.root(),
        )
        .unwrap();
        assert!(present(&downloader, &HUBERT));
        std::fs::remove_file(&path).unwrap();
        assert!(!present(&downloader, &HUBERT));
    }

    #[tokio::test]
    #[ignore = "requires the pinned macOS runtime archive via YUE2_MACOS_RVC_ARCHIVE"]
    async fn installs_the_macos_archives_with_their_loader_dependencies() {
        let cpu = std::env::var_os("YUE2_MACOS_RVC_ARCHIVE")
            .map(PathBuf::from)
            .unwrap();
        let metal = std::env::var_os("YUE2_MACOS_RVC_METAL_ARCHIVE").map(PathBuf::from);
        let scratch = tempfile::Builder::new()
            .prefix("rvc-голос-")
            .tempdir()
            .unwrap();
        let downloader = downloader(scratch.path());
        verify_archive_install(&downloader, scratch.path(), &runtimes()[3].asset, &cpu).await;
        if let Some(metal) = metal {
            verify_archive_install(&downloader, scratch.path(), &runtimes()[4].asset, &metal).await;
        }
    }

    async fn verify_archive_install(
        downloader: &Downloader,
        profile: &Path,
        asset: &'static Asset,
        archive: &Path,
    ) {
        #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
        let _ = profile;
        let local = downloader.path_of(asset);
        std::fs::create_dir_all(local.parent().unwrap()).unwrap();
        std::fs::copy(archive, &local).unwrap();
        downloader.install_all(SCOPE, &[asset]).await.unwrap();
        assert!(present(downloader, asset));
        let directory = downloader.picked_into(asset);
        let exe = directory.join(asset.marker);
        let dylib = directory.join("libdnnl.3.dylib");
        assert!(exe.is_file() && dylib.is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_ne!(
                std::fs::metadata(&exe).unwrap().permissions().mode() & 0o111,
                0
            );
        }
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        {
            assert_eq!(selected_backend(false), Some(RuntimeBackend::CpuGraph));
            assert_eq!(
                selected_backend(true),
                Some(RuntimeBackend::MetalProjections)
            );
            assert!(installed_worker(profile, false).unwrap().is_none());
            assert!(!profile.join("rvc/native/cache-v1").exists());
            let result = std::process::Command::new(&exe)
                .arg("--help")
                .env_remove("DYLD_LIBRARY_PATH")
                .env_remove("DYLD_FALLBACK_LIBRARY_PATH")
                .output()
                .unwrap();
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stderr)
            );
        }
        std::fs::remove_file(dylib).unwrap();
        assert!(!present(downloader, asset));
    }

    #[tokio::test]
    #[ignore = "requires supported hardware and the verified runtime, acoustic models and indexed RVC fixture"]
    async fn installs_and_converts_from_the_pinned_runtime() {
        // Supply the release archive, hubert.vfrm, rmvpe.vfrm, input.wav,
        // voice.pth and retrieval.index.
        let fixture = PathBuf::from(std::env::var_os("YUE2_RVC_INSTALL_FIXTURE").unwrap());
        let metal = std::env::var("YUE2_RVC_INSTALL_METAL").as_deref() == Ok("1");
        let scratch = tempfile::Builder::new()
            .prefix("rvc-голос-")
            .tempdir_in(&fixture)
            .unwrap();
        let downloader = downloader(scratch.path());
        let assets = assets(selected(metal).unwrap());
        for asset in assets {
            let destination = downloader.path_of(asset);
            std::fs::create_dir_all(destination.parent().unwrap()).unwrap();
            std::fs::hard_link(fixture.join(destination.file_name().unwrap()), destination)
                .unwrap();
        }
        assert!(!scratch.path().join("rvc/native/cache-v1").exists());
        downloader.install_all(SCOPE, &assets).await.unwrap();
        for asset in assets {
            assert!(present(&downloader, asset), "unverified {}", asset.label);
        }
        assert_eq!(crate::rvc_fast::status(scratch.path(), metal), Ok(false));
        assert!(!scratch.path().join("rvc/native/cache-v1").exists());
        assert!(
            installed_worker(scratch.path(), metal)
                .unwrap()
                .unwrap()
                .directory
                .join(assets[0].marker)
                .is_file()
        );
        let vocal = fixture.join("input.wav");
        let voice = fixture.join("voice.pth");
        let index = fixture.join("retrieval.index");
        let voice_sha256 = install_record::sha256_of(&voice).unwrap();
        let index_sha256 = install_record::sha256_of(&index).unwrap();
        let audio = crate::rvc_fast::convert(
            scratch.path(),
            metal,
            &crate::rvc_fast::Request {
                vocal: &vocal,
                voice: (&voice, &voice_sha256),
                index: Some((&index, &index_sha256)),
                semitone_shift: 0,
                retrieval_blend: 0.5,
            },
            &|| false,
        )
        .unwrap();
        assert_eq!(audio.rate, 40_000);
        assert_eq!(audio.frames(), 159_200);
        assert!(audio.peak() > 0.1);
        assert_eq!(crate::rvc_fast::status(scratch.path(), metal), Ok(true));
    }
}
