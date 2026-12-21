//! Splitting a finished track into stems: HT-Demucs 6s, BS-RoFormer-SW or DeFormer on audio.cpp's server
//! (44.1 kHz stereo, the server cuts and joins the segments
//! itself), or Mel-Band RoFormer through Dub Studio's separator for the vocals
//! and the rest.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use anyhow::{bail, Context, Result};

use serde::{Deserialize, Serialize};

use crate::downloads::{Asset, AssetKind, Downloader};

pub(crate) mod active;

/// What a separation run should produce, and on what.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SeparationConfig {
    /// Graphics card or processor. "auto" takes the card when there is one,
    /// which is the difference between a minute and ten.
    pub runtime: crate::lyrics_sync::OnnxFlavour,
    /// Which stems to keep from the full model output.
    pub stems: Vec<String>,
    pub engine: Engine,
    pub overlap_seconds: f32,
    pub num_overlap: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Engine {
    #[default]
    Htdemucs,
    Roformer,
    DeformerS,
    DeformerM,
    BsRoformerSw,
}

impl Engine {
    pub(crate) const ALL: [Self; 5] = [
        Self::Htdemucs, Self::Roformer, Self::DeformerS, Self::DeformerM, Self::BsRoformerSw,
    ];

    pub(crate) fn profile(self) -> (&'static str, &'static str, &'static [&'static str]) {
        match self {
            Self::Htdemucs => ("htdemucs", "HT-Demucs", &STEMS),
            Self::Roformer => ("roformer", "Mel-Band RoFormer", &ROFORMER_STEMS),
            Self::DeformerS => ("deformer_s", "DeFormer S", &DEFORMER_STEMS),
            Self::DeformerM => ("deformer_m", "DeFormer M", &DEFORMER_STEMS),
            Self::BsRoformerSw => ("bs_roformer_sw", "BS-RoFormer-SW", &SW_STEMS),
        }
    }

    pub(crate) fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|engine| engine.profile().0 == id)
    }

    pub(crate) fn asset(self) -> Result<&'static Asset> {
        match self {
            Self::Htdemucs => crate::components::asset("htdemucs-6s"),
            Self::Roformer => crate::components::asset("roformer"),
            _ => Ok(StemWeights::from_id(self.profile().0)?.asset()),
        }
    }
}

impl Default for SeparationConfig {
    fn default() -> Self {
        Self {
            // the card when there is one, the processor otherwise: what the
            // panel shows before anything is chosen
            runtime: crate::lyrics_sync::OnnxFlavour::Auto,
            stems: STEMS.iter().map(|stem| (*stem).to_string()).collect(),
            engine: Engine::Htdemucs,
            overlap_seconds: 2.0,
            num_overlap: 2,
        }
    }
}



impl SeparationConfig {
    pub(crate) fn normalize(&mut self) -> Result<()> {
        if !(0.0..=3.9).contains(&self.overlap_seconds) {
            bail!("DeFormer overlap must be between 0 and 3.9 seconds");
        }
        if !matches!(self.num_overlap, 1 | 2 | 4 | 8) {
            bail!("BS-RoFormer-SW num_overlap must be 1, 2, 4 or 8");
        }
        let offered = self.engine.profile().2;
        let mut seen = std::collections::HashSet::new();
        self.stems.retain(|name| offered.contains(&name.as_str()) && seen.insert(name.clone()));
        if self.stems.is_empty() {
            self.stems.extend(offered.iter().copied().map(str::to_owned));
        }
        Ok(())
    }

    pub(crate) fn separate_acpp(
        &self, separator: &Separator, acpp: &crate::acpp::Acpp, audio: &[f32],
        build: acpp_server::asset::Build, stop: &(dyn Fn() -> bool + Sync),
    ) -> Result<Separated> {
        if stop() {
            bail!("stopped");
        }
        match self.engine {
            Engine::Htdemucs => separate_htdemucs(acpp, &separator.model_path(), audio, build, stop),
            Engine::Roformer => bail!("Mel-Band RoFormer requires BSRoformer.cpp"),
            engine => StemWeights::from_id(engine.profile().0)?.separate(
                separator, acpp, audio, self.overlap_seconds, self.num_overlap, build, stop,
            ),
        }
    }
}

pub fn model() -> &'static Asset {
    crate::components::required("htdemucs-6s")
}

/// The stems Mel-Band RoFormer leaves: the voice, and the mix without it.
pub const ROFORMER_STEMS: [&str; 2] = ["vocals", "instrumental"];

pub fn roformer_model() -> &'static Asset {
    crate::components::required("roformer")
}

/// The builds of BSRoformer.cpp, as Dub Studio names them.
pub use dub_sep::asset::Build as RoformerBuild;

/// BSRoformer.cpp as Dub Studio pins it (`dub_sep::asset`): timoncool studio-0.1.1 on Windows and Linux - CUDA 13,
/// CUDA 12.9, Vulkan and the processor, each with a ggml-cpu per instruction level so any x86-64 runs it - and the
/// author's Apple silicon build. The component ids and folders are the other programs' too. None where the platform
/// has no such build.
pub fn roformer_asset(build: RoformerBuild) -> Option<&'static Asset> {
    static ASSETS: OnceLock<Vec<(RoformerBuild, Asset)>> = OnceLock::new();
    ASSETS
        .get_or_init(|| RoformerBuild::ALL.into_iter().filter_map(|build| build.engine().map(|pinned| (build, roformer_download(build, pinned)))).collect())
        .iter()
        .find(|(of, _)| *of == build)
        .map(|(_, asset)| asset)
}

fn roformer_download(build: RoformerBuild, pinned: dub_sep::asset::Asset) -> Asset {
    let leak = |text: String| -> &'static str { Box::leak(text.into_boxed_str()) };
    let folder = pinned.archive.rsplit('/').nth(1).unwrap_or("bsroformer");
    let extension = pinned.archive.rsplit_once("_engine.").map_or("zip", |(_, extension)| extension);
    // the CUDA 13 build's archive keeps the name it had before the other builds came
    let archive = if build == RoformerBuild::Cuda13 { "bsroformer-cuda" } else { folder };
    let (label, note) = match build {
        RoformerBuild::Cuda13 => ("BSRoformer.cpp (CUDA)", "Runs Mel-Band RoFormer on an NVIDIA card, with the engine's CUDA 13 libraries."),
        RoformerBuild::Cuda12 => ("BSRoformer.cpp (CUDA 12)", "Runs Mel-Band RoFormer on an NVIDIA card CUDA 13 does not run - Maxwell to Volta, or a driver older than 580 - with the engine's CUDA 12 libraries."),
        RoformerBuild::Vulkan => ("BSRoformer.cpp (Vulkan)", "Runs Mel-Band RoFormer on an AMD or Intel card."),
        RoformerBuild::Cpu if cfg!(target_os = "macos") => ("BSRoformer.cpp (Metal)", "Runs Mel-Band RoFormer on Apple silicon: Metal, and the processor where Metal cannot."),
        RoformerBuild::Cpu => ("BSRoformer.cpp (processor)", "Runs Mel-Band RoFormer on the processor: slower, the same result."),
    };
    Asset {
        id: build.component(),
        label,
        kind: AssetKind::Runtime,
        url: pinned.url,
        relative_path: leak(format!("{archive}.{extension}")),
        bytes: pinned.size,
        unzip_into: Some(leak(folder.to_string())),
        marker: "bs_roformer-cli",
        pick: &[],
        vram_gb: None,
        note,
    }
}

/// The build RoFormer runs, as Dub Studio chooses it: on the card (`gpu`) the CUDA build its card and driver run (13
/// or 12), Vulkan on a card of another make (`other_make`), the processor on an NVIDIA card no CUDA build runs; the
/// processor otherwise. A Mac has its one build.
pub fn roformer_build(gpu: bool, card: Option<crate::hardware::CudaBuild>, other_make: bool) -> RoformerBuild {
    let card = card.map(|build| match build {
        crate::hardware::CudaBuild::Cuda13 => RoformerBuild::Cuda13,
        crate::hardware::CudaBuild::Cuda12 => RoformerBuild::Cuda12,
    });
    RoformerBuild::for_device(if gpu { "auto" } else { "cpu" }, card, other_make).unwrap_or(RoformerBuild::Cpu)
}

/// The build this machine runs RoFormer on, `gpu` or not.
pub fn machine_roformer_build(gpu: bool) -> RoformerBuild {
    if gpu && let Ok(plan) = crate::cached_tool_gpu() {
        return roformer_build(true, plan.cuda_build(), plan.resolved_vulkan_gpu.is_some());
    }
    RoformerBuild::Cpu
}

/// The libraries a Windows CUDA build loads from beside it: cuBLAS of its CUDA, and for CUDA 12 its runtime, which
/// CUDA 13's links in. None for the other builds, and off Windows, where they come from `LD_LIBRARY_PATH`.
pub fn roformer_cuda_libraries(build: RoformerBuild) -> &'static [&'static str] {
    const CUDA12: [&str; 3] = [crate::engine_runtime::CUDA12_LIBRARIES[0], crate::engine_runtime::CUDA12_LIBRARIES[1], "cudart64_12.dll"];
    match build {
        _ if !cfg!(windows) => &[],
        RoformerBuild::Cuda13 => &crate::engine_runtime::CUDA13_LIBRARIES,
        RoformerBuild::Cuda12 => &CUDA12,
        RoformerBuild::Vulkan | RoformerBuild::Cpu => &[],
    }
}

/// Owns the separation model's directory and the runs that use it.
pub struct Separator {
    downloader: Downloader,
    pub(super) install: super::ToolInstaller<Engine>,
}

impl Separator {
    pub fn new(data_root: &Path) -> Self {
        Self {
            downloader: Downloader::new(data_root.join("separation")),
            install: super::ToolInstaller::new("separation", "engine"),
        }
    }

    pub fn downloader(&self) -> &Downloader {
        &self.downloader
    }

    pub fn model_path(&self) -> PathBuf {
        self.downloader.path_of(model())
    }

    pub fn is_installed(&self) -> bool {
        self.downloader.is_installed(model())
    }

    /// The BSRoformer.cpp build for the card or the processor, where this platform has one.
    /// Where Apollo's weights for Restore after compression live, beside the separators'.
    pub fn restore_model_path(&self) -> PathBuf {
        self.downloader.path_of(crate::restore::model())
    }

    pub fn restore_installed(&self) -> bool {
        self.downloader.is_installed(crate::restore::model())
    }

    /// The BSRoformer.cpp build for the card or the processor on this machine, where this platform has one.
    pub fn roformer_engine(gpu: bool) -> Option<&'static Asset> {
        roformer_asset(machine_roformer_build(gpu))
    }

    pub fn roformer_cli(&self, gpu: bool) -> Option<PathBuf> {
        self.roformer_cli_for(machine_roformer_build(gpu))
    }

    fn roformer_cli_for(&self, build: RoformerBuild) -> Option<PathBuf> {
        let engine = roformer_asset(build)?;
        let name = if cfg!(windows) { "bs_roformer-cli.exe" } else { "bs_roformer-cli" };
        Some(self.downloader.runtime_dir(engine.unzip_into?).join(name))
    }

    /// Mel-Band RoFormer can run: its model, the engine build for the card or the processor, and for a CUDA build the
    /// libraries that build loads.
    pub fn roformer_installed(&self, gpu: bool) -> bool {
        self.downloader.is_installed(roformer_model()) && self.roformer_runtime_installed(gpu)
    }

    pub fn roformer_runtime_installed(&self, gpu: bool) -> bool {
        Self::roformer_engine(gpu).is_some_and(|engine| self.downloader.is_installed(engine))
            && (!gpu || self.cuda_libraries_found())
    }

    /// The CUDA build's libraries where the Windows loader looks: beside the program, or on PATH.
    fn cuda_libraries_found(&self) -> bool {
        let libraries = roformer_cuda_libraries(machine_roformer_build(true));
        if libraries.is_empty() {
            return true;
        }
        let Some(folder) = self.roformer_cli(true).and_then(|cli| cli.parent().map(Path::to_path_buf)) else { return false };
        let on_path = |name: &str| std::env::var_os("PATH").is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join(name).is_file()));
        libraries.iter().all(|name| folder.join(name).is_file() || on_path(name))
    }

    /// The CUDA build imports the CUDA libraries the music engine already has (cuBLAS beside it or in the data folder,
    /// CUDA 12's runtime beside it); Windows looks for a library in the program's folder, so it gets links to those
    /// files from the first of `from` that has each, no copies.
    pub fn link_cuda_libraries(&self, from: &[PathBuf]) -> Result<()> {
        let Some(cli) = self.roformer_cli(true) else { return Ok(()) };
        let Some(folder) = cli.parent() else { return Ok(()) };
        for name in roformer_cuda_libraries(machine_roformer_build(true)) {
            let target = folder.join(name);
            let Some(source) = from.iter().map(|directory| directory.join(name)).find(|source| source.is_file()) else { continue };
            if target.is_file() {
                continue;
            }
            if std::fs::hard_link(&source, &target).is_err() {
                std::fs::copy(&source, &target).with_context(|| format!("copy {} beside BSRoformer.cpp", source.display()))?;
            }
        }
        Ok(())
    }

    /// The vocals and the rest of interleaved 44.1 kHz stereo, through Dub Studio's separator.
    pub fn separate_roformer(
        &self, samples: &[f32], gpu: bool, stop: &dyn Fn() -> bool,
    ) -> Result<(Vec<f32>, Vec<f32>)> {
        let (build, cuda_device) = if gpu {
            let plan = crate::cached_tool_gpu().map_err(anyhow::Error::msg)?;
            let build = roformer_build(true, plan.cuda_build(), plan.resolved_vulkan_gpu.is_some());
            let cuda_device = plan.to_engine(None).cuda_visible_device;
            (build, cuda_device)
        } else {
            (RoformerBuild::Cpu, None)
        };
        let cli = self.roformer_cli_for(build).context("Mel-Band RoFormer has no build for this platform")?;
        let cli = std::path::absolute(cli).context("Resolve the RoFormer engine path")?;
        let model = std::path::absolute(self.downloader.path_of(roformer_model())).context("Resolve the RoFormer model path")?;
        let work = tempfile::tempdir()?;
        let directory = std::path::absolute(work.path()).context("Resolve the RoFormer worker directory")?;
        let mix = directory.join("mix.wav");
        let stems = directory.join("stems");
        let stereo = audio_post::Stereo {
            rate: SAMPLE_RATE,
            left: samples.iter().step_by(CHANNELS).copied().collect(),
            right: samples.iter().skip(1).step_by(CHANNELS).copied().collect(),
        };
        crate::audio_pcm::write_wav_f32(&mix, &stereo)?;
        let mut command = std::process::Command::new(std::env::current_exe()?);
        command.arg(crate::worker::ROFORMER_FLAG).arg(&directory).arg(cli).arg(model);
        if matches!(build, RoformerBuild::Cuda13 | RoformerBuild::Cuda12) {
            command.env("CUDA_VISIBLE_DEVICES", cuda_device.context("No NVIDIA card selected for Mel-Band RoFormer")?);
        }
        crate::worker::run(command, &directory.join("worker.log"), stop)?;
        Ok((
            crate::audio_pcm::decode_stereo_44k(&stems.join("vocals.wav")).context("Read the RoFormer vocals stem")?,
            crate::audio_pcm::decode_stereo_44k(&stems.join("instrumental.wav")).context("Read the RoFormer instrumental stem")?,
        ))
    }
}

pub const SAMPLE_RATE: u32 = 44_100;
const CHANNELS: usize = 2;

/// The stems the six-source model returns, in the order it returns them.
pub const STEMS: [&str; 6] = ["drums", "bass", "other", "vocals", "guitar", "piano"];

/// One separated track: a name and interleaved stereo samples.
pub struct Stem {
    pub name: &'static str,
    pub samples: Vec<f32>,
}

/// What a finished run has to say about itself.
pub struct Separated {
    pub stems: Vec<Stem>,
    /// True when the graphics card actually did the work.
    pub used_gpu: bool,
}

/// The six stems of interleaved 44.1 kHz stereo, through audio.cpp's HT-Demucs on `build`. `stop` is asked while it
/// runs; a stop ends the server and the call says "stopped".
pub fn separate_htdemucs(
    acpp: &crate::acpp::Acpp,
    model: &Path,
    audio: &[f32],
    build: acpp_server::asset::Build,
    stop: &(dyn Fn() -> bool + Sync),
) -> Result<Separated> {
    if audio.is_empty() {
        bail!("nothing to separate: the track decoded to no audio");
    }
    let work = tempfile::tempdir()?;
    let mix = work.path().join("mix.wav");
    write_wav_stereo(&mix, audio)?;
    let result = crate::acpp::run(acpp, build, acpp_server::ModelEntry::htdemucs(crate::acpp::HTDEMUCS, model), serde_json::json!({ "audio": mix }), stop)?;
    let outputs = acpp_server::task_audio(&result).map_err(|error| anyhow::anyhow!("HT-Demucs: {}", crate::acpp::describe(&error)))?;
    let mut stems = Vec::new();
    for name in STEMS {
        let output = outputs.iter().find(|output| output.id.as_deref() == Some(name)).with_context(|| format!("HT-Demucs returned no {name}"))?;
        if output.sample_rate != SAMPLE_RATE || usize::from(output.channels) != CHANNELS {
            bail!("HT-Demucs returned {name} at {} Hz in {} channels, not {SAMPLE_RATE} Hz stereo", output.sample_rate, output.channels);
        }
        stems.push(Stem { name, samples: output.samples.clone() });
    }
    Ok(Separated { stems, used_gpu: crate::acpp::on_card(build) })
}

pub const DEFORMER_STEMS: [&str; 12] = [
    "drums", "bass", "vocals", "piano", "ac_guitar", "e_guitar",
    "wind", "pitched_perc", "keys", "sitar", "sfx", "strings",
];

pub(super) const STEM_FAMILIES: [&[&str]; 3] = [&STEMS, &ROFORMER_STEMS, &DEFORMER_STEMS];

pub(super) fn known_stems() -> &'static [&'static str] {
    static NAMES: OnceLock<Vec<&'static str>> = OnceLock::new();
    NAMES.get_or_init(|| {
        let mut names = Vec::new();
        for &name in STEM_FAMILIES.into_iter().flatten() {
            if !names.contains(&name) {
                names.push(name);
            }
        }
        names
    })
}

pub(crate) enum StemFamily {
    Deformer,
    BsRoformerSw,
}

pub(crate) fn stem_weight_family(asset: &Asset) -> Option<StemFamily> {
    if asset.kind != AssetKind::Model || !asset.pick.is_empty() || asset.unzip_into.is_some() {
        return None;
    }
    match (asset.id, asset.relative_path) {
        ("deformer_s", "models/deformer/deformer-s-f32.gguf")
        | ("deformer_m", "models/deformer/deformer-m-f32.gguf") => Some(StemFamily::Deformer),
        ("bs_roformer_sw", "models/bs-roformer-sw/bs-roformer-sw-f16.gguf") => Some(StemFamily::BsRoformerSw),
        _ => None,
    }
}

pub(crate) struct StemWeights {
    asset: &'static Asset,
    family: StemFamily,
}

impl StemWeights {
    pub(crate) fn from_id(id: &str) -> Result<Self> {
        Self::from_asset(id, crate::components::asset(id)?)
    }

    fn from_asset(id: &str, asset: &'static Asset) -> Result<Self> {
        let family = stem_weight_family(asset)
            .filter(|_| id == asset.id)
            .with_context(|| format!("Incompatible stem model {id}"))?;
        let pin = crate::components::asset_pin(asset.url)
            .with_context(|| format!("Missing stem model pin for {id}"))?;
        if asset.bytes == 0 || asset.bytes != pin.bytes || pin.sha256.len() != 64
            || !pin.sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            bail!("Invalid stem model pin for {id}");
        }
        Ok(Self { asset, family })
    }

    pub(crate) fn asset(&self) -> &'static Asset {
        self.asset
    }

    pub(crate) fn installed(&self, separator: &Separator) -> bool {
        separator.downloader().is_installed(self.asset)
    }

    pub(crate) fn separate(
        &self,
        separator: &Separator,
        acpp: &crate::acpp::Acpp,
        audio: &[f32],
        overlap_seconds: f32,
        num_overlap: u32,
        build: acpp_server::asset::Build,
        stop: &(dyn Fn() -> bool + Sync),
    ) -> Result<Separated> {
        if stop() {
            bail!("stopped");
        }
        match self.family {
            StemFamily::Deformer if !(0.0..=3.9).contains(&overlap_seconds) => {
                bail!("DeFormer overlap must be between 0 and 3.9 seconds");
            }
            StemFamily::BsRoformerSw if !matches!(num_overlap, 1 | 2 | 4 | 8) => {
                bail!("BS-RoFormer-SW num_overlap must be 1, 2, 4 or 8");
            }
            _ => {}
        }
        if !self.installed(separator) {
            bail!("Install the verified stem model {}", self.asset.id);
        }
        let model = separator.downloader().path_of(self.asset);
        match self.family {
            StemFamily::Deformer => separate_deformer(acpp, &model, self.asset.id, audio, overlap_seconds, build, stop),
            StemFamily::BsRoformerSw => separate_bs_roformer_sw(acpp, &model, audio, num_overlap, build, stop),
        }
    }
}

fn deformer_task(
    model: &Path, variant: &str, mix: &Path, overlap_seconds: f32,
) -> Result<(acpp_server::ModelEntry, serde_json::Value)> {
    if !matches!(variant, "deformer_s" | "deformer_m") {
        bail!("unknown DeFormer variant: {variant}");
    }
    if !(0.0..=3.9).contains(&overlap_seconds) {
        bail!("DeFormer overlap must be between 0 and 3.9 seconds");
    }
    let mut session_options = serde_json::Map::new();
    session_options.insert("weight_type".into(), "f32".into());
    let entry = acpp_server::ModelEntry {
        id: variant.into(),
        family: "deformer".into(),
        path: model.to_owned(),
        task: "sep".into(),
        mode: acpp_server::Mode::Offline,
        load_options: serde_json::Map::new(),
        session_options,
        default_request_options: serde_json::Map::new(),
        busy_timeout_ms: None,
        output_rate: None,
    };
    let request = serde_json::json!({
        "audio": mix,
        "options": { "audio_chunk_overlap_sec": overlap_seconds },
    });
    Ok((entry, request))
}

fn deformer_stems(outputs: Vec<acpp_server::TaskAudio>, expected_samples: usize) -> Result<Vec<Stem>> {
    named_stems("DeFormer", DEFORMER_STEMS, outputs, expected_samples)
}

fn named_stems<const N: usize>(
    engine: &str,
    names: [&'static str; N],
    outputs: Vec<acpp_server::TaskAudio>,
    expected_samples: usize,
) -> Result<Vec<Stem>> {
    if expected_samples == 0 || expected_samples % CHANNELS != 0 {
        bail!("{engine} requires complete stereo frames");
    }
    let mut ordered: [Option<Stem>; N] = std::array::from_fn(|_| None);
    for output in outputs {
        let id = output.id.as_deref().with_context(|| format!("{engine} returned an unnamed stem"))?;
        let index = names.iter().position(|&name| name == id)
            .with_context(|| format!("{engine} returned unknown stem {id}"))?;
        if ordered[index].is_some() {
            bail!("{engine} returned duplicate stem {id}");
        }
        if output.sample_rate != SAMPLE_RATE || usize::from(output.channels) != CHANNELS {
            bail!("{engine} returned {id} at {} Hz in {} channels, not {SAMPLE_RATE} Hz stereo", output.sample_rate, output.channels);
        }
        if output.samples.len() != expected_samples {
            bail!("{engine} returned {} samples for {id}, expected {expected_samples}", output.samples.len());
        }
        if !output.samples.iter().all(|sample| sample.is_finite()) {
            bail!("{engine} returned non-finite samples for {id}");
        }
        ordered[index] = Some(Stem { name: names[index], samples: output.samples });
    }
    ordered.into_iter().zip(names)
        .map(|(stem, name)| stem.with_context(|| format!("{engine} returned no {name}")))
        .collect()
}

/// Separate interleaved 44.1 kHz stereo into all twelve DeFormer stems.
pub(super) fn separate_deformer(
    acpp: &crate::acpp::Acpp,
    model: &Path,
    variant: &str,
    audio: &[f32],
    overlap_seconds: f32,
    build: acpp_server::asset::Build,
    stop: &(dyn Fn() -> bool + Sync),
) -> Result<Separated> {
    if stop() {
        bail!("stopped");
    }
    if audio.is_empty() || audio.len() % CHANNELS != 0 || !audio.iter().all(|sample| sample.is_finite()) {
        bail!("DeFormer requires nonempty, finite interleaved stereo audio");
    }
    let work = tempfile::tempdir()?;
    let mix = work.path().join("mix.wav");
    let (entry, request) = deformer_task(model, variant, &mix, overlap_seconds)?;
    write_wav_stereo(&mix, audio)?;
    let result = crate::acpp::run(acpp, build, entry, request, stop)?;
    let outputs = acpp_server::task_audio(&result)
        .map_err(|error| anyhow::anyhow!("DeFormer: {}", crate::acpp::describe(&error)))?;
    let stems = deformer_stems(outputs, audio.len())?;
    if stop() {
        bail!("stopped");
    }
    Ok(Separated { stems, used_gpu: crate::acpp::on_card(build) })
}

pub(super) const SW_STEMS: [&str; 6] = ["bass", "drums", "other", "vocals", "guitar", "piano"];

fn sw_task(
    model: &Path, mix: &Path, num_overlap: u32,
) -> Result<(acpp_server::ModelEntry, serde_json::Value)> {
    if !matches!(num_overlap, 1 | 2 | 4 | 8) {
        bail!("BS-RoFormer-SW num_overlap must be 1, 2, 4 or 8");
    }
    let mut session_options = serde_json::Map::new();
    session_options.insert("num_overlap".into(), num_overlap.to_string().into());
    let entry = acpp_server::ModelEntry {
        id: "bs_roformer_sw".into(),
        family: "bs_roformer".into(),
        path: model.to_owned(),
        task: "sep".into(),
        mode: acpp_server::Mode::Offline,
        load_options: serde_json::Map::new(),
        session_options,
        default_request_options: serde_json::Map::new(),
        busy_timeout_ms: None,
        output_rate: None,
    };
    Ok((entry, serde_json::json!({ "audio": mix })))
}

fn run_if_sw_session_matches(
    models: &[acpp_server::ModelEntry],
    requested: &acpp_server::ModelEntry,
    run: impl FnOnce() -> Result<serde_json::Value>,
) -> Result<Option<serde_json::Value>> {
    if !models.iter().any(|model| model.id == requested.id
        && model.path == requested.path && model.session_options == requested.session_options)
    {
        return Ok(None);
    }
    run().map(Some)
}

fn wait_for_sw_session(
    stop: &(dyn Fn() -> bool + Sync),
    mut attempt: impl FnMut() -> Result<Option<serde_json::Value>>,
) -> Result<serde_json::Value> {
    loop {
        if stop() {
            bail!("stopped");
        }
        // Only a released, mismatched claim can be retried, never a submitted task.
        if let Some(reply) = attempt()? {
            return Ok(reply);
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Separate interleaved 44.1 kHz stereo into the six BS-RoFormer-SW stems.
pub(super) fn separate_bs_roformer_sw(
    acpp: &crate::acpp::Acpp,
    model: &Path,
    audio: &[f32],
    num_overlap: u32,
    build: acpp_server::asset::Build,
    stop: &(dyn Fn() -> bool + Sync),
) -> Result<Separated> {
    if stop() {
        bail!("stopped");
    }
    if audio.is_empty() || audio.len() % CHANNELS != 0 || !audio.iter().all(|sample| sample.is_finite()) {
        bail!("BS-RoFormer-SW requires nonempty, finite interleaved stereo audio");
    }
    let work = tempfile::tempdir()?;
    let mix = work.path().join("mix.wav");
    let (entry, request) = sw_task(model, &mix, num_overlap)?;
    write_wav_stereo(&mix, audio)?;
    let result = wait_for_sw_session(stop, || {
        acpp.with_server(build, entry.clone(), stop, |server| {
            run_if_sw_session_matches(&server.config().models, &entry, || {
                if stop() {
                    bail!("stopped");
                }
                crate::acpp::run_claimed(server, &entry.id, request.clone(), stop)
            })
        })
    })?;
    let outputs = acpp_server::task_audio(&result)
        .map_err(|error| anyhow::anyhow!("BS-RoFormer-SW: {}", crate::acpp::describe(&error)))?;
    let stems = named_stems("BS-RoFormer-SW", SW_STEMS, outputs, audio.len())?;
    if stop() {
        bail!("stopped");
    }
    Ok(Separated { stems, used_gpu: crate::acpp::on_card(build) })
}

/// Writes interleaved stereo samples as a 16-bit WAV, which every player and
/// every editor reads without being asked twice.
pub fn write_wav_stereo(path: &Path, samples: &[f32]) -> Result<()> {
    use std::io::Write;
    let frames = samples.len() / CHANNELS;
    let data_bytes = frames * CHANNELS * 2;
    let mut file = std::io::BufWriter::new(std::fs::File::create(path).with_context(|| format!("create {}", path.display()))?);

    file.write_all(b"RIFF")?;
    file.write_all(&((36 + data_bytes) as u32).to_le_bytes())?;
    file.write_all(b"WAVEfmt ")?;
    file.write_all(&16u32.to_le_bytes())?;
    file.write_all(&1u16.to_le_bytes())?;
    file.write_all(&(CHANNELS as u16).to_le_bytes())?;
    file.write_all(&SAMPLE_RATE.to_le_bytes())?;
    file.write_all(&(SAMPLE_RATE * CHANNELS as u32 * 2).to_le_bytes())?;
    file.write_all(&((CHANNELS * 2) as u16).to_le_bytes())?;
    file.write_all(&16u16.to_le_bytes())?;
    file.write_all(b"data")?;
    file.write_all(&(data_bytes as u32).to_le_bytes())?;
    for sample in samples {
        let clamped = (sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
        file.write_all(&clamped.to_le_bytes())?;
    }
    file.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::components::ModelSets;
    use serde_json::json;
    use sha2::{Digest, Sha256};
    use std::fs;

    const STEM_FILES: [(&str, &str); 3] = [
        ("deformer_s", "models/deformer/deformer-s-f32.gguf"),
        ("deformer_m", "models/deformer/deformer-m-f32.gguf"),
        ("bs_roformer_sw", "models/bs-roformer-sw/bs-roformer-sw-f16.gguf"),
    ];

    fn stem_catalogue(entries: &[(&str, &str)]) -> ModelSets {
        let mut files = json!({});
        for &(id, path) in entries {
            let sha: String = Sha256::digest(id.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect();
            files[id] = json!({
                "label": id, "kind": "model", "path": path,
                "url": format!("https://example.invalid/{id}.gguf"),
                "bytes": id.len(), "sha256": sha,
            });
        }
        ModelSets::fixture("hotstep", json!({"files": files, "sets": {"hotstep": []}}))
    }

    #[test]
    fn stem_route_settings_and_install_follow_the_named_engine() -> Result<()> {
        use crate::lyrics_sync::OnnxFlavour::Cpu;
        let mut saved: SeparationConfig = serde_json::from_value(json!({"engine":"htdemucs"}))?;
        assert_eq!((saved.overlap_seconds, saved.num_overlap), (2.0, 2));
        saved.runtime = Cpu;
        for (id, label, stems) in [
            ("deformer_s", "DeFormer S", &DEFORMER_STEMS[..]),
            ("bs_roformer_sw", "BS-RoFormer-SW", &SW_STEMS[..]),
            ("deformer_m", "DeFormer M", &DEFORMER_STEMS[..]),
            ("roformer", "Mel-Band RoFormer", &ROFORMER_STEMS[..]),
            ("htdemucs", "HT-Demucs", &STEMS[..]),
        ] {
            let request: crate::SeparateTrackRequest = serde_json::from_value(json!({"engine": id}))?;
            let engine = request.engine.unwrap();
            assert_eq!(engine.profile(), (id, label, stems));
            assert_eq!(crate::separation_install_choice(id, &saved), Some((engine, Cpu)));
            assert_eq!(crate::removal_engine(Some(id))?, engine);
            let mut update = json!({"engine": id, "stems": ["unknown", "vocals", "vocals"]});
            if id == "deformer_s" {
                update["overlap_seconds"] = json!(0);
                update["num_overlap"] = json!(8);
            }
            saved = serde_json::from_value::<crate::SeparationSettingsRequest>(update)?.apply(saved)?;
            assert_eq!(saved.stems, ["vocals"]);
            assert_eq!((saved.overlap_seconds, saved.num_overlap), (0.0, 8));
            assert_eq!(crate::separation_install_choice("selected", &saved), Some((engine, Cpu)));
            assert_eq!(serde_json::to_value(&saved)?["engine"], id);
            saved = serde_json::from_value(serde_json::to_value(&saved)?)?;
            saved.stems = vec!["invalid".into()];
            saved.normalize()?;
            assert_eq!(saved.stems, stems);
        }
        assert_eq!(crate::removal_engine(None)?, Engine::Htdemucs);
        for id in ["", "other", "selected", "auto", "deformer_l", "bs_roformer"] {
            assert!(crate::removal_engine(Some(id)).is_err());
        }
        for seconds in [-0.01, 3.91, f32::NAN, f32::INFINITY] {
            saved.overlap_seconds = seconds;
            assert!(saved.normalize().is_err());
        }
        saved.overlap_seconds = 3.9;
        for count in [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] {
            saved.num_overlap = count;
            assert_eq!(saved.normalize().is_ok(), matches!(count, 1 | 2 | 4 | 8));
        }
        Ok(())
    }

    #[tokio::test]
    async fn stem_route_named_install_reports_and_cancels_only_its_target() -> Result<()> {
        let root = tempfile::tempdir()?;
        let separator = Separator::new(root.path());
        let installer = &separator.install;
        let sets = stem_catalogue(&STEM_FILES);
        for (id, _) in STEM_FILES {
            let (engine, _) = crate::separation_install_choice(id, &SeparationConfig::default()).unwrap();
            let asset = StemWeights::from_asset(id, sets.asset(id)?)?.asset();
            let mut slot = installer.state.lock().await;
            let stop = installer.start(&mut slot, engine, separator.downloader(), &[asset], None).await;
            let attempt = slot.attempt.as_mut().unwrap();
            let completion = attempt.completion.subscribe();
            let pending = installer.pending(asset.id, asset.bytes);
            let report = attempt.report(pending, installer.scope, installer.target_key);
            assert_eq!(report["engine"], id);
            assert_eq!(report["asset_id"], id);
            stop.store(true, std::sync::atomic::Ordering::Relaxed);
            let outcome = installer.weights(separator.downloader(), &[asset], &stop).await;
            assert_eq!(outcome.as_ref().unwrap_err().to_string(), "cancelled");
            attempt.complete(installer.pending(asset.id, asset.bytes), &outcome);
            drop(slot);
            assert_eq!(crate::wait_for_tool_install(completion).await.unwrap_err().to_string(), "cancelled");
            assert!(!separator.downloader().path_of(asset).exists());
        }
        Ok(())
    }

    #[test]
    fn stem_route_partial_settings_merge_and_recover_from_catalogue_rollback() -> Result<()> {
        let mut saved = SeparationConfig {
            engine: Engine::DeformerM, stems: vec!["wind".into()], ..Default::default()
        };
        let update = |value| serde_json::from_value::<crate::SeparationSettingsRequest>(value);
        saved = update(json!({"overlap_seconds": 0}))?.apply(saved)?;
        saved = update(json!({"num_overlap": 8, "engine": "deformer_m"}))?.apply(saved)?;
        assert_eq!(saved.stems, ["wind"]);
        assert_eq!((saved.overlap_seconds, saved.num_overlap), (0.0, 8));
        for invalid in [json!({"overlap_seconds": 4}), json!({"num_overlap": 3})] {
            assert!(update(invalid)?.apply(saved.clone()).is_err());
        }
        let all = update(json!({"stems": []}))?.apply(saved.clone())?;
        assert_eq!(all.stems, DEFORMER_STEMS);

        let root = tempfile::tempdir()?;
        let separator = Separator::new(root.path());
        let legacy = stem_catalogue(&[("htdemucs-6s", "ht.gguf")]);
        let engines = crate::separation_engines(&separator,
            std::iter::once((Engine::Htdemucs, legacy.asset("htdemucs-6s")?)), true, true);
        let missing = legacy.asset("deformer_m").err().unwrap();
        let status = crate::unavailable_separator(&saved, engines, missing);
        assert_eq!(status["model"], json!({
            "id":"deformer_m", "label":"DeFormer M", "bytes":0, "installed":false, "note":""
        }));
        assert_eq!(status["settings"]["engine"], "deformer_m");
        assert_eq!(status["assets"], json!([]));
        assert_eq!(status["set"]["files"], 0);
        assert_eq!(status["ready"], false);
        assert_eq!(status["card_runtime_installed"], false);
        assert_eq!(status["runtime_installed"], false);
        assert!(!status["error"].as_str().unwrap().is_empty());
        assert!(status["engines"].get("deformer_m").is_none());
        assert!(status["engines"].get("htdemucs").is_some());
        let changed = update(json!({"engine":"htdemucs"}))?.apply(saved)?;
        assert_eq!(changed.engine.asset()?.id, "htdemucs-6s");
        assert_eq!(changed.stems, STEMS);
        assert_eq!((changed.overlap_seconds, changed.num_overlap), (0.0, 8));
        Ok(())
    }

    #[test]
    fn stem_route_training_pack_tracks_selected_model_and_runtime() -> Result<()> {
        let sets = stem_catalogue(&STEM_FILES);
        for (id, _) in STEM_FILES {
            let engine = Engine::from_id(id).unwrap();
            let asset = StemWeights::from_asset(id, sets.asset(id)?)?.asset();
            for ready in [true, false] {
                let (row, installed) = crate::training_separator_file(engine, Some(asset), ready);
                assert_eq!(row, json!({
                    "id":"vocal-separator", "label":asset.label, "bytes":asset.bytes, "installed":ready
                }));
                assert_eq!(installed, ready);
            }
            let (missing, installed) = crate::training_separator_file(engine, None, true);
            assert!(!installed);
            assert_eq!(missing["installed"], false);
            assert_eq!(missing["label"], engine.profile().1);
            assert_eq!(missing["bytes"], 0);
        }
        Ok(())
    }

    #[tokio::test]
    async fn stem_route_ready_before_wait_and_foreign_failure_are_independent() -> Result<()> {
        let root = tempfile::tempdir()?;
        let separator = Separator::new(root.path());
        let installer = &separator.install;
        let sets = stem_catalogue(&STEM_FILES);
        let medium = sets.asset("deformer_m")?;
        for cancelled in [false, true] {
            let mut slot = installer.state.lock().await;
            let stop = installer.start(&mut slot, Engine::DeformerM, separator.downloader(), &[medium], None).await;
            drop(slot);

            for initially_ready in [true, false] {
                let ready = std::cell::Cell::new(initially_ready);
                let request = crate::lock_separator_install(installer, Engine::DeformerS, || {
                    std::future::ready(Ok(ready.replace(true)))
                });
                let mut request = std::pin::pin!(request);
                assert!(matches!(futures_util::poll!(&mut request), std::task::Poll::Ready(Ok(None))));
            }
            let mut small = std::pin::pin!(crate::lock_separator_install(installer, Engine::DeformerS, || async { Ok(false) }));
            let mut same = std::pin::pin!(crate::lock_separator_install(installer, Engine::DeformerM, || async { Ok(false) }));
            assert!(futures_util::poll!(&mut small).is_pending());
            assert!(futures_util::poll!(&mut same).is_pending());
            let mut slot = installer.state.lock().await;
            stop.store(cancelled, std::sync::atomic::Ordering::Relaxed);
            slot.attempt.as_mut().unwrap().complete(installer.pending(medium.id, medium.bytes),
                &Err(anyhow::anyhow!("unavailable")));
            drop(slot);
            assert_eq!(same.await.err().unwrap().to_string(), if cancelled { "cancelled" } else { "unavailable" });
            assert!(small.await?.is_some());
        }
        Ok(())
    }

    #[test]
    fn stem_route_inventory_and_removal_isolate_each_weight() -> Result<()> {
        let root = tempfile::tempdir()?;
        let separator = Separator::new(root.path());
        let acpp = crate::acpp::Acpp::new(root.path());
        let weights = separator.downloader();
        let sets = stem_catalogue(&STEM_FILES);
        let legacy = stem_catalogue(&[("htdemucs-6s", "ht.gguf"), ("roformer", "mel.gguf")]);
        let mut models = vec![(Engine::Htdemucs, legacy.asset("htdemucs-6s")?), (Engine::Roformer, legacy.asset("roformer")?)];
        let inventory = |models: &[(Engine, &'static Asset)], server, mel| {
            crate::separation_engines(&separator, models.iter().copied(), server, mel)
        };
        let old = inventory(&models, true, true);
        assert_eq!(old.as_object().unwrap().len(), 2);
        for (id, _) in STEM_FILES {
            assert!(old.get(id).is_none());
            let engine = Engine::from_id(id).unwrap();
            let asset = StemWeights::from_asset(id, sets.asset(id)?)?.asset();
            models.push((engine, asset));
            let config = SeparationConfig { engine, ..Default::default() };
            let error = config.separate_acpp(&separator, &acpp, &[0.0; 2], acpp_server::asset::Build::Cpu, &|| true)
                .err().unwrap();
            assert_eq!(error.to_string(), "stopped");
        }
        for &(engine, asset) in &models {
            let id = engine.profile().0;
            let path = weights.path_of(asset);
            fs::create_dir_all(path.parent().unwrap())?;
            fs::write(path, asset.id.as_bytes())?;
            assert_eq!(inventory(&models, true, true)[id]["stems"], json!(engine.profile().2));
        }
        let cpu = inventory(&models, true, false);
        let mel = inventory(&models, false, true);
        assert_eq!(cpu["htdemucs"]["ready"], true);
        assert_eq!(cpu["roformer"]["ready"], false);
        assert_eq!(mel["roformer"]["ready"], true);
        assert_eq!(mel["htdemucs"]["ready"], false);
        for (id, _) in STEM_FILES {
            assert_eq!(cpu[id]["ready"], true);
            assert_eq!(mel[id]["ready"], false);
        }
        let target = crate::removal_engine(Some("deformer_m"))?;
        let asset = models.iter().find(|(engine, _)| *engine == target).unwrap().1;
        weights.remove(asset)?;
        let after = inventory(&models, true, true);
        assert_eq!(after["deformer_m"]["ready"], false);
        assert_eq!(after["deformer_s"]["ready"], true);
        for (engine, asset) in models {
            if engine != target {
                assert_eq!(fs::read(weights.path_of(asset))?, asset.id.as_bytes());
            }
        }
        Ok(())
    }

    #[test]
    fn stem_weight_checks_selected_bytes_and_dispatches_only_its_overlap() -> Result<()> {
        let root = tempfile::tempdir()?;
        let separator = Separator::new(root.path());
        let acpp = crate::acpp::Acpp::new(root.path());
        let sets = stem_catalogue(&STEM_FILES);
        for (id, relative) in STEM_FILES {
            let asset = sets.asset(id)?;
            let weights = StemWeights::from_asset(id, asset)?;
            assert!(std::ptr::eq(weights.asset(), asset));
            let path = separator.downloader().path_of(weights.asset());
            assert_eq!(path, root.path().join("separation").join(relative));
            let run = |audio: &[f32], seconds, count, stopped: bool| {
                weights.separate(&separator, &acpp, audio, seconds, count,
                    acpp_server::asset::Build::Cpu, &|| stopped).err().unwrap().to_string()
            };
            let audio = &[0.0, 0.0];
            assert_eq!(run(audio, f32::NAN, 3, true), "stopped");
            assert!(run(audio, f32::NAN, 3, false).contains("overlap"));
            let (seconds, count, engine) = if id == "bs_roformer_sw" {
                (f32::NAN, 4, "BS-RoFormer-SW")
            } else {
                (2.0, 3, "DeFormer")
            };
            assert!(run(audio, seconds, count, false).contains(id));
            fs::create_dir_all(path.parent().unwrap())?;
            fs::write(&path, id.as_bytes())?;
            assert!(weights.installed(&separator));
            assert!(run(&[], seconds, count, false).contains(engine));

            let modified = fs::metadata(&path)?.modified()?;
            let corrupt = match id {
                "deformer_s" => "deformer_m",
                "deformer_m" => "deformer_s",
                _ => "bs_roformer_xx",
            };
            assert_eq!(id.len(), corrupt.len());
            fs::write(&path, corrupt.as_bytes())?;
            fs::File::options().write(true).open(&path)?
                .set_modified(modified + std::time::Duration::from_secs(5))?;
            assert!(!weights.installed(&separator));
            assert!(run(audio, seconds, count, false).contains(id));
        }
        Ok(())
    }

    #[test]
    fn stem_weight_rejects_missing_foreign_or_incompatible_assets() -> Result<()> {
        let old = stem_catalogue(&[("roformer", "models/bsroformer/voc_fv6-Q8_0.gguf")]);
        for (id, _) in STEM_FILES {
            assert!(old.asset(id).and_then(|asset| StemWeights::from_asset(id, asset)).is_err());
        }
        assert!(StemWeights::from_id("htdemucs-6s").is_err());
        assert!(StemWeights::from_id("deformer_unknown").is_err());
        let sets = stem_catalogue(&STEM_FILES);
        let small = sets.asset("deformer_s")?;
        let medium = sets.asset("deformer_m")?;
        assert!(StemWeights::from_asset(small.id, medium).is_err());
        assert!(StemWeights::from_asset(medium.id, small).is_err());
        for invalid in [
            Asset { id: "deformer_l", ..*small },
            Asset { relative_path: medium.relative_path, ..*small },
            Asset { kind: AssetKind::Runtime, ..*small },
            Asset { pick: &["part"], ..*small },
            Asset { unzip_into: Some("models"), ..*small },
            Asset { bytes: 0, ..*small },
            Asset { bytes: small.bytes + 1, ..*small },
            Asset { url: "https://example.invalid/unpinned", ..*small },
        ] {
            assert!(StemWeights::from_asset(invalid.id, Box::leak(Box::new(invalid))).is_err());
        }
        Ok(())
    }

    #[test]
    fn stem_weight_does_not_change_presence_checks_for_neighbours() -> Result<()> {
        let root = tempfile::tempdir()?;
        let separator = Separator::new(root.path());
        for (id, relative) in STEM_FILES {
            for (other_id, other_path) in [
                ("ordinary", relative),
                (id, "models/deformer/neighbour.gguf"),
                (id, "models/bs-roformer-sw/neighbour.gguf"),
            ] {
                let asset = stem_catalogue(&[(other_id, other_path)]).asset(other_id)?;
                let path = separator.downloader().path_of(asset);
                fs::create_dir_all(path.parent().unwrap())?;
                fs::write(path, b"x")?;
                assert!(separator.downloader().is_installed(asset));
                assert!(StemWeights::from_asset(other_id, asset).is_err());
            }
        }
        Ok(())
    }

    #[test]
    fn stem_inventory_preserves_first_occurrence_across_families() {
        assert_eq!(known_stems(), &[
            "drums", "bass", "other", "vocals", "guitar", "piano", "instrumental",
            "ac_guitar", "e_guitar", "wind", "pitched_perc", "keys", "sitar", "sfx", "strings",
        ]);
    }

    #[test]
    fn deformer_serializes_both_offline_models_and_preserves_overlap() {
        for variant in ["deformer_s", "deformer_m"] {
            let model = PathBuf::from(format!("{variant}.gguf"));
            for overlap in [2.0_f32, 0.0, 3.9] {
                let (entry, request) = deformer_task(&model, variant, Path::new("mix.wav"), overlap).unwrap();
                assert_eq!(entry.output_rate, None);
                assert_eq!(serde_json::to_value(entry).unwrap(), serde_json::json!({
                    "id": variant, "family": "deformer", "path": model,
                    "task": "sep", "mode": "offline", "session_options": {"weight_type": "f32"}
                }));
                assert_eq!(request, serde_json::json!({
                    "audio": "mix.wav", "options": {"audio_chunk_overlap_sec": overlap}
                }));
            }
        }
    }

    #[test]
    fn deformer_rejects_invalid_variants_and_overlap() {
        let model = Path::new("model.gguf");
        let mix = Path::new("mix.wav");
        for variant in ["", "deformer", "Deformer_s", "deformer_m ", "deformer_l"] {
            assert!(deformer_task(model, variant, mix, 2.0).is_err());
        }
        for overlap in [-0.1, 3.91, 4.0, f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            assert!(deformer_task(model, "deformer_s", mix, overlap).is_err());
        }
    }

    #[test]
    fn deformer_rejects_invalid_audio_and_cancellation_before_launch() {
        let root = tempfile::tempdir().unwrap();
        let acpp = crate::acpp::Acpp::new(root.path());
        let run = |audio: &[f32], stopped: bool| {
            separate_deformer(&acpp, Path::new("model.gguf"), "deformer_s", audio, 2.0,
                acpp_server::asset::Build::Cpu, &|| stopped).err().unwrap().to_string()
        };
        for audio in [&[][..], &[0.0], &[0.0, 0.0, 0.0], &[f32::NAN, 0.0], &[0.0, f32::INFINITY]] {
            assert!(run(audio, false).contains("interleaved stereo"));
        }
        assert_eq!(run(&[0.0, 0.0], true), "stopped");
    }

    fn deformer_outputs() -> Vec<acpp_server::TaskAudio> {
        DEFORMER_STEMS.into_iter().enumerate().map(|(index, name)| acpp_server::TaskAudio {
            id: Some(name.into()),
            samples: vec![index as f32, 0.0, 0.5, -0.5],
            sample_rate: 44_100,
            channels: 2,
        }).collect()
    }

    #[test]
    fn deformer_orders_all_twelve_stems_without_copying_samples() {
        let mut outputs = deformer_outputs();
        let buffers: Vec<_> = outputs.iter().map(|output| output.samples.as_ptr()).collect();
        outputs.reverse();
        let stems = deformer_stems(outputs, 4).unwrap();
        assert_eq!(stems.iter().map(|stem| stem.name).collect::<Vec<_>>(), [
            "drums", "bass", "vocals", "piano", "ac_guitar", "e_guitar",
            "wind", "pitched_perc", "keys", "sitar", "sfx", "strings",
        ]);
        for (index, stem) in stems.iter().enumerate() {
            assert_eq!(stem.samples[0], index as f32);
            assert_eq!(stem.samples.as_ptr(), buffers[index]);
        }
    }

    #[test]
    fn deformer_rejects_missing_extra_or_misnamed_stems() {
        let mut missing = deformer_outputs();
        missing.pop();
        assert!(deformer_stems(missing, 4).is_err());
        let mut extra = deformer_outputs();
        extra.push(extra[0].clone());
        assert!(deformer_stems(extra, 4).is_err());
        for id in [None, Some(""), Some("other"), Some("drums")] {
            let mut outputs = deformer_outputs();
            outputs[11].id = id.map(String::from);
            assert!(deformer_stems(outputs, 4).is_err());
        }
    }

    #[test]
    fn deformer_rejects_a_single_malformed_stem() {
        let reject = |change: fn(&mut acpp_server::TaskAudio)| {
            let mut outputs = deformer_outputs();
            change(&mut outputs[11]);
            assert!(deformer_stems(outputs, 4).is_err());
        };
        reject(|stem| stem.sample_rate = 48_000);
        reject(|stem| stem.channels = 1);
        reject(|stem| stem.samples.truncate(2));
        reject(|stem| stem.samples.extend([0.0, 0.0]));
        reject(|stem| stem.samples[3] = f32::NAN);
        reject(|stem| stem.samples[3] = f32::INFINITY);
    }

    #[test]
    fn sw_serializes_overlap_as_a_session_string_and_only_audio_in_the_request() {
        let model = Path::new("Мои модели/BS Roformer SW.gguf");
        let mix = Path::new("Временные файлы/мой микс.wav");
        for overlap in [1, 2, 4, 8] {
            let (entry, request) = sw_task(model, mix, overlap).unwrap();
            assert_eq!(entry.output_rate, None);
            assert_eq!(serde_json::to_value(entry).unwrap(), serde_json::json!({
                "id": "bs_roformer_sw", "family": "bs_roformer", "path": model,
                "task": "sep", "mode": "offline", "session_options": {"num_overlap": overlap.to_string()}
            }));
            assert_eq!(request, serde_json::json!({ "audio": mix }));
        }
    }

    #[test]
    fn sw_waits_for_the_requested_session_even_when_id_and_path_match() {
        let model = Path::new("shared.gguf");
        let mix = Path::new("mix.wav");
        let (busy, _) = sw_task(model, mix, 2).unwrap();
        let (requested, _) = sw_task(model, mix, 8).unwrap();
        assert_eq!(busy.id, requested.id);
        assert_eq!(busy.path, requested.path);
        let waiting = run_if_sw_session_matches(&[busy], &requested, || {
            panic!("must not submit an overlap 8 request to the overlap 2 session")
        }).unwrap();
        assert!(waiting.is_none());

        let (ready, _) = sw_task(model, mix, 8).unwrap();
        let reply = run_if_sw_session_matches(&[ready], &requested, || Ok(serde_json::json!("done"))).unwrap();
        assert_eq!(reply, Some(serde_json::json!("done")));
        let error = run_if_sw_session_matches(std::slice::from_ref(&requested), &requested, || {
            bail!("stopped")
        }).unwrap_err();
        assert_eq!(error.to_string(), "stopped");
    }

    #[test]
    fn sw_claim_submits_once_to_the_matching_profile_and_preserves_errors() {
        let model = Path::new("shared.gguf");
        let mix = Path::new("mix.wav");
        let (busy, _) = sw_task(model, mix, 2).unwrap();
        let (requested, _) = sw_task(model, mix, 8).unwrap();
        for failure in [None, Some("server exited during request"), Some("stopped")] {
            let mut profiles = [&busy, &requested].into_iter();
            let mut submissions = Vec::new();
            let result = wait_for_sw_session(&|| false, || {
                let profile = profiles.next().expect("unexpected repeated claim");
                run_if_sw_session_matches(std::slice::from_ref(profile), &requested, || {
                    submissions.push(profile.session_options["num_overlap"].clone());
                    if let Some(message) = failure {
                        bail!("{message}");
                    }
                    Ok(serde_json::json!("done"))
                })
            });
            assert_eq!(submissions, [serde_json::json!("8")]);
            match failure {
                Some(message) => assert_eq!(result.unwrap_err().to_string(), message),
                None => assert_eq!(result.unwrap(), serde_json::json!("done")),
            }
        }
    }

    #[test]
    fn sw_rejects_invalid_audio_overlap_and_cancellation_before_launch() {
        let root = tempfile::tempdir().unwrap();
        let acpp = crate::acpp::Acpp::new(root.path());
        let run = |audio: &[f32], overlap, stopped: bool| {
            separate_bs_roformer_sw(&acpp, Path::new("model.gguf"), audio, overlap,
                acpp_server::asset::Build::Cpu, &|| stopped).err().unwrap().to_string()
        };
        for audio in [&[][..], &[0.0], &[0.0, 0.0, 0.0], &[f32::NAN, 0.0], &[0.0, f32::INFINITY]] {
            assert!(run(audio, 2, false).contains("interleaved stereo"));
        }
        for overlap in [0, 3, 5, 6, 7, 9, 16, u32::MAX] {
            assert!(run(&[0.0, 0.0], overlap, false).contains("num_overlap"));
        }
        assert_eq!(run(&[0.0, 0.0], 2, true), "stopped");
    }

    fn sw_outputs() -> Vec<acpp_server::TaskAudio> {
        SW_STEMS.into_iter().enumerate().map(|(index, name)| acpp_server::TaskAudio {
            id: Some(name.into()),
            samples: vec![index as f32, 0.0, 0.5, -0.5],
            sample_rate: 44_100,
            channels: 2,
        }).collect()
    }

    #[test]
    fn sw_orders_all_six_stems_without_copying_samples() {
        let mut outputs = sw_outputs();
        let buffers: Vec<_> = outputs.iter().map(|output| output.samples.as_ptr()).collect();
        outputs.reverse();
        let stems = named_stems("BS-RoFormer-SW", SW_STEMS, outputs, 4).unwrap();
        assert_eq!(stems.iter().map(|stem| stem.name).collect::<Vec<_>>(),
            ["bass", "drums", "other", "vocals", "guitar", "piano"]);
        for (index, stem) in stems.iter().enumerate() {
            assert_eq!(stem.samples, [index as f32, 0.0, 0.5, -0.5]);
            assert_eq!(stem.samples.as_ptr(), buffers[index]);
        }
    }

    #[test]
    fn sw_rejects_missing_extra_or_misnamed_stems() {
        let reject = |outputs| assert!(named_stems("BS-RoFormer-SW", SW_STEMS, outputs, 4).is_err());
        let mut missing = sw_outputs();
        missing.pop();
        reject(missing);
        let mut extra = sw_outputs();
        extra.push(extra[0].clone());
        reject(extra);
        for id in [None, Some(""), Some("instrumental"), Some("strings"), Some("bass")] {
            let mut outputs = sw_outputs();
            outputs[5].id = id.map(String::from);
            reject(outputs);
        }
    }

    #[test]
    fn sw_rejects_a_single_malformed_stem() {
        let reject = |change: fn(&mut acpp_server::TaskAudio)| {
            let mut outputs = sw_outputs();
            change(&mut outputs[5]);
            assert!(named_stems("BS-RoFormer-SW", SW_STEMS, outputs, 4).is_err());
        };
        reject(|stem| stem.sample_rate = 48_000);
        reject(|stem| stem.channels = 1);
        reject(|stem| stem.samples.truncate(2));
        reject(|stem| stem.samples.extend([0.0, 0.0]));
        reject(|stem| stem.samples[3] = f32::NAN);
        reject(|stem| stem.samples[3] = f32::INFINITY);
    }

    #[test]
    fn a_wav_carries_the_header_a_player_expects() {
        let path = std::env::temp_dir().join(format!("yue2-stem-{}.wav", uuid::Uuid::now_v7()));
        write_wav_stereo(&path, &[0.0, 0.5, -0.5, 1.0]).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        assert_eq!(u16::from_le_bytes([bytes[22], bytes[23]]), 2);
        assert_eq!(u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]), SAMPLE_RATE);
        // Two frames of stereo, sixteen bits each.
        assert_eq!(bytes.len(), 44 + 8);
        let _ = std::fs::remove_file(path);
    }


    /// RoFormer takes the build of the card it runs on: the CUDA build of the card and driver, Vulkan on a card of
    /// another make, the processor without one or when asked.
    #[test]
    #[cfg(not(target_os = "macos"))]
    fn roformer_takes_the_build_of_the_card() {
        use crate::hardware::CudaBuild;
        assert_eq!(roformer_build(true, Some(CudaBuild::Cuda13), false), RoformerBuild::Cuda13);
        assert_eq!(roformer_build(true, Some(CudaBuild::Cuda12), false), RoformerBuild::Cuda12);
        assert_eq!(roformer_build(true, None, true), RoformerBuild::Vulkan, "an AMD or Intel card");
        assert_eq!(roformer_build(true, None, false), RoformerBuild::Cpu, "no card, or an NVIDIA card no CUDA build runs");
        assert_eq!(roformer_build(false, Some(CudaBuild::Cuda13), false), RoformerBuild::Cpu);
        for (build, folder) in [(RoformerBuild::Cuda13, "bsroformer"), (RoformerBuild::Cuda12, "bsroformer-cuda12"), (RoformerBuild::Vulkan, "bsroformer-vulkan"), (RoformerBuild::Cpu, "bsroformer-cpu")] {
            let asset = roformer_asset(build).expect("every build on Windows and Linux");
            assert_eq!((asset.id, asset.unzip_into), (build.component(), Some(folder)));
            assert!(crate::pin_sha::sha256(asset.url).is_some(), "{} has its pin's SHA-256", asset.url);
            assert!(asset.relative_path.ends_with(if cfg!(windows) { ".zip" } else { ".tar.gz" }), "{}", asset.relative_path);
        }
        assert_eq!(roformer_asset(RoformerBuild::Cuda13).unwrap().relative_path, if cfg!(windows) { "bsroformer-cuda.zip" } else { "bsroformer-cuda.tar.gz" });
        assert_eq!(roformer_cuda_libraries(RoformerBuild::Cuda12).len(), if cfg!(windows) { 3 } else { 0 });
    }
}
