//! SHA-pinned HOT-Step runtime and the shared HeartMuLa cover model files.
use crate::downloads::{Asset, AssetKind, Downloader};
use std::path::PathBuf;
use crate::{AppState, ApiError, api_error, hardware::CudaBuild, music_recipes};
use axum::{Json, http::StatusCode};

const RUNTIME_FOLDER: &str = "hotstep-1.6.0-cpu";
const REVISION: &str = "335e378dca17";
const CPU_RUNTIME_ID: &str = "hotstep-1.6.0-win-cpu";
const WIN_URL: &str = "https://github.com/scragnog/HOT-Step-CPP/releases/download/v1.6.0/HOT-Step-CPP-v1.6.0-win-x64-cpu.zip";

#[cfg(windows)]
macro_rules! win_member {
    ($name:literal) => {
        concat!("app/v1.6.0-335e378dca17-cpu/engine/", $name)
    };
}
#[cfg(windows)]
const WIN: Asset = Asset {
    id: CPU_RUNTIME_ID,
    label: "HOT-Step CPU runtime 1.6.0",
    kind: AssetKind::Runtime,
    url: WIN_URL,
    relative_path: "runtime/HOT-Step-CPP-v1.6.0-win-x64-cpu.zip",
    bytes: 159_879_596,
    unzip_into: Some(RUNTIME_FOLDER),
    marker: "ace-server.exe",
    pick: &[
        win_member!("ace-server.exe"),
        win_member!("ggml.dll"),
        win_member!("ggml-base.dll"),
        win_member!("ggml-cpu-alderlake.dll"),
        win_member!("ggml-cpu-cannonlake.dll"),
        win_member!("ggml-cpu-cascadelake.dll"),
        win_member!("ggml-cpu-haswell.dll"),
        win_member!("ggml-cpu-icelake.dll"),
        win_member!("ggml-cpu-sandybridge.dll"),
        win_member!("ggml-cpu-skylakex.dll"),
        win_member!("ggml-cpu-sse42.dll"),
        win_member!("ggml-cpu-x64.dll"),
        win_member!("mp3-codec.exe"),
        win_member!("msvcp140.dll"),
        win_member!("msvcp140_1.dll"),
        win_member!("vcomp140.dll"),
        win_member!("vcruntime140.dll"),
        win_member!("vcruntime140_1.dll"),
    ],
    vram_gb: None,
    note: "Native cover runtime, with the best CPU backend selected for this processor.",
};

/// A HOT-Step set of the component catalogue (`distribution/components-src/hotstep.json`) with each file's SHA-256.
pub(super) fn set(id: &str) -> Vec<(&'static Asset, &'static str)> {
    crate::components::hotstep_set_files(id).unwrap_or_else(|error| panic!("{error:#}"))
}

/// The MuLaCover weights; the codec and tokenizer are HeartMuLa's.
fn models() -> Vec<(&'static Asset, &'static str)> {
    set("mulacover")
}

pub(super) fn sha256(url: &str) -> Option<&'static str> {
    (url == WIN_URL).then_some("1543439466a4ff42e982346842a30753ffdb8790327f43a71faf783cab205a23")
}

fn server_override() -> Option<std::ffi::OsString> {
    std::env::var_os("YUE_HOTSTEP_SERVER").filter(|path| !path.is_empty())
}

#[derive(Default)]
pub(super) struct Server {
    pub path: Option<PathBuf>,
    pub revision: Option<String>,
    pub lyrics_guidance: bool,
    pub files: Vec<&'static Asset>,
    pub cuda: Option<CudaBuild>,
}

impl Server {
    pub(super) async fn launch_device(&self, state: &AppState) -> anyhow::Result<crate::hotstep_runtime::LaunchDevice> {
        let requested = state.engine_options.read().await.backend;
        self.device_for(requested)
    }

    fn device_for(&self, requested: music_engine::yue_server::ComputeBackend) -> anyhow::Result<crate::hotstep_runtime::LaunchDevice> {
        use crate::hotstep_runtime::LaunchDevice;
        use music_engine::yue_server::ComputeBackend::{Auto, Cpu};
        if !self.files.iter().any(|asset| asset.id == CPU_RUNTIME_ID && asset.url == WIN_URL) {
            return Ok(LaunchDevice::Classic);
        }
        anyhow::ensure!(matches!(requested, Auto | Cpu),
            "The installed HOT-Step 1.6.0 runtime is CPU-only. Choose Auto or CPU in Settings, or install a HOT-Step runtime for the selected accelerator.");
        Ok(LaunchDevice::CpuOnly)
    }

    pub fn has_bundled_plugins(&self) -> bool {
        self.revision.as_deref() == Some(REVISION)
    }

    pub fn supports_lyrics_guidance(&self) -> bool {
        self.lyrics_guidance
    }

    pub async fn resolve(state: &AppState) -> anyhow::Result<Self> {
        if let Some(path) = server_override() {
            return Ok(Self { path: Some(path.into()), ..Self::default() });
        }
        if let Some(server) = music_recipes::classic_server(state).await? {
            return Ok(server);
        }
        // Existing signed catalogues predate the multi-backend server.
        #[cfg(windows)]
        return Ok(Self {
            path: Some(state.hotstep_cover.runtime_dir(RUNTIME_FOLDER).join(WIN.marker)),
            revision: Some(REVISION.into()), files: vec![&WIN], cuda: None,
            lyrics_guidance: false,
        });
        #[cfg(not(windows))]
        Ok(Self::default())
    }

    pub fn missing(&self, dl: &Downloader) -> Vec<&'static Asset> {
        self.files.iter().copied().filter(|a| !dl.is_installed(a)).collect()
    }

    pub fn ready(&self, state: &AppState) -> bool {
        self.path.as_ref().is_some_and(|p| p.is_file())
            && self.missing(&state.hotstep_cover).is_empty()
            && state.engine_runtime.missing(self.cuda).is_empty()
    }

    pub fn missing_bytes(&self, state: &AppState) -> u64 {
        self.missing(&state.hotstep_cover).into_iter()
            .chain(state.engine_runtime.missing(self.cuda)).map(|a| a.bytes).sum()
    }
}

pub(super) async fn prepare(state: &AppState, scope: &str) -> Result<Server, (StatusCode, Json<ApiError>)> {
    let unavailable = |e: anyhow::Error| api_error(StatusCode::SERVICE_UNAVAILABLE, format!("{e:#}"));
    let server = Server::resolve(state).await.map_err(unavailable)?;
    if server.revision.is_none() && !server.ready(state) {
        return Err(api_error(StatusCode::SERVICE_UNAVAILABLE, "Configure a compatible HOT-Step server.".into()));
    }
    let shared = state.engine_runtime.downloader();
    shared.clear_finished(scope).await;
    if !state.engine_runtime.missing(server.cuda).is_empty() {
        state.engine_runtime.install_missing_for(server.cuda, scope).await.map_err(unavailable)?;
    }
    Ok(server)
}

pub(super) async fn progress(state: &AppState, scope: &str) -> Option<crate::downloads::DownloadProgress> {
    let shared = state.engine_runtime.downloader().active_for(scope).await;
    if shared.as_ref().is_some_and(|p| !p.done || p.error.is_some()) { return shared; }
    state.hotstep_cover.active_for(scope).await.or(shared)
}

pub(super) fn model_folder(downloader: &Downloader) -> PathBuf {
    downloader.root().join("models")
}

pub(super) fn missing(downloader: &Downloader, server: &Server) -> Vec<&'static Asset> {
    let mut missing: Vec<_> = models()
        .into_iter()
        .map(|(asset, _)| asset)
        .filter(|asset| {
            !std::fs::metadata(downloader.path_of(asset))
                .is_ok_and(|file| file.is_file() && file.len() == asset.bytes)
        })
        .collect();
    missing.extend(server.missing(downloader));
    missing
}

#[cfg(all(test, windows))]
#[test]
fn cpu_runtime_matches_the_v1_6_0_release() {
    let archive = "HOT-Step-CPP-v1.6.0-win-x64-cpu.zip";
    assert_eq!(WIN.url, format!("https://github.com/scragnog/HOT-Step-CPP/releases/download/v1.6.0/{archive}"));
    assert_eq!(WIN.relative_path, format!("runtime/{archive}"));
    assert_eq!(WIN.bytes, 159_879_596);
    assert_eq!(WIN.unzip_into, Some("hotstep-1.6.0-cpu"));
    assert_eq!(REVISION, "335e378dca17");
    let member_prefix = format!("app/v1.6.0-{REVISION}-cpu/engine/");
    assert!(WIN.pick.iter().all(|member| member.starts_with(&member_prefix)));
    assert!(WIN.pick.contains(&format!("{member_prefix}ace-server.exe").as_str()));
    assert_eq!(
        crate::pin_sha::sha256(WIN.url),
        Some("1543439466a4ff42e982346842a30753ffdb8790327f43a71faf783cab205a23"),
    );
}

#[cfg(all(test, windows))]
#[test]
fn hotstep_pinned_cpu_package_uses_cpu_in_auto_and_rejects_explicit_accelerators() {
    use crate::hotstep_runtime::{LaunchDevice, configure_device};
    use music_engine::yue_server::ComputeBackend::{Auto, Cpu, Cuda, Hip, Vulkan};
    use std::{ffi::OsStr, process::Command};
    let server = Server {
        path: Some("pinned/ace-server.exe".into()),
        files: vec![&WIN],
        ..Server::default()
    };
    for (setting, inherited) in [(Auto, "CUDA0"), (Auto, "Vulkan0"), (Cpu, "CUDA0")] {
        let mut command = Command::new(server.path.as_ref().unwrap());
        command.env("GGML_BACKEND", inherited);
        command.env("CUDA_VISIBLE_DEVICES", "GPU-parent");
        command.env("CUDA_DEVICE_ORDER", "PCI_BUS_ID");
        let device = server.device_for(setting).unwrap();
        assert_eq!(device, LaunchDevice::CpuOnly);
        configure_device(&mut command, device, || panic!("a CPU-only package must not query the GPU plan")).unwrap();
        let env = |key: &str| command.get_envs().find(|(name, _)| *name == OsStr::new(key)).unwrap().1;
        assert_eq!(env("GGML_BACKEND"), Some(OsStr::new("CPU")));
        assert_eq!(env("CUDA_VISIBLE_DEVICES"), Some(OsStr::new("-1")));
        assert_eq!(env("CUDA_DEVICE_ORDER"), None);
    }
    for setting in [Cuda, Vulkan, Hip] {
        let error = server.device_for(setting).unwrap_err();
        assert!(error.to_string().contains("CPU-only"), "{error:#}");
    }
}

#[cfg(test)]
#[test]
fn hotstep_manual_server_does_not_inherit_the_cpu_package_capability() {
    use crate::{gpu_plan_fixtures, hotstep_runtime::{LaunchDevice, configure_device}};
    use music_engine::yue_server::ComputeBackend::Cuda;
    let server = Server {
        path: Some("override/ace-server.exe".into()),
        revision: Some(REVISION.into()),
        ..Server::default()
    };
    let device = server.device_for(Cuda).unwrap();
    assert_eq!(device, LaunchDevice::Classic);
    let mut command = std::process::Command::new(server.path.as_ref().unwrap());
    configure_device(&mut command, device, || Ok(gpu_plan_fixtures::cuda((8, 9), None))).unwrap();
    assert_eq!(gpu_plan_fixtures::env(&command, "GGML_BACKEND"), Some(std::ffi::OsStr::new("CUDA0")));
    assert_eq!(gpu_plan_fixtures::env(&command, "CUDA_VISIBLE_DEVICES"), Some(std::ffi::OsStr::new(gpu_plan_fixtures::UUID)));
}
