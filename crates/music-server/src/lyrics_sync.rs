//! Karaoke timings for a finished track.
//!
//! The words are already known - YuE2 sang the lyrics it was given - but the
//! *timings* are not, and the video studio's karaoke layer and the player both
//! need them. This module produces an LRC file for a track using whichever
//! recogniser the user picked; like every optional extra here it is off by
//! default and downloads nothing on its own.
//!
//! Three backends, all of them explicit choices:
//!
//!   * **Whisper** - CrisperWhisper 2.0 Turbo or Qwen3 ASR with its forced
//!     aligner in the shared audio.cpp server.
//!   * **Parakeet** - the NVIDIA TDT model on transcribe.cpp (CUDA, Vulkan or
//!     the processor), the same one Dub Studio and Speech Studio use.
//!   * **OpenRouter** - a cloud model, billed to the user's own key, asked for
//!     verbose output because plain text carries no timings.

use std::ffi::OsString;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::{anyhow, bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};

pub use crate::downloads::Asset;
use crate::downloads::{AssetKind, Downloader};

/// Which recogniser produces the timings.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AsrProvider {
    #[default]
    None,
    Whisper,
    Parakeet,
    OpenRouter,
}

/// The CrisperWhisper server defaults to English, not language detection.
/// Prefer an explicit request and never use the interface language for a song.
pub fn song_language(provider: AsrProvider, lyrics: &str, requested: Option<String>) -> Option<String> {
    if provider != AsrProvider::Whisper { return requested; }
    requested.filter(|s| !s.trim().is_empty() && s.trim() != "auto")
        .or_else(|| crate::ace::script_language(lyrics).map(str::to_owned))
}

/// Persisted with the rest of the studio settings.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct LyricsSyncConfig {
    /// The karaoke switch. Off means the buttons do not appear at all.
    pub enabled: bool,
    pub provider: AsrProvider,
    /// Which downloaded Whisper model to run.
    pub whisper_model: Option<String>,
    /// Which OpenRouter speech-to-text model to call.
    pub openrouter_model: Option<String>,
    /// What the local recogniser runs on. It decides which runtime is
    /// downloaded as much as which one is loaded, so it belongs to the setting
    /// rather than to a guess made at load time.
    #[serde(default)]
    pub runtime: OnnxFlavour,
}

impl LyricsSyncConfig {
    pub fn available(&self) -> bool {
        self.enabled && self.provider != AsrProvider::None
    }

    /// A choice the dropdown no longer offers, as the one it became: fp32 Parakeet is the v3 model, and a Whisper size
    /// of the retired Faster-Whisper names no model at all.
    pub fn migrated(mut self) -> Self {
        match self.whisper_model.as_deref() {
            Some(PARAKEET_FP32) => self.whisper_model = Some(PARAKEET_V3.to_string()),
            Some(PARAKEET_V3) | Some(PARAKEET_ULTRA) | Some(QWEN_ASR) | None => {}
            Some(_) => self.whisper_model = None,
        }
        self
    }
}

/// The reason the interface shows when a recogniser hears nothing sung: a
/// code, not a sentence, so it is put in the reader's language.
pub const NO_WORDS: &str = "karaoke.no-words";

/// A recogniser answered without the requested timings. Not
/// `NO_WORDS`, which marks a song instrumental in dataset preparation.
pub const NO_TIMINGS: &str = "karaoke.no-timings";

/// CrisperWhisper's id in audio.cpp's server and the id of its weights among the downloads; the folder its files land
/// in is the Hugging Face repository's, as the other programs keep it.
pub const CRISPERWHISPER: &str = "crisperwhisper";
pub const CRISPERWHISPER_MODEL: &str = "crisperwhisper-turbo";
const CRISPERWHISPER_DIR: &str = "models/crisperwhisper2-turbo";

pub const QWEN_ASR: &str = "qwen3-asr-06b-q8";
pub const QWEN_ALIGNER: &str = "qwen3-align-06b-q8";
const QWEN_ASR_PATH: &str = "models/qwen3-karaoke/qwen3-asr-0.6b-q8_0.gguf";
const QWEN_ALIGNER_PATH: &str = "models/qwen3-karaoke/qwen3-forced-aligner-0.6b-q8_0.gguf";

/// Phrases Whisper writes over music and silence instead of saying it heard
/// no words: the verbatim hallucinations of the "Bag of Hallucinations"
/// study (Barański et al., ICASSP 2025, MIT) and the per-language lists of
/// NVIDIA NeMo's Granary pipeline (Apache-2.0), as merged by
/// Scicom-AI/Whisper-Hallucination, kept for the studio's languages and a few
/// common ones, phrases of two words or more, normalised.
const HALLUCINATIONS: &str = include_str!("whisper_hallucinations.txt");

/// Where a batch was recognised: on the device chosen, or on the processor
/// after the card refused it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recognised {
    OnDevice,
    OnProcessor,
}

/// Words that only ever appear in a subtitler's credit, never in a song.
const CREDIT_MARKERS: &[&str] = &["dimatorzok", "субтитр", "amara.org", "untertitel", "sous-titr", "subtítulo", "sottotitol", "legendas por", "subtitles by", "字幕", "자막"];

fn normalised(text: &str) -> String {
    let lowered = text.to_lowercase().replace('ё', "е");
    lowered
        .split(|c: char| c.is_whitespace() || ".,!?…\"'«»“”„-–—:;()[]♪。、！？「」".contains(c))
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Whether a recognised segment is Whisper filling a gap rather than words
/// that were sung: a known hallucination said whole, a subtitler's credit, a
/// sound written as a caption ("ВЕСЕЛАЯ МУЗЫКА", "[Music]"), or no letters at
/// all. A segment is judged whole, so a sung line that merely contains such a
/// phrase stays.
pub fn is_hallucination(text: &str) -> bool {
    static KNOWN: std::sync::OnceLock<std::collections::HashSet<&'static str>> = std::sync::OnceLock::new();
    let trimmed = text.trim();
    if !trimmed.chars().any(char::is_alphabetic) {
        return true;
    }
    let bracketed = (trimmed.starts_with('[') && trimmed.ends_with(']')) || (trimmed.starts_with('(') && trimmed.ends_with(')')) || trimmed.starts_with('♪');
    let letters: Vec<char> = trimmed.chars().filter(|c| c.is_alphabetic()).collect();
    let shouted = letters.len() >= 3 && letters.iter().all(|c| !c.is_lowercase()) && letters.iter().any(|c| c.is_uppercase());
    if bracketed || shouted {
        return true;
    }
    let plain = normalised(trimmed);
    if CREDIT_MARKERS.iter().any(|marker| plain.contains(marker)) {
        return true;
    }
    KNOWN.get_or_init(|| HALLUCINATIONS.lines().filter(|line| !line.is_empty()).collect()).contains(plain.as_str())
}

/// The words of a transcript with their start times, less those of a segment that is the model filling a gap rather
/// than words that were sung.
fn heard_words(transcript: &acpp_server::Transcript) -> Vec<(f64, String)> {
    let made_up: Vec<(f64, f64)> = transcript.segments.iter().filter(|segment| is_hallucination(&segment.text)).map(|segment| (segment.start, segment.end)).collect();
    transcript
        .words
        .iter()
        // a segment's end is the next one's start: a word there belongs to the next; a segment of no length holds
        // only a word at its very time
        .filter(|word| !made_up.iter().any(|(start, end)| if start == end { word.start == *start } else { word.start >= *start && word.start < *end }))
        .map(|word| (word.start, word.text.clone()))
        .collect()
}

fn whisper_transcript_words(model: &str, transcript: &acpp_server::Transcript) -> Result<Vec<(f64, String)>> {
    if model == QWEN_ASR && transcript.words.is_empty()
        && (!transcript.text.trim().is_empty() || transcript.segments.iter().any(|span| !span.text.trim().is_empty()))
    {
        bail!(NO_TIMINGS);
    }
    let words = heard_words(transcript);
    if words.is_empty() {
        bail!(NO_WORDS);
    }
    Ok(words)
}

fn whisper_request(model: Option<&str>, wav: PathBuf, language: Option<&str>) -> Result<acpp_server::TranscribeRequest> {
    let hint = language.map(str::trim).filter(|code| !code.is_empty() && *code != "auto");
    let (model, language) = if model == Some(QWEN_ASR) {
        let language = hint.and_then(|code| match code.to_ascii_lowercase().as_str() {
            "ko" | "ko-kr" | "korean" => Some("Korean"),
            "en" => Some("English"),
            "ru" => Some("Russian"),
            "zh" => Some("Chinese"),
            "ja" => Some("Japanese"),
            _ => None,
        });
        (QWEN_ASR, language.map(str::to_owned))
    } else {
        let language = match hint {
            Some(code) => Some(acpp_server::language::whisper_code(code).map_err(|error| anyhow!("{error}"))?.to_string()),
            None => None,
        };
        (CRISPERWHISPER, language)
    };
    Ok(acpp_server::TranscribeRequest {
        model: model.into(),
        wav,
        language,
        prompt: None,
        options: serde_json::Map::new(),
        within: None,
    })
}

/// CrisperWhisper 2.0 turbo as Speech Studio and Dub Studio fetch it: the Hugging Face repository at its revision,
/// in a folder of that name, so one program's copy serves the others; audio.cpp's server runs it (`acpp`). The files
/// are catalogue entries (`distribution/components-src/recognition.json`), as are the Parakeet models and the ONNX
/// Runtime.
const CRISPER: [&str; 13] = [
    CRISPERWHISPER_MODEL,
    "crisperwhisper-turbo-license",
    "crisperwhisper-turbo-readme",
    "crisperwhisper-turbo-added-tokens",
    "crisperwhisper-turbo-config",
    "crisperwhisper-turbo-generation-config",
    "crisperwhisper-turbo-merges",
    "crisperwhisper-turbo-normalizer",
    "crisperwhisper-turbo-preprocessor-config",
    "crisperwhisper-turbo-special-tokens-map",
    "crisperwhisper-turbo-tokenizer",
    "crisperwhisper-turbo-tokenizer-config",
    "crisperwhisper-turbo-vocab",
];

/// Every file of CrisperWhisper, by its download id.
pub fn crisper_assets() -> Vec<&'static str> {
    CRISPER.to_vec()
}

pub fn whisper_assets(model: Option<&str>) -> Vec<&'static str> {
    if model == Some(QWEN_ASR) { vec![QWEN_ASR, QWEN_ALIGNER] } else { crisper_assets() }
}

// Older signed catalogues may not carry the pair. Neither file is useful alone.
fn qwen_pair() -> Option<[&'static Asset; 2]> {
    let asr = crate::components::asset(QWEN_ASR).ok()?;
    let aligner = crate::components::asset(QWEN_ALIGNER).ok()?;
    (Path::new(asr.relative_path) == Path::new(QWEN_ASR_PATH)
        && Path::new(aligner.relative_path) == Path::new(QWEN_ALIGNER_PATH))
        .then_some([asr, aligner])
}

/// Everything karaoke and the dataset lyrics download.
pub fn assets() -> Vec<&'static Asset> {
    CRISPER
        .iter()
        .chain(&[PARAKEET_V3, PARAKEET_ULTRA, "onnxruntime"])
        .map(|id| crate::components::required(id))
        .chain(qwen_pair().into_iter().flatten())
        .chain(TRANSCRIBE)
        .collect()
}

/// transcribe.cpp, the builds the shared binding loads and checks by the size of its library: they move with the
/// binding, not on their own.
const TRANSCRIBE: &[Asset] = &[
    #[cfg(any(windows, target_os = "linux"))]
    Asset {
        id: "transcribe-engine",
        label: "transcribe.cpp (CUDA)",
        kind: AssetKind::Runtime,
        url: dub_tcpp::Build::Cuda.download().url,
        relative_path: TCPP_CUDA,
        bytes: dub_tcpp::Build::Cuda.download().size,
        unzip_into: Some("transcribe-engine"),
        marker: dub_tcpp::LIBRARY,
        pick: &[],
        vram_gb: None,
        note: "Runs Parakeet on an NVIDIA card.",
    },
    #[cfg(any(windows, target_os = "linux"))]
    Asset {
        id: "transcribe-engine-cuda12",
        label: "transcribe.cpp (CUDA 12)",
        kind: AssetKind::Runtime,
        url: dub_tcpp::Build::Cuda12.download().url,
        relative_path: TCPP_CUDA12,
        bytes: dub_tcpp::Build::Cuda12.download().size,
        unzip_into: Some("transcribe-engine-cuda12"),
        marker: dub_tcpp::LIBRARY,
        pick: &[],
        vram_gb: None,
        note: "Runs Parakeet on an NVIDIA card CUDA 13 does not run - Maxwell to Volta, or a driver older than 580.",
    },
    #[cfg(any(windows, target_os = "linux"))]
    Asset {
        id: "transcribe-engine-vulkan",
        label: "transcribe.cpp (Vulkan)",
        kind: AssetKind::Runtime,
        url: dub_tcpp::Build::Vulkan.download().url,
        relative_path: TCPP_VULKAN,
        bytes: dub_tcpp::Build::Vulkan.download().size,
        unzip_into: Some("transcribe-engine-vulkan"),
        marker: dub_tcpp::LIBRARY,
        pick: &[],
        vram_gb: None,
        note: "Runs Parakeet on an AMD or Intel card, or an NVIDIA card CUDA does not run on.",
    },
    #[cfg(any(windows, target_os = "linux"))]
    Asset {
        id: "transcribe-engine-cpu",
        label: "transcribe.cpp (processor)",
        kind: AssetKind::Runtime,
        url: dub_tcpp::Build::Cpu.download().url,
        relative_path: TCPP_CPU,
        bytes: dub_tcpp::Build::Cpu.download().size,
        unzip_into: Some("transcribe-engine-cpu"),
        marker: dub_tcpp::LIBRARY,
        pick: &[],
        vram_gb: None,
        note: "Runs Parakeet on the processor: slower, the same words.",
    },
    #[cfg(target_os = "macos")]
    Asset {
        id: "transcribe-engine-cpu",
        label: "transcribe.cpp (Metal)",
        kind: AssetKind::Runtime,
        url: dub_tcpp::Build::Cpu.download().url,
        relative_path: TCPP_CPU,
        bytes: dub_tcpp::Build::Cpu.download().size,
        unzip_into: None,
        marker: "",
        pick: &[],
        vram_gb: None,
        note: "Runs Parakeet on the Mac: Metal on Apple silicon, the processor on Intel.",
    },
];

/// The file name of this platform's ONNX Runtime.
#[cfg(target_os = "macos")]
mod libraries {
    pub const ORT: &str = "libonnxruntime.dylib";
}

#[cfg(windows)]
mod libraries {
    pub const ORT: &str = "onnxruntime.dll";
}

#[cfg(target_os = "linux")]
mod libraries {
    pub const ORT: &str = "libonnxruntime.so";
}

/// Which build of the ONNX Runtime to load.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OnnxFlavour {
    /// The graphics card if its runtime is installed, otherwise the processor.
    Auto,
    /// The default: this studio exists for machines with an NVIDIA card, and
    /// the processor path is minutes where the card is seconds.
    #[default]
    Cuda,
    Cpu,
}

/// The words Parakeet hears in one track, each with the second it starts. `language` is a hint the model takes
/// only when it knows it; none, or one it does not, leaves the language to it.
fn parakeet_transcribe(asr: &std::sync::Mutex<dub_tcpp::TcppAsr>, model: &dub_tcpp::Model, audio: &Path, language: Option<&str>) -> Result<Vec<(f64, String)>> {
    let samples = crate::audio_pcm::decode_mono_16k(audio).with_context(|| format!("decode {} for recognition", audio.display()))?;
    let language = language.filter(|language| dub_tcpp::knows(model, language)).unwrap_or("");
    let heard = asr.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).words(&samples, language).map_err(|error| anyhow!("Parakeet transcription failed: {error}"))?;
    parakeet_heard(heard.into_iter().map(|word| (word.start, word.word)))
}

fn parakeet_heard(heard: impl IntoIterator<Item = (f64, String)>) -> Result<Vec<(f64, String)>> {
    let words: Vec<(f64, String)> = heard
        .into_iter()
        .filter_map(|(start, word)| {
            let text = word.trim();
            (!text.is_empty()).then(|| (start, text.to_owned()))
        })
        .collect();
    if words.is_empty() {
        bail!(NO_WORDS);
    }
    Ok(words)
}

fn point_ort_at(runtime: &Path) {
    unsafe { std::env::set_var("ORT_DYLIB_PATH", runtime) };
    #[cfg(windows)]
    if let Some(directory) = runtime.parent() {
        let existing = std::env::var_os("PATH").unwrap_or_default();
        if let Some(path) = crate::path_with_first(directory, &existing) {
            if path != existing {
                unsafe { std::env::set_var("PATH", path) };
            }
        }
    }
}

/// The dropdown's Parakeet ids, as settings have held them since the ONNX builds: the v3 model, Ultra, and the
/// fp32 choice of before, which is the v3 model now that full weights are not kept.
pub const PARAKEET_V3: &str = "parakeet-tdt-int8";
pub const PARAKEET_ULTRA: &str = "parakeet-ultra-int8";
pub const PARAKEET_FP32: &str = "parakeet-tdt-fp32";

/// Where each transcribe.cpp build lands in the karaoke folder: `dub_tcpp::engine_dir` and its library.
#[cfg(windows)]
const TCPP_CUDA: &str = "runtime/transcribe-cuda.zip";
#[cfg(windows)]
const TCPP_CUDA12: &str = "runtime/transcribe-cuda12.zip";
#[cfg(windows)]
const TCPP_VULKAN: &str = "runtime/transcribe-vulkan.zip";
#[cfg(windows)]
const TCPP_CPU: &str = "runtime/transcribe-cpu.zip";
#[cfg(target_os = "linux")]
const TCPP_CUDA: &str = "runtime/transcribe-cuda.tar.gz";
#[cfg(target_os = "linux")]
const TCPP_CUDA12: &str = "runtime/transcribe-cuda12.tar.gz";
#[cfg(target_os = "linux")]
const TCPP_VULKAN: &str = "runtime/transcribe-vulkan.tar.gz";
#[cfg(target_os = "linux")]
const TCPP_CPU: &str = "runtime/transcribe-cpu.tar.gz";
#[cfg(target_os = "macos")]
const TCPP_CPU: &str = "runtime/transcribe-engine-cpu/libtranscribe_engine.dylib";

/// The transcribe.cpp builds loaded in this process, by folder, with the release they were loaded from.
fn loaded_engines() -> &'static std::sync::Mutex<std::collections::HashMap<&'static str, String>> {
    static LOADED: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<&'static str, String>>> = std::sync::OnceLock::new();
    LOADED.get_or_init(Default::default)
}

/// The transcribe.cpp model the dropdown names.
pub fn parakeet_model(variant: Option<&str>) -> &'static dub_tcpp::Model {
    let id = if variant == Some(PARAKEET_ULTRA) { "parakeet-ultra" } else { "parakeet-v3" };
    dub_tcpp::model(id).expect("the shared binding carries both Parakeets")
}

/// The asset of the model the dropdown names.
pub fn parakeet_model_asset(variant: Option<&str>) -> &'static str {
    if variant == Some(PARAKEET_ULTRA) { PARAKEET_ULTRA } else { PARAKEET_V3 }
}

/// The engine build this machine runs Parakeet on: the processor when chosen, the CUDA build of the card and driver -
/// CUDA 13 or CUDA 12 (on Linux only when the loader finds that CUDA's cuBLAS) - Vulkan on any other card, the
/// processor without one. A Mac has one build, in the processor's place: Metal and the processor on Apple silicon,
/// the processor on Intel.
pub fn parakeet_build(runtime: OnnxFlavour) -> Result<dub_tcpp::Build> {
    Ok(parakeet_target(runtime)?.build)
}

struct ParakeetTarget {
    build: dub_tcpp::Build,
    worker_device: Option<ParakeetWorkerDevice>,
}

enum ParakeetWorkerDevice {
    Cuda(String),
    Vulkan(usize),
}

impl ParakeetTarget {
    fn worker_command(&self, exe: &Path) -> Option<Command> {
        use music_engine::yue_server::{ChildGpu, apply_child_gpu};

        let device = self.worker_device.as_ref()?;
        let mut command = Command::new(exe);
        command.arg("--lyrics-worker");
        match device {
            ParakeetWorkerDevice::Cuda(uuid) => apply_child_gpu(&mut command, ChildGpu::Cuda(uuid)),
            ParakeetWorkerDevice::Vulkan(physical_index) => {
                command.env("GGML_VK_VISIBLE_DEVICES", physical_index.to_string());
            }
        }
        Some(command)
    }
}

pub fn run_worker(args: impl Iterator<Item = OsString>) -> anyhow::Result<()> {
    let args: Vec<_> = args.collect();
    let [engine, weights, work, language] = args.as_slice() else {
        anyhow::bail!("karaoke.parakeet-worker: expected engine, weights, working directory and language");
    };
    let language = language.to_str().context("invalid Parakeet language")?;
    let work = Path::new(work);
    let input = work.join("samples.wav");
    let partial_reply = work.join("reply.part");
    let reply = work.join("reply.json");
    let mut asr = dub_tcpp::TcppAsr::load(Path::new(engine), Path::new(weights))
        .map_err(|error| anyhow!("load Parakeet: {error}"))?;
    for request in io::stdin().lock().bytes() {
        ensure!(request? == b'\n', "invalid Parakeet worker request");
        let samples = hound::WavReader::open(&input)?.into_samples::<f32>()
            .collect::<Result<Vec<_>, _>>()?;
        let words = asr.words(&samples, language).map(|words| {
            words.into_iter().map(|word| (word.start, word.word)).collect::<Vec<_>>()
        });
        let mut output = BufWriter::new(File::create(&partial_reply)?);
        serde_json::to_writer(&mut output, &words)?;
        output.flush()?;
        drop(output);
        fs::rename(&partial_reply, &reply)?;
    }
    Ok(())
}

fn parakeet_target(runtime: OnnxFlavour) -> Result<ParakeetTarget> {
    if cfg!(target_os = "macos") {
        return Ok(ParakeetTarget { build: dub_tcpp::Build::Cpu, worker_device: None });
    }
    if !cfg!(any(windows, target_os = "linux")) {
        bail!("transcribe.cpp has no build for this system: choose Whisper");
    }
    if runtime == OnnxFlavour::Cpu {
        return Ok(ParakeetTarget { build: dub_tcpp::Build::Cpu, worker_device: None });
    }
    let cache = crate::ENGINE_GPU_CACHE.read().expect("GPU cache lock poisoned");
    let cache = cache.as_ref().context("GPU plan has not been initialized")?;
    parakeet_target_for(cache, |name| !cfg!(target_os = "linux") || system_library(name))
}

fn parakeet_target_for(
    cache: &crate::EngineGpuCache,
    finds: impl Fn(&str) -> bool,
) -> Result<ParakeetTarget> {
    let plan = cache.tools.as_ref().map_err(|error| anyhow!("{error}"))?;
    let build = match plan.cuda_build() {
        Some(crate::hardware::CudaBuild::Cuda13) if finds("libcublas.so.13") => dub_tcpp::Build::Cuda,
        Some(crate::hardware::CudaBuild::Cuda12) if finds("libcublas.so.12") => dub_tcpp::Build::Cuda12,
        _ if plan.resolved_vulkan_gpu.is_some() => dub_tcpp::Build::Vulkan,
        _ => dub_tcpp::Build::Cpu,
    };
    let worker_device = match build {
        dub_tcpp::Build::Cuda | dub_tcpp::Build::Cuda12 => {
            let card = plan.require_cuda()?;
            let default = cache.cuda_inventory.as_ref().map_err(|error| anyhow!("{error}"))?
                .first().context("CUDA plan has no visible default card")?;
            (!card.uuid.eq_ignore_ascii_case(&default.uuid)).then(|| ParakeetWorkerDevice::Cuda(card.uuid.clone()))
        }
        dub_tcpp::Build::Vulkan => {
            let physical_index = cache.tool_vulkan_physical_index
                .context("Vulkan plan has no physical device index for the selected card")?;
            Some(ParakeetWorkerDevice::Vulkan(physical_index))
        }
        _ => None,
    };
    Ok(ParakeetTarget { build, worker_device })
}

/// Whether Linux's loader finds `name` without help: the CUDA build of transcribe.cpp looks for cuBLAS beside itself,
/// in LD_LIBRARY_PATH - where the studio downloads the music engine's CUDA libraries - and where the system keeps
/// libraries. Only a library found is remembered: one downloaded while the studio runs counts at once.
fn system_library(name: &str) -> bool {
    static FOUND: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
    let mut found = FOUND.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if found.iter().any(|library| library == name) {
        return true;
    }
    let present = loader_finds(name, std::env::var_os("LD_LIBRARY_PATH").as_deref(), Path::new("/etc/ld.so.cache"));
    if present {
        found.push(name.to_string());
    }
    present
}

/// Whether `name` is in a folder of `library_path`, in the loader's cache file or in a system library folder.
fn loader_finds(name: &str, library_path: Option<&std::ffi::OsStr>, cache: &Path) -> bool {
    let listed = library_path.is_some_and(|path| std::env::split_paths(path).any(|dir| dir.join(name).is_file()));
    let cached = fs::read(cache).is_ok_and(|cache| cache.windows(name.len()).any(|bytes| bytes == name.as_bytes()));
    listed || cached || ["/lib", "/usr/lib", "/lib64", "/usr/lib64", "/usr/lib/x86_64-linux-gnu"].iter().any(|dir| Path::new(dir).join(name).is_file())
}

/// The files Parakeet runs from on this machine: its engine build and the model the dropdown names.
pub fn parakeet_assets(runtime: OnnxFlavour, variant: Option<&str>) -> Result<[&'static str; 2]> {
    let build = parakeet_build(runtime)?;
    Ok([build.dir(), parakeet_model_asset(variant)])
}

pub fn asset(id: &str) -> Option<&'static Asset> {
    assets().into_iter().find(|asset| asset.id == id)
}

#[derive(Debug, Clone, Serialize)]
pub struct SyncStatus {
    pub enabled: bool,
    pub provider: AsrProvider,
    pub root: String,
    /// True when the selected provider can actually run right now.
    pub ready: bool,
    pub whisper_binary: Option<String>,
    pub whisper_model: Option<String>,
    pub openrouter_model: Option<String>,
    /// What the recogniser runs on, so the page that downloads it can show the
    /// same choice that decides which files it fetches.
    pub runtime: OnnxFlavour,
    pub installed_models: Vec<String>,
    pub assets: Vec<crate::downloads::AssetStatus>,
    pub active_download: Option<crate::downloads::DownloadProgress>,
    /// The recogniser's engine was updated while this process holds the earlier one: the new one runs from the next
    /// start of the studio.
    pub restart_to_apply: bool,
}

pub struct LyricsSync {
    downloader: Downloader,
    catalogue: fn() -> Vec<&'static Asset>,
    /// Where the music engine's CUDA libraries are, which transcribe.cpp's CUDA builds import: its cuBLAS folder, and
    /// its own folder with CUDA 12's runtime.
    cuda_libraries: std::sync::OnceLock<Vec<PathBuf>>,
    /// audio.cpp's server shared by the local recognisers and the tools' models.
    acpp: std::sync::OnceLock<std::sync::Arc<crate::acpp::Acpp>>,
}

impl LyricsSync {
    pub fn new(data_root: &Path) -> Self {
        Self {
            downloader: Downloader::new(data_root.join("karaoke")),
            catalogue: assets,
            cuda_libraries: std::sync::OnceLock::new(),
            acpp: std::sync::OnceLock::new(),
        }
    }

    /// The folders of the CUDA libraries the music engine runs on: transcribe.cpp's CUDA builds take links to them.
    pub fn set_cuda_libraries(&self, folders: Vec<PathBuf>) {
        self.cuda_libraries.set(folders).ok();
    }

    /// Windows looks for a library's imports beside it: a CUDA build gets links to the engine's libraries of its CUDA
    /// - cuBLAS 13, or cuBLAS 12 and CUDA 12's runtime - no copies, unless the files are on PATH already.
    fn link_tcpp_cuda(&self, engine_dir: &Path, build: dub_tcpp::Build) -> Result<()> {
        if !cfg!(windows) {
            return Ok(());
        }
        let (libraries, cuda): (&[&str], u32) = match build {
            dub_tcpp::Build::Cuda => (&crate::engine_runtime::CUDA13_LIBRARIES, 13),
            dub_tcpp::Build::Cuda12 => (&[crate::engine_runtime::CUDA12_LIBRARIES[0], crate::engine_runtime::CUDA12_LIBRARIES[1], "cudart64_12.dll"], 12),
            dub_tcpp::Build::Vulkan | dub_tcpp::Build::Cpu => return Ok(()),
        };
        let on_path = |name: &str| std::env::var_os("PATH").is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join(name).is_file()));
        for name in libraries {
            let target = engine_dir.join(name);
            if target.is_file() || on_path(name) {
                continue;
            }
            let source = self.cuda_libraries.get().into_iter().flatten().map(|folder| folder.join(name)).find(|source| source.is_file());
            let Some(source) = source else {
                bail!("transcribe.cpp on the card needs {name}, which comes with the music engine's CUDA {cuda} runtime: download it in Settings - Local engine, or choose the processor");
            };
            if fs::hard_link(&source, &target).is_err() {
                fs::copy(&source, &target).with_context(|| format!("copy {} beside transcribe.cpp", source.display()))?;
            }
        }
        Ok(())
    }

    pub fn downloader(&self) -> &Downloader {
        &self.downloader
    }

    /// audio.cpp's server of the studio; set once at start.
    pub fn set_acpp(&self, acpp: std::sync::Arc<crate::acpp::Acpp>) {
        self.acpp.set(acpp).ok();
    }

    fn acpp(&self) -> Result<&crate::acpp::Acpp> {
        self.acpp.get().map(std::sync::Arc::as_ref).ok_or_else(|| anyhow!("audio.cpp's server is not set up"))
    }

    /// Every file of CrisperWhisper is on disk.
    pub fn crisper_model_ready(&self) -> bool {
        self.whisper_model_ready(None)
    }

    pub fn whisper_model_ready(&self, model: Option<&str>) -> bool {
        if !self.pinned(&whisper_assets(model)) {
            return false;
        }
        if model != Some(QWEN_ASR) {
            return true;
        }
        let asr = self.downloader.root().join(QWEN_ASR_PATH);
        let aligner = self.downloader.root().join(QWEN_ALIGNER_PATH);
        let nonempty_gguf = |path: &Path| {
            path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("gguf"))
                && path.metadata().is_ok_and(|file| file.is_file() && file.len() > 0)
        };
        nonempty_gguf(&asr) && nonempty_gguf(&aligner)
            && matches!(same_file::is_same_file(&asr, &aligner), Ok(false))
    }

    /// CrisperWhisper runs here: every file of the model, and the audio.cpp server of the build `runtime` runs on.
    pub fn crisper_ready(&self, runtime: OnnxFlavour) -> bool {
        self.whisper_ready(runtime, None)
    }

    pub fn whisper_ready(&self, runtime: OnnxFlavour, model: Option<&str>) -> bool {
        self.whisper_model_ready(model) && self.acpp.get().is_some_and(|acpp| crate::acpp::build_for_runtime(runtime).is_ok_and(|build| acpp.installed(build)))
    }

    fn with_whisper<T>(
        &self,
        runtime: OnnxFlavour,
        model: Option<&str>,
        cancel: &AtomicBool,
        work: impl FnOnce(&acpp_server::Server) -> Result<T>,
    ) -> Result<T> {
        let qwen = model == Some(QWEN_ASR);
        if qwen {
            ensure!(self.whisper_model_ready(model), "Qwen3 ASR requires both {QWEN_ASR} and {QWEN_ALIGNER}: download them in Settings - Models");
        }
        let build = crate::acpp::build_for_runtime(runtime)?;
        let (name, entry) = if qwen {
            ("Qwen3 ASR", self.qwen_entry()?)
        } else {
            ensure!(self.crisper_model_ready(), "CrisperWhisper is not completely downloaded into {}: download it in Settings - Models", self.downloader.root().join(CRISPERWHISPER_DIR).display());
            ("CrisperWhisper", self.crisper_entry())
        };
        let acpp = self.acpp()?;
        ensure!(acpp.installed(build), "{name}: audio.cpp {build:?} runtime or its libraries are missing. Check Models and engines.");
        acpp.with_server(build, entry, &|| cancel.load(Ordering::Relaxed), work)
    }

    /// CrisperWhisper as audio.cpp's server carries it.
    fn crisper_entry(&self) -> acpp_server::ModelEntry {
        acpp_server::ModelEntry::crisperwhisper(CRISPERWHISPER, &self.downloader.root().join(CRISPERWHISPER_DIR))
    }

    fn qwen_entry(&self) -> Result<acpp_server::ModelEntry> {
        let root = std::path::absolute(self.downloader.root())?;
        let aligner = root.join(QWEN_ALIGNER_PATH);
        let mut session_options = serde_json::Map::new();
        session_options.insert("qwen3_asr.forced_aligner_path".into(), aligner.to_str().context("invalid Qwen3 aligner path")?.into());
        let mut default_request_options = serde_json::Map::new();
        default_request_options.insert("return_timestamps".into(), true.into());
        default_request_options.insert("audio_chunk_mode".into(), "fixed".into());
        default_request_options.insert("clamp_timestamps_to_audio".into(), true.into());
        Ok(acpp_server::ModelEntry {
            id: QWEN_ASR.into(),
            family: "qwen3_asr".into(),
            path: root.join(QWEN_ASR_PATH),
            task: "asr".into(),
            mode: acpp_server::Mode::Offline,
            load_options: serde_json::Map::new(),
            session_options,
            default_request_options,
            busy_timeout_ms: None,
            output_rate: None,
        })
    }

    /// Registers CrisperWhisper with audio.cpp's server at start, beside the stems' and MIDI's models.
    pub fn register_crisper(&self) {
        if let Some(acpp) = self.acpp.get() {
            acpp.register(self.crisper_entry());
        }
    }

    /// The words CrisperWhisper hears in one track, each with the second it starts, on `runtime`'s build of the
    /// audio.cpp server; the server leaves the card afterwards when nothing else runs on it.
    pub fn crisper_words(&self, runtime: OnnxFlavour, audio: &Path, language: Option<&str>) -> Result<Vec<(f64, String)>> {
        self.whisper_words(runtime, None, audio, language)
    }

    pub fn whisper_words(&self, runtime: OnnxFlavour, model: Option<&str>, audio: &Path, language: Option<&str>) -> Result<Vec<(f64, String)>> {
        self.with_whisper(runtime, model, &AtomicBool::new(false), |server| self.whisper_transcribe(server, model, audio, language))
    }

    fn whisper_transcribe(&self, server: &acpp_server::Server, model: Option<&str>, audio: &Path, language: Option<&str>) -> Result<Vec<(f64, String)>> {
        let work = self.downloader.root().join("work");
        fs::create_dir_all(&work).with_context(|| format!("create {}", work.display()))?;
        let temp = tempfile::Builder::new().prefix("sync-").tempdir_in(&work)?;
        let request = whisper_request(model, temp.path().join("samples.wav"), language)?;
        crate::audio_pcm::write_wav16k_mono(audio, &request.wav)
            .with_context(|| format!("decode {} for recognition", audio.display()))?;
        let name = if model == Some(QWEN_ASR) { "Qwen3 ASR" } else { "CrisperWhisper" };
        let transcript = server.transcribe_details(&request).map_err(|error| anyhow!("{name}: {error}"))?;
        whisper_transcript_words(&request.model, &transcript)
    }

    pub fn installed_models(&self) -> Vec<&'static Asset> {
        (self.catalogue)()
            .into_iter()
            .filter(|asset| asset.kind == AssetKind::Model && self.downloader.is_installed(asset))
            .collect()
    }

    /// Parakeet runs here: this machine's engine build and the model the dropdown names are on disk.
    pub fn parakeet_ready(&self, runtime: OnnxFlavour, model: Option<&str>) -> bool {
        parakeet_assets(runtime, model).is_ok_and(|wanted| {
            wanted.iter().all(|id| asset(id).is_some_and(|asset| self.downloader.is_installed(asset)))
        })
    }

    /// Any Parakeet whole on disk, whichever build and variant.
    pub fn parakeet_any_ready(&self) -> bool {
        let installed = |id: &str| asset(id).is_some_and(|asset| self.downloader.is_installed(asset));
        dub_tcpp::Build::ALL.iter().any(|build| installed(build.dir())) && [PARAKEET_V3, PARAKEET_ULTRA].iter().any(|id| installed(id))
    }

    /// A Parakeet whole on disk for this machine's build, v3 first: the dropdown id to choose when the one chosen is
    /// not there.
    pub fn installed_parakeet(&self, runtime: OnnxFlavour) -> Option<&'static str> {
        [PARAKEET_V3, PARAKEET_ULTRA].into_iter().find(|model| self.parakeet_ready(runtime, Some(model)))
    }

    /// The loaded Parakeet of this machine's build and the dropdown's model: one load serves every track of a run;
    /// the run unloads it after, so the card is the music engine's again.
    fn load_parakeet(&self, build: dub_tcpp::Build, variant: Option<&str>) -> Result<(std::sync::Arc<std::sync::Mutex<dub_tcpp::TcppAsr>>, &'static dub_tcpp::Model)> {
        let root = self.downloader.root().join("models");
        let model = parakeet_model(variant);
        let engine = self.downloader.runtime_dir(build.dir());
        self.link_tcpp_cuda(&engine, build)?;
        let asr = dub_tcpp::shared(&engine, &dub_tcpp::model_path(&root, model)).map_err(|error| anyhow!("load Parakeet: {error}"))?;
        // the library stays in the process until it ends: an install over it is used from the next start
        if let Some(record) = self.engine_record(build).and_then(|record| crate::install_record::read(&record)) {
            loaded_engines().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).entry(build.dir()).or_insert(record.url);
        }
        Ok((asr, model))
    }

    /// The install record of a transcribe.cpp build's archive.
    fn engine_record(&self, build: dub_tcpp::Build) -> Option<PathBuf> {
        TRANSCRIBE.iter().find(|asset| asset.unzip_into == Some(build.dir())).map(|asset| self.downloader.record_of(asset))
    }

    /// A transcribe.cpp build this process has loaded whose files on disk are now another release's: the process keeps
    /// the one it loaded (a loaded build is never unloaded), so the new one runs from the next start of the studio.
    pub fn restart_to_apply(&self) -> bool {
        let loaded = loaded_engines().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
        dub_tcpp::Build::ALL.iter().any(|build| {
            loaded.get(build.dir()).is_some_and(|url| {
                self.engine_record(*build).and_then(|record| crate::install_record::read(&record)).is_some_and(|now| now.url != *url)
            })
        })
    }

    /// `ort` loads this at run time; linking it would tie the build to one
    /// toolchain and one machine's libraries. The processor build at today's
    /// pin: an earlier one left on disk is not loaded.
    pub fn onnxruntime_library(&self) -> Option<PathBuf> {
        let cpu = self.downloader.runtime_dir("onnx").join(libraries::ORT);
        (cpu.is_file() && self.pinned(&["onnxruntime"])).then_some(cpu)
    }

    /// Whether every one of these downloads is installed at today's pin.
    fn pinned(&self, ids: &[&str]) -> bool {
        let catalogue = (self.catalogue)();
        ids.iter().all(|id| {
            catalogue.iter().copied().find(|asset| asset.id == *id).is_some_and(|asset| self.downloader.is_installed(asset))
        })
    }

    /// Binds `ort` to the studio's processor runtime - once per process, before
    /// anything touches `ort`, or it binds to whatever `onnxruntime.dll` the
    /// system happens to have. Every piece of work on ONNX asks here first. The
    /// library is loaded here, not on first use: one this process cannot load
    /// (another system's build, a signature macOS refuses) is then an error of
    /// the work that needed it, where `ort` would panic and stay unusable until
    /// the studio restarts.
    pub fn bind_ort(&self) -> Result<()> {
        static BOUND: std::sync::OnceLock<()> = std::sync::OnceLock::new();
        if BOUND.get().is_some() {
            return Ok(());
        }
        let library = self.onnxruntime_library().ok_or_else(|| anyhow!("the ONNX Runtime library is not installed"))?;
        point_ort_at(&library);
        // the process's one environment, telemetry off, over the library pointed at above
        dub_core::runtime::ort_env().map_err(|error| anyhow!(error))?;
        BOUND.get_or_init(|| ());
        Ok(())
    }

    pub async fn status(&self, config: &LyricsSyncConfig) -> SyncStatus {
        let whisper_binary = self.acpp.get().and_then(|acpp| crate::acpp::build_for_runtime(config.runtime).ok().map(|build| acpp.exe(build))).filter(|exe| exe.is_file());
        let ready = match config.provider {
            AsrProvider::None => false,
            AsrProvider::Whisper => self.whisper_ready(config.runtime, config.whisper_model.as_deref()),
            AsrProvider::Parakeet => self.parakeet_ready(config.runtime, config.whisper_model.as_deref()),
            AsrProvider::OpenRouter => config.openrouter_model.as_deref().is_some_and(|model| !model.trim().is_empty()),
        };
        SyncStatus {
            enabled: config.enabled,
            provider: config.provider,
            runtime: config.runtime,
            root: self.downloader.root().display().to_string(),
            ready: config.enabled && ready,
            whisper_binary: whisper_binary.map(|path| path.display().to_string()),
            whisper_model: config.whisper_model.clone(),
            openrouter_model: config.openrouter_model.clone(),
            installed_models: self.installed_models().iter().map(|asset| asset.id.to_string()).collect(),
            assets: self.downloader.status_of(&(self.catalogue)().into_iter().copied().collect::<Vec<Asset>>()),
            active_download: self.downloader.active_for("karaoke").await,
            restart_to_apply: self.restart_to_apply(),
        }
    }

    /// Returns the words Parakeet hears, each with the second it starts.
    pub fn parakeet_words(&self, runtime: OnnxFlavour, variant: Option<&str>, audio: &Path, language: Option<&str>) -> Result<Vec<(f64, String)>> {
        let mut words = None;
        self.parakeet_many(runtime, variant, &[audio], language, &mut |_, result| words = Some(result), &AtomicBool::new(false))?;
        words.context("karaoke.parakeet-worker: no result for the requested track")?
    }

    fn parakeet_many(
        &self,
        runtime: OnnxFlavour,
        variant: Option<&str>,
        audio: &[impl AsRef<Path>],
        language: Option<&str>,
        heard: &mut dyn FnMut(usize, Result<Vec<(f64, String)>>),
        cancel: &AtomicBool,
    ) -> Result<()> {
        let target = parakeet_target(runtime)?;
        if target.worker_device.is_some() {
            return self.parakeet_in_worker(&target, parakeet_model(variant), audio, language, heard, cancel)
                .map_err(|error| anyhow!("karaoke.parakeet-worker: {error:#}"));
        }
        let (asr, model) = self.load_parakeet(target.build, variant)?;
        for (index, path) in audio.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            heard(index, parakeet_transcribe(&asr, model, path.as_ref(), language));
        }
        drop(asr);
        dub_tcpp::unload();
        Ok(())
    }

    fn parakeet_in_worker(
        &self,
        target: &ParakeetTarget,
        model: &dub_tcpp::Model,
        audio: &[impl AsRef<Path>],
        language: Option<&str>,
        heard: &mut dyn FnMut(usize, Result<Vec<(f64, String)>>),
        cancel: &AtomicBool,
    ) -> Result<()> {
        static WORKER: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _worker = WORKER.lock().expect("Parakeet worker lock poisoned");
        if audio.is_empty() || cancel.load(Ordering::Relaxed) {
            return Ok(());
        }

        let exe = std::env::current_exe()?;
        let mut command = target.worker_command(&exe).context("the worker has no selected device")?;
        let engine = self.downloader.runtime_dir(target.build.dir());
        self.link_tcpp_cuda(&engine, target.build)?;
        let weights = dub_tcpp::model_path(&self.downloader.root().join("models"), model);
        let language = language.filter(|language| dub_tcpp::knows(model, language)).unwrap_or("");
        let work = tempfile::tempdir()?;
        // Native logs share stdout and stderr, so neither can carry the reply.
        let input = work.path().join("samples.wav");
        let reply = work.path().join("reply.json");
        let log = work.path().join("worker.log");
        let log_file = File::create(&log)?;
        command.args([engine.as_os_str(), weights.as_os_str(), work.path().as_os_str(), language.as_ref()])
            .stdin(Stdio::piped()).stdout(log_file.try_clone()?).stderr(log_file);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        let mut child = music_core::process::spawn_dying_with_parent(command)
            .with_context(|| format!("start Parakeet worker at {}", exe.display()))?;
        music_core::process::adopt(&child);
        let mut requests = child.stdin.take().expect("the worker's stdin is piped");

        let run = (|| -> Result<()> {
            for (index, path) in audio.iter().enumerate() {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                let path = path.as_ref();
                let samples = match crate::audio_pcm::decode_mono_16k(path).with_context(|| format!("decode {} for recognition", path.display())) {
                    Ok(samples) => samples,
                    Err(error) => {
                        heard(index, Err(error));
                        continue;
                    }
                };
                let mut wav = hound::WavWriter::create(&input, hound::WavSpec {
                    channels: 1, sample_rate: 16_000, bits_per_sample: 32, sample_format: hound::SampleFormat::Float,
                })?;
                for sample in samples {
                    wav.write_sample(sample)?;
                }
                wav.finalize()?;
                requests.write_all(b"\n").context("send a request to the Parakeet worker")?;
                loop {
                    if cancel.load(Ordering::Relaxed) {
                        return Ok(());
                    }
                    if let Some(status) = child.try_wait()? {
                        bail!("Parakeet worker exited before replying: {status}");
                    }
                    if reply.try_exists()? {
                        let result: std::result::Result<Vec<(f64, String)>, String> =
                            serde_json::from_reader(BufReader::new(File::open(&reply)?))?;
                        fs::remove_file(&reply)?;
                        heard(index, result.map_err(|error| anyhow!("Parakeet transcription failed: {error}")).and_then(parakeet_heard));
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
            Ok(())
        })();

        drop(requests);
        let cancelled = cancel.load(Ordering::Relaxed);
        let stopping = (cancelled || run.is_err()) && child.try_wait()?.is_none();
        if stopping {
            child.kill().context("stop the Parakeet worker")?;
        }
        let status = child.wait()?;
        if !status.success() && !cancelled && !stopping {
            let log = fs::read(&log).context("read the Parakeet worker log")?;
            bail!("Parakeet worker exited with {status}: {}", String::from_utf8_lossy(&log).trim());
        }
        run
    }

    /// The words of several tracks from one load of the recogniser: Parakeet
    /// loaded once and run over each, Whisper started once with every file.
    /// `heard` gets each track's answer, with its index, the moment it is
    /// there, so a long dataset shows its lyrics song by song.
    pub fn words_many(
        &self,
        config: &LyricsSyncConfig,
        audio: &[PathBuf],
        language: Option<&str>,
        heard: &mut dyn FnMut(usize, Result<Vec<(f64, String)>>),
        cancel: &AtomicBool,
    ) -> Recognised {
        let failed = |heard: &mut dyn FnMut(usize, Result<Vec<(f64, String)>>), error: anyhow::Error| {
            for index in 0..audio.len() {
                heard(index, Err(anyhow!("{error:#}")));
            }
        };
        match config.provider {
            AsrProvider::Parakeet => {
                let mut pending = 0;
                let result = self.parakeet_many(config.runtime, config.whisper_model.as_deref(), audio, language, &mut |index, result| {
                    pending = index + 1;
                    heard(index, result);
                }, cancel);
                if let Err(error) = result {
                    for index in pending..audio.len() {
                        heard(index, Err(anyhow!("{error:#}")));
                    }
                }
                Recognised::OnDevice
            }
            AsrProvider::Whisper => {
                if cancel.load(Ordering::Relaxed) {
                    return Recognised::OnDevice;
                }
                // the server ends after the run, so the card is the music engine's between recognitions
                let model = config.whisper_model.as_deref();
                let run = self.with_whisper(config.runtime, model, cancel, |server| {
                    for (index, path) in audio.iter().enumerate() {
                        if cancel.load(Ordering::Relaxed) {
                            break;
                        }
                        heard(index, self.whisper_transcribe(server, model, path, language));
                    }
                    Ok(())
                });
                if let Err(error) = run {
                    if !cancel.load(Ordering::Relaxed) {
                        failed(heard, error);
                    }
                }
                Recognised::OnDevice
            }
            _ => {
                failed(heard, anyhow!("this recogniser does not run on this computer"));
                Recognised::OnDevice
            }
        }
    }

}

/// Groups a word stream into lines: a sentence's end closes its line; a pause
/// between the starts of two words opens a new one, 1.2 s anywhere (a held
/// note is not a pause) or 0.6 s after a comma, except before the word that
/// ends the sentence within 3 s; a line past 48 characters is
/// cut after its last comma, else before its last word. Words of a script
/// written without spaces (Chinese, Japanese) join without them, and the
/// length counts characters either way.
pub fn group_words(words: &[(f64, String)]) -> Vec<(f64, String)> {
    const PAUSE: f64 = 1.2;
    const PAUSE_AFTER_COMMA: f64 = 0.6;
    const HELD_NOTE: f64 = 3.0;

    let mut lines: Vec<(f64, String)> = Vec::new();
    let mut current: Vec<(f64, &str)> = Vec::new();
    for (at, word) in words {
        let word = word.as_str();
        if let Some(&(last_at, last)) = current.last() {
            let after_comma = ends_clause(last) || starts_with_any(word, CLAUSE_ENDS);
            let wait = if after_comma { PAUSE_AFTER_COMMA } else { PAUSE };
            // a word that ends the sentence stays with it however long the note before it was held;
            // punctuation a recogniser hangs at the start of the next word ends the line before it
            let paused = at - last_at > wait && !(ends_sentence(word) && at - last_at < HELD_NOTE);
            if paused || starts_with_any(word, SENTENCE_ENDS) {
                lines.push(joined_line(&std::mem::take(&mut current)));
            }
        }
        current.push((*at, word));
        if ends_sentence(word) {
            lines.push(joined_line(&std::mem::take(&mut current)));
            continue;
        }
        while current.len() > 1 && joined_line(&current).1.chars().count() > LINE_CHARS {
            let before_last = current.len() - 1;
            let cut = current[..before_last].iter().rposition(|(_, word)| ends_clause(word)).map_or(before_last, |index| index + 1);
            lines.push(joined_line(&current[..cut]));
            current.drain(..cut);
        }
    }
    if !current.is_empty() {
        lines.push(joined_line(&current));
    }
    merge_flashing_lines(lines)
}

/// The longest line, in characters, that reads at a glance.
const LINE_CHARS: usize = 48;
const SENTENCE_ENDS: &[char] = &['.', '!', '?', '…', '。', '！', '？'];
const CLAUSE_ENDS: &[char] = &[',', ';', '，', '、', '；'];
const CLOSING_QUOTES: &[char] = &['"', '\'', '»', '”', '’', ')', '」', '』', '）'];

/// Whether a word ends a sentence, a closing quote or bracket after the mark aside.
fn ends_sentence(word: &str) -> bool {
    word.trim_end().trim_end_matches(CLOSING_QUOTES).ends_with(SENTENCE_ENDS)
}

/// Whether a word ends a clause with a comma or its like.
fn ends_clause(word: &str) -> bool {
    word.trim_end().trim_end_matches(CLOSING_QUOTES).ends_with(CLAUSE_ENDS)
}

fn starts_with_any(word: &str, marks: &[char]) -> bool {
    word.trim_start().starts_with(marks)
}

/// Speech Studio's dub_asr::join_text rules, also applied across LRC timing tags.
fn unspaced(c: char) -> bool {
    matches!(c as u32, 0x3040..=0x30ff | 0x31f0..=0x31ff | 0x3000..=0x303f
        | 0x3400..=0x4dbf | 0x4e00..=0x9fff | 0xf900..=0xfaff | 0xff00..=0xffef
        | 0x20000..=0x2fa1f | 0x0e00..=0x0eff | 0x1780..=0x17ff | 0x1000..=0x109f)
}

fn needs_space(left: &str, right: &str) -> bool {
    let (Some(a), Some(b)) = (left.trim_end().chars().next_back(), right.trim_start().chars().next()) else { return false };
    if ",.!?;:)]}%、。，！？；：）」』…".contains(b) { return false; }
    !(unspaced(a) && (unspaced(b) || b.is_ascii_digit())
        || unspaced(b) && (a.is_ascii_digit() || a.is_ascii_punctuation()))
}

/// The words of a line as text, starting at its first word.
fn joined_line(words: &[(f64, &str)]) -> (f64, String) {
    let mut text = String::new();
    for (_, word) in words {
        let word = word.trim();
        if needs_space(&text, word) {
            text.push(' ');
        }
        text.push_str(word);
    }
    (words.first().map_or(0.0, |(at, _)| *at), text)
}

/// ACE Step Studio merged LRC lines that begin less than two seconds apart so
/// they do not flash past unread. Karaoke here follows the same rule, except
/// across the end of a sentence.
fn merge_flashing_lines(lines: Vec<(f64, String)>) -> Vec<(f64, String)> {
    const MIN_DISPLAY_SECONDS: f64 = 2.0;
    let mut merged: Vec<(f64, String)> = Vec::with_capacity(lines.len());
    for (start, text) in lines {
        match merged.last_mut() {
            Some((previous_start, previous_text))
                if start - *previous_start < MIN_DISPLAY_SECONDS
                    && !ends_sentence(previous_text)
                    && previous_text.chars().count() + usize::from(needs_space(previous_text, &text)) + text.chars().count() <= LINE_CHARS =>
            {
                if needs_space(previous_text, &text) {
                    previous_text.push(' ');
                }
                previous_text.push_str(&text);
            }
            _ => merged.push((start, text)),
        }
    }
    merged
}

/// The timed segments in an OpenAI-compatible verbose transcription. A model
/// that answered with plain text yields nothing, and the caller reports that
/// rather than inventing timings.
pub fn segments_from_verbose_json(body: &serde_json::Value) -> Vec<(f64, String)> {
    let mut words = Vec::new();
    if let Some(list) = body.get("words").and_then(|value| value.as_array()) {
        for entry in list {
            let (Some(start), Some(text)) = (entry.get("start").and_then(serde_json::Value::as_f64), entry.get("word").or_else(|| entry.get("text")).and_then(serde_json::Value::as_str)) else {
                continue;
            };
            words.push((start, text.trim().to_string()));
        }
    }
    if !words.is_empty() {
        return group_words(&words);
    }
    let mut segments = Vec::new();
    if let Some(list) = body.get("segments").and_then(|value| value.as_array()) {
        for entry in list {
            let (Some(start), Some(text)) = (entry.get("start").and_then(serde_json::Value::as_f64), entry.get("text").and_then(serde_json::Value::as_str)) else {
                continue;
            };
            segments.push((start, text.trim().to_string()));
        }
    }
    segments
}

/// One written line, with a time for every word in it.
#[derive(Debug, Clone, PartialEq)]
pub struct TimedLine {
    pub start: f64,
    /// The words of the written line, each with the moment it is sung.
    pub words: Vec<(f64, String)>,
}

/// Enhanced LRC - the A2 format every karaoke player understands: a line time
/// followed by a time before each word. Without per-word times a player has
/// nothing to do but sweep the highlight linearly, which drifts away from the
/// singing within a line.
pub fn enhanced_lrc(lines: &[TimedLine]) -> String {
    let mut out = String::new();
    for line in lines {
        if line.words.is_empty() {
            continue;
        }
        out.push_str(&format!("[{}]", stamp(line.start)));
        let mut previous = "";
        for (at, word) in &line.words {
            if needs_space(previous, word) { out.push(' '); }
            out.push_str(&format!("<{}>{}", stamp(*at), word.trim()));
            previous = word;
        }
        out.push('\n');
    }
    out
}

fn stamp(seconds: f64) -> String {
    let total = seconds.max(0.0);
    let minutes = (total as u64) / 60;
    let rest = total - (minutes * 60) as f64;
    format!("{minutes:02}:{rest:05.2}")
}

fn han(c: char) -> bool {
    matches!(c as u32, 0x3400..=0x4dbf | 0x4e00..=0x9fff | 0xf900..=0xfaff | 0x20000..=0x2fa1f | 0x30000..=0x323af)
}

// Mandarin lyrics have no word separators. Keep punctuation on the preceding
// syllable and Latin runs intact, independently of the ASR's token boundaries.
fn lyric_units(text: &str) -> Vec<&str> {
    let mut units = Vec::new();
    for token in text.split_whitespace() {
        let mut from = 0;
        let mut after_han = false;
        for (i, c) in token.char_indices() {
            if i > 0 && (han(c) || (after_han && c.is_alphanumeric())) {
                units.push(&token[from..i]);
                from = i;
            }
            if c.is_alphanumeric() { after_han = han(c); }
        }
        units.push(&token[from..]);
    }
    units
}

fn alignment_units(words: &[(f64, String)]) -> Vec<(f64, String)> {
    let mut result = Vec::with_capacity(words.len());
    for (i, (at, word)) in words.iter().enumerate() {
        if !word.chars().any(han) {
            result.push((*at, normalise(word)));
            continue;
        }
        let units = lyric_units(word);
        // Only the start of a multi-character ASR token is measured.
        let step = if let Some(next) = words.get(i + 1) {
            (next.0 - at).max(0.) / units.len() as f64
        } else if units.len() > 1 {
            // The final ASR token has no end marker. Use a local median
            // rather than stretching a syllable across the preceding pause.
            let mut recent: Vec<_> = words.windows(2).rev().filter_map(|pair| {
                let span = pair[1].0 - pair[0].0;
                (span.is_finite() && span > 0.0)
                    .then(|| span / lyric_units(&pair[0].1).len().max(1) as f64)
            }).take(8).collect();
            recent.sort_unstable_by(f64::total_cmp);
            recent.get(recent.len() / 2).copied().unwrap_or(0.2).clamp(0.06, 0.5)
        } else {
            0.0
        };
        for (j, unit) in units.iter().enumerate() {
            result.push((if j == 0 { *at } else { at + step * j as f64 }, normalise(unit)));
        }
    }
    result
}

/// Puts the track's own lyrics on the recogniser's clock, word by word.
///
/// The line anchoring is the same as before; inside a line each written word
/// takes the time of the recognised word it matches, and words nobody matched
/// are spread across the gap in proportion to their length. That is what makes
/// a karaoke highlight land on the syllable instead of drifting through it.
pub fn align_lyrics_words(words: &[(f64, String)], lyrics: &str) -> Vec<TimedLine> {
    let anchored = align_lyrics(words, lyrics);
    if anchored.is_empty() {
        return Vec::new();
    }
    let heard = alignment_units(words);
    let mut timed: Vec<TimedLine> = Vec::with_capacity(anchored.len());

    for (index, (start, text)) in anchored.iter().enumerate() {
        let end = anchored.get(index + 1).map(|(next, _)| *next).unwrap_or_else(|| {
            // The last line runs to the last thing anyone heard.
            heard.last().map(|(at, _)| *at + 2.0).unwrap_or(start + 4.0)
        });
        let written = lyric_units(text);
        if written.is_empty() {
            continue;
        }

        // The recognised words that fall inside this line's span.
        let inside: Vec<&(f64, String)> = heard.iter().filter(|(at, _)| *at >= *start - 0.01 && *at < end).collect();
        let mut placed: Vec<Option<f64>> = vec![None; written.len()];
        let mut cursor = 0usize;
        for (position, word) in written.iter().enumerate() {
            let expected = normalise(word);
            if expected.is_empty() {
                continue;
            }
            if let Some(found) = inside[cursor..].iter().position(|(_, heard_word)| {
                // Compare by characters, never by bytes: slicing "неон" at a
                // byte index lands inside a letter and panics.
                heard_word == &expected || (expected.chars().count() > 3 && heard_word.starts_with(&stem(&expected)))
            }) {
                placed[position] = Some(inside[cursor + found].0.max(*start));
                cursor += found + 1;
            }
        }

        // Anything unmatched is spread by length across the gap it sits in.
        let mut previous_time = *start;
        let mut position = 0usize;
        while position < written.len() {
            if let Some(at) = placed[position] {
                previous_time = at;
                position += 1;
                continue;
            }
            let gap_start = position;
            while position < written.len() && placed[position].is_none() {
                position += 1;
            }
            let next_time = placed.get(position).copied().flatten().unwrap_or(end);
            // Two tokens may share one frame. Never push a missing word past
            // the next anchor, even when the available interval is under 50 ms.
            let span = (next_time - previous_time).max(0.0);
            let weight: usize = written[gap_start..position].iter().map(|word| word.chars().count().max(1)).sum();
            let mut used = 0usize;
            for offset in gap_start..position {
                let length = written[offset].chars().count().max(1);
                // Centred in its own share of the gap: a word placed exactly on
                // the previous word's time would highlight two words at once.
                let share = (used as f64 + length as f64 / 2.0) / weight as f64;
                placed[offset] = Some(previous_time + span * share);
                used += length;
            }
            previous_time = next_time;
        }

        timed.push(TimedLine {
            start: *start,
            words: written
                .iter()
                .zip(placed)
                .map(|(word, at)| (at.unwrap_or(*start), (*word).to_string()))
                .collect(),
        });
    }
    timed
}

/// Puts the track's own lyrics on the recogniser's clock.
///
/// The words are already known - the model sang what it was given - so the
/// recogniser is used for *timing only*, which is what every karaoke aligner
/// worth the name does. Its text is mistrusted: sung vocals are mis-heard
/// constantly, and printing that back as lyrics is how karaoke ends up
/// showing nonsense. All lines are placed at once by a monotonic alignment
/// that maximises how well they match overall: a line matched greedily to a
/// later repeat of itself would strand every line sung in between, so a line
/// that was not heard clearly is left out and filled in between its
/// neighbours instead. A repeated chorus consumes its occurrences in order.
pub fn align_lyrics(words: &[(f64, String)], lyrics: &str) -> Vec<(f64, String)> {
    if words.is_empty() {
        return Vec::new();
    }
    let (heard_lines, edges) = heard_lines(words, lyrics);
    // A foreign-language transcript is not a clock for the song.
    if heard_lines.iter().all(|(_, at)| at.is_none()) {
        return Vec::new();
    }
    let lines: Vec<&str> = heard_lines.iter().map(|(line, _)| line.as_str()).collect();
    let mut placed: Vec<Option<f64>> = heard_lines.iter().map(|(_, at)| *at).collect();
    interpolate(&lines, &mut placed, &edges);
    lines
        .iter()
        .zip(placed)
        .filter_map(|(line, at)| at.map(|at| (at, (*line).to_string())))
        .collect()
}

/// Every sung line of the lyrics with the moment the recogniser heard it start,
/// or None for a line it did not hear clearly enough to place.
pub fn heard_line_starts(words: &[(f64, String)], lyrics: &str) -> Vec<(String, Option<f64>)> {
    heard_lines(words, lyrics).0
}

/// What the alignment pays for heard words it leaves without a line, as the
/// gap penalty of a sequence alignment: a line placed past a sung stretch the
/// text does not cover costs `per_word` for each word skipped, so leaping over
/// a verse for a line matched only in part costs more than that match brings.
/// `leading` counts the words before the first placed line as well.
#[derive(Debug, Clone, Copy)]
pub struct Gaps {
    pub per_word: f64,
    pub leading: bool,
}

pub const GAPS: Gaps = Gaps { per_word: 0.05, leading: true };

/// The sung lines with the moments they start, and what the recogniser heard outside the placed ones.
fn heard_lines(words: &[(f64, String)], lyrics: &str) -> (Vec<(String, Option<f64>)>, Edges) {
    let lines: Vec<&str> = lyrics
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !(line.starts_with('[') && line.ends_with(']')))
        .collect();
    if lines.is_empty() || words.is_empty() {
        let edges = Edges { before: 0, after: 0, first: 0.0, last: 0.0 };
        return (lines.iter().map(|line| ((*line).to_string(), None)).collect(), edges);
    }

    let heard = alignment_units(words);
    let count = heard.len();
    // How well each line matches when it starts at each recognised word; below
    // the threshold a start is not a candidate at all.
    let spans: Vec<usize> = lines
        .iter()
        .map(|line| lyric_units(line).into_iter().filter(|word| !normalise(word).is_empty()).count())
        .collect();
    let scores: Vec<Vec<f64>> = lines
        .iter()
        .zip(&spans)
        .map(|(line, &span)| {
            let written: String = line.split_whitespace().map(normalise).collect();
            (0..count)
                .map(|start| {
                    if span == 0 {
                        return 0.0;
                    }
                    // A little slack in length, because the recogniser splits
                    // words differently from the page; each window is scored by
                    // what it misses and what it adds, so starting a word early
                    // costs as much as starting a word late.
                    let score = (span.saturating_sub(1).max(1)..=span + 2)
                        .filter(|length| start + length <= count)
                        .map(|length| {
                            let spoken: String = heard[start..start + length].iter().map(|(_, word)| word.as_str()).collect();
                            dice(&written, &spoken)
                        })
                        .fold(0.0, f64::max);
                    if score >= 0.45 { score } else { 0.0 }
                })
                .collect()
        })
        .collect();

    // best[p]: the best (total, sum of placed line numbers, sum of starts) so
    // far with the next line free to start at word p or later. Each line is
    // either placed at some start >= p, which moves p past it, or left out. A
    // clearly recognised line counts the same wherever it is heard best.
    // Between equal totals the earlier lines of the text win - a verse written
    // out more times than the song sings it is heard as its first copies, so
    // the copies past the song stay unplaced - and then the earlier placement:
    // a chorus the model sang twice in a row shows its lines as they are first
    // sung, not where the recogniser heard them best.
    let credit = |score: f64| if score >= 0.7 { 1.0 } else { score };
    // (total, sum of placed line numbers, sum of starts, whether a line is placed yet)
    type Kept = (f64, usize, usize, bool);
    let better = |left: Kept, right: Kept| {
        left.0 > right.0 + 1e-9 || ((left.0 - right.0).abs() <= 1e-9 && (left.1, left.2) < (right.1, right.2))
    };
    let gaps = GAPS;
    let mut best: Vec<Option<Kept>> = vec![None; count + 1];
    best[0] = Some((0.0, 0, 0, false));
    let mut back: Vec<Vec<(usize, Option<usize>)>> = Vec::with_capacity(lines.len());
    for (index, &span) in spans.iter().enumerate() {
        let mut next: Vec<Option<Kept>> = vec![None; count + 1];
        let mut choice = vec![(0usize, None); count + 1];
        for from in 0..=count {
            let Some(so_far) = best[from] else { continue };
            if next[from].is_none_or(|kept| better(so_far, kept)) {
                next[from] = Some(so_far);
                choice[from] = (from, None);
            }
            if span == 0 {
                continue;
            }
            for start in from..count {
                let score = scores[index][start];
                if score <= 0.0 {
                    continue;
                }
                let after = (start + span).min(count);
                let skipped = if so_far.3 || gaps.leading { start - from } else { 0 };
                let total = (so_far.0 + credit(score) - gaps.per_word * skipped as f64, so_far.1 + index, so_far.2 + start, true);
                if next[after].is_none_or(|kept| better(total, kept)) {
                    next[after] = Some(total);
                    choice[after] = (from, Some(start));
                }
            }
        }
        best = next;
        back.push(choice);
    }

    let mut starts: Vec<Option<usize>> = vec![None; lines.len()];
    let mut position = (0..=count).fold(0, |kept, candidate| match (best[candidate], best[kept]) {
        (Some(offered), Some(held)) if better(offered, held) => candidate,
        (Some(_), None) => candidate,
        _ => kept,
    });
    for index in (0..lines.len()).rev() {
        let (from, start) = back[index][position];
        starts[index] = start;
        position = from;
    }

    // A clearly recognised line was credited in full, so its start may sit as
    // early as the first word it still matches from - a few sounds the
    // recogniser heard before it count too; settle it where it matches best,
    // between its neighbours and within its own length.
    for index in 0..lines.len() {
        let Some(start) = starts[index] else { continue };
        let floor = starts[..index].iter().rev().flatten().next().map(|previous| previous + 1).unwrap_or(0);
        let ceiling = starts[index + 1..].iter().flatten().next().copied().unwrap_or(count);
        let low = start.saturating_sub(2).max(floor);
        let high = (start + spans[index].max(2)).min(ceiling.saturating_sub(1)).min(count.saturating_sub(1));
        let settled = (low..=high).fold(start, |kept, candidate| if scores[index][candidate] > scores[index][kept] { candidate } else { kept });
        starts[index] = Some(settled);
    }

    // Settling the last anchor can free an exact line at the end. Use it
    // before interpolating: otherwise its words can time an entire unsung outro.
    if let Some(last) = starts.iter().rposition(Option::is_some) {
        let mut next = starts[last].unwrap() + spans[last];
        for index in last + 1..lines.len() {
            let end = next + spans[index];
            if spans[index] == 0 || end > count { break; }
            let expected = lyric_units(lines[index]).into_iter().map(normalise).filter(|s| !s.is_empty());
            if !expected.eq(heard[next..end].iter().map(|(_, word)| word.clone())) { break; }
            starts[index] = Some(next);
            next = end;
        }
    }

    // the words heard before the first placed line and after the last one: an
    // edge gap is timed only when the recogniser heard enough there to sing it
    let first_start = starts.iter().flatten().next().copied().unwrap_or(count);
    let after_last = starts
        .iter()
        .zip(&spans)
        .filter_map(|(start, &span)| start.map(|start| (start + span).min(count)))
        .last()
        .unwrap_or(0);
    let edges = Edges {
        before: first_start,
        after: count - after_last.min(count),
        first: heard.first().map(|(at, _)| *at).unwrap_or(0.0),
        last: heard.last().map(|(at, _)| *at).unwrap_or(0.0),
    };
    (lines.iter().zip(starts).map(|(line, start)| ((*line).to_string(), start.map(|start| heard[start].0))).collect(), edges)
}

/// Lines the recogniser could not place are spread evenly between the ones it
/// could, so a karaoke file has no silent holes. A gap before the first placed
/// line or after the last one is timed only when the recogniser heard at least
/// as many unmatched words there as the gap has lines - a first line sung
/// unclearly keeps its place - and otherwise is not in the song as heard (a
/// text longer than what was sung) and gets no time.
fn interpolate(lines: &[&str], placed: &mut [Option<f64>], edges: &Edges) {
    let mut index = 0;
    while index < lines.len() {
        if placed[index].is_some() {
            index += 1;
            continue;
        }
        let gap_start = index;
        while index < lines.len() && placed[index].is_none() {
            index += 1;
        }
        let gap = index - gap_start;
        let before = gap_start.checked_sub(1).and_then(|previous| placed[previous]);
        let after = placed.get(index).copied().flatten();
        let (from, to, leading) = match (before, after) {
            (Some(before), Some(after)) => (before, after, false),
            (None, Some(after)) if edges.before >= gap => (edges.first, after, true),
            (Some(before), None) if edges.after >= gap => (before, edges.last.max(before), false),
            (None, None) if edges.before >= gap => (edges.first, edges.last, true),
            _ => continue,
        };
        // a leading gap starts at the first word heard; any other one starts after the line before it
        let (offset, steps) = if leading { (0.0, gap as f64) } else { (1.0, (gap + 1) as f64) };
        for (position, slot) in placed[gap_start..index].iter_mut().enumerate() {
            *slot = Some(from + (to - from) * ((position as f64 + offset) / steps));
        }
    }
}

/// What the recogniser heard outside the placed lines: how many words before
/// the first one and after the last one, and the times of the first and last word.
struct Edges {
    before: usize,
    after: usize,
    first: f64,
    last: f64,
}

/// A word without its last character, for tolerating inflected endings.
fn stem(word: &str) -> String {
    let count = word.chars().count();
    word.chars().take(count.saturating_sub(1)).collect()
}

fn normalise(word: &str) -> String {
    word.chars().filter(|character| character.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// The characters two strings share in order, over both their lengths: 1 for
/// the same text, lower for what either one misses or adds.
fn dice(expected: &str, heard: &str) -> f64 {
    let (left, right) = (expected.chars().count(), heard.chars().count());
    if left + right == 0 {
        return 0.0;
    }
    2.0 * similarity(expected, heard) * left as f64 / (left + right) as f64
}

/// How much of the written line the recogniser heard, compared character by
/// character rather than word by word.
///
/// Sung vocals come back mangled - "on the glass" as "arms the grass" - and a
/// word-level comparison scores that as a miss even though the line is plainly
/// the right one. Comparing characters in order tolerates the mangling, which
/// is what character-level aligners do for exactly this reason.
fn similarity(expected: &str, heard: &str) -> f64 {
    if expected.is_empty() || heard.is_empty() {
        return 0.0;
    }
    let left: Vec<char> = expected.chars().collect();
    let right: Vec<char> = heard.chars().collect();
    let mut previous = vec![0usize; right.len() + 1];
    let mut current = vec![0usize; right.len() + 1];
    for l in 0..left.len() {
        for r in 0..right.len() {
            current[r + 1] = if left[l] == right[r] { previous[r] + 1 } else { current[r].max(previous[r + 1]) };
        }
        std::mem::swap(&mut previous, &mut current);
        current.iter_mut().for_each(|value| *value = 0);
    }
    previous[right.len()] as f64 / left.len() as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A model is fetched from a pinned commit: a repository's latest files can be other builds under the same name.
    #[test]
    fn every_model_is_pinned_to_a_commit() {
        for asset in assets().into_iter().filter(|asset| asset.url.contains("huggingface.co/")) {
            assert!(asset.url.contains("/resolve/") && !asset.url.contains("/resolve/main/"), "{} is not pinned", asset.url);
        }
    }

    #[test]
    fn whisper_fillers_are_dropped_and_sung_lines_kept() {
        assert!(is_hallucination(" Субтитры создавал DimaTorzok"));
        assert!(is_hallucination("Продолжение следует..."));
        assert!(is_hallucination("Thanks for watching!"));
        assert!(is_hallucination("ご視聴ありがとうございました"));
        assert!(is_hallucination("ВЕСЕЛАЯ МУЗЫКА"));
        assert!(is_hallucination("[Music]"));
        assert!(is_hallucination(" 1."));
        assert!(!is_hallucination("Если б мне платили каждый раз,"));
        assert!(!is_hallucination("Спасибо, что ты рядом со мной"));
        assert!(!is_hallucination("Поехали!"));
        let word = |text: &str, start: f64| acpp_server::TranscriptWord { text: text.into(), start, end: start + 0.3, confidence: 1.0 };
        let span = |text: &str, start: f64, end: f64| acpp_server::TranscriptSpan { text: text.into(), start, end, confidence: 1.0 };
        let transcript = acpp_server::Transcript {
            text: String::new(),
            language: Some("ru".into()),
            words: vec![word("Субтитры", 1.0), word("Тьма", 5.0), word("во", 5.4), word("мне", 5.6)],
            segments: vec![span(" Субтитры создавал DimaTorzok", 1.0, 2.0), span(" Тьма во мне", 5.0, 6.0)],
        };
        let words = heard_words(&transcript);
        assert_eq!(words.iter().map(|(_, word)| word.as_str()).collect::<Vec<_>>(), ["Тьма", "во", "мне"]);
        assert_eq!(words[0].0, 5.0);
        let touching = acpp_server::Transcript {
            text: String::new(),
            language: Some("ru".into()),
            words: vec![word("Тьма", 5.2), word("во", 5.6)],
            segments: vec![span("[Music]", 0.0, 5.2), span(" Тьма во", 5.2, 6.0)],
        };
        assert_eq!(heard_words(&touching).len(), 2, "the first word of the line after a filler is sung");
        let instant = acpp_server::Transcript {
            text: String::new(),
            language: Some("ru".into()),
            words: vec![word("Тьма", 12.5), word("во", 20.0), word("мне", 40.0)],
            segments: vec![span("[Music]", 12.0, 12.0), span(" Тьма во мне", 12.5, 41.0)],
        };
        assert_eq!(heard_words(&instant).len(), 3, "a filler of no length takes no later word");
    }

    // The releases every runtime download is pinned to.
    const CUBLAS_BUILD: &str = "12.9.2.10";
    const CUDART_BUILD: &str = "12.9.79";
    const CUFFT_BUILD: &str = "11.4.1.4";
    const CUDNN_BUILD: &str = "9.25.0.15";
    const CURAND_BUILD: &str = "10.3.10.19";
    const ONNXRUNTIME_BUILD: &str = "v1.32.0";
    const ONNXRUNTIME_DIRECTML_BUILD: &str = "onnxruntime.directml/1.24.4/";
    const DIRECTML_BUILD: &str = "ai.directml/1.15.4/";

    impl TimedLine {
        fn text(&self) -> String {
            self.words.iter().map(|(_, word)| word.as_str()).collect::<Vec<_>>().join(" ")
        }
    }

    #[test]
    fn words_become_lines_at_pauses_and_never_flash_past() {
        let words = vec![
            (0.0, "neon".into()),
            (0.4, "on".into()),
            (0.8, "the".into()),
            (1.2, "glass".into()),
            // A long pause would start a new line, but it lands inside the two
            // second window ACE used, so it joins the line before it.
            (2.9, "driving".into()),
            (3.3, "home".into()),
            (12.0, "the".into()),
            (12.4, "engine".into()),
            (12.9, "dies".into()),
        ];
        let lines = group_words(&words);
        assert_eq!(
            lines,
            vec![
                (0.0, "neon on the glass".to_string()),
                (2.9, "driving home".to_string()),
                (12.0, "the engine dies".to_string()),
            ]
        );
    }

    fn timed(words: &[(f64, &str)]) -> Vec<(f64, String)> {
        words.iter().map(|(at, word)| (*at, word.to_string())).collect()
    }

    #[test]
    fn a_held_note_does_not_break_a_line() {
        let words = timed(&[(10.0, "Feel"), (10.3, "the"), (10.6, "rhythm"), (11.0, "in"), (11.3, "my"), (12.2, "feet.")]);
        assert_eq!(group_words(&words), vec![(10.0, "Feel the rhythm in my feet.".to_string())]);
        // held past the pause: the word that ends the sentence still stays on its line
        let held = timed(&[(10.0, "Feel"), (10.3, "the"), (10.6, "rhythm"), (11.0, "in"), (11.3, "my"), (13.0, "feet.")]);
        assert_eq!(group_words(&held), vec![(10.0, "Feel the rhythm in my feet.".to_string())]);
    }

    #[test]
    fn a_sentence_end_closes_its_line_even_inside_the_flash_window() {
        let words = timed(&[(20.0, "dancing"), (20.4, "through"), (20.8, "these"), (21.1, "city"), (21.6, "lanes."), (22.2, "Shadows"), (22.6, "moving,"), (23.4, "flashing"), (23.8, "heat.")]);
        assert_eq!(
            group_words(&words),
            vec![(20.0, "dancing through these city lanes.".to_string()), (22.2, "Shadows moving, flashing heat.".to_string())]
        );
    }

    #[test]
    fn a_pause_after_a_comma_is_shorter() {
        let words = timed(&[(0.0, "Take"), (0.3, "my"), (0.6, "hand,"), (1.4, "we'll"), (1.7, "find"), (2.0, "our"), (2.3, "way"), (5.0, "now")]);
        assert_eq!(group_words(&words), vec![(0.0, "Take my hand, we'll find our way".to_string()), (5.0, "now".to_string())]);
        let lines = group_words(&timed(&[(0.0, "Take"), (0.3, "my"), (0.6, "hand,"), (3.0, "we'll"), (3.3, "find")]));
        assert_eq!(lines, vec![(0.0, "Take my hand,".to_string()), (3.0, "we'll find".to_string())]);
    }

    #[test]
    fn a_long_line_without_marks_is_cut_at_a_word() {
        let text = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen";
        let words: Vec<(f64, String)> = text.split(' ').enumerate().map(|(index, word)| (index as f64 * 0.4, word.to_string())).collect();
        let lines = group_words(&words);
        assert!(lines.len() >= 2, "{lines:?}");
        assert!(lines.iter().all(|(_, line)| line.chars().count() <= 48 + "fourteen".len()), "{lines:?}");
        assert_eq!(lines.iter().map(|(_, line)| line.as_str()).collect::<Vec<_>>().join(" "), text);
    }

    #[test]
    fn a_long_line_is_cut_after_its_last_comma() {
        let words = timed(&[(0.0, "Hear"), (0.3, "the"), (0.6, "echoes"), (0.9, "of"), (1.1, "the"), (1.3, "streets,"), (1.6, "whispers"), (1.9, "of"), (2.1, "a"), (2.3, "thousand"), (2.6, "beats"), (2.9, "tonight"), (3.2, "again")]);
        let lines = group_words(&words);
        assert_eq!(lines[0].1, "Hear the echoes of the streets,", "{lines:?}");
        assert_eq!(lines[1].1, "whispers of a thousand beats tonight again", "{lines:?}");
    }

    #[test]
    fn qwen_migration_keeps_the_pair_and_legacy_whisper_stays_crisper() {
        let config: LyricsSyncConfig = serde_json::from_value(serde_json::json!({
            "enabled": true, "provider": "whisper", "whisper_model": "qwen3-asr-06b-q8"
        })).unwrap();
        let config = config.migrated();
        assert_eq!(config.provider, AsrProvider::Whisper);
        assert_eq!(config.whisper_model.as_deref(), Some(QWEN_ASR));
        assert_eq!(whisper_assets(config.whisper_model.as_deref()), ["qwen3-asr-06b-q8", "qwen3-align-06b-q8"]);
        for model in [None, Some(CRISPERWHISPER_MODEL), Some(PARAKEET_V3), Some(QWEN_ALIGNER)] {
            assert_eq!(whisper_assets(model), crisper_assets());
            assert_eq!(whisper_request(model, PathBuf::new(), None).unwrap().model, CRISPERWHISPER);
        }
        let listed = assets();
        let pair: Vec<_> = listed.iter().filter(|asset| matches!(asset.id, QWEN_ASR | QWEN_ALIGNER)).collect();
        if crate::components::asset(QWEN_ASR).is_ok() && crate::components::asset(QWEN_ALIGNER).is_ok() {
            assert_eq!(pair.len(), 2);
            assert_eq!(Path::new(pair[0].relative_path), Path::new(QWEN_ASR_PATH));
            assert_eq!(Path::new(pair[1].relative_path), Path::new(QWEN_ALIGNER_PATH));
        } else {
            assert!(pair.is_empty());
        }
    }

    #[tokio::test]
    async fn qwen_incomplete_pair_cannot_start_single_or_batch_recognition() {
        const ASR: Asset = Asset {
            id: QWEN_ASR,
            label: "Qwen3 ASR",
            kind: AssetKind::Model,
            url: "https://example.invalid/asr.gguf",
            relative_path: QWEN_ASR_PATH,
            bytes: 4,
            unzip_into: None,
            marker: "",
            pick: &[],
            vram_gb: None,
            note: "",
        };
        const ALIGNER: Asset = Asset {
            id: QWEN_ALIGNER,
            label: "Qwen3 Forced Aligner",
            url: "https://example.invalid/aligner.gguf",
            relative_path: QWEN_ALIGNER_PATH,
            ..ASR
        };
        let config = LyricsSyncConfig {
            enabled: true,
            provider: AsrProvider::Whisper,
            whisper_model: Some(QWEN_ASR.into()),
            runtime: OnnxFlavour::Cpu,
            ..Default::default()
        };
        let model = config.whisper_model.as_deref();
        for (missing, present) in [(&ASR, &ALIGNER), (&ALIGNER, &ASR)] {
            let root = tempfile::tempdir().unwrap();
            let mut sync = LyricsSync::new(root.path());
            sync.catalogue = || vec![&ASR, &ALIGNER];
            for asset in (sync.catalogue)() {
                let path = sync.downloader().path_of(asset);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, b"gguf").unwrap();
                assert!(sync.downloader().is_installed(asset));
            }
            assert!(sync.whisper_model_ready(model));
            let path = sync.downloader().path_of(missing);
            fs::write(&path, b"").unwrap();
            assert!(!sync.whisper_model_ready(model), "empty {}", missing.id);

            fs::remove_file(&path).unwrap();
            fs::hard_link(sync.downloader().path_of(present), &path).unwrap();
            assert!(sync.downloader().is_installed(missing));
            assert!(sync.downloader().is_installed(present));
            assert!(!sync.whisper_model_ready(model), "both names refer to the same file");

            fs::remove_file(&path).unwrap();
            assert!(sync.downloader().is_installed(present));
            assert!(!sync.downloader().is_installed(missing));
            assert!(!sync.whisper_model_ready(model), "missing {}", missing.id);
            assert!(!sync.whisper_ready(config.runtime, model));
            let status = sync.status(&config).await;
            assert_eq!(status.whisper_model.as_deref(), model);
            assert_eq!(status.installed_models, [present.id]);
            assert!(!status.ready);
            let tracks = [root.path().join("one.wav"), root.path().join("two.wav")];
            let error = sync.whisper_words(config.runtime, model, &tracks[0], Some("ko")).unwrap_err().to_string();
            assert!(error.contains(QWEN_ASR) && error.contains(QWEN_ALIGNER), "{error}");
            let mut errors = Vec::new();
            let cancel = AtomicBool::new(false);
            sync.words_many(&config, &tracks, Some("ko"), &mut |index, result| {
                errors.push((index, result.unwrap_err().to_string()));
            }, &cancel);
            assert_eq!(errors, [(0, error.clone()), (1, error)]);
            cancel.store(true, Ordering::Relaxed);
            sync.words_many(&config, &tracks, None, &mut |_, _| panic!("cancelled batch"), &cancel);
        }
    }

    #[test]
    fn qwen_offline_profile_requests_word_times_from_the_local_aligner() {
        let root = tempfile::tempdir().unwrap();
        let sync = LyricsSync::new(root.path());
        let entry = sync.qwen_entry().unwrap();
        let models = root.path().join("karaoke/models/qwen3-karaoke");
        assert_eq!(entry.id, QWEN_ASR);
        assert_eq!(entry.family, "qwen3_asr");
        assert_eq!(entry.task, "asr");
        assert!(matches!(entry.mode, acpp_server::Mode::Offline));
        assert_eq!(entry.path, models.join("qwen3-asr-0.6b-q8_0.gguf"));
        let aligner = Path::new(entry.session_options["qwen3_asr.forced_aligner_path"].as_str().unwrap());
        assert!(aligner.is_absolute());
        assert_eq!(aligner, models.join("qwen3-forced-aligner-0.6b-q8_0.gguf"));
        assert!(!entry.session_options.contains_key("vad_model_path"));
        assert_eq!(entry.default_request_options["return_timestamps"], true);
        assert_eq!(entry.default_request_options["audio_chunk_mode"].as_str(), Some("fixed"));
        assert_eq!(entry.default_request_options["clamp_timestamps_to_audio"].as_bool(), Some(true));
        assert!(entry.load_options.is_empty());
        assert!(entry.busy_timeout_ms.is_none() && entry.output_rate.is_none());
    }

    #[test]
    fn qwen_requests_language_names_or_auto_detection() {
        let request = |hint| whisper_request(Some(QWEN_ASR), "song.wav".into(), hint).unwrap();
        for (hint, expected) in [
            ("ko", "Korean"), ("ko-KR", "Korean"), (" Korean ", "Korean"),
            ("en", "English"), ("ru", "Russian"), ("zh", "Chinese"), ("ja", "Japanese"),
        ] {
            let request = request(Some(hint));
            assert_eq!(request.model, QWEN_ASR);
            assert_eq!(request.language.as_deref(), Some(expected));
        }
        for hint in [None, Some(""), Some("auto"), Some("fr")] {
            assert!(request(hint).language.is_none());
        }
    }

    #[test]
    fn qwen_never_turns_plain_text_or_segment_times_into_word_times() {
        let mut transcript = acpp_server::Transcript {
            text: "  ".into(), language: None, words: vec![], segments: vec![],
        };
        assert_eq!(whisper_transcript_words(QWEN_ASR, &transcript).unwrap_err().to_string(), NO_WORDS);
        transcript.text = "노래".into();
        assert_eq!(whisper_transcript_words(QWEN_ASR, &transcript).unwrap_err().to_string(), NO_TIMINGS);
        assert_eq!(whisper_transcript_words(CRISPERWHISPER, &transcript).unwrap_err().to_string(), NO_WORDS);
        transcript.segments.push(acpp_server::TranscriptSpan {
            text: std::mem::take(&mut transcript.text), start: 1.0, end: 3.0, confidence: 1.0,
        });
        assert_eq!(whisper_transcript_words(QWEN_ASR, &transcript).unwrap_err().to_string(), NO_TIMINGS);
        transcript.words.push(acpp_server::TranscriptWord {
            text: "노래".into(), start: 1.75, end: 2.5, confidence: 1.0,
        });
        assert_eq!(whisper_transcript_words(QWEN_ASR, &transcript).unwrap(), timed(&[(1.75, "노래")]));
    }

    #[test]
    fn crisper_uses_the_sung_script_and_honours_an_explicit_override() {
        let lyrics = "[Verse]\n雨停以后我走过长街";
        assert_eq!(song_language(AsrProvider::Whisper, lyrics, None).as_deref(), Some("zh"));
        assert_eq!(song_language(AsrProvider::Whisper, lyrics, Some("ja".into())).as_deref(), Some("ja"));
        assert_eq!(song_language(AsrProvider::Whisper, "Жизнь на реке", None).as_deref(), Some("ru"));
        assert!(song_language(AsrProvider::Whisper, "El sol sale", None).is_none());
        assert!(align_lyrics_words(&timed(&[(1., "I"), (5., "sing")]), lyrics).is_empty());
    }

    #[test]
    fn mandarin_keeps_character_anchors_across_token_boundaries() {
        let words = timed(&[(1., "月光"), (2., "落"), (3., "下"), (5., "我"), (6., "在"), (7., "等"), (8., "你")]);
        let lyrics = "月光落下，\n我在等你。";
        let lines = align_lyrics_words(&words, lyrics);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].words, timed(&[(1., "月"), (1.5, "光"), (2., "落"), (3., "下，")]));
        assert_eq!(lines[1].start, 5.);
        assert!(!enhanced_lrc(&lines).contains(' '));
        assert_eq!(lyric_units("唱ABC再见"), ["唱", "ABC", "再", "见"]);
    }

    #[test]
    fn final_mandarin_token_has_distinct_highlights_without_moving_its_start() {
        let lines = align_lyrics_words(&timed(&[(5.0, "再见")]), "再见");
        assert_eq!(lines[0].words, timed(&[(5.0, "再"), (5.2, "见")]));
        assert_eq!(enhanced_lrc(&lines), "[00:05.00]<00:05.00>再<00:05.20>见\n");

        let single = align_lyrics_words(&timed(&[(5.0, "见")]), "见");
        assert_eq!(single[0].words, timed(&[(5.0, "见")]));
        assert_eq!(enhanced_lrc(&single), "[00:05.00]<00:05.00>见\n");
    }

    #[test]
    fn final_han_spacing_uses_local_cadence_and_keeps_latin_anchors() {
        let heard = timed(&[(1.0, "Blue"), (1.4, "sky"), (4.6, "说"), (5.0, "再见")]);
        let lines = align_lyrics_words(&heard, "Blue sky 说再见");
        assert_eq!(&lines[0].words[..4], &timed(&[(1.0, "Blue"), (1.4, "sky"), (4.6, "说"), (5.0, "再")]));
        assert_eq!(enhanced_lrc(&lines), "[00:01.00]<00:01.00>Blue <00:01.40>sky <00:04.60>说<00:05.00>再<00:05.40>见\n");

        let followed = timed(&[(5.0, "再见"), (5.1, "again")]);
        let units = alignment_units(&followed);
        assert_eq!(units[0].0, 5.0);
        assert!(units[1].0 > 5.0 && units[1].0 < 5.1);
        assert_eq!(units[2], (5.1, "again".into()));
    }

    #[test]
    fn chinese_words_join_without_spaces() {
        let words = timed(&[(0.0, "我"), (0.3, "爱"), (0.6, "你。"), (5.0, "再见")]);
        assert_eq!(group_words(&words), vec![(0.0, "我爱你。".to_string()), (5.0, "再见".to_string())]);
    }

    #[test]
    fn missing_first_word_does_not_push_the_highlight_past_its_neighbour() {
        let words = timed(&[(1.0, "blue"), (1.4, "sky"), (1.6, "tonight")]);
        let lines = align_lyrics_words(&words, "The blue sky tonight");
        assert_eq!(lines.len(), 1);
        assert!(lines[0].words.windows(2).all(|pair| pair[0].0 <= pair[1].0));
    }

    #[test]
    fn speech_spacing_keeps_word_times_in_karaoke() {
        let words = timed(&[(0.0, "第"), (0.2, "2"), (0.4, "夜"), (0.6, "。")]);
        assert_eq!(group_words(&words)[0].1, "第2夜。");
        assert_eq!(enhanced_lrc(&[TimedLine { start: 0.0, words }]),
            "[00:00.00]<00:00.00>第<00:00.20>2<00:00.40>夜<00:00.60>。\n");
        assert_eq!(joined_line(&[(0., "Привет"), (1., ","), (2., "мир")]).1, "Привет, мир");
        assert_eq!(joined_line(&[(0., "รัก"), (1., "เธอ")]).1, "รักเธอ");
    }

    #[test]
    fn a_verbose_transcription_yields_timed_lines_and_plain_text_yields_none() {
        let verbose = serde_json::json!({
            "text": "neon on the glass",
            "segments": [{ "start": 1.5, "text": " neon on the glass" }, { "start": 9.0, "text": "driving home" }]
        });
        assert_eq!(
            segments_from_verbose_json(&verbose),
            vec![(1.5, "neon on the glass".to_string()), (9.0, "driving home".to_string())]
        );
        assert!(segments_from_verbose_json(&serde_json::json!({ "text": "no timings here" })).is_empty());
    }

    #[test]
    fn the_written_lyrics_are_kept_and_only_the_timing_is_borrowed() {
        // What the recogniser heard: two words wrong, as sung vocals go.
        let heard = vec![
            (1.0, "neon".into()),
            (1.4, "arms".into()),   // "on" misheard
            (1.8, "the".into()),
            (2.2, "grass".into()),  // "glass" misheard
            (9.0, "driving".into()),
            (9.6, "home".into()),
        ];
        let lyrics = "[verse]
Neon on the glass
Driving home
";
        let lines = align_lyrics(&heard, lyrics);

        // The user's words, on the recogniser's clock - never the mishearing.
        assert_eq!(lines, vec![(1.0, "Neon on the glass".to_string()), (9.0, "Driving home".to_string())]);
    }

    #[test]
    fn every_word_gets_its_own_time_and_the_file_says_so() {
        let heard = vec![
            (1.0, "neon".into()),
            (1.4, "arms".into()),
            (1.8, "the".into()),
            (2.2, "glass".into()),
            (9.0, "driving".into()),
            (9.6, "home".into()),
        ];
        let lines = align_lyrics_words(&heard, "Neon on the glass
Driving home");
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].text(), "Neon on the glass");
        // "Neon", "the" and "glass" were heard; "on" was not, so it lands
        // between the words either side of it rather than on the line start.
        assert_eq!(lines[0].words[0].0, 1.0);
        assert_eq!(lines[0].words[2].0, 1.8);
        assert_eq!(lines[0].words[3].0, 2.2);
        assert!(lines[0].words[1].0 > 1.0 && lines[0].words[1].0 < 1.8, "got {}", lines[0].words[1].0);

        let lrc = enhanced_lrc(&lines);
        assert!(lrc.starts_with("[00:01.00]<00:01.00>Neon <"), "{lrc}");
        assert!(lrc.contains("<00:09.00>Driving <00:09.60>home"), "{lrc}");
    }

    #[test]
    fn russian_lyrics_align_without_slicing_a_letter_in_half() {
        let heard = vec![
            (1.0, "неон".into()),
            (1.5, "дрожит".into()),
            (2.0, "на".into()),
            (2.4, "коже".into()),
        ];
        let lines = align_lyrics_words(&heard, "Неон дрожит на мокрой коже");
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].words.len(), 5);
        assert_eq!(lines[0].words[0].0, 1.0);
        assert_eq!(lines[0].words[1].0, 1.5);
        assert!(enhanced_lrc(&lines).contains("<00:01.50>дрожит"));
    }

    #[test]
    fn a_line_nobody_could_place_is_filled_in_between_its_neighbours() {
        let heard = vec![(0.0, "first".into()), (10.0, "third".into())];
        let lines = align_lyrics(&heard, "First
Something entirely unheard
Third");
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0].0, 0.0);
        assert!(lines[1].0 > 0.0 && lines[1].0 < 10.0, "the middle line got {}", lines[1].0);
        assert_eq!(lines[2].0, 10.0);
    }

    /// A text that repeats its verse more times than the song sings it: the sung lines get their own times from the
    /// first copies, and the copies past the song get no time at all instead of one shared point.
    #[test]
    fn a_text_longer_than_the_song_times_only_what_was_sung() {
        let verse = ["neon fades along the lane", "footsteps keep the time of rain", "fold the night and leave it here", "morning has a sky to clear"];
        let lyrics = (0..4).flat_map(|_| verse.iter()).copied().collect::<Vec<_>>().join("\n");
        // the song sings the verse once and a half
        let mut words: Vec<(f64, String)> = Vec::new();
        let mut at = 10.0;
        for line in verse.iter().chain(&verse[..2]) {
            for word in line.split_whitespace() {
                words.push((at, word.to_string()));
                at += 0.5;
            }
            at += 1.0;
        }
        let lines = align_lyrics(&words, &lyrics);
        assert_eq!(lines.len(), 6, "only the sung lines are timed: {lines:?}");
        assert!(lines.windows(2).all(|pair| pair[0].0 < pair[1].0), "every sung line has its own time: {lines:?}");
        assert_eq!(lines[0].0, 10.0);
        let timed = align_lyrics_words(&words, &lyrics);
        assert_eq!(timed.len(), 6);
    }

    /// A first line the recogniser heard but could not match keeps its place, from the first word heard.
    #[test]
    fn a_first_line_heard_unclearly_starts_at_the_first_word() {
        let lyrics = "Neon fades along the lane\nFootsteps keep the time of rain\nFold the night and leave it here";
        let mut words: Vec<(f64, String)> = vec![(5.0, "mmm".into()), (5.6, "ahh".into()), (6.2, "ooh".into())];
        let mut at = 10.0;
        for line in ["footsteps keep the time of rain", "fold the night and leave it here"] {
            for word in line.split_whitespace() {
                words.push((at, word.to_string()));
                at += 0.5;
            }
            at += 1.0;
        }
        let lines = align_lyrics(&words, lyrics);
        assert_eq!(lines.len(), 3, "{lines:?}");
        assert_eq!((lines[0].0, lines[0].1.as_str()), (5.0, "Neon fades along the lane"));
        assert_eq!(lines[1].0, 10.0, "{lines:?}");
    }

    /// Lines past the song stay without a time when nothing was heard after the last sung line, and when what was
    /// heard there is fewer words than the lines.
    #[test]
    fn last_sung_chorus_line_does_not_time_an_unsung_outro() {
        let lyrics = "Я слышу, как ты дышишь, а не дождь.\nНе глуши мотор, я ещё не всё сказала.\nПусть горят огни пустого вокзала.\nМы с тобой молчали сорок остановок.\nНе глуши мотор, давай начнём по новой.\nНе глуши мотор.";
        let words: Vec<_> = lyrics.lines().take(3).flat_map(str::split_whitespace)
            .enumerate().map(|(i, word)| (i as f64, word.to_owned())).collect();
        let starts = heard_line_starts(&words, lyrics);
        assert_eq!(starts[2].1, Some(16.));
        assert!(starts[3..].iter().all(|line| line.1.is_none()));
        assert_eq!(align_lyrics(&words, lyrics).len(), 3);
    }

    #[test]
    fn lines_past_the_song_get_no_time_from_a_few_stray_words() {
        let sung = "neon fades along the lane";
        let lyrics = std::iter::once(sung.to_string()).chain((0..68).map(|line| format!("extra line number {line} of the text"))).collect::<Vec<_>>().join("\n");
        let mut words: Vec<(f64, String)> = sung.split_whitespace().enumerate().map(|(index, word)| (10.0 + index as f64 * 0.5, word.to_string())).collect();
        assert_eq!(align_lyrics(&words, &lyrics).len(), 1, "no words after the sung line");
        words.push((20.0, "yeah".into()));
        words.push((21.0, "oh".into()));
        assert_eq!(align_lyrics(&words, &lyrics).len(), 1, "two stray words do not time 68 lines");
    }

    #[test]
    fn a_verse_whose_first_line_is_not_sung_stays_on_its_first_performance() {
        // what Parakeet heard in en-A, a song that sings its verse twice, against a text whose first line it never sings
        let words: Vec<(f64, String)> = include_str!("testdata/en-A-words.txt")
            .lines()
            .filter_map(|line| line.strip_prefix("W "))
            .filter_map(|rest| {
                let mut parts = rest.trim().splitn(2, ' ');
                Some((parts.next()?.parse().ok()?, parts.next()?.trim().to_string()))
            })
            .collect();
        assert_eq!(words.len(), 150);
        let lines = align_lyrics(&words, include_str!("testdata/en-A-first-line-changed.txt"));
        let starts: Vec<f64> = lines.iter().map(|(at, _)| *at).collect();
        assert_eq!(starts, vec![11.76, 14.48, 17.28, 19.84, 22.88, 25.68], "{lines:?}");
        assert_eq!(lines[1].1, "Footsteps keep the time of rain");
    }

/// Karaoke's engine loaded in this process and installed over: the record says the new release, the process keeps
    /// the one it loaded, and the window is told it runs from the next start; a file of the record gone from the
    /// folder makes the install not done.
    #[test]
    fn an_engine_installed_over_the_loaded_one_waits_for_a_restart_and_must_be_whole() {
        let root = tempfile::tempdir().unwrap();
        let sync = LyricsSync::new(root.path());
        let build = dub_tcpp::Build::Cpu;
        let asset = TRANSCRIBE.iter().find(|asset| asset.unzip_into == Some(build.dir())).expect("the processor build");
        let dir = sync.downloader.runtime_dir(build.dir());
        std::fs::create_dir_all(&dir).unwrap();
        let mut files = vec![dir.join(dub_tcpp::LIBRARY), dir.join("ggml-cpu-alderlake.dll")];
        for (name, _) in crate::pin_sha::runtime_libraries(asset.url) {
            let file = dir.join(name);
            if !files.contains(&file) { files.push(file); }
        }
        for file in &files {
            std::fs::write(file, b"x").unwrap();
        }
        let record = sync.downloader.record_of(asset);
        crate::install_record::write(&record, "https://example.invalid/engine-0.2.0.zip", "", &files, sync.downloader.root()).unwrap();
        loaded_engines().lock().unwrap().insert(build.dir(), "https://example.invalid/engine-0.2.0.zip".into());
        assert!(!sync.restart_to_apply(), "the loaded release is the one on disk");
        crate::install_record::write(&record, asset.url, "", &files, sync.downloader.root()).unwrap();
        assert!(sync.restart_to_apply(), "today's release is on disk, the process holds the earlier one");
        assert!(sync.downloader.is_installed(asset));
        std::fs::remove_file(&files[1]).unwrap();
        assert!(!sync.downloader.is_installed(asset), "a file of the record is missing: not installed");
        loaded_engines().lock().unwrap().remove(build.dir());
    }

    #[test]
    fn every_runtime_is_pinned_and_every_asset_is_distinct() {
        let all = assets();
        for entry in &all {
            assert!(entry.bytes > 0, "{} has no size", entry.id);
            assert!(entry.url.starts_with("https://"), "{} is not fetched over https", entry.id);
            assert_eq!(all.iter().filter(|other| other.id == entry.id).count(), 1);
            if entry.kind == AssetKind::Runtime {
                // Every runtime is pinned to an exact release, so a working setup keeps working; NVIDIA's libraries
                // by their own version in the archive name.
                let pinned = entry.url.contains(ONNXRUNTIME_BUILD)
                    || entry.url.contains(ONNXRUNTIME_DIRECTML_BUILD)
                    || entry.url.contains(DIRECTML_BUILD)
                    || entry.url.contains(CUBLAS_BUILD)
                    || entry.url.contains(CUDART_BUILD)
                    || entry.url.contains(CUDNN_BUILD)
                    || entry.url.contains(CUFFT_BUILD)
                    || entry.url.contains(CURAND_BUILD)
                    || [dub_tcpp::Build::Cpu, dub_tcpp::Build::Cuda, dub_tcpp::Build::Cuda12, dub_tcpp::Build::Vulkan]
                        .iter().map(|build| build.download())
                        .any(|package| package.url == entry.url && crate::pin_sha::sha256(entry.url) == Some(package.sha256));
                assert!(pinned, "{} is not pinned to a release", entry.id);
                // a single library is downloaded as it is, not unpacked
                if entry.unzip_into.is_some() {
                    assert!(!entry.marker.is_empty(), "{} has no proof of extraction", entry.id);
                }
            }
        }
    }

    #[test]
    fn karaoke_stays_off_until_a_provider_is_chosen() {
        let mut config = LyricsSyncConfig::default();
        assert!(!config.available());
        config.enabled = true;
        assert!(!config.available());
        config.provider = AsrProvider::Whisper;
        assert!(config.available());
    }

    /// A cuBLAS that arrives in the folder on LD_LIBRARY_PATH while the studio runs is found on the next ask: a
    /// library not found is asked about again, never remembered missing.
    #[test]
    fn a_library_downloaded_after_a_miss_is_found_without_a_restart() {
        let folder = std::env::temp_dir().join(format!("loader-finds-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(&folder).unwrap();
        let name = format!("libstudio-test-{}.so.13", uuid::Uuid::now_v7());
        let path = std::env::join_paths([folder.as_path()]).unwrap();
        let no_cache = folder.join("no-ld.so.cache");
        assert!(!loader_finds(&name, Some(&path), &no_cache));
        fs::write(folder.join(&name), b"x").unwrap();
        assert!(loader_finds(&name, Some(&path), &no_cache));
        assert!(!loader_finds(&name, None, &no_cache), "outside the library path it is not taken for found");
        fs::remove_dir_all(&folder).ok();
    }


    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn parakeet_uses_the_tool_gpu_plan_when_music_runs_on_the_processor() {
        use crate::gpu_plan_fixtures::{UUID, args, env};
        use crate::hardware::{GpuChoice, NvidiaCard};
        use music_engine::yue_server::ComputeBackend::Cpu;
        use std::ffi::OsStr;

        let card = NvidiaCard { index: 1, uuid: UUID.into(), name: "NVIDIA".into(), memory_gb: 8.0 };
        let first = NvidiaCard { index: 0, uuid: "GPU-00000000-0000-0000-0000-000000000001".into(), ..card.clone() };
        let vulkan = crate::VulkanGpu {
            index: 1, identity: UUID.into(), vendor: 0x10de, name: "NVIDIA".into(),
            memory_bytes: 8 << 30, free_memory_bytes: None,
        };
        let exe = Path::new("music-server");
        let all = |_: &str| true;
        for (compute, expected) in [("6.1", dub_tcpp::Build::Cuda12), ("8.9", dub_tcpp::Build::Cuda)] {
            let plan = |cards, selection, uuid: &str| crate::EngineGpuCache::resolve(
                Cpu, selection, Ok(cards), Ok(vec![vulkan.clone()]),
                |identity, _| {
                    assert_eq!(identity, Some(uuid));
                    Ok(format!("{uuid}, {compute}, 590.29, 8192, 6144"))
                },
            );
            let selected = Some(GpuChoice::Uuid(UUID.into()));
            let cache = plan(vec![first.clone(), card.clone()], selected.clone(), UUID);
            assert!(cache.resolved.as_ref().unwrap().resolved_cuda_gpu.is_none());
            let target = parakeet_target_for(&cache, all).unwrap();
            assert_eq!(target.build, expected);
            let command = target.worker_command(exe).unwrap();
            assert_eq!(args(&command), ["--lyrics-worker"]);
            assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), Some(OsStr::new(UUID)));
            assert_eq!(env(&command, "CUDA_DEVICE_ORDER"), Some(OsStr::new("PCI_BUS_ID")));

            let without_cublas = parakeet_target_for(&cache, |_| false).unwrap();
            assert_eq!(without_cublas.build, dub_tcpp::Build::Vulkan);
            let command = without_cublas.worker_command(exe).unwrap();
            assert_eq!(env(&command, "GGML_VK_VISIBLE_DEVICES"), Some(OsStr::new("1")));
            let only_card = plan(vec![card.clone()], selected, UUID);
            let automatic = plan(vec![first.clone(), card.clone()], None, &first.uuid);
            for cache in [only_card, automatic] {
                let target = parakeet_target_for(&cache, all).unwrap();
                assert_eq!(target.build, expected);
                assert!(target.worker_command(exe).is_none());
            }
        }
        let cpu = parakeet_target(OnnxFlavour::Cpu).unwrap();
        assert_eq!(cpu.build, dub_tcpp::Build::Cpu);
        assert!(cpu.worker_command(exe).is_none());
        let mut no_gpu = crate::EngineGpuCache::resolve(Cpu, None, Ok(vec![]), Ok(vec![]), |_, _| panic!("no CUDA card"));
        let target = parakeet_target_for(&no_gpu, all).unwrap();
        assert_eq!(target.build, dub_tcpp::Build::Cpu);
        assert!(target.worker_command(exe).is_none());
        no_gpu.tools = Err("GPU plan unavailable".into());
        assert!(parakeet_target_for(&no_gpu, all).is_err());
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn parakeet_passes_the_physical_index_of_the_selected_vulkan_card() {
        use crate::gpu_plan_fixtures::{args, env};
        use crate::hardware::GpuChoice;
        use music_engine::yue_server::ComputeBackend::Vulkan;
        use std::ffi::OsStr;

        let first = crate::VulkanGpu {
            index: 0, identity: "vulkan:1002:Radeon".into(), vendor: 0x1002, name: "Radeon".into(),
            memory_bytes: 8 << 30, free_memory_bytes: None,
        };
        let second = crate::VulkanGpu {
            index: 1, identity: "vulkan:8086:Intel".into(), vendor: 0x8086, name: "Intel".into(),
            memory_bytes: 4 << 30, free_memory_bytes: None,
        };
        for (physical_indices, selected, expected_mask) in [
            ([(0, 2), (1, 0)], Some(second.identity.clone()), "0"),
            ([(0, 1), (1, 2)], None, "1"),
        ] {
            let inventory = crate::VulkanInventory {
                cards: vec![first.clone(), second.clone()],
                physical_indices: physical_indices.into_iter().collect(),
                ..Default::default()
            };
            let cache = crate::EngineGpuCache::resolve(
                Vulkan, selected.map(GpuChoice::Uuid), Ok(vec![]), Ok(inventory),
                |_, _| panic!("Vulkan must not probe CUDA"),
            );
            let target = parakeet_target_for(&cache, |_| false).unwrap();
            assert_eq!(target.build, dub_tcpp::Build::Vulkan);
            let command = target.worker_command(Path::new("music-server")).unwrap();
            assert_eq!(args(&command), ["--lyrics-worker"]);
            assert_eq!(env(&command, "GGML_VK_VISIBLE_DEVICES"), Some(OsStr::new(expected_mask)));
        }
    }

    #[test]
    fn a_retired_choice_of_model_becomes_the_one_offered() {
        let with = |model: Option<&str>| LyricsSyncConfig { whisper_model: model.map(String::from), ..LyricsSyncConfig::default() }.migrated().whisper_model;
        assert_eq!(with(Some(PARAKEET_FP32)).as_deref(), Some(PARAKEET_V3));
        assert_eq!(with(Some(PARAKEET_ULTRA)).as_deref(), Some(PARAKEET_ULTRA));
        assert_eq!(with(Some(PARAKEET_V3)).as_deref(), Some(PARAKEET_V3));
        assert_eq!(with(Some("whisper-large-v3")), None);
        assert_eq!(with(None), None);
    }
}

#[cfg(test)]
mod live_recognition {
    use super::*;


    /// The whole recognition path against a real installation, when one is pointed at: decode, run CrisperWhisper in
    /// audio.cpp's server, get words with times.
    #[test]
    fn recognising_a_real_track_end_to_end() {
        let (Some(root), Some(track)) = (std::env::var_os("YUE_DATA_ROOT"), std::env::var_os("YUE_TEST_TRACK")) else { return };
        let root = std::path::Path::new(&root);
        let sync = LyricsSync::new(root);
        sync.set_acpp(std::sync::Arc::new(crate::acpp::Acpp::new(root)));
        assert!(sync.crisper_ready(OnnxFlavour::Cuda), "CrisperWhisper or its server is not installed");
        let words = sync.crisper_words(OnnxFlavour::Cuda, std::path::Path::new(&track), Some("ru")).expect("recognition");
        eprintln!("words: {}", words.len());
        for (at, word) in words.iter().take(8) {
            eprintln!("  {at:.2}s {word}");
        }
        assert!(!words.is_empty(), "nothing was recognised");
    }

    /// A chorus sung twice, heard worse the first time, and one of its lines
    /// not heard at all: nothing may jump to the second chorus and strand the
    /// verse sung in between.
    #[test]
    fn a_line_heard_better_later_does_not_strand_the_verse_before_it() {
        let heard = |from: f64, text: &str| -> Vec<(f64, String)> {
            text.split_whitespace().enumerate().map(|(i, w)| (from + i as f64 * 0.5, w.to_string())).collect()
        };
        let mut words = Vec::new();
        words.extend(heard(1.0, "walking down the road tonight"));
        words.extend(heard(10.0, "my truck talks back"));
        words.extend(heard(13.0, "fast down the dusty track"));
        words.extend(heard(16.0, "ive been part of it"));
        words.extend(heard(20.0, "took my girl out on a friday"));
        words.extend(heard(30.0, "my truck talks back"));
        words.extend(heard(33.0, "down the dusty track"));
        words.extend(heard(36.0, "feeling right tonight"));
        let lyrics = "[Verse 1]\nWalking down the road tonight\n\n[Chorus]\nMy truck talks back\nDown the dusty track\nFeeling right tonight\n\n[Verse 2]\nTook my girl out on a Friday\n\n[Chorus]\nMy truck talks back\nDown the dusty track\nFeeling right tonight";
        let lines = align_lyrics(&words, lyrics);
        let at = |index: usize| lines[index].0;
        assert_eq!(lines.len(), 8);
        assert!((at(2) - 13.5).abs() < 0.6, "the first chorus keeps its own line: {lines:?}");
        assert!(at(3) > at(2) && at(3) < at(4), "an unheard line sits between its neighbours: {lines:?}");
        assert!((at(4) - 20.0).abs() < 0.6, "the second verse is where it was sung: {lines:?}");
        assert!((at(6) - 33.0).abs() < 0.6 && (at(7) - 36.0).abs() < 0.6, "the second chorus is its own: {lines:?}");
    }

    #[test]
    fn karaoke_files_land_where_the_shared_binding_looks() {
        let root = Path::new("karaoke-root").join("models");
        for (variant, id) in [(None, PARAKEET_V3), (Some(PARAKEET_ULTRA), PARAKEET_ULTRA), (Some(PARAKEET_FP32), PARAKEET_V3)] {
            let model = parakeet_model(variant);
            assert_eq!(parakeet_model_asset(variant), id);
            let asset = asset(id).unwrap();
            assert_eq!(Path::new("karaoke-root").join(asset.relative_path), dub_tcpp::model_path(&root, model));
            assert_eq!((asset.url, asset.bytes), (model.download.url, model.download.size));
        }
        #[cfg(target_os = "macos")]
        {
            assert_eq!(parakeet_build(OnnxFlavour::Auto).unwrap(), dub_tcpp::Build::Cpu);
            let asset = asset("transcribe-engine-cpu").unwrap();
            // the Mac fetches the single dylib straight into the build's folder under runtime/, where the loader opens it
            assert_eq!(
                Path::new("karaoke-root").join(asset.relative_path),
                Path::new("karaoke-root").join("runtime").join(dub_tcpp::Build::Cpu.dir()).join(dub_tcpp::LIBRARY),
            );
        }
        // Windows and Linux fetch the engine-0.2.0 archive and unpack it into the build's folder under runtime/, where the
        // loader (runtime_dir(build.dir())) opens LIBRARY; the studio ships the CUDA 13, Vulkan and processor builds.
        #[cfg(any(windows, target_os = "linux"))]
        for build in dub_tcpp::Build::ALL {
            let asset = asset(build.dir()).unwrap();
            assert_eq!(asset.unzip_into, Some(build.dir()));
            assert_eq!(asset.marker, dub_tcpp::LIBRARY);
            assert_eq!((asset.url, asset.bytes), (build.download().url, build.download().size));
        }
    }

    /// The karaoke of a real track: Parakeet's words aligned to the lyrics in
    /// `YUE_TEST_LYRICS`, printed line by line with their start times.
    #[test]
    fn parakeet_karaoke_of_a_real_track() {
        let (Some(root), Some(track), Some(lyrics)) =
            (std::env::var_os("YUE_DATA_ROOT"), std::env::var_os("YUE_TEST_TRACK"), std::env::var_os("YUE_TEST_LYRICS"))
        else {
            return;
        };
        let sync = LyricsSync::new(std::path::Path::new(&root));
        let words = sync.parakeet_words(OnnxFlavour::Auto, None, std::path::Path::new(&track), None).expect("recognition");
        let lyrics = std::fs::read_to_string(lyrics).expect("lyrics file");
        for (at, word) in &words {
            eprintln!("W {at:7.2} {word}");
        }
        for line in align_lyrics_words(&words, &lyrics) {
            eprintln!("{:7.1} {}", line.start, line.words.iter().map(|(_, word)| word.as_str()).collect::<Vec<_>>().join(" "));
        }
    }

    /// The same against Parakeet: what the recogniser actually heard, printed
    /// whole, so a generated song can be checked against its own lyrics, and
    /// how long loading and hearing took. `YUE_TEST_RUNTIME=cpu` keeps it on
    /// the processor, to hold the card's time against.
    #[test]
    fn parakeet_hears_a_real_track() {
        let (Some(root), Some(track)) = (std::env::var_os("YUE_DATA_ROOT"), std::env::var_os("YUE_TEST_TRACK")) else { return };
        let runtime = if std::env::var("YUE_TEST_RUNTIME").is_ok_and(|runtime| runtime == "cpu") { OnnxFlavour::Cpu } else { OnnxFlavour::Auto };
        let sync = LyricsSync::new(std::path::Path::new(&root));
        assert!(sync.parakeet_ready(runtime, None), "Parakeet is not installed");
        let started = std::time::Instant::now();
        let (asr, model) = sync.load_parakeet(parakeet_build(runtime).unwrap(), None).expect("load Parakeet");
        let loaded = started.elapsed();
        let words = parakeet_transcribe(&asr, model, std::path::Path::new(&track), None).expect("recognition");
        eprintln!("on {:?}: loaded in {:.1} s, heard in {:.1} s", parakeet_build(runtime), loaded.as_secs_f64(), (started.elapsed() - loaded).as_secs_f64());
        let heard: Vec<&str> = words.iter().map(|(_, word)| word.as_str()).collect();
        eprintln!("heard {} words: {}", words.len(), heard.join(" "));
        assert!(!words.is_empty(), "nothing was recognised");
    }
}


#[cfg(all(test, windows))]
mod parakeet_live {
    use super::*;
    use std::time::Instant;

    // Token-only RNN-T output: the boundary may be a separate piece (Multilingual)
    // or precede the first letters (v4). Time the letters, not the separator.
    fn read_asr_rows(path: &Path) -> Vec<(f64, String)> {
        let data = fs::read_to_string(path).unwrap();
        let tokens = data.starts_with("words: 0 tokens:");
        let mut words: Vec<(f64, String)> = Vec::new();
        let mut boundary = true;
        for row in data.lines().skip(1) {
            if row.starts_with("invalid:") {
                if row != "invalid: 0" { eprintln!("{} {row}", path.display()); }
                break;
            }
            let mut fields = row.splitn(3, '\t');
            let at = fields.next().unwrap().parse::<u64>().unwrap() as f64 / 1000.;
            let _end = fields.next().unwrap();
            let piece = fields.next().unwrap();
            if !tokens {
                if !piece.trim().is_empty() { words.push((at, piece.to_string())); }
                continue;
            }
            for c in piece.chars() {
                if c == '▁' || c.is_whitespace() { boundary = true; continue; }
                if boundary { words.push((at, String::new())); boundary = false; }
                words.last_mut().unwrap().1.push(c);
            }
        }
        words
    }

    #[test]
    #[ignore = "YUE_ASR_AUDIT: matching numbered lyrics, WAV and native ASR timestamp rows"]
    fn compare_song_alignment() {
        let dir = env_path("YUE_ASR_AUDIT");
        let whisper = std::env::var_os("YUE_ASR_CRISPER_ROOT").map(|root| {
            let gpu = tokio::runtime::Runtime::new().unwrap()
                .block_on(crate::build_engine_gpu_cache(&crate::EngineOptions::default())).unwrap();
            *crate::ENGINE_GPU_CACHE.write().unwrap() = Some(gpu);
            let root = Path::new(&root);
            let sync = LyricsSync::new(root);
            sync.set_acpp(std::sync::Arc::new(crate::acpp::Acpp::new(root)));
            sync
        });
        for index in 1..=3 {
            let lyrics = fs::read_to_string(dir.join(format!("{index}.txt"))).unwrap();
            let language = std::env::var("YUE_ASR_LANGUAGE").ok();
            let sung = words_of(lyrics.lines().filter(|line| !line.trim_start().starts_with('[')).flat_map(lyric_units));
            let mut rows = Vec::new();
            for file in fs::read_dir(&dir).unwrap() {
                let path = file.unwrap().path();
                if path.is_dir() && path.file_name().unwrap().to_string_lossy().starts_with(&format!("gpu-{index}-")) {
                    let reply: Result<Vec<(f64, String)>, String> = serde_json::from_slice(&fs::read(path.join("reply.json")).unwrap()).unwrap();
                    rows.push((path.file_name().unwrap().to_string_lossy().into_owned(), parakeet_heard(reply.unwrap()).unwrap()));
                }
                if path.extension().is_some_and(|ext| ext == "tsv") && path.file_stem().unwrap().to_string_lossy().starts_with(&format!("{index}-")) {
                    rows.push((path.file_stem().unwrap().to_string_lossy().into_owned(), read_asr_rows(&path)));
                }
            }
            assert!(whisper.is_some() || !rows.is_empty());
            if let Some(sync) = &whisper {
                let timer = Instant::now();
                let hint = song_language(AsrProvider::Whisper, &lyrics, language.clone());
                let words = sync.crisper_words(OnnxFlavour::Cuda, &dir.join(format!("{index}.wav")), hint.as_deref()).unwrap();
                fs::write(dir.join(format!("{index}-crisper.json")), serde_json::to_vec(&words).unwrap()).unwrap();
                eprintln!("whisper {index} {:.2}s", timer.elapsed().as_secs_f64());
                rows.push((format!("{index}-crisperwhisper"), words));
            }
            for (name, words) in rows {
                let heard = words_of(words.iter().flat_map(|(_, word)| lyric_units(word)));
                let distinct = words.windows(2).filter(|pair| pair[1].0 > pair[0].0).count() + 1;
                eprintln!("timing {name}: {} ASR spans, {distinct} distinct times", words.len());
                let starts = heard_line_starts(&words, &lyrics);
                fs::write(dir.join(format!("{name}.starts.json")), serde_json::to_vec(&starts).unwrap()).unwrap();
                let matched = starts.iter().filter(|(_, at)| at.is_some()).count();
                let lines = align_lyrics_words(&words, &lyrics);
                let times: Vec<_> = lines.iter().flat_map(|l| l.words.iter().map(|w| w.0)).collect();
                assert!(!times.is_empty() && times.windows(2).all(|w| w[0] <= w[1]), "{name}");
                fs::write(dir.join(format!("{name}.lrc")), enhanced_lrc(&lines)).unwrap();
                eprintln!("alignment {name} {:.1}% {matched}/{} lines {} words heard, {} in text",
                    in_order(&sung, &heard) * 100., starts.len(), heard.len(), sung.len());
            }
        }
    }

    fn env_path(name: &str) -> PathBuf {
        PathBuf::from(std::env::var_os(name).unwrap_or_else(|| panic!("{name} is not set")))
    }

    /// Parakeet on each transcribe.cpp build, from the karaoke folder of `YUE_DATA_ROOT`: how much of the song's own
    /// lyrics (`YUE_TEST_LYRICS`) each hears in order, and how long it takes. `GGML_VK_VISIBLE_DEVICES` picks the card
    /// Vulkan runs on.
    #[test]
    #[ignore = "needs YUE_DATA_ROOT with the three engine builds, YUE_TEST_TRACK and YUE_TEST_LYRICS"]
    fn parakeet_hears_the_lyrics_on_every_build() {
        let root = env_path("YUE_DATA_ROOT").join("karaoke").join("models");
        let track = env_path("YUE_TEST_TRACK");
        let lyrics = std::fs::read_to_string(env_path("YUE_TEST_LYRICS")).expect("the lyrics");
        let sung = words_of(lyrics.lines().filter(|line| !line.trim_start().starts_with('[')).flat_map(str::split_whitespace));
        let model = parakeet_model(None);
        for build in dub_tcpp::Build::ALL {
            let started = Instant::now();
            let asr = dub_tcpp::shared(&dub_tcpp::engine_dir(&root, build), &dub_tcpp::model_path(&root, model)).expect("load Parakeet");
            let words = parakeet_transcribe(&asr, model, &track, None).expect("recognition");
            let heard = words_of(words.iter().map(|(_, word)| word.as_str()));
            let share = in_order(&sung, &heard);
            eprintln!("Parakeet on {build:?}: {:.0}% of the lyrics in order, {:.1} s\n  {}", share * 100.0, started.elapsed().as_secs_f64(), heard.join(" "));
            assert!(share > 0.5, "{build:?} hears too little of the lyrics");
        }
    }

/// The processor build of an earlier release loaded in this process, then today's installed over it, as the update
    /// screen does while karaoke runs: every file of today's record is on disk at its size afterwards.
    /// `YUE_DATA_ROOT` is a copy whose karaoke holds the earlier build and its record; `YUE_MODELS_ROOT` the folder of
    /// the Parakeet models.
    #[tokio::test]
    #[ignore = "needs YUE_DATA_ROOT with an earlier processor build of transcribe.cpp and YUE_MODELS_ROOT, and the network"]
    async fn an_install_over_the_loaded_engine_leaves_every_file() {
        let data = env_path("YUE_DATA_ROOT");
        let sync = LyricsSync::new(&data);
        let build = dub_tcpp::Build::Cpu;
        let asset = TRANSCRIBE.iter().find(|asset| asset.unzip_into == Some(build.dir())).expect("the processor build");
        assert!(!sync.downloader.is_installed(asset), "the earlier release is on disk");
        let model = parakeet_model(None);
        let _asr = dub_tcpp::shared(&sync.downloader.runtime_dir(build.dir()), &dub_tcpp::model_path(&env_path("YUE_MODELS_ROOT"), model)).expect("load the earlier build");
        let outcome = sync.downloader.install_all("karaoke", &[asset]).await;
        let record = crate::install_record::read(&sync.downloader.record_of(asset));
        let missing: Vec<String> = record
            .iter()
            .flat_map(|record| record.files.iter())
            .filter(|file| std::fs::metadata(sync.downloader.root().join(&file.path)).map(|meta| meta.len()) .ok() != Some(file.size))
            .map(|file| file.path.clone())
            .collect();
        let on_disk: Vec<String> = std::fs::read_dir(sync.downloader.runtime_dir(build.dir())).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
        eprintln!("install: {outcome:?}\nrecord: {:?}\nmissing or of another size: {missing:?}\non disk: {on_disk:?}", record.as_ref().map(|record| &record.url));
        outcome.expect("the install");
        assert!(record.is_some_and(|record| record.url == asset.url), "today's record");
        assert!(missing.is_empty(), "every file of the record: {missing:?}");
        assert!(sync.downloader.is_installed(asset));
    }

    /// Words without punctuation, in lower case.
    fn words_of<'a>(words: impl Iterator<Item = &'a str>) -> Vec<String> {
        words
            .map(|word| word.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase())
            .filter(|word| !word.is_empty())
            .collect()
    }

    /// The share of `reference` that `heard` has in the same order: their
    /// longest common subsequence over the reference's length.
    fn in_order(reference: &[String], heard: &[String]) -> f64 {
        let mut row = vec![0usize; heard.len() + 1];
        for word in reference {
            let mut diagonal = 0;
            for (index, other) in heard.iter().enumerate() {
                let above = row[index + 1];
                row[index + 1] = if word == other { diagonal + 1 } else { row[index + 1].max(row[index]) };
                diagonal = above;
            }
        }
        row[heard.len()] as f64 / reference.len().max(1) as f64
    }
}
