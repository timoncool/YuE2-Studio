//! audio.cpp's `audiocpp_server` for the studio's tools: HT-Demucs stems, MuScriptor audio to MIDI and SheetSage2
//! scores, through Dub Studio's crate `acpp-server` as Speech Studio and Dub Studio run it: one process per build,
//! the models read where they lie on disk, a model left out of the config until its files are there.

use std::fs::{self, File, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock, Weak};
use std::time::Duration;

use acpp_server::asset::Build;
use acpp_server::{AcppError, ModelEntry, Server, ServerConfig};
use anyhow::{anyhow, bail, Context, Result};
use serde_json::Value;

use crate::downloads::{Asset, AssetKind, Downloader};

pub const HTDEMUCS: &str = "htdemucs";
/// The id of a MuScriptor size in the server's config.
pub fn muscriptor_id(size: &str) -> String {
    format!("muscriptor-{size}")
}

/// How long a start may take before the server answers `/health` (it loads no model at start).
const READY_WITHIN: Duration = Duration::from_secs(60);
const LAUNCH_HISTORY: usize = 4;
const QWEN_ALIGNER_PATH: &str = "qwen3_asr.forced_aligner_path";

pub fn build_for(choice: &str) -> Result<Build> {
    build_for_with_plan(choice, crate::cached_tool_gpu)
}

pub(super) fn build_for_with_plan(choice: &str, plan: impl FnOnce() -> Result<crate::EngineOptions, String>) -> Result<Build> {
    if choice == "cpu" {
        return Ok(Build::Cpu);
    }
    if let Some(mac) = Build::for_this_mac() {
        return Ok(mac);
    }
    let plan = plan().map_err(anyhow::Error::msg)?;
    let card = match plan.cuda_build() {
        Some(crate::hardware::CudaBuild::Cuda13) => Some(Build::Cuda13),
        Some(crate::hardware::CudaBuild::Cuda12) => Some(Build::Cuda12),
        None if plan.uses_vulkan() => Some(Build::Vulkan),
        None => None,
    };
    match choice {
        "gpu" | "cuda" => card.ok_or_else(|| anyhow!("the selected GPU runtime is unavailable for this card and driver; choose Auto or the processor")),
        _ => Ok(card.unwrap_or(Build::Cpu)),
    }
}

/// [`build_for`] of a device setting: the processor, the card (CUDA, or Vulkan on a card of another make) or Auto.
pub fn build_for_runtime(runtime: crate::lyrics_sync::OnnxFlavour) -> Result<Build> {
    build_for(match runtime {
        crate::lyrics_sync::OnnxFlavour::Cpu => "cpu",
        crate::lyrics_sync::OnnxFlavour::Cuda => "gpu",
        crate::lyrics_sync::OnnxFlavour::Auto => "auto",
    })
}

/// Whether a build computes on the graphics card.
pub fn on_card(build: Build) -> bool {
    !matches!(build, Build::Cpu)
}

fn leak(text: String) -> &'static str {
    Box::leak(text.into_boxed_str())
}

fn exe_name() -> &'static str {
    if cfg!(windows) { "audiocpp_server.exe" } else { "audiocpp_server" }
}

/// Every build of the server, published for this platform or not.
pub const BUILDS: [Build; 5] = [Build::Cuda13, Build::Cuda12, Build::Vulkan, Build::Cpu, Build::Metal];

/// The server archive of a build, as the studio's downloader fetches it into `runtime/<build folder>`.
fn server_asset(build: Build) -> Option<&'static Asset> {
    // A signed update can advance the tools without requiring an update of
    // every studio using the shared client. Never let an alias replace the
    // GPU libraries, executable name or the install record of a music recipe.
    if let Some(pin) = build.server() {
        if let Ok(asset) = crate::components::asset(&format!("audiocpp-{}", build.folder())) {
            if asset.kind == AssetKind::Runtime && asset.marker == exe_name()
                && asset.unzip_into == Some(build.folder())
                && asset.relative_path == format!("runtime/{}", pin.file)
                && asset.url.ends_with(&format!("/{}", pin.file))
                && asset.pick.contains(&exe_name())
            {
                return Some(asset);
            }
        }
    }
    static ASSETS: OnceLock<Vec<(Build, Asset)>> = OnceLock::new();
    let all = ASSETS.get_or_init(|| {
        BUILDS
            .into_iter()
            .filter_map(|build| {
                let pinned = build.server()?;
                Some((
                    build,
                    Asset {
                        id: leak(format!("audiocpp-{}", build.folder())),
                        label: leak(format!("audio.cpp server ({build:?})")),
                        kind: AssetKind::Runtime,
                        url: pinned.url,
                        relative_path: leak(format!("runtime/{}", pinned.file)),
                        bytes: pinned.size,
                        unzip_into: Some(build.folder()),
                        marker: exe_name(),
                        pick: &[],
                        vram_gb: None,
                        note: "Runs HT-Demucs, MuScriptor and SheetSage2: audio.cpp's server, as Speech Studio and Dub Studio run it.",
                    },
                ))
            })
            .collect()
    });
    all.iter().find(|(of, _)| *of == build).map(|(_, asset)| asset)
}

/// cuFFT 12 (CUDA 13.4 Update 2, NVIDIA's redistributable, as Speech Studio pins it), which the CUDA 13 build imports
/// beside cuBLAS 13; picked out of the archive into the build's folder.
#[cfg(windows)]
const CUFFT13: Asset = Asset {
    id: "audiocpp-cufft12",
    label: "NVIDIA cuFFT 12.4",
    kind: AssetKind::Runtime,
    url: "https://developer.download.nvidia.com/compute/cuda/redist/libcufft/windows-x86_64/libcufft-windows-x86_64-12.4.0.43-archive.zip",
    relative_path: "runtime/libcufft-windows-x86_64-12.4.0.43-archive.zip",
    bytes: 159_602_693,
    unzip_into: Some("audiocpp"),
    marker: "cufft64_12.dll",
    pick: &["cufft64_12.dll"],
    vram_gb: None,
    note: "The transforms audio.cpp's CUDA 13 build computes with.",
};

/// The CUDA 12.9 libraries of the CUDA 12 build (`acpp_server::asset::CUDA12_RUNTIME`, PyPI wheels), picked into the
/// build's folder.
#[cfg(windows)]
fn cuda12_assets() -> &'static [Asset] {
    static ASSETS: OnceLock<Vec<Asset>> = OnceLock::new();
    ASSETS.get_or_init(|| {
        let picks: [&'static [&'static str]; 3] = [&["cudart64_12.dll"], &["cublas64_12.dll", "cublasLt64_12.dll"], &["cufft64_11.dll"]];
        acpp_server::asset::CUDA12_RUNTIME
            .iter()
            .zip(picks)
            .map(|(wheel, pick)| Asset {
                id: leak(format!("audiocpp-{}", wheel.file.split('-').next().unwrap_or(wheel.file))),
                label: leak(format!("NVIDIA {}", wheel.file.split('-').next().unwrap_or(wheel.file))),
                kind: AssetKind::Runtime,
                url: wheel.url,
                relative_path: leak(format!("runtime/{}", wheel.file)),
                bytes: wheel.size,
                unzip_into: Some("audiocpp-cuda12"),
                marker: pick[0],
                pick,
                vram_gb: None,
                note: "The CUDA 12.9 libraries audio.cpp's CUDA 12 build computes with.",
            })
            .collect()
    })
}

/// Linux: the cuFFT of each CUDA build from NVIDIA's manylinux wheels, unpacked beside the server; its CUDA runtime
/// and cuBLAS are the music engine's (`engine_runtime::LINUX_CUDA13` / `LINUX_CUDA12`), one copy for both.
#[cfg(target_os = "linux")]
static LINUX_CUDA: [(Build, Asset); 2] = [
    (Build::Cuda13, Asset {
        id: "audiocpp-libcufft12",
        label: "NVIDIA cuFFT 12.4 (for the audio.cpp server)",
        kind: AssetKind::Runtime,
        url: "https://files.pythonhosted.org/packages/76/bf/3fea3d1c6262bded26ae00e3106432d63235954965d7785f5051ac146651/nvidia_cufft-12.4.0.43-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl",
        relative_path: "runtime/audiocpp-cuda13-cufft.whl",
        bytes: 161_750_089,
        unzip_into: Some(Build::Cuda13.folder()),
        marker: "libcufft.so.12",
        pick: &["libcufft.so.12"],
        vram_gb: None,
        note: "Part of the CUDA 13 server.",
    }),
    (Build::Cuda12, Asset {
        id: "audiocpp-libcufft11",
        label: "NVIDIA cuFFT 11.4 (for the audio.cpp server)",
        kind: AssetKind::Runtime,
        url: "https://files.pythonhosted.org/packages/95/f4/61e6996dd20481ee834f57a8e9dca28b1869366a135e0d42e2aa8493bdd4/nvidia_cufft_cu12-11.4.1.4-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl",
        relative_path: "runtime/audiocpp-cuda12-cufft.whl",
        bytes: 200_877_592,
        unzip_into: Some(Build::Cuda12.folder()),
        marker: "libcufft.so.11",
        pick: &["libcufft.so.11"],
        vram_gb: None,
        note: "Part of the CUDA 12 server.",
    }),
];

/// Linux: the CUDA libraries a CUDA build of the server loads - its CUDA runtime and cuBLAS from the music engine's
/// folder (`engine_runtime::LINUX_CUDA13` / `LINUX_CUDA12`), its cuFFT beside it.
fn linux_cuda_libraries(build: Build) -> &'static [&'static str] {
    match build {
        Build::Cuda13 => &["libcudart.so.13", "libcublas.so.13", "libcublasLt.so.13", "libcufft.so.12"],
        Build::Cuda12 => &["libcudart.so.12", "libcublas.so.12", "libcublasLt.so.12", "libcufft.so.11"],
        Build::Vulkan | Build::Cpu | Build::Metal => &[],
    }
}

pub(crate) const SOXR_URL: &str = "https://github.com/ShiftMediaProject/soxr/releases/download/0.1.3-2/libsoxr_0.1.3-2_msvc17.zip";

#[cfg(windows)]
const SOXR: Asset = Asset {
    id: "audiocpp-soxr",
    label: "SoX Resampler 0.1.3 for MuLaCover",
    kind: AssetKind::Runtime,
    url: SOXR_URL,
    relative_path: "runtime/libsoxr_0.1.3-2_msvc17.zip",
    bytes: 1_351_421,
    unzip_into: Some("audiocpp-soxr"),
    marker: "soxr.dll",
    pick: &["bin/x64/soxr.dll", "licenses/soxr.txt"],
    vram_gb: None,
    note: "SoX Resampler by Rob Sykes, LGPL-2.1. Runtime for MuLaCover's reference-audio transcription.",
};

/// Every download a build of the server needs, the program first.
pub fn assets(build: Build) -> Vec<&'static Asset> {
    let mut assets: Vec<&'static Asset> = server_asset(build).into_iter().collect();
    assets.extend(cuda_dependencies(build));
    #[cfg(windows)]
    assets.push(&SOXR);
    assets
}

/// A catalogue server has its own executable and ggml, but can reuse the
/// NVIDIA runtime already installed for the studio's audio tools.
pub(super) fn cuda_dependencies(build: Build) -> Vec<&'static Asset> {
    #[allow(unused_mut)]
    let mut assets = Vec::new();
    #[cfg(windows)]
    match build {
        Build::Cuda13 => assets.push(&CUFFT13),
        Build::Cuda12 => assets.extend(cuda12_assets().iter()),
        Build::Vulkan | Build::Cpu | Build::Metal => {}
    }
    #[cfg(target_os = "linux")]
    assets.extend(LINUX_CUDA.iter().filter(|(of, _)| *of == build).map(|(_, asset)| asset));
    assets
}

/// The audio.cpp server of the studio: its downloads in `<data>/audiocpp`, its logs in `<data>/logs/audiocpp`.
pub struct Acpp {
    downloader: Downloader,
    pub(super) installs: crate::acpp_install::RuntimeInstalls,
    logs: PathBuf,
    /// cuBLAS 13 of the music engine, which the CUDA 13 build imports.
    cuda13_libraries: OnceLock<PathBuf>,
    music: std::sync::Mutex<Option<(Server, File, Option<String>)>>,
    tool_launches: std::sync::Mutex<Vec<(Weak<Server>, File)>>,
    music_keep: std::sync::Mutex<Option<super::KeepDecision>>,
    music_evict: AtomicBool,
    /// Every model the server may carry, by id. One server per build serves them all: a config that names only the
    /// model of the run at hand would restart the server whenever another tool asks for its own.
    known: std::sync::Mutex<Vec<ModelEntry>>,
    /// Runs at work, by build.
    active: std::sync::Mutex<Vec<(Build, usize)>>,
    /// Signalled whenever a run ends: one waiting for its backend to be free looks again.
    ended: std::sync::Condvar,
}

impl Acpp {
    pub fn new(data_root: &Path) -> Self {
        Self {
            downloader: Downloader::new(data_root.join("audiocpp")),
            installs: crate::acpp_install::RuntimeInstalls::default(),
            logs: data_root.join("logs").join("audiocpp"),
            cuda13_libraries: OnceLock::new(),
            music: std::sync::Mutex::new(None),
            tool_launches: std::sync::Mutex::new(Vec::new()),
            music_keep: std::sync::Mutex::new(None),
            music_evict: AtomicBool::new(false),
            known: std::sync::Mutex::new(Vec::new()),
            active: std::sync::Mutex::new(Vec::new()),
            ended: std::sync::Condvar::new(),
        }
    }

    /// A model the server may carry, in place of an earlier one of the same id.
    pub fn register(&self, entry: ModelEntry) {
        let mut known = self.known.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        known.retain(|model| model.id != entry.id);
        known.push(entry);
    }

    /// The registered models whose files are on disk now: the server reads each configured model's contract when it
    /// starts, and one missing file would stop all of them. A model folder (MuScriptor's) counts once both of its
    /// files are there, since the folder appears with the first of them.
    fn models_on_disk(&self) -> Vec<ModelEntry> {
        let complete = |path: &Path| path.is_file() || ["config.json", "model.safetensors"].iter().all(|file| path.join(file).is_file());
        let known = self.known.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut models: Vec<ModelEntry> = known.iter().filter(|model| {
            if model.id == "qwen3-asr-06b-q8" && model.family == "qwen3_asr" {
                let Some(aligner) = model.session_options.get(QWEN_ALIGNER_PATH).and_then(Value::as_str) else {
                    return false;
                };
                let aligner = Path::new(aligner);
                let nonempty_gguf = |path: &Path| {
                    path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("gguf"))
                        && path.metadata().is_ok_and(|file| file.is_file() && file.len() > 0)
                };
                return aligner.is_absolute()
                    && nonempty_gguf(&model.path)
                    && nonempty_gguf(aligner)
                    && matches!(same_file::is_same_file(&model.path, aligner), Ok(false));
            }
            crate::audio_cpp_music::registered_model_ready(model)
                .unwrap_or_else(|| complete(&model.path))
        }).cloned().collect();
        models.sort_by(|a, b| a.id.cmp(&b.id));
        models
    }

    pub fn downloader(&self) -> &Downloader {
        &self.downloader
    }

    /// The folder of the cuBLAS 13 the music engine runs on.
    pub fn set_cuda13_libraries(&self, folder: PathBuf) {
        self.cuda13_libraries.set(folder).ok();
    }

    fn folder(&self, build: Build) -> PathBuf {
        self.downloader.runtime_dir(build.folder())
    }

    /// The server program of a build, where it is or will be once downloaded.
    pub fn exe(&self, build: Build) -> PathBuf {
        std::env::var_os("YUE_AUDIOCPP_SERVER").map(PathBuf::from).unwrap_or_else(|| self.folder(build).join(exe_name()))
    }

    /// The downloads of a build not installed yet.
    pub fn missing(&self, build: Build) -> Vec<&'static Asset> {
        if std::env::var_os("YUE_AUDIOCPP_SERVER").is_some() {
            return Vec::new();
        }
        assets(build).into_iter().filter(|asset| !self.downloader.is_installed(asset)).collect()
    }

    /// Its downloads are here, and the CUDA libraries it imports are where it finds them: the CUDA 13 build takes the
    /// music engine's cuBLAS 13, which the engine runtime downloads.
    pub fn installed(&self, build: Build) -> bool {
        self.missing(build).iter().all(|asset| asset.url == SOXR_URL)
            && (std::env::var_os("YUE_AUDIOCPP_SERVER").is_some() || self.missing_libraries(build).is_ok_and(|missing| missing.is_empty()))
    }

    #[cfg(windows)]
    pub async fn install_soxr(&self) -> Result<()> {
        self.install_soxr_for("audiocpp-soxr").await
    }

    #[cfg(windows)]
    pub async fn install_soxr_for(&self, scope: &str) -> Result<()> {
        self.downloader.install_all(scope, &[&SOXR]).await
    }

    /// The cover frontend requires Soxr's HQ resampler, even with a 24 kHz source.
    pub fn soxr_ready(&self) -> bool {
        #[cfg(windows)]
        return self.downloader.is_installed(&SOXR);
        #[cfg(unix)]
        return ["libsoxr.so.0", "libsoxr.so", "libsoxr.dylib",
            "/opt/homebrew/lib/libsoxr.dylib", "/usr/local/lib/libsoxr.dylib"]
            .into_iter()
            .any(|name| {
                // A successful load and both symbols are what the pinned server checks.
                unsafe {
                    libloading::Library::new(name).is_ok_and(|library| {
                        library.get::<unsafe extern "C" fn()>(b"soxr_oneshot").is_ok()
                            && library.get::<unsafe extern "C" fn()>(b"soxr_quality_spec").is_ok()
                    })
                }
            });
        #[cfg(not(any(windows, unix)))]
        false
    }

    /// The CUDA libraries a CUDA build loads that are in none of the places the loader finds them for the server: beside
    /// the program, the music engine's CUDA libraries (`cuda13_libraries`, on Linux those of both CUDA builds), and
    /// PATH or the filtered LD_LIBRARY_PATH (which can include an installed CUDA Toolkit).
    fn missing_libraries(&self, build: Build) -> Result<Vec<&'static str>> {
        let beside = self.folder(build);
        if cfg!(target_os = "linux") {
            let required = linux_cuda_libraries(build);
            if required.is_empty() {
                return Ok(Vec::new());
            }
            let beside = std::path::absolute(beside).context("resolve the packaged audio.cpp server directory")?;
            let (_, path) = self.linux_library_path(build, &beside.join(exe_name()))?;
            let dirs: Vec<_> = path.iter().flat_map(std::env::split_paths).collect();
            return Ok(required.iter().copied().filter(|library| {
                !beside.join(library).is_file() && !dirs.iter().any(|dir| dir.join(library).is_file())
            }).collect());
        }
        let variable = if cfg!(windows) { "PATH" } else { "LD_LIBRARY_PATH" };
        let path: Vec<PathBuf> = std::env::var_os(variable).map(|path| std::env::split_paths(&path).collect()).unwrap_or_default();
        let mut dirs: Vec<&Path> = vec![&beside];
        if let Some(cuda13) = self.cuda13_libraries.get() {
            dirs.push(cuda13);
        }
        dirs.extend(path.iter().map(PathBuf::as_path));
        Ok(acpp_server::asset::missing_libraries(build, &dirs))
    }

    fn config(&self, build: Build, models: Vec<ModelEntry>) -> Result<ServerConfig> {
        Ok(ServerConfig {
            exe: std::path::absolute(self.exe(build)).context("resolve the audio.cpp server executable")?,
            backend: build.backend(),
            device: 0,
            threads: std::thread::available_parallelism().map(|count| count.get() as u32).unwrap_or(8).min(16),
            models,
            data_dir: std::path::absolute(self.logs.join(build.folder())).context("resolve the audio.cpp server config directory")?,
            log: false,
        })
    }

    /// The server of this build carrying every registered model on disk, `id` among them: the running one when its
    /// models are these, else a new one in its place. An error, before the program starts, when the program or its
    /// CUDA libraries are missing or `id` is not on disk.
    fn server(&self, build: Build, id: &str, running: Option<Arc<Server>>) -> Result<Arc<Server>> {
        let mut config = self.config(build, self.models_on_disk())?;
        let cuda_uuid = configure_acpp_gpu(build, &mut config, crate::cached_tool_gpu)?;
        if !config.models.iter().any(|entry| entry.id == id) {
            bail!("{id} is not on disk; download it in Settings - Models");
        }
        self.check_runtime(build, &config)?;
        // Pass only fresh directories to the registry, which can restart a server that just died.
        if let Some(server) = running.filter(|server| matches_launch(&config, server.config()) && server.alive()) {
            return Ok(server);
        }
        let prepare = self.prepare(build, &config, cuda_uuid)?;
        let mut launches = self.tool_launches.lock().unwrap_or_else(|error| error.into_inner());
        launches.retain(|(server, _)| server.strong_count() > 0);
        let (config, log_lock) = new_launch(config)?;
        let server = acpp_server::SERVERS
            .get(&config, READY_WITHIN, &prepare)
            .map_err(|error| anyhow!("{}", describe(&error)))?;
        launches.push((Arc::downgrade(&server), log_lock));
        Ok(server)
    }

    fn check_runtime(&self, build: Build, config: &ServerConfig) -> Result<()> {
        if !config.exe.is_file() {
            bail!("audio.cpp's server is not installed: {} is missing; download it in Settings - Models", config.exe.display());
        }
        if std::env::var_os("YUE_AUDIOCPP_SERVER").is_none() {
            let missing = self.missing_libraries(build)?;
            if !missing.is_empty() {
                bail!("audio.cpp's server is missing {} beside it; download it again in Settings - Models", missing.join(", "));
            }
        }
        Ok(())
    }

    fn prepare(&self, build: Build, config: &ServerConfig, cuda_uuid: Option<String>) -> Result<impl Fn(&mut std::process::Command) + use<>> {
        let path = if cfg!(windows) {
            // Keep the server's own DLLs ahead of any runtime directories inherited from the studio.
            let exe_dir = config.exe.parent().context("the audio.cpp server has no executable directory")?;
            let mut libraries = vec![exe_dir.to_owned()];
            if !build.libraries().is_empty() {
                let packaged = self.folder(build);
                if exe_dir != packaged {
                    libraries.push(packaged);
                }
                libraries.extend(self.cuda13_libraries.get().cloned());
            }
            libraries.push(self.downloader.runtime_dir("audiocpp-soxr"));
            let inherited = std::env::var_os("PATH");
            Some(std::env::join_paths(libraries.into_iter().chain(inherited.iter().flat_map(std::env::split_paths)))
                .context("build PATH for the audio.cpp server")?)
        } else {
            None
        };
        let (override_ld_path, ld_library_path) = if cfg!(target_os = "linux") {
            self.linux_library_path(build, &config.exe)?
        } else {
            (false, None)
        };
        Ok(move |command: &mut std::process::Command| {
            if let Some(uuid) = &cuda_uuid {
                use music_engine::yue_server::{ChildGpu, apply_child_gpu};
                apply_child_gpu(command, ChildGpu::Cuda(uuid));
            }
            if let Some(path) = &path {
                command.env("PATH", path);
            }
            if override_ld_path {
                match &ld_library_path {
                    Some(path) => command.env("LD_LIBRARY_PATH", path),
                    None => command.env_remove("LD_LIBRARY_PATH"),
                };
            }
        })
    }

    /// The filtered Linux loader path, and whether it replaces the shared launcher's default.
    fn linux_library_path(&self, build: Build, exe: &Path) -> Result<(bool, Option<std::ffi::OsString>)> {
        let required = linux_cuda_libraries(build);
        let beside = std::path::absolute(self.folder(build)).context("resolve the packaged audio.cpp server directory")?;
        let packaged = exe == beside.join(exe_name());
        let mut candidates = Vec::new();
        if !required.is_empty() {
            if !packaged { candidates.extend(exe.parent()); }
            candidates.push(beside.as_path());
            candidates.extend(self.cuda13_libraries.get().map(PathBuf::as_path));
        } else if !packaged {
            candidates.extend(exe.parent());
            candidates.push(beside.as_path());
        }
        let (added, unrepresentable): (Vec<_>, Vec<_>) = candidates.into_iter().partition(|dir| std::env::join_paths([dir]).is_ok());
        let inherited = std::env::var_os("LD_LIBRARY_PATH");
        let mut command = std::process::Command::new(exe);
        let override_path = !added.is_empty();
        if override_path {
            let path = std::env::join_paths(added.into_iter().map(Path::to_path_buf).chain(inherited.iter().flat_map(std::env::split_paths)))
                .context("build LD_LIBRARY_PATH for the audio.cpp server")?;
            command.env("LD_LIBRARY_PATH", path);
        }
        dub_core::proc::outside_appimage(&mut command);
        let path = command.get_envs().find(|(key, _)| *key == "LD_LIBRARY_PATH")
            .map_or_else(|| inherited, |(_, value)| value.map(std::ffi::OsStr::to_os_string));
        for dir in unrepresentable {
            let needed = required.iter().find(|&&library| {
                // The packaged CUDA binary also searches its own directory through $ORIGIN.
                dir.join(library).is_file()
                    && !(packaged && beside.join(library).is_file())
                    && !path.iter().flat_map(std::env::split_paths).any(|dir| dir.join(library).is_file())
            });
            if let Some(library) = needed {
                bail!("cannot add {} to LD_LIBRARY_PATH for the audio.cpp server: it contains ':' and is needed for {library}", dir.display());
            }
        }
        Ok((override_path, path))
    }

    /// Private to generation. Stopping one of these jobs can reap the process
    /// without touching the process that serves separation, MIDI and audio tools.
    pub(super) fn run_music(
        &self, build: Build, model: ModelEntry, body: Value, stop: &AtomicBool,
        gpu_plan: impl FnOnce() -> Result<crate::EngineOptions, String>, keep_weights: bool, on_synthesis: impl FnOnce(),
    ) -> Result<Value> {
        self.music_task(build, model, body, stop, gpu_plan, keep_weights, on_synthesis, None)
    }

    pub(super) fn music_task(
        &self, build: Build, model: ModelEntry, body: Value, stop: &AtomicBool,
        gpu_plan: impl FnOnce() -> Result<crate::EngineOptions, String>, keep_weights: bool, on_synthesis: impl FnOnce(),
        recipe: Option<(&Path, Option<&super::music_recipes::Preview>)>,
    ) -> Result<Value> {
        let mut music = self.music.lock().unwrap_or_else(|error| error.into_inner());
        self.music_evict.store(false, Ordering::SeqCst);
        anyhow::ensure!(!stop.load(Ordering::SeqCst), "stopped");
        let id = model.id.clone();
        let mut config = self.config(build, vec![model])?;
        let cuda_uuid = configure_acpp_gpu(build, &mut config, gpu_plan)?;
        config.data_dir.push("music");
        if let Some((exe, _)) = recipe {
            // The recipe pins its own complete runtime, separate from the tools.
            config.exe = std::path::absolute(exe)?;
            anyhow::ensure!(config.exe.is_file(), "Missing catalogue runtime");
        } else {
            self.check_runtime(build, &config)?;
        }
        if music.as_ref().is_none_or(|(server, _, running_uuid)| {
            running_uuid != &cuda_uuid || !matches_launch(&config, server.config()) || !server.alive()
        }) {
            drop(music.take());
            let prepare = self.prepare(build, &config, cuda_uuid.clone())?;
            let (config, log_lock) = new_launch(config)?;
            let server = Server::start(&config, READY_WITHIN, &prepare).map_err(|error| anyhow!("{}", describe(&error)))?;
            *music = Some((server, log_lock, cuda_uuid));
        }
        let (server, _, cuda_uuid) = music.as_ref().expect("The music server has started.");
        let reply = if stop.load(Ordering::SeqCst) { Err(AcppError::Cancelled) }
        else if let Some((_, Some(preview))) = recipe {
            on_synthesis();
            let result = tokio::runtime::Handle::current().block_on(preview.acpp(server, &id, body, stop));
            match result {
                Ok(value) => Ok(value),
                Err(error) => {
                    drop(music.take());
                    self.set_music_keep(None);
                    return Err(error);
                }
            }
        } else {
            on_synthesis();
            server.run_task(&id, body, stop)
        };
        if matches!(reply, Err(AcppError::Cancelled)) || stop.load(Ordering::SeqCst) {
            // Drop kills and reaps the owned child before the caller releases the engine lease.
            drop(music.take());
            self.set_music_keep(None);
            bail!("stopped");
        }
        let card = on_card(build);
        let free_gib = if keep_weights && reply.is_ok() {
            cuda_uuid.as_deref().and_then(|uuid| match crate::query_nvidia_gpu(Some(uuid), "memory.free") {
                Ok(free) => free.trim().parse::<u64>().ok().map(|mib| mib as f64 / 1024.0),
                Err(error) => {
                    music_engine::yue_server::note_in_log(&error);
                    None
                }
            })
        } else {
            None
        };
        let mut decision = music_keep_decision(keep_weights && reply.is_ok(), card, free_gib);
        if card && self.music_evict.load(Ordering::SeqCst) {
            decision.keep = false;
            decision.reason = "in_use";
        }
        if !decision.keep && let Err(error) = server.unload(&[&id]) {
            eprintln!("[ERROR] unloading audio.cpp {id}: {error:#}");
            drop(music.take());
        }
        self.set_music_keep(reply.as_ref().ok().map(|_| decision));
        Ok(reply?)
    }

    fn set_music_keep(&self, decision: Option<super::KeepDecision>) {
        *self.music_keep.lock().unwrap_or_else(|error| error.into_inner()) = decision;
    }

    pub(super) fn music_keep(&self) -> Option<super::KeepDecision> {
        self.music_keep.lock().unwrap_or_else(|error| error.into_inner()).clone()
    }

    pub(super) fn evict_idle_card_music(&self) {
        self.music_evict.store(true, Ordering::SeqCst);
        if let Ok(mut music) = self.music.try_lock()
            && music.as_ref().is_some_and(|(server, _, _)| server.config().backend != Build::Cpu.backend())
            && self.music_keep().is_some_and(|decision| decision.keep)
        {
            drop(music.take());
            self.set_music_keep(None);
        }
    }

    pub(super) fn stop_music(&self) {
        let mut music = self.music.lock().unwrap_or_else(|error| error.into_inner());
        drop(music.take());
        self.set_music_keep(None);
    }
    /// `work` on the server of `build` carrying `model`: the one at work when it carries the model, else a new one once
    /// the runs on it have ended; a server under work is never replaced. The run counts from the moment its server is
    /// chosen; `stop`, asked while it waits for the server, ends it with "stopped" first.
    pub fn with_server<T>(&self, build: Build, model: ModelEntry, stop: &(dyn Fn() -> bool + Sync), work: impl FnOnce(&Server) -> Result<T>) -> Result<T> {
        let id = model.id.clone();
        let path = model.path.clone();
        if on_card(build) { self.evict_idle_card_music(); }
        self.register(model);
        let backend = build.backend();
        let server = self.claim(build, stop, |busy| {
            let running = acpp_server::SERVERS.running(backend);
            let seen = running.as_ref().map(|server| Seen { alive: server.alive(), carries: server.config().models.iter().any(|entry| entry.id == id && entry.path == path) });
            match take(seen, busy) {
                Take::Running => Ok(Some(running.expect("a running server was seen"))),
                Take::Wait => Ok(None),
                Take::Start => self.server(build, &id, running).map(Some),
            }
        })?;
        let _work = Work { acpp: self, build };
        work(&server)
    }

    /// The server `choose` gives for a run of `build`, counted as at work on it. `choose` is asked, with whether a run is
    /// at work on the backend, under the count's lock: `None` waits for a run to end and asks again. `stop`, asked while
    /// the run waits, ends it with "stopped" before it counts or touches a server.
    fn claim<S>(&self, build: Build, stop: &(dyn Fn() -> bool + Sync), mut choose: impl FnMut(bool) -> Result<Option<S>>) -> Result<S> {
        let mut active = self.active.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let server = loop {
            if let Some(server) = choose(busy(&active, build.backend()))? {
                break server;
            }
            if stop() {
                bail!("stopped");
            }
            active = self.ended.wait_timeout(active, Duration::from_millis(100)).unwrap_or_else(|poisoned| poisoned.into_inner()).0;
        };
        begin(&mut active, build);
        Ok(server)
    }
}

fn new_launch(mut config: ServerConfig) -> Result<(ServerConfig, File)> {
    let parent = &config.data_dir;
    let context = || format!("maintain audio.cpp launch history in {}", parent.display());
    fs::create_dir_all(parent).with_context(context)?;
    let history_lock = OpenOptions::new().write(true).create(true).truncate(false)
        .open(parent.join(".launch-history.lock")).with_context(context)?;
    fs2::FileExt::lock_exclusive(&history_lock).with_context(context)?;

    let mut previous = Vec::new();
    for entry in fs::read_dir(parent).with_context(context)? {
        let entry = entry.with_context(context)?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if let Ok(id) = uuid::Uuid::parse_str(name)
            && id.get_version_num() == 7
            && id.to_string() == name
            && entry.file_type().with_context(context)?.is_dir()
        {
            previous.push((id, entry.path()));
        }
    }
    previous.sort_unstable_by_key(|(id, _)| std::cmp::Reverse(*id));
    let mut completed = 0;
    for (_, directory) in previous {
        match OpenOptions::new().write(true).open(directory.join(".active")) {
            Ok(lock) => match fs2::FileExt::try_lock_exclusive(&lock) {
                Ok(()) => {}
                Err(error) if error.raw_os_error() == fs2::lock_contended_error().raw_os_error() => continue,
                Err(error) => return Err(error).with_context(context),
            },
            Err(error) if error.kind() == ErrorKind::NotFound => {} // Launches from before activity locks.
            Err(error) => return Err(error).with_context(context),
        }
        completed += 1;
        if completed >= LAUNCH_HISTORY && let Err(error) = fs::remove_dir_all(&directory) {
            eprintln!("[WARN] could not remove old audio.cpp launch {}: {error}", directory.display());
        }
    }

    // Publish the launch directory and acquire its activity lock before another pruner can see it.
    let directory = parent.join(uuid::Uuid::now_v7().to_string());
    fs::create_dir(&directory).with_context(context)?;
    let log_lock = OpenOptions::new().write(true).create_new(true).open(directory.join(".active")).with_context(context)?;
    fs2::FileExt::lock_exclusive(&log_lock).with_context(context)?;
    config.data_dir = directory;
    Ok((config, log_lock))
}

fn matches_launch(config: &ServerConfig, launch: &ServerConfig) -> bool {
    let mut launch = launch.clone();
    launch.data_dir.pop();
    &launch == config
}

fn configure_acpp_gpu(
    build: Build, config: &mut ServerConfig, plan: impl FnOnce() -> Result<crate::EngineOptions, String>,
) -> Result<Option<String>> {
    match build {
        Build::Cuda12 | Build::Cuda13 => {
            let plan = plan().map_err(anyhow::Error::msg)?;
            let card = plan.require_cuda()?;
            let expected = if build == Build::Cuda13 { crate::hardware::CudaBuild::Cuda13 } else { crate::hardware::CudaBuild::Cuda12 };
            anyhow::ensure!(card.build == Some(expected), "The GPU changed before audio.cpp could start; retry with the new CUDA build.");
            Ok(Some(card.uuid.clone()))
        }
        Build::Vulkan => {
            let plan = plan().map_err(anyhow::Error::msg)?;
            config.device = plan.resolved_vulkan_gpu.context("The GPU plan has no Vulkan device for audio.cpp")?.index;
            Ok(None)
        }
        Build::Cpu | Build::Metal => Ok(None),
    }
}

fn music_keep_decision(wanted: bool, on_card: bool, free_gib: Option<f64>) -> super::KeepDecision {
    let need_gib = (wanted && on_card).then_some(super::TRACKS_RESERVE_GIB + super::KEEP_HEADROOM_GIB);
    let (keep, reason) = match (wanted, need_gib, free_gib) {
        (false, _, _) => (false, "set"),
        (true, None, _) => (true, "set"),
        (true, Some(need), Some(free)) if free >= need => (true, "fits"),
        (true, Some(_), Some(_)) => (false, "does_not_fit"),
        (true, Some(_), None) => (false, "free_unknown"),
    };
    super::KeepDecision { keep, reason, need_gib, free_gib }
}

#[cfg(test)]
mod packed_residency_tests {
    use super::*;

    #[test]
    fn explicit_residency_needs_measured_card_headroom() {
        assert!(music_keep_decision(true, false, None).keep);
        assert!(music_keep_decision(true, true, Some(12.0)).keep);
        assert_eq!(music_keep_decision(true, true, Some(1.0)).reason, "does_not_fit");
        assert_eq!(music_keep_decision(true, true, None).reason, "free_unknown");
        assert!(!music_keep_decision(false, true, Some(12.0)).keep);
    }
}

/// An error of the server said the way the studio shows it.
pub fn describe(error: &AcppError) -> String {
    match error {
        AcppError::Cancelled => "stopped".into(),
        // The launcher exposes io::Error's display text, not the typed OS error.
        AcppError::Spawn { error: cause, .. } if cfg!(windows) && cause.ends_with("(os error 5)") => {
            format!("{error}; Windows denied access to start audiocpp_server (antivirus or a blocked file may be responsible)")
        }
        AcppError::Exited { code, log } => {
            let message = match code {
                Some(code) => format!("audiocpp_server stopped (exit code {code})"),
                None => "audiocpp_server stopped (no exit code)".into(),
            };
            let access_denied = if cfg!(windows) && *code == Some(5) {
                "; on Windows code 5 is \"access denied\": the server could not open a file or folder it needs (its DLLs, the models or the data folder), antivirus or a protected folder may be responsible"
            } else {
                ""
            };
            if log.trim().is_empty() {
                format!("{message}; no stderr or stdout was captured{access_denied}")
            } else {
                format!("{message}; stderr/stdout tail: {log}{access_denied}")
            }
        }
        other => other.to_string(),
    }
}

/// Runs `request` on `model` in the server of `build` (`take`): the one at work when it carries the model, else a new
/// one once the runs on it have ended; a server under work is never replaced. `stop` is asked every tenth of a second,
/// while the run waits for the server too. The run counts from the moment its server is chosen.
pub fn run(acpp: &Acpp, build: Build, model: ModelEntry, request: Value, stop: &(dyn Fn() -> bool + Sync)) -> Result<Value> {
    let id = model.id.clone();
    acpp.with_server(build, model, stop, |server| run_claimed(server, &id, request, stop))
}

pub(super) fn run_claimed(
    server: &Server,
    id: &str,
    request: Value,
    stop: &(dyn Fn() -> bool + Sync),
) -> Result<Value> {
    run_with(server, id, stop, |cancel| server.run_task(id, request, cancel))
}

/// [`run`] through the server's stream: the artifacts of each event go to `on_event` as the model produces them; the
/// answer is the same result.
pub fn run_stream(
    acpp: &Acpp,
    build: Build,
    model: ModelEntry,
    request: Value,
    stop: &(dyn Fn() -> bool + Sync),
    on_event: &mut dyn FnMut(&[acpp_server::TaskArtifact]),
) -> Result<Value> {
    let id = model.id.clone();
    acpp.with_server(build, model, stop, |server| {
        run_with(server, &id, stop, |cancel| server.run_task_stream(&id, request, cancel, on_event))
    })
}

fn run_with(
    server: &Server,
    id: &str,
    stop: &(dyn Fn() -> bool + Sync),
    task: impl FnOnce(&AtomicBool) -> std::result::Result<Value, AcppError>,
) -> Result<Value> {
    let cancel = AtomicBool::new(false);
    let finished = AtomicBool::new(false);
    let answer = std::thread::scope(|scope| {
        scope.spawn(|| {
            while !finished.load(Ordering::SeqCst) {
                if stop() {
                    cancel.store(true, Ordering::SeqCst);
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        });
        let answer = task(&cancel);
        finished.store(true, Ordering::SeqCst);
        answer
    });
    match answer {
        Ok(result) => Ok(result),
        Err(AcppError::Cancelled) => bail!("stopped"),
        Err(error) => {
            let message = match server.check_alive() {
                Ok(()) => describe(&error),
                Err(process) => format!("{}; request failed: {}", describe(&process), describe(&error)),
            };
            Err(anyhow!("audio.cpp's {id}: {message}"))
        }
    }
}

/// The server running on a backend, as a run about to start sees it.
#[derive(Debug, Clone, Copy)]
struct Seen {
    alive: bool,
    /// It carries the model the run needs.
    carries: bool,
}

/// What a run does with the server of its backend.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Take {
    /// The one running, as it is: another run is at work on it.
    Running,
    /// Wait for the runs on it to end: it lacks the model, and replacing it would break them.
    Wait,
    /// The running one when its models are today's, else a new one in its place.
    Start,
}

/// A server under work is never replaced: the run takes it as it is when it carries the model, else waits.
fn take(running: Option<Seen>, busy: bool) -> Take {
    match running {
        Some(seen) if seen.alive && busy => {
            if seen.carries {
                Take::Running
            } else {
                Take::Wait
            }
        }
        _ => Take::Start,
    }
}

/// Some run is at work on a server of `backend`: the CUDA builds share one.
fn busy(active: &[(Build, usize)], backend: acpp_server::Backend) -> bool {
    active.iter().any(|(build, runs)| build.backend() == backend && *runs > 0)
}

fn begin(active: &mut Vec<(Build, usize)>, build: Build) {
    match active.iter_mut().find(|(at, _)| *at == build) {
        Some((_, runs)) => *runs += 1,
        None => active.push((build, 1)),
    }
}

/// Counts a run of `build` off; whether its backend is free now.
fn end(active: &mut [(Build, usize)], build: Build) -> bool {
    if let Some((_, runs)) = active.iter_mut().find(|(at, _)| *at == build) {
        *runs = runs.saturating_sub(1);
    }
    !busy(active, build.backend())
}

/// A run at work. When it ends - done, failed, stopped or panicking - it is counted off, and the last one on its
/// backend ends the server: an idle server still holds a gigabyte of the card, which belongs to the music engine
/// between runs, and a stopped run would otherwise go on to its end.
struct Work<'a> {
    acpp: &'a Acpp,
    build: Build,
}

impl Drop for Work<'_> {
    fn drop(&mut self) {
        let mut active = self.acpp.active.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if end(&mut active, self.build) {
            if let Some(server) = acpp_server::SERVERS.running(self.build.backend()) {
                server.kill();
            }
        }
        self.acpp.ended.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn qwen_pair_entry(root: &Path) -> ModelEntry {
        ModelEntry {
            id: "qwen3-asr-06b-q8".into(),
            family: "qwen3_asr".into(),
            path: root.join("asr.gguf"),
            task: "asr".into(),
            mode: acpp_server::Mode::Offline,
            load_options: Default::default(),
            session_options: Default::default(),
            default_request_options: Default::default(),
            busy_timeout_ms: None,
            output_rate: None,
        }
    }

    #[test]
    fn qwen_pair_requires_an_explicit_absolute_aligner_path() {
        let root = tempfile::tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        let mut model = qwen_pair_entry(root.path());
        fs::write(&model.path, b"asr").unwrap();
        fs::write(root.path().join("aligner.gguf"), b"aligner").unwrap();
        acpp.register(model.clone());
        assert!(acpp.models_on_disk().is_empty());
        for invalid in [Value::Bool(true), Value::from(""), Value::from("aligner.gguf")] {
            model.session_options.insert(QWEN_ALIGNER_PATH.into(), invalid);
            acpp.register(model.clone());
            assert!(acpp.models_on_disk().is_empty());
        }
    }

    #[test]
    fn qwen_pair_requires_two_distinct_nonempty_gguf_files() {
        let root = tempfile::tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        let mut model = qwen_pair_entry(root.path());
        let aligner = root.path().join("aligner.gguf");
        fs::write(&model.path, b"asr").unwrap();
        let directory = root.path().join("directory.gguf");
        fs::create_dir(&directory).unwrap();
        let other = root.path().join("other.bin");
        fs::write(&other, b"other").unwrap();
        let alias = root.path().join("alias.gguf");
        fs::hard_link(&model.path, &alias).unwrap();
        for invalid in [&model.path, &alias, &directory, &other] {
            model.session_options.insert(QWEN_ALIGNER_PATH.into(), serde_json::json!(invalid));
            acpp.register(model.clone());
            assert!(acpp.models_on_disk().is_empty(), "{}", invalid.display());
        }
        model.session_options.insert(QWEN_ALIGNER_PATH.into(), serde_json::json!(aligner));
        acpp.register(model.clone());
        fs::write(&aligner, b"").unwrap();
        assert!(acpp.models_on_disk().is_empty());
        fs::write(&aligner, b"aligner").unwrap();
        fs::write(&model.path, b"").unwrap();
        assert!(acpp.models_on_disk().is_empty());
    }

    #[test]
    fn qwen_pair_rechecks_the_companion_without_hiding_other_qwen_models() {
        let root = tempfile::tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        let mut model = qwen_pair_entry(root.path());
        let mut other = model.clone();
        other.id = "qwen3-asr-other".into();
        other.path = root.path().join("other.gguf");
        fs::write(&other.path, b"other").unwrap();
        acpp.register(other.clone());

        let aligner = root.path().join("aligner.gguf");
        model.session_options.insert(QWEN_ALIGNER_PATH.into(), serde_json::json!(aligner));
        fs::write(&model.path, b"asr").unwrap();
        acpp.register(model.clone());
        assert_eq!(acpp.models_on_disk(), [other.clone()]);
        fs::write(&aligner, b"aligner").unwrap();
        assert_eq!(acpp.models_on_disk(), [model, other.clone()]);
        fs::remove_file(&aligner).unwrap();
        assert_eq!(acpp.models_on_disk(), [other]);
    }

    #[cfg(target_os = "linux")]
    const SYSTEM_LIBRARIES: &str = "/opt/yue-acpp-test/lib";

    #[cfg(target_os = "linux")]
    fn run_in_appimage(test: &str, appdir: &Path) {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", test])
            .env("YUE_ACPP_TEST_APPIMAGE", test)
            .env("APPDIR", appdir)
            .env("LD_LIBRARY_PATH", std::env::join_paths([appdir.join("usr/lib"), PathBuf::from(SYSTEM_LIBRARIES)]).unwrap())
            .env_remove("YUE_AUDIOCPP_SERVER")
            .output().unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success() && stdout.contains("1 passed"),
            "AppImage regression check failed: {stdout}\n{}", String::from_utf8_lossy(&output.stderr));
    }

    #[test]
    fn acpp_gpu_launch_keeps_the_unicode_config_argument_and_selects_the_card() {
        #[cfg(target_os = "linux")]
        {
            const TEST: &str = "acpp::tests::acpp_gpu_launch_keeps_the_unicode_config_argument_and_selects_the_card";
            if std::env::var("YUE_ACPP_TEST_APPIMAGE").as_deref() != Ok(TEST) {
                let root = tempfile::tempdir().unwrap();
                run_in_appimage(TEST, root.path());
                return;
            }
        }
        let root = tempfile::Builder::new().prefix("YuE Студия ").tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        let shared_cuda = root.path().join("Shared CUDA");
        acpp.set_cuda13_libraries(shared_cuda.clone());
        let build = Build::Cuda13;
        let mut config = acpp.config(build, Vec::new()).unwrap();
        let exe_dir = root.path().join("Server Build");
        std::fs::create_dir(&exe_dir).unwrap();
        config.exe = exe_dir.join(exe_name());
        let old_uuid = "GPU-00000000-0000-0000-0000-000000000001";
        let old_prepare = acpp.prepare(build, &config, Some(old_uuid.into())).unwrap();
        let mut old_command = std::process::Command::new(&config.exe);
        old_prepare(&mut old_command);
        assert!(old_command.get_envs().any(|(key, value)| key == "CUDA_VISIBLE_DEVICES" && value == Some(std::ffi::OsStr::new(old_uuid))));

        let uuid = "GPU-00000000-0000-0000-0000-000000000002";
        let prepare = acpp.prepare(build, &config, Some(uuid.into())).unwrap();
        let config_path = config.config_path();

        let inspect = |command: &mut std::process::Command| {
            prepare(command);
            assert!(command.get_envs().any(|(key, value)| key == "CUDA_VISIBLE_DEVICES" && value == Some(std::ffi::OsStr::new(uuid))));
            assert!(command.get_envs().any(|(key, value)| key == "CUDA_DEVICE_ORDER" && value == Some(std::ffi::OsStr::new("PCI_BUS_ID"))));
            assert_eq!(command.get_program(), config.exe.as_os_str());
            assert_eq!(command.get_current_dir(), Some(exe_dir.as_path()));
            assert_eq!(command.get_args().collect::<Vec<_>>(), [
                std::ffi::OsStr::new("--config"),
                config_path.as_os_str(),
                std::ffi::OsStr::new("--no-ui"),
            ]);

            let path = command.get_envs().find(|(key, _)| *key == "PATH");
            if cfg!(windows) {
                let path = path.unwrap().1.unwrap();
                let inherited = std::env::var_os("PATH");
                // The recipe EXE has its own ggml but reuses the packaged cuFFT.
                let mut expected = vec![
                    exe_dir.clone(), acpp.folder(build), shared_cuda.clone(),
                    acpp.downloader.runtime_dir("audiocpp-soxr"),
                ];
                expected.extend(inherited.iter().flat_map(std::env::split_paths));
                assert_eq!(std::env::split_paths(path).collect::<Vec<_>>(), expected);
            } else {
                assert!(path.is_none());
            }
            #[cfg(target_os = "linux")]
            {
                let path = command.get_envs().find(|(key, _)| *key == "LD_LIBRARY_PATH").unwrap().1.unwrap();
                assert_eq!(std::env::split_paths(path).collect::<Vec<_>>(), [
                    exe_dir.clone(), acpp.folder(build), shared_cuda.clone(), PathBuf::from(SYSTEM_LIBRARIES),
                ]);
            }
        };

        // The shared launcher builds the real command but there is no executable to run.
        assert!(matches!(Server::start(&config, READY_WITHIN, &inspect), Err(AcppError::Spawn { .. })));
        assert!(config_path.is_file());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn acpp_cuda_readiness_ignores_appimage_libraries_removed_at_launch() {
        const TEST: &str = "acpp::tests::acpp_cuda_readiness_ignores_appimage_libraries_removed_at_launch";
        if std::env::var("YUE_ACPP_TEST_APPIMAGE").as_deref() != Ok(TEST) {
            let appdir = tempfile::tempdir().unwrap();
            run_in_appimage(TEST, appdir.path());
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        let build = Build::Cuda13;
        let image_libs = PathBuf::from(std::env::var_os("APPDIR").unwrap()).join("usr/lib");
        fs::create_dir_all(&image_libs).unwrap();
        let packaged = acpp.folder(build);
        fs::create_dir_all(&packaged).unwrap();
        let (&missing, other_libraries) = linux_cuda_libraries(build).split_first().unwrap();
        fs::write(image_libs.join(missing), b"").unwrap();
        for library in other_libraries {
            fs::write(packaged.join(library), b"").unwrap();
        }
        let config = acpp.config(build, Vec::new()).unwrap();
        fs::write(&config.exe, b"").unwrap();

        let mut command = std::process::Command::new(&config.exe);
        acpp.prepare(build, &config, None).unwrap()(&mut command);
        let path = command.get_envs().find(|(key, _)| *key == "LD_LIBRARY_PATH").unwrap().1.unwrap();
        assert_eq!(std::env::split_paths(path).collect::<Vec<_>>(), [packaged, PathBuf::from(SYSTEM_LIBRARIES)]);
        assert_eq!(acpp.missing_libraries(build).unwrap(), [missing]);
        assert!(acpp.check_runtime(build, &config).unwrap_err().to_string().contains(missing));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn acpp_unused_linux_library_paths_do_not_block_launch() {
        let root = tempfile::Builder::new().prefix("YuE: profile ").tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        acpp.set_cuda13_libraries(root.path().join("CUDA"));

        for build in [Build::Cpu, Build::Cuda13] {
            let mut config = acpp.config(build, Vec::new()).unwrap();
            config.exe = acpp.folder(build).join(exe_name());
            let prepare = acpp.prepare(build, &config, None).unwrap();
            let mut command = std::process::Command::new(&config.exe);
            prepare(&mut command);
            assert!(command.get_envs().all(|(key, _)| key != "PATH" && key != "LD_LIBRARY_PATH"));
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn acpp_packaged_cuda_finds_adjacent_cufft_via_runpath() {
        let root = tempfile::tempdir().unwrap();
        let acpp = Acpp::new(&root.path().join("YuE: profile"));
        let shared_cuda = root.path().join("CUDA");
        std::fs::create_dir(&shared_cuda).unwrap();
        acpp.set_cuda13_libraries(shared_cuda.clone());

        for build in [Build::Cuda12, Build::Cuda13] {
            let packaged = acpp.folder(build);
            std::fs::create_dir_all(&packaged).unwrap();
            for library in linux_cuda_libraries(build) {
                let folder = if library.starts_with("libcufft") { &packaged } else { &shared_cuda };
                std::fs::write(folder.join(library), b"").unwrap();
            }
            let mut config = acpp.config(build, Vec::new()).unwrap();
            config.exe = packaged.join(exe_name());
            let prepare = acpp.prepare(build, &config, None).unwrap();
            let mut command = std::process::Command::new(&config.exe);
            prepare(&mut command);
            let path = command.get_envs().find(|(key, _)| *key == "LD_LIBRARY_PATH").unwrap().1.unwrap();
            assert_eq!(std::env::split_paths(path).next().as_deref(), Some(shared_cuda.as_path()));
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn acpp_non_cuda_overrides_keep_the_packaged_libraries_but_not_appimage_libraries() {
        const APPDIR: &str = "/tmp/yue-acpp-test.AppDir";
        const SYSTEM_LIBRARIES: &str = "/opt/yue-acpp-test/lib";
        if std::env::var_os("APPDIR").as_deref() != Some(std::ffi::OsStr::new(APPDIR)) {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "acpp::tests::acpp_non_cuda_overrides_keep_the_packaged_libraries_but_not_appimage_libraries"])
                .env("APPDIR", APPDIR)
                .env("LD_LIBRARY_PATH", format!("{APPDIR}/usr/lib:{SYSTEM_LIBRARIES}"))
                .output().unwrap();
            let stdout = String::from_utf8_lossy(&output.stdout);
            assert!(output.status.success() && stdout.contains("1 passed"),
                "AppImage regression check failed: {stdout}\n{}", String::from_utf8_lossy(&output.stderr));
            return;
        }

        let root = tempfile::tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        for build in [Build::Cpu, Build::Vulkan] {
            let mut config = acpp.config(build, Vec::new()).unwrap();
            config.exe = root.path().join("override").join(exe_name());
            let prepare = acpp.prepare(build, &config, None).unwrap();
            let mut command = std::process::Command::new(&config.exe);
            prepare(&mut command);
            let path = command.get_envs().find(|(key, _)| *key == "LD_LIBRARY_PATH").unwrap().1.unwrap();
            assert_eq!(std::env::split_paths(path).collect::<Vec<_>>(), [
                config.exe.parent().unwrap().to_path_buf(), acpp.folder(build), PathBuf::from(SYSTEM_LIBRARIES),
            ]);
        }
    }

    #[test]
    fn acpp_replacement_does_not_truncate_the_previous_launch_output() {
        let root = tempfile::tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        let mut config = acpp.config(Build::Cpu, Vec::new()).unwrap();
        config.exe = root.path().join(exe_name());

        let (first, _first_lock) = new_launch(config.clone()).unwrap();
        assert!(matches_launch(&config, &first));
        assert!(matches!(Server::start(&first, READY_WITHIN, &|_| {}), Err(AcppError::Spawn { .. })));
        std::fs::write(first.output_path(), "first server crashed").unwrap();

        let (replacement, _replacement_lock) = new_launch(config).unwrap();
        assert!(matches!(Server::start(&replacement, READY_WITHIN, &|_| {}), Err(AcppError::Spawn { .. })));
        assert_eq!(std::fs::read_to_string(first.output_path()).unwrap(), "first server crashed");
        assert_eq!(std::fs::read_to_string(replacement.output_path()).unwrap(), "");
    }

    #[test]
    fn acpp_retains_only_recent_completed_launches() {
        let root = tempfile::tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        let mut config = acpp.config(Build::Cpu, Vec::new()).unwrap();
        config.exe = root.path().join(exe_name());

        let (active, active_lock) = new_launch(config.clone()).unwrap();
        std::fs::write(active.output_path(), "server still running").unwrap();
        let unrelated = config.data_dir.join("music");
        std::fs::create_dir(&unrelated).unwrap();
        let legacy = config.data_dir.join("01900000-0000-7000-8000-000000000000");
        std::fs::create_dir(&legacy).unwrap();

        let mut launches = Vec::new();
        for _ in 0..LAUNCH_HISTORY + 2 {
            let (launch, _lock) = new_launch(config.clone()).unwrap();
            assert!(matches!(Server::start(&launch, READY_WITHIN, &|_| {}), Err(AcppError::Spawn { .. })));
            std::fs::write(launch.output_path(), "server crashed").unwrap();
            launches.push(launch);
        }
        assert!(launches[..2].iter().all(|launch| !launch.data_dir.exists()));
        for launch in &launches[2..] {
            assert_eq!(std::fs::read_to_string(launch.output_path()).unwrap(), "server crashed");
        }
        assert_eq!(std::fs::read_to_string(active.output_path()).unwrap(), "server still running");
        assert!(unrelated.is_dir());
        assert!(!legacy.exists());

        drop(active_lock);
        let (_next, _lock) = new_launch(config).unwrap();
        assert!(!active.data_dir.exists());
    }

    #[cfg(windows)]
    #[test]
    fn acpp_launch_survives_an_undeletable_old_log_and_retries_pruning() {
        use std::os::windows::fs::OpenOptionsExt;

        let root = tempfile::tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        let config = acpp.config(Build::Cpu, Vec::new()).unwrap();
        let (old, activity) = new_launch(config.clone()).unwrap();
        drop(activity);
        fs::write(old.output_path(), "old server output").unwrap();
        let viewer = OpenOptions::new().read(true).share_mode(0).open(old.output_path()).unwrap();
        for _ in 1..LAUNCH_HISTORY {
            new_launch(config.clone()).unwrap();
        }

        let (launch, _activity) = new_launch(config.clone()).unwrap();
        assert!(launch.data_dir.is_dir());
        assert!(old.data_dir.is_dir());

        drop(viewer);
        let (_next, _activity) = new_launch(config).unwrap();
        assert!(!old.data_dir.exists());
    }

    #[test]
    fn acpp_exit_diagnostic_includes_the_code_and_last_server_output() {
        let error = AcppError::Exited { code: Some(5), log: "first line | last stderr line".into() };
        let described = describe(&error);
        assert!(described.starts_with("audiocpp_server stopped (exit code 5); stderr/stdout tail: first line | last stderr line"), "{described}");
        assert_eq!(described.contains("access denied"), cfg!(windows));
        let error = AcppError::Exited { code: Some(1), log: "x".into() };
        assert!(!describe(&error).contains("access denied"));
        let error = AcppError::Exited { code: Some(1), log: String::new() };
        assert_eq!(describe(&error), "audiocpp_server stopped (exit code 1); no stderr or stdout was captured");
    }

    #[cfg(windows)]
    #[test]
    fn acpp_windows_access_denied_guidance_is_specific_to_spawn_error_5() {
        let error = AcppError::Spawn {
            exe: exe_name().into(),
            error: std::io::Error::from_raw_os_error(5).to_string(),
        };
        let diagnostic = describe(&error);
        assert!(diagnostic.starts_with(&error.to_string()));
        assert!(diagnostic.contains("antivirus or a blocked file"));

        let error = AcppError::Spawn {
            exe: exe_name().into(),
            error: std::io::Error::from_raw_os_error(2).to_string(),
        };
        assert_eq!(describe(&error), error.to_string());
    }

    #[test]
    fn every_build_this_platform_publishes_has_its_downloads() {
        for build in BUILDS {
            let Some(pinned) = build.server() else { continue };
            let downloads = assets(build);
            assert!(downloads[0].url.ends_with(&format!("/{}", pinned.file)));
            assert_eq!(downloads[0].relative_path, format!("runtime/{}", pinned.file));
            assert!(crate::pin_sha::sha256(downloads[0].url).is_some());
            assert_eq!(downloads[0].unzip_into, Some(build.folder()));
            #[cfg(windows)]
            for library in build.libraries() {
                let picked = downloads.iter().any(|asset| asset.pick.contains(library));
                let from_engine = build == Build::Cuda13 && crate::engine_runtime::CUDA13_LIBRARIES.contains(library);
                assert!(picked || from_engine, "{build:?} imports {library}, which nothing downloads");
            }
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_linux_cuda_build_lays_every_library_its_server_loads_beside_it() {
        // the server's cuFFT beside it, its CUDA runtime and cuBLAS in the one folder of the engine's
        for (build, cuda) in [(Build::Cuda13, crate::hardware::CudaBuild::Cuda13), (Build::Cuda12, crate::hardware::CudaBuild::Cuda12)] {
            let downloads = assets(build);
            let shared = crate::engine_runtime::cuda_assets(cuda);
            for library in linux_cuda_libraries(build) {
                let found = downloads.iter().chain(shared.iter()).any(|asset| asset.pick.contains(library));
                assert!(found, "{build:?} loads {library}, which nothing downloads");
            }
            for download in &downloads {
                assert_eq!(download.unzip_into, Some(build.folder()), "{} lands beside the {build:?} server", download.id);
                assert!(crate::pin_sha::sha256(download.url).is_some(), "{} names the SHA-256 of its pin", download.id);
            }
            for library in shared {
                assert!(!downloads.iter().any(|asset| asset.url == library.url), "{} is downloaded once, by the engine runtime", library.id);
                assert!(crate::pin_sha::sha256(library.url).is_some(), "{} names the SHA-256 of its pin", library.id);
            }
        }
    }

    #[test]
    fn a_processor_choice_runs_the_processor_build() {
        assert_eq!(build_for_with_plan("cpu", || panic!("CPU does not need a GPU plan")).unwrap(), Build::Cpu);
        assert!(!on_card(Build::Cpu));
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn acpp_gpu_uses_the_saved_cuda_card_with_cpu_or_cuda_music() {
        use crate::hardware::{GpuChoice, NvidiaCard};
        use music_engine::yue_server::ComputeBackend::{Cpu, Cuda};

        let cards = [0, 1].map(|index| NvidiaCard {
            index,
            uuid: format!("GPU-00000000-0000-0000-0000-{index:012}"),
            name: format!("NVIDIA card {index}"),
            memory_gb: 8.0,
        });
        let target = &cards[1].uuid;
        let root = tempfile::tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        for backend in [Cpu, Cuda] {
            for (compute, expected) in [("6.1", Build::Cuda12), ("8.9", Build::Cuda13)] {
                let cache = crate::EngineGpuCache::resolve(
                    backend, Some(GpuChoice::Uuid(target.clone())), Ok(cards.to_vec()), Ok(Vec::new()),
                    |identity, _| {
                        assert_eq!(identity, Some(target.as_str()));
                        Ok(format!("{target}, {compute}, 590.29, 8192, 6144"))
                    },
                );
                let music = cache.resolved.unwrap();
                assert_eq!(music.backend, backend);
                assert_eq!(music.resolved_cuda_gpu.is_some(), backend == Cuda);
                assert!(music.resolved_vulkan_gpu.is_none());
                let tool_plan = || cache.tools.clone();
                for choice in ["gpu", "auto"] {
                    assert_eq!(build_for_with_plan(choice, tool_plan).unwrap(), expected);
                }
                assert_eq!(tool_plan().unwrap().require_cuda().unwrap().free_mib, Some(6144));
                let mut config = acpp.config(expected, Vec::new()).unwrap();
                assert_eq!(configure_acpp_gpu(expected, &mut config, tool_plan).unwrap().as_deref(), Some(target.as_str()));
            }
        }

        let cache = crate::EngineGpuCache::resolve(
            Cpu, Some(GpuChoice::Uuid(target.clone())), Ok(vec![cards[0].clone()]), Ok(Vec::new()),
            |_, _| panic!("a card outside the visible inventory must not be probed"),
        );
        assert_eq!(cache.resolved.unwrap().backend, Cpu);
        for choice in ["gpu", "auto"] {
            assert!(build_for_with_plan(choice, || cache.tools.clone()).unwrap_err().to_string().contains("outside CUDA_VISIBLE_DEVICES"));
        }
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn acpp_gpu_uses_vulkan_with_cpu_music_and_errors_without_a_card() {
        use crate::hardware::GpuChoice;
        use music_engine::yue_server::ComputeBackend::Cpu;

        let cards = [0, 1].map(|index| crate::VulkanGpu {
            index,
            identity: format!("vulkan:1002:Radeon {index}"),
            vendor: 0x1002,
            name: format!("Radeon {index}"),
            memory_bytes: 8 << 30,
            free_memory_bytes: Some(6 << 30),
        });
        let root = tempfile::tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        let no_cuda = |_: Option<&str>, _: &str| panic!("no NVIDIA card to probe");
        for (gpu, expected_index) in [(None, 0), (Some(GpuChoice::Uuid(cards[1].identity.clone())), 1)] {
            let cache = crate::EngineGpuCache::resolve(Cpu, gpu, Ok(Vec::new()), Ok(cards.to_vec()), no_cuda);
            assert!(cache.resolved.unwrap().resolved_vulkan_gpu.is_none());
            let tool_plan = || cache.tools.clone();
            for choice in ["gpu", "auto"] {
                assert_eq!(build_for_with_plan(choice, tool_plan).unwrap(), Build::Vulkan);
            }
            let mut config = acpp.config(Build::Vulkan, Vec::new()).unwrap();
            assert_eq!(configure_acpp_gpu(Build::Vulkan, &mut config, tool_plan).unwrap(), None);
            assert_eq!(config.device, expected_index);
        }

        let cache = crate::EngineGpuCache::resolve(Cpu, None, Ok(Vec::new()), Ok(Vec::new()), no_cuda);
        let tool_plan = || cache.tools.clone();
        assert_eq!(build_for_with_plan("auto", tool_plan).unwrap(), Build::Cpu);
        assert!(build_for_with_plan("gpu", tool_plan).unwrap_err().to_string().contains("GPU runtime is unavailable"));
    }

    #[test]
    fn a_server_at_work_is_taken_as_it_is_or_waited_for_never_replaced() {
        let carrying = Seen { alive: true, carries: true };
        let lacking = Seen { alive: true, carries: false };
        assert_eq!(take(Some(carrying), true), Take::Running, "another run's server carries the model");
        assert_eq!(take(Some(lacking), true), Take::Wait, "it lacks the model and another run is at work on it");
        assert_eq!(take(Some(lacking), false), Take::Start, "nobody is at work: replaced as before");
        assert_eq!(take(None, false), Take::Start, "no server yet");
        assert_eq!(take(Some(Seen { alive: false, carries: true }), true), Take::Start, "a server that died serves nobody");
    }

    #[test]
    fn runs_are_counted_by_build_and_a_backend_frees_with_its_last_run() {
        let mut active = Vec::new();
        begin(&mut active, Build::Cuda13);
        begin(&mut active, Build::Cpu);
        begin(&mut active, Build::Cuda13);
        assert!(end(&mut active, Build::Cpu), "the processor's server ends with its own run");
        assert!(busy(&active, Build::Cuda13.backend()), "the CUDA runs keep the card's server");
        assert!(!busy(&active, Build::Cpu.backend()));
        assert!(!end(&mut active, Build::Cuda13), "one CUDA run still works");
        assert!(end(&mut active, Build::Cuda13), "the last CUDA run frees its backend");
        assert!(end(&mut active, Build::Cpu), "counting off below zero stays free");
    }

    #[test]
    fn a_run_stopped_while_it_waits_neither_counts_nor_takes_a_server() {
        let root = tempfile::tempdir().unwrap();
        let acpp = Acpp::new(root.path());
        begin(&mut acpp.active.lock().unwrap(), Build::Cuda13);
        let asked = std::sync::atomic::AtomicUsize::new(0);
        let stop = || asked.load(Ordering::SeqCst) >= 2;
        let outcome = acpp.claim(Build::Cuda13, &stop, |busy| {
            assert!(busy, "another run is at work");
            asked.fetch_add(1, Ordering::SeqCst);
            Ok(None::<()>)
        });
        assert_eq!(outcome.unwrap_err().to_string(), "stopped");
        assert_eq!(asked.load(Ordering::SeqCst), 2, "it looked again after the wait, then stopped");
        assert_eq!(*acpp.active.lock().unwrap(), vec![(Build::Cuda13, 1)], "the stopped run is not counted");
        assert!(acpp.claim(Build::Cpu, &|| true, |_| Ok(Some(()))).is_ok(), "a server at hand is taken before stop is asked");
    }
}
