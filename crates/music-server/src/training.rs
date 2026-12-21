//! Training adapters on the user's own songs, in a sidecar process.
//!
//! The trainer (`music-train`) and its weights are optional: nothing is
//! downloaded until the user asks on the training page. Datasets are engine
//! neutral - a folder of 48 kHz WAV files and a `dataset.json` with each song's
//! style and lyrics - so another studio of the family opens the same folder.
//! Runs are the engine's: the recipe, the stages and the checkpoints come from
//! the engine crate, and a finished checkpoint becomes an ordinary adapter.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use anyhow::{bail, Context, Result};
use music_engine::yue_train::{self, TrainingStep};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::RwLock;

use crate::downloads::{Asset, AssetKind, Downloader};
use crate::rvc_burn::{self, training_failed};
use crate::unix_millis;

/// The downloader scope the training page reads its progress under.
pub const SCOPE: &str = "training";
/// The optional listening pack downloads under a scope of its own.
pub const LISTEN_SCOPE: &str = "listen";

/// One song of a dataset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatasetItem {
    pub id: String,
    pub title: String,
    /// Who sings it, for finding its lyrics; from the file's tags or name.
    #[serde(default)]
    pub artist: String,
    /// Where the lyrics came from: a lyrics database's name, "recognised",
    /// or empty when they were written or came with the file.
    #[serde(default)]
    pub lyrics_source: String,
    /// The style sentence the model is prompted with.
    #[serde(default)]
    pub style: String,
    #[serde(default)]
    pub lyrics: String,
    #[serde(default)]
    pub instrumental: bool,
    /// The WAV file inside the dataset's `audio` folder.
    pub file: String,
    pub seconds: f64,
    /// Where it came from: a library song id or an imported file name.
    #[serde(default)]
    pub source: String,
    /// Where the lyrics stand in preparation; a stopped job picks up here.
    pub lyrics_state: LyricsState,
    /// Where the style stands in preparation.
    pub style_state: StyleState,
    /// What the listening model heard, kept until the style is written from it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heard: Option<HeardNote>,
    #[serde(default, skip_serializing_if = "FlashMeta::is_empty")]
    pub flash_meta: FlashMeta,
}

/// Where a song's lyrics stand.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LyricsState {
    /// To be looked up or recognised.
    Wanted,
    /// Found or recognised; still to be laid out in sections.
    Found,
    /// Laid out, written by hand, or an instrumental.
    Done,
}

/// Where a song's style stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StyleState {
    /// To be listened to.
    Wanted,
    /// Heard; the style sentence is still to be written from it.
    Heard,
    /// Written, by the assistant or by hand.
    Done,
}

/// What the listening model heard in a song.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HeardNote {
    pub genre: String,
    pub caption: String,
    pub bpm: u32,
}

/// A trigger word made from a dataset's name: the name in Latin letters,
/// each word's vowels after its first letter left out - "Нейромонах Феофан"
/// becomes "nrmnkhffn", a word no prompt has by chance.
pub fn trigger_from(name: &str) -> String {
    const CYRILLIC: [(char, &str); 33] = [
        ('а', "a"), ('б', "b"), ('в', "v"), ('г', "g"), ('д', "d"), ('е', "e"), ('ё', "e"), ('ж', "zh"), ('з', "z"), ('и', "i"), ('й', "y"),
        ('к', "k"), ('л', "l"), ('м', "m"), ('н', "n"), ('о', "o"), ('п', "p"), ('р', "r"), ('с', "s"), ('т', "t"), ('у', "u"), ('ф', "f"),
        ('х', "kh"), ('ц', "ts"), ('ч', "ch"), ('ш', "sh"), ('щ', "sch"), ('ъ', ""), ('ы', "y"), ('ь', ""), ('э', "e"), ('ю', "yu"), ('я', "ya"),
    ];
    let latin: String = name
        .to_lowercase()
        .chars()
        .map(|c| match CYRILLIC.iter().find(|(letter, _)| *letter == c) {
            Some((_, spelled)) => spelled.to_string(),
            None if c.is_ascii_alphanumeric() => c.to_string(),
            None => " ".to_string(),
        })
        .collect();
    let trigger: String = latin
        .split_whitespace()
        .map(|word| {
            let mut letters = word.chars();
            let first = letters.next().map(String::from).unwrap_or_default();
            first + &letters.filter(|c| !"aeiouy".contains(*c)).collect::<String>()
        })
        .collect::<String>()
        .chars()
        .take(12)
        .collect();
    if trigger.len() >= 3 {
        return trigger;
    }
    // a name in another script, or too short: a stable hash of it keeps the
    // word rare and different for every name
    let hash = name.bytes().fold(0x811c_9dc5u32, |hash, byte| (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193));
    format!("lora{trigger}{:06x}", hash & 0x00ff_ffff)
}

/// Lyrics laid out in sections carry a heading line such as "[Verse 1]".
pub fn has_sections(lyrics: &str) -> bool {
    lyrics.lines().map(str::trim).any(|line| line.len() > 2 && line.starts_with('[') && line.ends_with(']'))
}

/// Where lyrics stand judged by the text alone, for a song that comes with
/// them or a dataset written before the states were kept.
pub fn lyrics_state_of(lyrics: &str, instrumental: bool) -> LyricsState {
    if instrumental || has_sections(lyrics) {
        LyricsState::Done
    } else if lyrics.trim().is_empty() {
        LyricsState::Wanted
    } else {
        LyricsState::Found
    }
}

pub fn style_state_of(style: &str) -> StyleState {
    if style.trim().is_empty() { StyleState::Wanted } else { StyleState::Done }
}

/// Fills in what a dataset written by an older studio lacks: its songs get
/// the states their text shows, and the dataset a trigger word from its name.
fn settle_states(dataset: &mut serde_json::Value) {
    let named = dataset.get("name").and_then(serde_json::Value::as_str).map(trigger_from);
    if let (Some(trigger), Some(fields)) = (named, dataset.as_object_mut()) {
        let chosen = fields.get("trigger_chosen").and_then(serde_json::Value::as_bool).unwrap_or(false);
        if !chosen && fields.get("trigger").and_then(serde_json::Value::as_str).is_none_or(|word| word.trim().is_empty()) {
            fields.insert("trigger".into(), trigger.into());
        }
    }
    let Some(items) = dataset.get_mut("items").and_then(serde_json::Value::as_array_mut) else { return };
    for item in items {
        let Some(item) = item.as_object_mut() else { continue };
        let text = |field: &str| item.get(field).and_then(serde_json::Value::as_str).unwrap_or_default().to_string();
        let (lyrics, style) = (text("lyrics"), text("style"));
        let instrumental = item.get("instrumental").and_then(serde_json::Value::as_bool).unwrap_or(false);
        if !item.contains_key("lyrics_state") {
            item.insert("lyrics_state".into(), serde_json::to_value(lyrics_state_of(&lyrics, instrumental)).expect("a state"));
        }
        if !item.contains_key("style_state") {
            item.insert("style_state".into(), serde_json::to_value(style_state_of(&style)).expect("a state"));
        }
    }
}

/// A dataset file, songs written before the states were kept given theirs.
fn read_dataset(path: &Path) -> Result<Dataset> {
    let mut dataset: serde_json::Value = serde_json::from_slice(&std::fs::read(path).with_context(|| format!("read {}", path.display()))?)
        .with_context(|| format!("{} is not JSON", path.display()))?;
    settle_states(&mut dataset);
    serde_json::from_value(dataset).with_context(|| format!("{} is not a dataset", path.display()))
}

/// A set of songs to train on, independent of any engine.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Dataset {
    #[serde(default = "dataset_format")]
    pub format: String,
    pub id: String,
    pub name: String,
    /// A rare word the adapter learns to answer to.
    #[serde(default)]
    pub trigger: String,
    /// The user set the trigger, an empty one included; a word made from the
    /// name fills it only while this is false.
    #[serde(default)]
    pub trigger_chosen: bool,
    pub created_at: String,
    #[serde(default)]
    pub items: Vec<DatasetItem>,
}

fn dataset_format() -> String {
    "music-dataset-v1".into()
}

mod album_meta;
pub use album_meta::FlashMeta;
mod recipe_schema;
pub use recipe_schema::Recipe;

/// Separates the vocals of a song for lyric timing; the studio's separator.
pub trait VocalSeparator: Send + Sync {
    /// Writes the vocals of `mix` to `out` as WAV.
    fn separate(&self, mix: &Path, out: &Path) -> Result<()>;
}

/// The studio-side stage that runs before the trainer's.
const VOCALS_STAGE: &str = "vocals";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Running,
    Done,
    Completed,
    Failed,
    Cancelled,
    /// The studio closed while it ran.
    Interrupted,
}

fn training_gpu_command(command: &mut std::process::Command, card: &crate::CudaLaunchGpu) {
    use music_engine::yue_server::{ChildGpu, apply_child_gpu};
    apply_child_gpu(command, ChildGpu::Cuda(&card.uuid));
    command.env("GGML_BACKEND", "CUDA0");
}

#[test]
fn training_gpu_spawn_uses_the_card_of_each_start() {
    for uuid in ["GPU-00000000-0000-0000-0000-000000000001", "GPU-00000000-0000-0000-0000-000000000002"] {
        let card = crate::hardware::NvidiaCard { index: 1, uuid: uuid.into(), name: "NVIDIA".into(), memory_gb: 8.0 };
        let gpu = crate::CudaLaunchGpu::resolve(&card, |_, _| Ok(format!("{uuid}, 8.6, 581.29, 8192, 6144"))).unwrap();
        let mut command = std::process::Command::new("trainer");
        training_gpu_command(&mut command, &gpu);
        for (key, value) in [("CUDA_VISIBLE_DEVICES", uuid), ("CUDA_DEVICE_ORDER", "PCI_BUS_ID"), ("GGML_BACKEND", "CUDA0")] {
            assert!(command.get_envs().any(|(name, env)| name == key && env == Some(std::ffi::OsStr::new(value))));
        }
    }
}

/// The GPU that computes, not the CPU copy of the base weights reported on the "DiT" line.
fn trainer_device(log: &str) -> Option<String> {
    log.lines().rev().find_map(|line| {
        let rest = line.trim().strip_prefix("[Load] ")?;
        let (part, device) = rest.split_once(" backend: ")?;
        if part == "DiT" {
            return None;
        }
        Some(device.split_whitespace().next()?.to_string())
    })
}

/// A training run as it is kept on disk and shown on the page.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Run {
    pub id: String,
    pub engine: String,
    pub dataset_id: String,
    pub dataset_name: String,
    pub name: String,
    pub trigger: String,
    pub recipe: Recipe,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trainer: Option<TrainerIdentity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub training_base: Option<TrainingBaseIdentity>,
    pub status: RunStatus,
    /// The stage working now, or the one that failed.
    pub stage: Option<String>,
    pub stages: Vec<String>,
    #[serde(default)]
    pub steps: Vec<TrainingStepRecord>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    pub created_at: String,
    #[serde(default)]
    pub finished_at: Option<String>,
    /// Checkpoints already added to the adapter library, by step.
    #[serde(default)]
    pub installed: Vec<u32>,
    /// Each time the run was trained further, oldest first.
    #[serde(default)]
    pub continuations: Vec<Continuation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_adapter: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hotstep_sa3_settings: Option<crate::hotstep_sa3_training::Settings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hotstep_heartmula_settings: Option<crate::hotstep_sa3_training::Settings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flash_settings: Option<flash::RunSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rvc_burn_settings: Option<crate::rvc_burn::Settings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rvc_voice_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install_error: Option<VoiceInstallError>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoiceInstallError {
    pub code: String,
    pub error: String,
}

pub(super) const BUILTIN_TRAINER: &str = "music-train-bundled";
const TRAINER_60: &str = "music-train-6.0";
const RETAINED_TRAINER: &str = "music-train-5.5";
const NATIVE_TRAINER_VERSION: &str = "60b27f5ca0b176d5ee20c98f28058e4dc89761db";
const MEMORY_TRAINER_VERSION: &str = "b31997c16c465af2a1209a70c418b386e22ecf0a";
const YUE2_STATE_FORMAT: &str = "yue2-joint-state-v1";
const PREVIOUS_BUILTIN_VERSION: &str = "479cbeb8f5e7de98f85f2ac8c3da305cb73839e8";
const BUILTIN_55_VERSION: &str = "a67f6cbaa52b444457704118f7b8c01bf31df567";
const STOCK_BASE: &str = "stock";
const OWN_BASE_PREFIX: &str = "own:";
pub(super) const BASE_SCOPE: &str = "training-base";
const RUACH_TW_BASE: &str = "ruach-rs-tw-2.0x0.75";
const RUACH_FW_BASE: &str = "ruach-rs-fw-2.4x0.75";
const RUACH_FTW_BASE: &str = "ruach-rs-ftw-4.6b";
const RUACH_FTW_V2_BASE: &str = "ruach-rs-ftw-4.6b-v2";
fn ftw_model(id: &str) -> Option<&'static str> {
    match id {
        RUACH_FTW_BASE => Some(crate::model_manager::FTW_MODEL),
        RUACH_FTW_V2_BASE => Some(crate::model_manager::FTW_V2_MODEL),
        _ => None,
    }
}
mod native_bases;
pub(crate) mod flash;

/// The finetunes a run can start from besides the stock base: catalogue entries.
fn alternate_bases() -> impl Iterator<Item = &'static Asset> {
    [RUACH_TW_BASE, RUACH_FW_BASE, RUACH_FTW_BASE, RUACH_FTW_V2_BASE].into_iter().filter_map(|id| crate::components::asset(id).ok())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrainingBaseIdentity {
    pub id: String,
    pub checkpoint_sha256: String,
    pub companion_sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own_backbone_sha256: Option<String>,
}

impl TrainingBaseIdentity {
    pub(super) fn matching_backbone(&self, sha: &str) -> bool {
        if let Some(own) = &self.own_backbone_sha256 {
            return own == sha;
        }
        match self.id.as_str() {
            STOCK_BASE => crate::model_manager::stock_backbone_sha(sha),
            id if ftw_model(id).is_some() || id.starts_with(native_bases::PREFIX) => self.matches_native_family(sha),
            RUACH_TW_BASE => matches!(sha,
                "1795d9efd601a43b87c30ca16f0d31f96e66d60b5a96dafb6d640819855b2d86" |
                "fed75c6ffe7c65e30e2a11b4002c7599d214cf514c9cd40db15456e8531da701" |
                "24d965f6f63656b55e5ff6f004627235b708293e2af9058feb162448197f83c4"),
            RUACH_FW_BASE => matches!(sha,
                "18d109738b7d1254481926ffc183f3af269ff521ee207347930421a7a94c70c1" |
                "a7fd39079bdbae1b0b3960c63f8684585d33da60d06b27c0110ec5608c155487" |
                "25793826e9f28c8894b4f7c7f6d3ed54256cf1fcc1966030ac7b1b6a5918baf3"),
            _ => false,
        }
    }
}

/// The active GGUF can be several GB. A stable selection is fingerprinted once.
pub(super) fn generation_model_sha(path: &Path) -> Result<String> {
    type Entry = (PathBuf, u64, std::time::SystemTime, String);
    static CACHE: OnceLock<Mutex<Vec<Entry>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(Vec::new()));
    let metadata = fs::metadata(path)?;
    let modified = metadata.modified()?;
    {
        let entries = cache.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((_, _, _, sha)) = entries.iter().find(|(file, len, time, _)| file == path && *len == metadata.len() && *time == modified) {
            return Ok(sha.clone());
        }
    }
    let sha = crate::install_record::sha256_of(path)?;
    let after = fs::metadata(path)?;
    if metadata.len() != after.len() || modified != after.modified()? {
        bail!("A selected YuE2 model changed while it was being checked.");
    }
    let mut entries = cache.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    entries.retain(|(file, ..)| file != path);
    if entries.len() >= 4 {
        entries.remove(0);
    }
    entries.push((path.to_owned(), metadata.len(), modified, sha.clone()));
    Ok(sha)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrainerIdentity {
    id: String,
    version: String,
    generation: Option<String>,
    optimizer_format: String,
    weights_revision: String,
}

impl TrainerIdentity {
    fn check_resume_format(&self) -> Result<()> {
        anyhow::ensure!(self.optimizer_format == YUE2_STATE_FORMAT && self.weights_revision == yue_train::WEIGHTS_REVISION,
            "This checkpoint needs its original YuE2 training base and optimizer format.");
        Ok(())
    }

    /// Resolve the package from the saved version, not from the current GPU:
    /// the selected CUDA build can change between stages.
    fn builtin_package(&self) -> Option<BuiltinPackage> {
        BuiltinPackages::configured().matching(self)
    }

    fn supports_native_bases(&self) -> bool {
        if self.generation.is_none() {
            let packages = BuiltinPackages::configured();
            return packages.matching(self).is_some_and(|package| packages.supports_native_bases(package));
        }
        catalogue_schema_for(self).is_some_and(|schema| schema.runtime.is_some_and(|runtime| runtime.supports_native_bases))
    }

    fn can_resume(&self, saved: &Self) -> bool {
        if self.id != saved.id || self.generation != saved.generation {
            return false;
        }
        self.version == saved.version
            || (self.id == BUILTIN_TRAINER
                && self.generation.is_none()
                && saved.version == PREVIOUS_BUILTIN_VERSION
                && self.version == BUILTIN_55_VERSION)
    }
}

pub(super) fn is_catalogue_trainer(id: Option<&str>) -> bool {
    id.is_some_and(|id| id.starts_with("catalogue-"))
}

pub(crate) fn valid_catalogue(value: &serde_json::Value) -> bool {
    recipe_schema::valid_catalogue(value)
}

fn catalogue_identity(schema: &recipe_schema::Schema, digest: &str) -> TrainerIdentity {
    TrainerIdentity {
        id: schema.trainer_id.clone(), version: schema.trainer_version.clone(), generation: Some(digest.into()),
        optimizer_format: YUE2_STATE_FORMAT.into(), weights_revision: yue_train::WEIGHTS_REVISION.into(),
    }
}

fn catalogue_schema_for(identity: &TrainerIdentity) -> Option<recipe_schema::Schema> {
    let schema = recipe_schema::catalogue().into_iter().find(|schema| {
        schema.trainer_id == identity.id && schema.trainer_version == identity.version
    })?;
    let (_, digest) = recipe_schema::package(&schema).ok()?;
    let selected = catalogue_identity(&schema, digest);
    selected.can_resume(identity).then_some(schema)
}

fn resolve_recipe_extension(recipe: &mut Recipe, identity: &TrainerIdentity, continuing: bool) -> Result<()> {
    if identity.generation.is_none() {
        anyhow::ensure!(recipe.extension.is_none(), "This trainer does not support extra recipe settings.");
        return Ok(());
    }
    // Never add a new default retroactively to a saved run that began without any settings.
    if continuing && recipe.extension.is_none() { return Ok(()); }
    let schema = catalogue_schema_for(identity).context("The signed trainer or its settings changed. Refresh the trainer and try again.")?;
    recipe.extension = schema.validate_extension(recipe.extension.as_ref())?;
    Ok(())
}

async fn check_catalogue_trainer_abi(path: &Path, libraries: Option<&Path>, identity: &TrainerIdentity) -> Result<()> {
    if identity.generation.is_none() { return Ok(()); }
    let mut command = tokio::process::Command::new(path);
    if let Some(libraries) = libraries {
        let mut paths = vec![libraries.to_path_buf()];
        paths.extend(std::env::var_os("PATH").iter().flat_map(std::env::split_paths));
        if let Ok(path) = std::env::join_paths(paths) { command.env("PATH", path); }
    }
    if let Some(path) = music_core::process::own_libraries_first(path) {
        command.env("LD_LIBRARY_PATH", path);
    }
    dub_core::proc::outside_appimage(command.as_std_mut());
    command.arg("studio-training-abi").stdin(std::process::Stdio::null()).env_remove(recipe_schema::ENV).kill_on_drop(true);
    let result = tokio::time::timeout(std::time::Duration::from_secs(8), command.output()).await
        .context("The signed trainer did not answer its compatibility probe.")??;
    anyhow::ensure!(result.status.success() && recipe_schema::supports_abi(&result.stdout, &identity.version),
        "The signed trainer does not advertise the expected recipe ABI and version.");
    Ok(())
}

/// The run trained on from the checkpoint at `from` up to `to` steps.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Continuation {
    pub from: u32,
    pub to: u32,
    pub at: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct TrainingStepRecord {
    pub step: u32,
    pub loss: f64,
    #[serde(default)]
    pub ar_kl: Option<f64>,
    #[serde(default)]
    pub step_ms: Option<f64>,
}

impl From<TrainingStep> for TrainingStepRecord {
    fn from(step: TrainingStep) -> Self {
        Self { step: step.step, loss: step.loss, ar_kl: Some(step.ar_kl), step_ms: step.step_ms }
    }
}

/// What the studio does with the graphics card around a run: `take` frees it
/// once the run is accepted, before the first stage, and `give_back` runs when
/// the run has ended however it ended.
pub struct CardHooks {
    pub take: Box<dyn FnOnce() -> futures_util::future::BoxFuture<'static, ()> + Send>,
    pub give_back: Box<dyn FnOnce() -> futures_util::future::BoxFuture<'static, ()> + Send>,
}

pub struct Training {
    root: PathBuf,
    generation_models: PathBuf,
    engine: String,
    downloader: Downloader,
    /// The run in progress, with its trainer process to stop.
    active: RwLock<Option<Active>>,
    /// Interrupted songs can be resumed once the trainer gives back the card.
    card_released: tokio::sync::Notify,
    /// Held over each read-change-write of a `run.json` or `dataset.json`, so
    /// two edits never write over each other.
    edits: std::sync::Mutex<()>,
    /// Told how each run ended: done, or the failure's reason and whether it was stopped.
    ended: std::sync::OnceLock<RunEnded>,
    /// The parts of the steps of the training stage going now.
    step_stages: std::sync::Mutex<yue_train::StepStages>,
    /// The trainer said its card has no BF16 for the ConvRot8 layers and took the F32 path, several times slower.
    f32_path: std::sync::atomic::AtomicBool,
}

/// How a training run ended, for whoever counts finished work: `Ok` done, `Err` the reason, and whether it was stopped.
pub type RunEnded = Box<dyn Fn(std::result::Result<(), String>, bool) + Send + Sync>;

struct Active {
    run_id: String,
    cancel: Arc<tokio::sync::Notify>,
}

/// The trainer build this studio uses, shared by every engine of the family.
#[derive(Deserialize)]
struct TrainerSource {
    commit: String,
    shipped_as: String,
    release_tag: String,
    asset: String,
    /// Size of the released archive.
    bytes: u64,
    linux_asset: String,
    linux_bytes: u64,
    linux_sha256: String,
    linux_cuda12_asset: String,
    linux_cuda12_bytes: u64,
    linux_cuda12_sha256: String,
    /// The captioner's archive can have its own immutable filename.
    caption_asset: String,
    /// Size of the captioner's archive in the same release.
    caption_bytes: u64,
    cuda12_backend_tag: String,
    cuda12_backend_asset: String,
    cuda12_backend_bytes: u64,
}

fn trainer_source() -> &'static TrainerSource {
    static SOURCE: OnceLock<TrainerSource> = OnceLock::new();
    SOURCE.get_or_init(|| serde_json::from_str(include_str!("../../../engines/music-train-source.json")).expect("engines/music-train-source.json is valid"))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum BuiltinPackage {
    Current,
    V60,
    V55,
}

impl BuiltinPackage {
    const ALL: [Self; 3] = [Self::Current, Self::V60, Self::V55];

    fn source(self) -> &'static TrainerSource {
        static V60: OnceLock<TrainerSource> = OnceLock::new();
        static V55: OnceLock<TrainerSource> = OnceLock::new();
        match self {
            Self::Current => trainer_source(),
            Self::V60 => V60.get_or_init(|| serde_json::from_str(include_str!("../../../engines/music-train-6.0-source.json")).expect("valid 6.0 trainer")),
            Self::V55 => V55.get_or_init(|| serde_json::from_str(include_str!("../../../engines/music-train-5.5-source.json")).expect("valid 5.5 trainer")),
        }
    }

    fn selector(self) -> &'static str {
        match self {
            Self::Current => BUILTIN_TRAINER,
            Self::V60 => TRAINER_60,
            Self::V55 => RETAINED_TRAINER,
        }
    }
}

#[derive(Clone, Copy)]
struct BuiltinPackages {
    current: &'static str,
    local: bool,
    macos: bool,
}

impl BuiltinPackages {
    fn configured() -> Self {
        Self {
            current: &trainer_source().commit,
            local: std::env::var_os("YUE_TRAIN_BIN").is_some(),
            macos: cfg!(target_os = "macos"),
        }
    }

    fn available(self) -> impl Iterator<Item = BuiltinPackage> {
        BuiltinPackage::ALL.into_iter().filter(move |&package| {
            package == BuiltinPackage::Current
                || (!self.local && !self.macos && package.source().commit != self.current)
        })
    }

    fn choice(self, id: Option<&str>) -> Result<BuiltinPackage> {
        self.available().find(|package| package.selector() == id.unwrap_or(BUILTIN_TRAINER))
            .context("Unknown or unavailable YuE2 trainer. Refresh the list of trainers.")
    }

    fn matching(self, saved: &TrainerIdentity) -> Option<BuiltinPackage> {
        if saved.id != BUILTIN_TRAINER || saved.generation.is_some() {
            return None;
        }
        BuiltinPackage::ALL.into_iter().find(|&package| match package {
            BuiltinPackage::Current => saved.version == self.current,
            _ => saved.version == package.source().commit,
        })
    }

    fn resume(self, saved: Option<&TrainerIdentity>) -> Result<BuiltinPackage> {
        let Some(saved) = saved else {
            return self.choice(Some(RETAINED_TRAINER))
                .context("This run has no trainer identity; use the verified YuE2 5.5 trainer to continue it.");
        };
        if saved.id == BUILTIN_TRAINER && saved.generation.is_none() {
            if self.local && saved.version.starts_with("local-") {
                return Ok(BuiltinPackage::Current);
            }
            if saved.version == PREVIOUS_BUILTIN_VERSION {
                return self.choice(Some(RETAINED_TRAINER));
            }
        }
        self.matching(saved).filter(|&package| !self.local && (!self.macos || package == BuiltinPackage::Current))
            .context("Install the original trainer generation before continuing this checkpoint.")
    }

    fn supports_native_bases(self, package: BuiltinPackage) -> bool {
        !self.local && match package {
            BuiltinPackage::Current => matches!(self.current, NATIVE_TRAINER_VERSION | MEMORY_TRAINER_VERSION),
            BuiltinPackage::V60 => true,
            BuiltinPackage::V55 => false,
        }
    }

    fn supports_planner_memory(self, package: BuiltinPackage) -> bool {
        !self.local && package == BuiltinPackage::Current && self.current == MEMORY_TRAINER_VERSION
    }

    fn check_planner_memory(self, identity: &TrainerIdentity, recipe: &yue_train::Recipe) -> Result<()> {
        if !recipe.low_vram && recipe.ar_crop_frames == 0 {
            return Ok(());
        }
        anyhow::ensure!(self.matching(identity).is_some_and(|package| self.supports_planner_memory(package)),
            "This trainer does not support low VRAM mode or planner cropping.");
        if !recipe.base_matched() && recipe.ar_crop_frames > 0 {
            // Resume must not revalidate unrelated settings from older recipes.
            yue_train::Recipe {
                preset: recipe.preset.clone(),
                ar_crop_frames: recipe.ar_crop_frames,
                lyric_timing: recipe.lyric_timing,
                cursor_weight: recipe.cursor_weight,
                ..Default::default()
            }.check().map_err(anyhow::Error::msg)?;
        }
        Ok(())
    }

    fn apply_planner_memory(
        self,
        command: &mut tokio::process::Command,
        stage: &yue_train::TrainingStage,
        package: Option<BuiltinPackage>,
        low_vram: bool,
    ) {
        if package.is_some_and(|package| self.supports_planner_memory(package)) {
            yue_train::apply_training_memory(command.as_std_mut(), stage, low_vram);
        }
    }
}

/// Where HOT-Step's tools unpack. On Windows the trainer, captioner and MIDI
/// transcriber share a single build and set of ggml libraries.
pub fn tools_root(data_root: &Path) -> PathBuf {
    data_root.join("hotstep")
}

/// The prefix of a tools release's folder.
pub const TOOLS_FOLDER_PREFIX: &str = "hotstep-tools";

/// Removes the tools folders of earlier releases from the shared root, and
/// the folders of before the tools were one build (`legacy_prefix` under the
/// capability's own `runtime`): nothing runs them any more. The folders of
/// today's release and the compatible retained trainers stay.
fn remove_older_tool_folders(downloader: &Downloader, current_folder: &str, retained: Option<&str>, legacy_prefix: &str) {
    let current = downloader.runtime_dir(current_folder);
    let keep = |name: &str| Some(name) == retained || name == current_folder || name.starts_with(&format!("{current_folder}-"))
        || [BuiltinPackage::V60, BuiltinPackage::V55].into_iter().any(|package| {
            let tag = &package.source().release_tag;
            name == tag || name.starts_with(&format!("{tag}-linux-"))
        });
    let sweep = |directory: &Path, prefix: &str| {
        let Ok(entries) = std::fs::read_dir(directory) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let managed = if prefix == TOOLS_FOLDER_PREFIX {
                name.strip_prefix("hotstep-tools-")
                    .and_then(|suffix| suffix.split('-').next())
                    .is_some_and(|revision| revision.len() == 8 && revision.bytes().all(|byte| byte.is_ascii_hexdigit()))
            } else {
                name.starts_with(prefix)
            };
            if managed && !keep(&name) && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                if let Err(error) = std::fs::remove_dir_all(entry.path()) {
                    eprintln!("[ERROR] could not remove the older {} {}: {error}", prefix, entry.path().display());
                }
            }
        }
    };
    if let Some(shared) = current.parent() {
        sweep(shared, TOOLS_FOLDER_PREFIX);
    }
    sweep(&downloader.root().join("runtime"), legacy_prefix);
}

/// The folder the trainer archive unpacks into, named by its release: a
/// studio updated to a newer trainer must not find the older one's folder and
/// take it for installed, then call it with options it does not know.
fn trainer_folder() -> &'static str {
    static FOLDER: OnceLock<String> = OnceLock::new();
    FOLDER.get_or_init(|| trainer_source().release_tag.clone())
}

// Older signed generations are resolved separately. Keep this one compatible
// built-in archive's record and runtime independent during the current upgrade.
const PREVIOUS_TRAINER: Asset = Asset {
    id: "music-train",
    label: "Trainer (HOT-Step 479cbeb8)",
    kind: AssetKind::Runtime,
    url: "https://github.com/timoncool/YuE2-Studio/releases/download/hotstep-tools-479cbeb8-xcr0/hotstep-tools-479cbeb8-xcr0-cuda-windows-x64.zip",
    relative_path: "hotstep-tools-479cbeb8-xcr0-cuda-windows-x64.zip",
    bytes: 125_490_974,
    unzip_into: Some("hotstep-tools-479cbeb8-xcr0"),
    marker: "music-train.exe",
    pick: &[],
    vram_gb: None,
    note: "",
};

const PREVIOUS_CUDA12_BACKEND: Asset = Asset {
    id: "music-train-cuda12",
    label: "HOT-Step CUDA 12 (479cbeb8 trainer)",
    kind: AssetKind::Runtime,
    url: "https://github.com/timoncool/YuE2-Studio/releases/download/hotstep-trainer-75923e70-cuda12/hotstep-trainer-cuda12-backend-windows-x64.zip",
    relative_path: "hotstep-trainer-cuda12-backend-windows-x64.zip",
    bytes: 116_410_071,
    unzip_into: Some("hotstep-trainer-75923e70-cuda12"),
    marker: "ggml-cuda.dll",
    pick: &[],
    vram_gb: None,
    note: "",
};

pub(super) fn cuda12_backend() -> &'static Asset {
    trainer_backend(BuiltinPackage::Current)
}

pub(super) fn trainer_backend(package: BuiltinPackage) -> &'static Asset {
    static BACKENDS: [OnceLock<Asset>; BuiltinPackage::ALL.len()] = [const { OnceLock::new() }; BuiltinPackage::ALL.len()];
    BACKENDS[package as usize].get_or_init(|| {
        let source = package.source();
        Asset {
            id: "music-train-cuda12",
            label: "HOT-Step CUDA 12",
            kind: AssetKind::Runtime,
            url: Box::leak(format!("https://github.com/timoncool/YuE2-Studio/releases/download/{}/{}", source.cuda12_backend_tag, source.cuda12_backend_asset).into_boxed_str()),
            relative_path: Box::leak(format!("{}/{}", source.cuda12_backend_tag, source.cuda12_backend_asset).into_boxed_str()),
            bytes: source.cuda12_backend_bytes,
            unzip_into: Some(&source.cuda12_backend_tag),
            marker: "ggml-cuda.dll",
            pick: &[],
            vram_gb: None,
            note: "",
        }
    })
}

fn stage_cuda12_trainer(base: &Path, backend: &Path, directory: &Path) -> Result<PathBuf> {
    let root = base.parent().context("HOT-Step runtime folder")?;
    let copy = |source: &Path, name: &std::ffi::OsStr| -> Result<()> {
        let destination = directory.join(name);
        if std::fs::hard_link(source, &destination).is_err() {
            std::fs::copy(source, destination)?;
        }
        Ok(())
    };
    let name = base.file_name().context("HOT-Step executable filename")?;
    copy(base, name)?;
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        let dll = name.to_string_lossy();
        if entry.file_type()?.is_file() && (matches!(&*dll, "ggml.dll" | "ggml-base.dll") || (dll.starts_with("ggml-cpu-") && dll.ends_with(".dll"))) {
            copy(&entry.path(), &name)?;
        }
    }
    copy(backend, std::ffi::OsStr::new("ggml-cuda.dll"))?;
    Ok(directory.join(name))
}

/// Released downloads for the training pack. Before its Linux archive is
/// published, the trainer is shown separately as unavailable to install.
pub(crate) fn pack() -> &'static [Asset] {
    let pack = selected_pack();
    if cfg!(target_os = "linux") && pack[0].bytes == 0 { &pack[1..] } else { pack }
}

fn selected_pack() -> &'static [Asset] {
    selected_version(BuiltinPackage::Current)
}

fn selected_version(package: BuiltinPackage) -> &'static [Asset] {
    versioned_pack(if cfg!(target_os = "linux") { crate::trainer_cuda_build() } else { None }, package)
}

pub(super) fn builtin_choice(id: Option<&str>) -> Result<BuiltinPackage> {
    BuiltinPackages::configured().choice(id)
}

fn pack_for(build: Option<crate::hardware::CudaBuild>) -> &'static [Asset] {
    versioned_pack(build, BuiltinPackage::Current)
}

fn versioned_pack(build: Option<crate::hardware::CudaBuild>, package: BuiltinPackage) -> &'static [Asset] {
    use crate::components::Pack;
    use crate::hardware::CudaBuild;
    static PACKS: [[Pack; 2]; BuiltinPackage::ALL.len()] =
        [const { [Pack::new(), Pack::new()] }; BuiltinPackage::ALL.len()];
    let linux_build = cfg!(target_os = "linux").then_some(build.unwrap_or(CudaBuild::Cuda13));
    let pack = &PACKS[package as usize][usize::from(linux_build == Some(CudaBuild::Cuda12))];
    pack.get(|required| {
        let mut assets = vec![trainer_asset(package, linux_build)];
        assets.extend(yue_train::TRAINING_FILES.iter().map(|file| *required(file.id)));
        assets
    })
}

fn stage_cuda_build(build: Option<crate::hardware::CudaBuild>, compute: (u32, u32), windows: bool) -> Option<crate::hardware::CudaBuild> {
    if windows {
        crate::trainer_build_for(build, Some(compute), true)
    } else {
        build
    }
}

fn trainer_asset(package: BuiltinPackage, linux_build: Option<crate::hardware::CudaBuild>) -> Asset {
    use crate::hardware::CudaBuild;
    let leak = |text: String| -> &'static str { Box::leak(text.into_boxed_str()) };
    let source = package.source();
    let (archive, bytes, folder, marker) = if let Some(build) = linux_build {
        let (archive, bytes, profile) = match build {
            CudaBuild::Cuda12 => (&source.linux_cuda12_asset, source.linux_cuda12_bytes, "cuda12"),
            CudaBuild::Cuda13 => (&source.linux_asset, source.linux_bytes, "cuda13"),
        };
        (archive.as_str(), bytes, leak(format!("{}-linux-{profile}", source.release_tag)), "music-train")
    } else {
        (source.asset.as_str(), source.bytes, source.release_tag.as_str(), source.shipped_as.as_str())
    };
    Asset {
        id: "music-train",
        label: leak(format!("Trainer (HOT-Step {})", &source.commit[..8])),
        kind: AssetKind::Runtime,
        url: leak(format!("https://github.com/timoncool/YuE2-Studio/releases/download/{}/{archive}", source.release_tag)),
        relative_path: archive,
        bytes,
        unzip_into: Some(folder),
        marker,
        pick: &[],
        vram_gb: None,
        note: "",
    }
}

pub(super) fn linux_trainer_sha256(asset: &Asset) -> Option<&'static str> {
    // Downloader uses this pin for both archive selection and the verified
    // receipt check when deciding whether to skip a queued installation.
    if cfg!(windows) && asset.kind == AssetKind::Runtime
        && matches!(asset.id, "music-train" | "music-train-cuda12")
    {
        return crate::pin_sha::sha256(asset.url);
    }
    if !cfg!(target_os = "linux") || asset.id != "music-train" || asset.kind != AssetKind::Runtime {
        return None;
    }
    linux_trainer_url_sha256(asset.url)
}

pub(super) fn linux_trainer_url_sha256(url: &str) -> Option<&'static str> {
    if !url.starts_with("https://github.com/timoncool/YuE2-Studio/releases/download/hotstep-tools-") {
        return None;
    }
    for package in BuiltinPackage::ALL {
        let source = package.source();
        for (file, hash) in [(&source.linux_cuda12_asset, &source.linux_cuda12_sha256), (&source.linux_asset, &source.linux_sha256)] {
            if !file.is_empty() && hash.len() == 64 && url == format!("https://github.com/timoncool/YuE2-Studio/releases/download/{}/{file}", source.release_tag) {
                return Some(hash);
            }
        }
    }
    None
}

/// The captioner, beside the trainer whose ggml it shares. Picked out of its
/// archive by name, so removing it never takes the trainer's folder along.
const CAPTIONER: &str = "ace-caption.exe";
/// The captioner with the ggml it was built with, processor builds included:
/// it runs where the training pack, which carries the CUDA build, is not
/// installed - a machine without an NVIDIA card is not offered that pack.
const CAPTIONER_PICK: [&str; 12] = [
    CAPTIONER,
    "ggml.dll",
    "ggml-base.dll",
    "ggml-cpu-alderlake.dll",
    "ggml-cpu-cannonlake.dll",
    "ggml-cpu-cascadelake.dll",
    "ggml-cpu-haswell.dll",
    "ggml-cpu-icelake.dll",
    "ggml-cpu-sandybridge.dll",
    "ggml-cpu-skylakex.dll",
    "ggml-cpu-sse42.dll",
    "ggml-cpu-x64.dll",
];

/// The captioner the macOS app bundle and the Linux packages carry in
/// `resources/music-midi`, built with the MIDI transcriber from the same
/// HOT-Step; the downloadable archive is a Windows build.
fn bundled_captioner() -> Option<PathBuf> {
    if cfg!(windows) {
        return None;
    }
    let tool = crate::engine_bundle_root().parent()?.join("music-midi").join("music-caption");
    tool.is_file().then_some(tool)
}

/// Describing dataset songs by ear, optional: HOT-Step's `ace-caption` beside
/// the trainer, MOSS-Music-8B-Instruct (OpenMOSS, Apache-2.0; GGUF by
/// scragnog) for what it hears and Beat This! (CPJKU, MIT; ONNX by
/// mosynthkey) for the beat.
pub(crate) fn listen_pack() -> &'static [Asset] {
    static PACK: crate::components::Pack = crate::components::Pack::new();
    PACK.get(|required| {
        let leak = |text: String| -> &'static str { Box::leak(text.into_boxed_str()) };
        let source = trainer_source();
        vec![
            Asset {
                id: "ace-caption",
                label: leak(format!("Captioner (HOT-Step {})", &source.commit[..8])),
                kind: AssetKind::Runtime,
                url: leak(format!("https://github.com/timoncool/YuE2-Studio/releases/download/{}/{}", source.release_tag, source.caption_asset)),
                relative_path: leak(source.caption_asset.clone()),
                bytes: source.caption_bytes,
                unzip_into: Some(trainer_folder()),
                marker: CAPTIONER,
                pick: &CAPTIONER_PICK,
                vram_gb: None,
                note: "",
            },
            *required("moss-audio"),
            *required("moss-lm"),
            *required("moss-lm-q4"),
            *required("beat-this"),
        ]
    })
}


/// The listening pack for this way of hearing. Where the song is heard on the card, the
/// captioner comes in the CUDA trainer archive (it carries `ace-caption.exe` with the CUDA
/// ggml); its own archive has no CUDA backend and would describe on the processor.
fn listen_files_for(hearing: crate::listen::Hearing) -> impl Iterator<Item = &'static Asset> {
    let on_card = cfg!(windows) && hearing.on_card;
    let trainer = on_card.then(|| &pack()[0]);
    listen_pack()
        .iter()
        .filter(move |asset| !asset.id.starts_with("moss-lm") || asset.relative_path.ends_with(hearing.lm))
        .filter(move |asset| !(on_card && asset.marker == CAPTIONER))
        .chain(trainer)
}

fn now() -> String {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs().to_string()).unwrap_or_default()
}

/// The trainer adds staging directories and temporary filenames to the output path.
#[cfg(windows)]
fn joint_checkpoint_paths(mut stage: yue_train::TrainingStage) -> Result<yue_train::TrainingStage> {
    use std::ffi::OsStr;

    if stage.args.first().map(|arg| arg.as_os_str()) != Some(OsStr::new("yue2-joint-train")) {
        return Ok(stage);
    }
    let mut args = stage.args.iter_mut();
    while let Some(flag) = args.next() {
        let output = flag == "--output";
        if !output && flag != "--resume" {
            continue;
        }
        let value = args.next().context("the trainer is missing its checkpoint path")?;
        let path = Path::new(value);
        // Canonicalize the existing parent of a new output directory; the trainer
        // requires the output itself to be absent. For resume, the file already exists.
        let extended = if output {
            let parent = path.parent().filter(|parent| !parent.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
            let folder = path.file_name().context("the training output has no directory name")?;
            std::fs::canonicalize(parent).map(|parent| parent.join(folder))
        } else {
            std::fs::canonicalize(path)
        }
        .with_context(|| format!("resolve the trainer's checkpoint path {}", path.display()))?;
        *value = extended.into_os_string();
    }
    Ok(stage)
}

/// The trainer prints the file error before a short stage summary. Keep both for the run card.
#[derive(Default)]
struct TrainerFailure {
    file_error: Option<String>,
    preparation_error: Option<String>,
    device_memory_error: Option<String>,
    summary: String,
    ort_cuda_unavailable: bool,
    panic_detail_pending: bool,
}

impl TrainerFailure {
    fn is_device_memory_error(line: &str) -> bool {
        let lower = line.to_ascii_lowercase();
        [
            "cuda out of memory", "cuda error: out of memory", "cuda_error_out_of_memory",
            "block workspace allocation failed", "device tape backend allocation failed",
        ].iter().any(|reason| lower.contains(*reason))
    }

    fn observe_joint(&mut self, line: &str) {
        if Self::is_device_memory_error(line) {
            self.device_memory_error.get_or_insert_with(|| line.to_owned());
        } else {
            self.observe(line);
        }
    }

    fn observe_rvc(&mut self, line: &str) {
        // rvc-core registers CUDA followed by CPU for the ONNX feature
        // extractors. ort rc.13 logs a recoverable registration failure at
        // ERROR level. It is not the exit reason of the Burn trainer.
        if line.contains("An error occurred when attempting to register")
            && line.contains("CUDAExecutionProvider")
            && line.contains("CUDA execution provider is not enabled in this build")
        {
            self.ort_cuda_unavailable = true;
            return;
        }
        if self.panic_detail_pending && !line.trim().is_empty() {
            self.panic_detail_pending = false;
            self.summary.push(' ');
            self.summary.push_str(line.trim());
        } else if line.starts_with("[STWrite]") {
            self.observe_common(line);
        } else if self.summary.is_empty() && line.contains("panicked at ") {
            self.summary = line.to_owned();
            self.panic_detail_pending = line.trim_end().ends_with(':');
        } else if self.summary.is_empty() {
            // Later launcher summaries can contain "error" too. Preserve
            // the first actual RVC failure, not its generic shutdown message.
            self.observe_common(line);
        }
    }

    fn observe(&mut self, line: &str) {
        if let Some(reason) = line.strip_prefix("YuE2 native preparation:") {
            if !reason.trim().is_empty() && self.preparation_error.is_none() {
                self.preparation_error = Some(line.to_owned());
            }
        } else {
            self.observe_common(line);
        }
    }

    fn observe_common(&mut self, line: &str) {
        if line.starts_with("[STWrite]") {
            self.file_error = Some(line.to_owned());
        } else if line.contains("FATAL") || line.to_ascii_lowercase().contains("error") || line.starts_with("ace-train ") && line.contains("failed") {
            self.summary = line.to_owned();
        }
    }

    fn message(self) -> String {
        [self.file_error, self.preparation_error, self.device_memory_error, Some(self.summary)]
            .into_iter()
            .flatten()
            .filter(|detail| !detail.is_empty())
            .collect::<Vec<_>>()
            .join(" | ")
    }
}

fn new_id() -> String {
    uuid::Uuid::now_v7().simple().to_string()
}

/// A bare `name.wav`: no folder, no drive (`C:x.wav` is a path on Windows).
fn is_plain_wav_name(name: &str) -> bool {
    name.ends_with(".wav") && !name.contains([':', '/', '\\']) && Path::new(name).file_name().and_then(|n| n.to_str()) == Some(name) && name != ".wav"
}

fn safe_id(id: &str) -> Result<&str> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        bail!("not an id: {id}");
    }
    Ok(id)
}

fn same_dataset_id(left: &str, right: &str) -> bool {
    if cfg!(windows) {
        left.eq_ignore_ascii_case(right)
    } else {
        left == right
    }
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    let temporary = path.with_extension(format!("{}.part", new_id()));
    std::fs::write(&temporary, serde_json::to_vec_pretty(value)?)?;
    std::fs::rename(&temporary, path)?;
    Ok(())
}

fn read_json<T: for<'a> Deserialize<'a>>(path: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// A run's trained steps, one JSON line each, beside its run.json.
const STEPS_FILE: &str = "steps.jsonl";

/// A run as its folder holds it: run.json, with the steps from their own file
/// once it exists. A line still being written has no newline yet and is left
/// for the next read, and one a stop cut off mid-write goes with the next step's
/// append.
fn read_run(dir: &Path) -> Option<Run> {
    let mut run: Run = read_json(&dir.join("run.json"))?;
    if let Ok(text) = std::fs::read_to_string(dir.join(STEPS_FILE)) {
        let complete = &text[..text.rfind('\n').map_or(0, |end| end + 1)];
        let mut steps = Vec::new();
        for line in complete.lines() {
            match serde_json::from_str(line) {
                Ok(record) => steps.push(record),
                Err(error) => eprintln!("[ERROR] {}: a step line that is not JSON is left out ({error}): {line}", dir.join(STEPS_FILE).display()),
            }
        }
        run.steps = steps;
    }
    Some(run)
}

fn write_steps(dir: &Path, steps: &[TrainingStepRecord]) -> Result<()> {
    let mut lines = String::new();
    for record in steps {
        lines.push_str(&serde_json::to_string(record)?);
        lines.push('\n');
    }
    let path = dir.join(STEPS_FILE);
    let temporary = path.with_extension(format!("{}.part", new_id()));
    std::fs::write(&temporary, lines)?;
    std::fs::rename(&temporary, &path)?;
    Ok(())
}

impl Training {
    pub fn new(data_root: &Path, engine: &str) -> Self {
        let root = data_root.join("training");
        let _ = fs::create_dir_all(root.join("models/own"));
        let training = Self {
            downloader: Downloader::with_runtimes(root.clone(), tools_root(data_root)),
            generation_models: data_root.join("models").join(crate::model_manager::ENGINE_ID),
            root,
            engine: engine.to_string(),
            active: RwLock::new(None),
            card_released: tokio::sync::Notify::new(),
            edits: std::sync::Mutex::new(()),
            ended: std::sync::OnceLock::new(),
            step_stages: std::sync::Mutex::new(yue_train::StepStages::default()),
            f32_path: std::sync::atomic::AtomicBool::new(false),
        };
        training.remove_older_trainers();
        training
    }

    /// Who is told how each run ends; set once.
    pub fn on_run_ended(&self, ended: RunEnded) {
        let _ = self.ended.set(ended);
    }

    pub fn downloader(&self) -> &Downloader {
        &self.downloader
    }

    /// The trainer: where `YUE_TRAIN_BIN` points in a developer build, else
    /// the one the pack unpacked.
    fn trainer(&self, asset: &Asset) -> PathBuf {
        std::env::var_os("YUE_TRAIN_BIN")
            .map(PathBuf::from)
            .unwrap_or_else(|| self.downloader.picked_into(asset).join(asset.marker))
    }

    fn previous_trainer(&self) -> PathBuf {
        self.downloader.picked_into(&PREVIOUS_TRAINER).join(PREVIOUS_TRAINER.marker)
    }

    fn trainer_backend_for(&self, trainer: &Path) -> Option<&'static Asset> {
        if trainer == self.previous_trainer() {
            return Some(&PREVIOUS_CUDA12_BACKEND);
        }
        BuiltinPackage::ALL.into_iter().find(|package| {
            let source = package.source();
            trainer == self.downloader.runtime_dir(&source.release_tag).join(&source.shipped_as)
        }).map(trainer_backend)
    }

    /// The built-in trainer is the default for existing runs and recipes.
    fn builtin_identity(&self, trainer: &Path, package: BuiltinPackage) -> Result<TrainerIdentity> {
        let version = if std::env::var_os("YUE_TRAIN_BIN").is_some() {
            format!("local-{}", crate::install_record::sha256_of(trainer)?)
        } else if trainer == self.previous_trainer() {
            PREVIOUS_BUILTIN_VERSION.into()
        } else {
            package.source().commit.clone()
        };
        Ok(TrainerIdentity {
            id: BUILTIN_TRAINER.into(),
            version,
            generation: None,
            optimizer_format: YUE2_STATE_FORMAT.into(),
            weights_revision: yue_train::WEIGHTS_REVISION.into(),
        })
    }

    async fn select_trainer(&self, id: Option<&str>, saved: Option<&TrainerIdentity>, continuing: bool) -> Result<(PathBuf, TrainerIdentity)> {
        anyhow::ensure!(id.is_none() || (!continuing && saved.is_none()),
            "The trainer for a checkpoint cannot be overridden.");
        if let Some(saved) = saved {
            saved.check_resume_format()?;
        }
        let requested = saved.map(|identity| identity.id.as_str()).or(id);
        if is_catalogue_trainer(requested) {
            let schema = recipe_schema::catalogue().into_iter().find(|schema| Some(schema.trainer_id.as_str()) == requested)
                .context("The signed trainer generation is not available in the component catalogue.")?;
            let (asset, digest) = recipe_schema::package(&schema)?;
            let identity = catalogue_identity(&schema, digest);
            anyhow::ensure!(saved.is_none_or(|saved| identity.can_resume(saved)),
                "The original signed trainer generation is required to continue this checkpoint.");
            anyhow::ensure!(self.downloader.is_selected_verified(asset), "Install the selected signed trainer first.");
            anyhow::ensure!(self.shared_weights_ready(), "the YuE2 shared training weights are not downloaded yet");
            return Ok((self.downloader.picked_into(asset.asset).join(asset.asset.marker), identity));
        }
        let package = if continuing || saved.is_some() {
            BuiltinPackages::configured().resume(saved)?
        } else {
            builtin_choice(id)?
        };
        let selected = self.select_builtin_trainer(saved, continuing, package);
        let (trainer, identity) = if continuing && saved.is_none() {
            selected.context("This run has no trainer identity; install the retained YuE2 5.5 trainer to continue it.")?
        } else {
            selected?
        };
        if let Some(saved) = saved && !identity.can_resume(saved) {
            bail!("Install the original trainer generation before continuing this checkpoint.");
        }
        if cfg!(windows) && crate::trainer_cuda_build() == Some(crate::hardware::CudaBuild::Cuda12)
            && let Some(backend) = self.trainer_backend_for(&trainer)
            && !self.downloader.is_verified_install(backend) {
            bail!("Install the HOT-Step CUDA 12 backend for this trainer from the training pack");
        }
        if !self.shared_weights_ready() {
            bail!("the YuE2 shared training weights are not downloaded yet");
        }
        Ok((trainer, identity))
    }

    fn select_builtin_trainer(&self, saved: Option<&TrainerIdentity>, continuing: bool, package: BuiltinPackage) -> Result<(PathBuf, TrainerIdentity)> {
        let asset = &selected_version(package)[0];
        let program = self.trainer(asset);
        if self.installed(asset) {
            let identity = self.builtin_identity(&program, package)?;
            return Ok((program, identity));
        }
        if cfg!(windows) && continuing && package == BuiltinPackage::V55
            && std::env::var_os("YUE_TRAIN_BIN").is_none()
            && saved.is_none_or(|identity| identity.version == PREVIOUS_BUILTIN_VERSION && identity.generation.is_none())
            && self.downloader.is_verified_install(&PREVIOUS_TRAINER)
        {
            let previous = self.previous_trainer();
            let identity = self.builtin_identity(&previous, package)?;
            return Ok((previous, identity));
        }
        if cfg!(target_os = "linux") {
            crate::downloads::validate_download(asset)?;
        }
        bail!("the trainer is not installed: {} has no completed installation", program.display());
    }

    pub(super) fn with_generation_models(mut self, root: PathBuf) -> Self {
        self.generation_models = root;
        self
    }

    pub(super) fn training_base_asset(id: &str) -> Result<&'static Asset> {
        if id == STOCK_BASE {
            return pack().iter().find(|asset| asset.id == yue_train::TRAINING_FILES[0].id)
                .context("stock training base");
        }
        alternate_bases().find(|asset| asset.id == id)
            .with_context(|| format!("Unknown YuE2 training base: {id}"))
    }

    pub(super) fn own_base_id(id: &str) -> bool {
        id.starts_with(OWN_BASE_PREFIX)
    }

    pub(super) fn own_bases_directory(&self) -> PathBuf {
        self.models_dir().join("own")
    }

    /// The folder of the person's own training bases, made first when it is not there yet.
    pub(super) fn ensure_own_bases_directory(&self) -> Result<PathBuf> {
        let folder = self.own_bases_directory();
        fs::create_dir_all(&folder).with_context(|| format!("create {}", folder.display()))?;
        Ok(folder)
    }

    fn own_base_file(&self, id: &str) -> Result<PathBuf> {
        let name = id.strip_prefix(OWN_BASE_PREFIX).context("not a custom training base")?;
        let path = Path::new(name);
        anyhow::ensure!(path.file_name() == Some(path.as_os_str())
            && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("safetensors")),
            "invalid custom YuE2 training file name");
        let file = self.own_bases_directory().join(path);
        anyhow::ensure!(file.is_file(), "custom training base is missing: {}", file.display());
        Ok(file)
    }

    pub(super) fn base_choices(&self) -> Vec<serde_json::Value> {
        let mut choices: Vec<_> = std::iter::once(STOCK_BASE).chain(alternate_bases().map(|asset| asset.id))
            .filter_map(|id| Self::training_base_asset(id).ok().map(|asset| (id, asset)))
            .map(|(id, asset)| serde_json::json!({
                "id": id, "label": asset.label, "bytes": asset.bytes,
                "installed": self.installed(asset), "note": asset.note,
                "requires_native_bases": ftw_model(id).is_some(),
            }))
            .collect();
        choices.extend(self.installed_gguf_choices());
        let mut own: Vec<_> = fs::read_dir(self.own_bases_directory()).into_iter().flatten().flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                let id = format!("{OWN_BASE_PREFIX}{name}");
                let file = self.own_base_file(&id).ok()?;
                let bytes = file.metadata().ok()?.len();
                let depth = native_bases::custom_file_depth(&file).ok()?;
                Some((name, id, bytes, depth))
            }).collect();
        own.sort_unstable();
        choices.extend(own.into_iter().map(|(label, id, bytes, depth)| serde_json::json!({
            "id": id, "label": label, "bytes": bytes, "installed": true, "note": "",
            "requires_native_bases": depth != 28,
        })));
        choices
    }

    pub(super) fn validate_base_install(&self, id: &str) -> Result<()> {
        self.installed_base_needs_native(id).map(|_| ())
    }

    fn installed_base_needs_native(&self, id: &str) -> Result<bool> {
        if Self::own_base_id(id) {
            Ok(native_bases::custom_file_depth(&self.own_base_file(id)?)? != 28)
        } else if id.starts_with(native_bases::PREFIX) {
            self.installed_gguf(id)?;
            Ok(true)
        } else {
            Self::training_base_asset(id)?;
            Ok(ftw_model(id).is_some())
        }
    }

    pub(super) async fn install_base(&self, id: &str, package: BuiltinPackage) -> Result<()> {
        self.validate_base_install(id)?;
        let asset = Self::training_base_asset(id).ok();
        let missing: Vec<_> = selected_version(package).iter().filter(|file| file.id != yue_train::TRAINING_FILES[0].id)
            .chain(asset)
            .filter(|file| !self.installed(file))
            .collect();
        if !missing.is_empty() {
            self.downloader.install_all(BASE_SCOPE, &missing).await?;
        }
        Ok(())
    }

    pub(super) async fn install_catalogue_trainer(&self, base_id: &str, trainer_id: &str) -> Result<bool> {
        let schema = recipe_schema::catalogue().into_iter().find(|schema| schema.trainer_id == trainer_id)
            .context("The signed trainer generation is not available in the component catalogue.")?;
        let (trainer, _) = recipe_schema::package(&schema)?;
        if self.installed_base_needs_native(base_id)?
            && !schema.runtime.as_ref().is_some_and(|runtime| runtime.supports_native_bases)
        {
            bail!("Choose a YuE2 trainer with native GGUF and variable-depth support for this base.");
        }
        let files = pack().iter()
            .filter(|asset| asset.id != "music-train" && asset.id != yue_train::TRAINING_FILES[0].id)
            .chain(Self::training_base_asset(base_id).ok())
            .filter(|file| !self.installed(file))
            .map(crate::downloads::DownloadAsset::select)
            .chain(std::iter::once(trainer)).collect();
        self.downloader.start_verified_selected(BASE_SCOPE, files).await
    }

    async fn resolve_training_base(
        &self,
        requested: Option<&str>,
        saved: Option<&TrainingBaseIdentity>,
        companion: &Path,
        tokenizer: Option<&Path>,
        trainer: &TrainerIdentity,
    ) -> Result<(PathBuf, TrainingBaseIdentity)> {
        let id = saved.map(|value| value.id.as_str()).or(requested).unwrap_or(STOCK_BASE);
        let custom = Self::own_base_id(id);
        let gguf = id.starts_with(native_bases::PREFIX);
        if (gguf || ftw_model(id).is_some()) && !trainer.supports_native_bases() {
            bail!("Choose a YuE2 trainer with native GGUF and variable-depth support for this base.");
        }
        let mut with_companion = ftw_model(id).is_none();
        let mut custom_depth = None;
        let (checkpoint, label, expected) = if gguf {
            let (file, base) = self.installed_gguf(id)?;
            with_companion = base.community.is_none();
            (file, base.file, Some(base.sha256))
        } else if custom {
            let file = self.own_base_file(id)?;
            let depth = native_bases::custom_file_depth(&file)?;
            anyhow::ensure!(depth == 28 || trainer.supports_native_bases(), "Select a variable-depth trainer for the {depth}-layer YuE2 base.");
            with_companion = depth == 28;
            custom_depth = Some(depth);
            (file, id, None)
        } else {
            let asset = Self::training_base_asset(id)?;
            if !self.installed(asset) {
                bail!("Install the YuE2 training base `{}` before training.", asset.label);
            }
            let expected = if id == STOCK_BASE {
                Some("96fe199377309001ed8cd26a944baeee8cc31a20ba7c36d1d3c0a7e1f4149db6")
            } else {
                crate::pin_sha::sha256(asset.url)
            };
            (self.root.join(asset.relative_path), asset.label, expected)
        };
        let source = checkpoint.clone();
        let decoder = with_companion.then(|| companion.to_owned());
        let active_own = if custom && saved.is_none() {
            Some(tokenizer.context("select the paired custom YuE2 generation GGUF")?.to_owned())
        } else {
            None
        };
        let (checkpoint_sha256, companion_sha256, active_own_sha) = tokio::task::spawn_blocking(move || {
            Ok::<_, anyhow::Error>((
                crate::install_record::sha256_of(&source).context("hash the training checkpoint")?,
                decoder.as_deref().map(generation_model_sha).transpose().context("hash the decoder companion")?.unwrap_or_default(),
                active_own.as_deref().map(generation_model_sha).transpose()?,
            ))
        }).await??;
        if expected.is_some_and(|expected| expected != checkpoint_sha256) {
            bail!("The YuE2 training base `{label}` differs from its published SHA-256.");
        }
        if let (Some(depth), Some(sha)) = (custom_depth, active_own_sha.as_deref()) {
            native_bases::check_custom_pair(depth, sha)?;
        }
        let own_backbone_sha256 = saved.and_then(|original| original.own_backbone_sha256.clone()).or(active_own_sha);
        let identity = TrainingBaseIdentity { id: id.into(), checkpoint_sha256, companion_sha256, own_backbone_sha256 };
        if saved.is_some_and(|original| original != &identity) {
            bail!("The checkpoint needs the original YuE2 training base and decoder companion to continue.");
        }
        Ok((checkpoint, identity))
    }

    pub fn models_dir(&self) -> PathBuf {
        self.root.join("models")
    }

    /// The captioner: `YUE_CAPTION_BIN` in a developer build, the one bundled
    /// beside the MIDI transcriber on macOS and Linux, else the one the
    /// listening pack unpacked beside the trainer.
    pub fn captioner(&self) -> PathBuf {
        std::env::var_os("YUE_CAPTION_BIN")
            .map(PathBuf::from)
            .or_else(bundled_captioner)
            .unwrap_or_else(|| self.downloader.runtime_dir(trainer_folder()).join(CAPTIONER))
    }

    pub fn moss_dir(&self) -> PathBuf {
        self.models_dir().join("moss")
    }

    pub fn audio_facts_dir(&self) -> PathBuf {
        self.models_dir().join("audio-facts")
    }

    fn listen_installed(&self, asset: &Asset) -> bool {
        if asset.marker == CAPTIONER {
            return self.captioner().is_file();
        }
        self.downloader.is_installed(asset)
    }

    /// The listening pack this machine downloads and runs: every file but the MOSS-Music build its card does not take
    /// (`listen::hearing`).
    fn listen_files(&self) -> impl Iterator<Item = &'static Asset> {
        listen_files_for(crate::listen::hearing(&crate::hardware::hardware(), false))
    }

    /// The listening pack's files with whether each is on disk.
    pub fn listen_status(&self) -> Vec<serde_json::Value> {
        self.listen_files()
            .map(|asset| serde_json::json!({ "id": asset.id, "label": asset.label, "bytes": asset.bytes, "installed": self.listen_installed(asset) }))
            .collect()
    }

    pub fn listen_ready(&self) -> bool {
        self.listen_files().all(|asset| self.listen_installed(asset))
    }

    /// A machine may have Q8 installed for training but not Q4 for quick
    /// interactive descriptions. Keep the optional model independent of the
    /// training pack's existing completeness requirements.
    pub fn caption_model_installed(&self, name: &str) -> bool {
        listen_pack()
            .iter()
            .find(|asset| asset.relative_path.ends_with(name) && asset.id.starts_with("moss-lm"))
            .is_some_and(|asset| self.listen_installed(asset))
    }

    pub fn listening_support_ready(&self) -> bool {
        self.listen_files()
            .filter(|asset| !asset.id.starts_with("moss-lm"))
            .all(|asset| self.listen_installed(asset))
    }

    pub async fn install_fast_caption_model(&self) -> Result<()> {
        let asset = listen_pack().iter().find(|asset| asset.id == "moss-lm-q4")
            .context("fast MOSS-Music model not found in the listening pack")?;
        if self.listen_installed(asset) { return Ok(()); }
        self.downloader.install_all(LISTEN_SCOPE, &[asset]).await
    }

    pub async fn install_listen(&self) -> Result<()> {
        let missing: Vec<&'static Asset> = self.listen_files().filter(|asset| !self.listen_installed(asset)).collect();
        if missing.is_empty() {
            return Ok(());
        }
        self.downloader.install_all(LISTEN_SCOPE, &missing).await
    }

    fn datasets_dir(&self) -> PathBuf {
        self.root.join("datasets")
    }

    fn runs_dir(&self) -> PathBuf {
        self.root.join("runs")
    }

    fn dataset_dir(&self, id: &str) -> Result<PathBuf> {
        Ok(self.datasets_dir().join(safe_id(id)?))
    }

    /// Where a dataset keeps its separated vocals: `<song>/vocals.wav`, the
    /// layout the trainer's aligner reads.
    fn vocals_dir(&self, id: &str) -> Result<PathBuf> {
        Ok(self.dataset_dir(id)?.join("vocals"))
    }

    /// The separated vocals of one dataset song, whether or not made yet.
    pub fn item_vocals(&self, id: &str, item_id: &str) -> Result<PathBuf> {
        let dataset = self.dataset(id)?;
        let item = dataset.items.iter().find(|item| item.id == item_id).with_context(|| format!("no song {item_id} in the dataset"))?;
        Ok(self.vocals_dir(id)?.join(item.file.trim_end_matches(".wav")).join("vocals.wav"))
    }

    /// Songs with lyrics whose vocals are not separated yet.
    fn missing_vocals(&self, dataset: &Dataset) -> Result<Vec<(PathBuf, PathBuf)>> {
        let audio = self.dataset_dir(&dataset.id)?.join("audio");
        let vocals = self.vocals_dir(&dataset.id)?;
        Ok(dataset
            .items
            .iter()
            .filter(|item| !item.instrumental && !item.lyrics.trim().is_empty())
            .map(|item| (audio.join(&item.file), vocals.join(item.file.trim_end_matches(".wav")).join("vocals.wav")))
            .filter(|(_, out)| !out.is_file())
            .collect())
    }

    fn run_dir(&self, id: &str) -> Result<PathBuf> {
        Ok(self.runs_dir().join(safe_id(id)?))
    }

    fn installed(&self, asset: &Asset) -> bool {
        if asset.id == "music-train" {
            if std::env::var_os("YUE_TRAIN_BIN").is_some() {
                return self.trainer(asset).is_file();
            }
            return self.downloader.is_verified_install(asset);
        }
        self.downloader.is_installed(asset)
    }

    /// The pack's files with whether each is on disk.
    pub fn pack_status(&self) -> Vec<serde_json::Value> {
        selected_pack()
            .iter()
            .map(|asset| serde_json::json!({ "id": asset.id, "label": asset.label, "bytes": asset.bytes, "installed": self.installed(asset) }))
            .collect()
    }

    pub(super) fn shared_weights_ready(&self) -> bool {
        pack().iter().filter(|asset| asset.id != "music-train" && asset.id != yue_train::TRAINING_FILES[0].id)
            .all(|asset| self.installed(asset))
    }

    pub(super) fn weights_ready(&self) -> bool {
        pack().iter().filter(|asset| asset.id != "music-train").all(|asset| self.installed(asset))
    }

    pub(super) async fn trainer_choices(&self) -> Vec<serde_json::Value> {
        let cuda12 = cfg!(windows) && crate::trainer_cuda_build() == Some(crate::hardware::CudaBuild::Cuda12);
        let schemas = recipe_schema::catalogue();
        let packages = BuiltinPackages::configured();
        let mut choices: Vec<_> = packages.available().map(|package| {
            let id = package.selector();
            let bundle = &selected_version(package)[0];
            let version = package.source();
            let label = match package {
                BuiltinPackage::Current => bundle.label.to_owned(),
                BuiltinPackage::V60 => format!("{} · 6.0", bundle.label),
                BuiltinPackage::V55 => format!("{} · 5.5", bundle.label),
            };
            let mut row = serde_json::json!({
                "id": id,
                "label": label,
                "version": version.commit,
                "supports_native_bases": packages.supports_native_bases(package),
                "installed": self.installed(bundle) && (!cuda12 || self.downloader.is_verified_install(trainer_backend(package))),
                "bytes": bundle.bytes,
            });
            if packages.supports_planner_memory(package) {
                row["memory_recipe_fields"] = serde_json::json!(yue_train::memory_recipe_fields());
            }
            if std::env::var_os("YUE_TRAIN_BIN").is_none()
                && let Some(schema) = schemas.iter().find(|schema| schema.trainer_id == id && schema.trainer_version == version.commit)
            {
                schema.describe(&mut row);
            }
            row
        }).collect();
        choices.extend(schemas.iter().filter_map(|schema| {
            let runtime = schema.runtime.as_ref()?;
            let (asset, _) = recipe_schema::package(schema).ok()?;
            let mut row = serde_json::json!({
                "id": schema.trainer_id, "label": asset.asset.label, "version": schema.trainer_version,
                "supports_native_bases": runtime.supports_native_bases,
                "installed": self.downloader.is_selected_verified(asset), "bytes": asset.asset.bytes,
            });
            schema.describe(&mut row);
            Some(row)
        }));
        choices
    }

    pub fn pack_ready(&self) -> bool {
        selected_pack().iter().all(|asset| self.installed(asset))
    }

    pub(super) fn validate_pack_install(&self) -> Result<()> {
        self.validate_version_install(BuiltinPackage::Current, STOCK_BASE)
    }

    pub(super) fn validate_version_install(&self, package: BuiltinPackage, base: &str) -> Result<()> {
        if !BuiltinPackages::configured().supports_native_bases(package) && (ftw_model(base).is_some() || base.starts_with(native_bases::PREFIX)
            || (Self::own_base_id(base) && self.installed_base_needs_native(base)?))
        {
            bail!("Choose a YuE2 trainer with native GGUF and variable-depth support for this base.");
        }
        let trainer = &selected_version(package)[0];
        if cfg!(target_os = "linux") && !self.installed(trainer) {
            crate::downloads::validate_download(trainer)?;
        }
        Ok(())
    }

    pub async fn install_pack(&self) -> Result<()> {
        let missing: Vec<&'static Asset> = selected_pack().iter().filter(|asset| !self.installed(asset)).collect();
        if !missing.is_empty() {
            self.downloader.install_all(SCOPE, &missing).await?;
        }
        self.remove_older_trainers();
        Ok(())
    }

    /// Retire older tools once the upgrade is complete, keeping the compatible
    /// predecessor available for continuations that started during the upgrade.
    fn remove_older_trainers(&self) {
        let runtime = &selected_pack()[0];
        let managed = self.downloader.picked_into(runtime).join(runtime.marker);
        if managed.is_file() && self.downloader.is_verified_install(runtime) {
            let retained = PREVIOUS_TRAINER.unzip_into.filter(|_| cfg!(windows));
            remove_older_tool_folders(&self.downloader, trainer_folder(), retained, "music-train");
        }
    }

    // ── datasets ────────────────────────────────────────────────────────────

    pub fn datasets(&self) -> Vec<Dataset> {
        let Ok(entries) = std::fs::read_dir(self.datasets_dir()) else { return Vec::new() };
        let mut list: Vec<Dataset> = entries
            .flatten()
            .filter(|entry| entry.path().join("dataset.json").is_file())
            .filter_map(|entry| match read_dataset(&entry.path().join("dataset.json")) {
                Ok(dataset) => Some(dataset),
                Err(error) => {
                    eprintln!("[ERROR] {error:#}");
                    None
                }
            })
            .collect();
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        list
    }

    pub fn dataset(&self, id: &str) -> Result<Dataset> {
        let path = self.dataset_dir(id)?.join("dataset.json");
        if !path.is_file() {
            bail!("no dataset {id}");
        }
        read_dataset(&path)
    }

    fn save_dataset(&self, dataset: &Dataset) -> Result<()> {
        let dir = self.dataset_dir(&dataset.id)?;
        std::fs::create_dir_all(dir.join("audio"))?;
        write_json(&dir.join("dataset.json"), dataset)
    }

    pub fn create_dataset(&self, name: &str, trigger: &str) -> Result<Dataset> {
        let name = name.trim();
        if name.is_empty() {
            bail!("a dataset needs a name");
        }
        // every dataset has a trigger word from the start; the user can change it
        let trigger = if trigger.trim().is_empty() { trigger_from(name) } else { trigger.trim().to_string() };
        let dataset = Dataset { format: dataset_format(), id: new_id(), name: name.into(), trigger, trigger_chosen: false, created_at: now(), items: Vec::new() };
        self.save_dataset(&dataset)?;
        Ok(dataset)
    }

    pub fn update_dataset(&self, id: &str, name: Option<String>, trigger: Option<String>) -> Result<Dataset> {
        let _edit = self.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut dataset = self.dataset(id)?;
        if let Some(name) = name.map(|name| name.trim().to_string()).filter(|name| !name.is_empty()) {
            dataset.name = name;
        }
        if let Some(trigger) = trigger {
            dataset.trigger = trigger.trim().into();
            dataset.trigger_chosen = true;
        }
        self.save_dataset(&dataset)?;
        Ok(dataset)
    }

    /// Adds a song, stored as 48 kHz 24-bit WAV whatever it came as: the
    /// model's own rate, and more depth than any source has.
    /// `instrumental` is what is known of the song: a library song made without
    /// lyrics is one, an audio file is sung until recognition hears no words.
    #[allow(clippy::too_many_arguments)]
    pub fn add_item(&self, id: &str, source_audio: &Path, title: &str, artist: &str, style: &str, lyrics: &str, instrumental: bool, source: &str) -> Result<Dataset> {
        self.dataset(id)?;
        let audio = crate::audio_pcm::decode_stereo(source_audio)?;
        self.add_audio(id, audio, title, artist, style, lyrics, instrumental, source)
    }

    /// A whole-album file cut into its songs by the cue sheet beside it; the
    /// album is decoded once. Pieces under ten seconds, such as a hidden
    /// intro, are left out.
    pub fn add_album(&self, id: &str, source_audio: &Path, tracks: &[CueTrack], artist: &str, source: &str) -> Result<Dataset> {
        let album = crate::audio_pcm::decode_stereo(source_audio)?;
        let rate = album.rate as f64;
        let mut dataset = self.dataset(id)?;
        for (index, track) in tracks.iter().enumerate() {
            let start = ((track.start * rate) as usize).min(album.frames());
            let end = tracks.get(index + 1).map_or(album.frames(), |next| ((next.start * rate) as usize).min(album.frames()));
            if (end.saturating_sub(start) as f64) < 10.0 * rate {
                continue;
            }
            let piece = audio_post::Stereo::new(album.left[start..end].to_vec(), album.right[start..end].to_vec(), album.rate);
            let performer = if track.performer.is_empty() { artist } else { track.performer.as_str() };
            dataset = self.add_audio(id, piece, &track.title, performer, "", "", false, &format!("{source}#{}", index + 1))?;
        }
        Ok(dataset)
    }

    #[allow(clippy::too_many_arguments)]
    fn add_audio(&self, id: &str, audio: audio_post::Stereo, title: &str, artist: &str, style: &str, lyrics: &str, instrumental: bool, source: &str) -> Result<Dataset> {
        let audio = if audio.rate == 48_000 { audio } else { audio.resampled(48_000)? };
        let seconds = audio.frames() as f64 / 48_000.0;
        if seconds < 10.0 {
            bail!("{title} is shorter than ten seconds; the trainer cuts songs into ten-second pieces");
        }
        let item_id = new_id();
        let file = format!("{item_id}.wav");
        crate::audio_pcm::write_wav24(&self.dataset_dir(id)?.join("audio").join(&file), &audio)?;
        let _edit = self.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut dataset = self.dataset(id)?;
        dataset.items.push(DatasetItem {
            id: item_id,
            title: title.trim().into(),
            artist: artist.trim().into(),
            lyrics_source: String::new(),
            style: style.trim().into(),
            lyrics: lyrics.trim().into(),
            instrumental,
            file,
            seconds,
            source: source.into(),
            lyrics_state: lyrics_state_of(lyrics, instrumental),
            style_state: style_state_of(style),
            heard: None,
            flash_meta: FlashMeta::default(),
        });
        self.save_dataset(&dataset)?;
        Ok(dataset)
    }

    pub fn update_item(&self, id: &str, item_id: &str, patch: ItemPatch) -> Result<Dataset> {
        let _edit = self.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut dataset = self.dataset(id)?;
        let item = dataset.items.iter_mut().find(|item| item.id == item_id).with_context(|| format!("no song {item_id} in the dataset"))?;
        if let Some(title) = patch.title {
            item.title = title.trim().into();
        }
        if let Some(artist) = patch.artist {
            item.artist = artist.trim().into();
        }
        if let Some(source) = patch.lyrics_source {
            item.lyrics_source = source;
        }
        if let Some(style) = patch.style {
            item.style = style.trim().into();
        }
        if let Some(lyrics) = patch.lyrics {
            item.lyrics = lyrics.trim().into();
        }
        if let Some(instrumental) = patch.instrumental {
            item.instrumental = instrumental;
        }
        if let Some(state) = patch.lyrics_state {
            item.lyrics_state = state;
        }
        if let Some(state) = patch.style_state {
            item.style_state = state;
        }
        item.flash_meta.update(patch.flash_meta, patch.heard.as_ref().and_then(Option::as_ref))?;
        if let Some(heard) = patch.heard {
            item.heard = heard;
        }
        self.save_dataset(&dataset)?;
        Ok(dataset)
    }

    /// An edit by the user: what they write is final, and a preparation
    /// leaves it alone.
    pub fn edit_item(&self, id: &str, item_id: &str, mut patch: ItemPatch) -> Result<Dataset> {
        let dataset = self.dataset(id)?;
        let item = dataset.items.iter().find(|item| item.id == item_id).with_context(|| format!("no song {item_id} in the dataset"))?;
        if patch.lyrics.is_some() || patch.instrumental.is_some() {
            let instrumental = patch.instrumental.unwrap_or(item.instrumental);
            let lyrics = patch.lyrics.as_deref().unwrap_or(&item.lyrics);
            patch.lyrics_state = Some(if instrumental || !lyrics.trim().is_empty() { LyricsState::Done } else { LyricsState::Wanted });
        }
        if let Some(style) = &patch.style {
            patch.style_state = Some(style_state_of(style));
            patch.heard = Some(None);
        }
        self.update_item(id, item_id, patch)
    }

    /// Sends the chosen songs back to the start of a step, their text kept
    /// until the new one is there: "find again", "describe again".
    pub fn reset_states(&self, id: &str, items: &[String], lyrics: bool, style: bool) -> Result<()> {
        let _edit = self.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut dataset = self.dataset(id)?;
        for item in dataset.items.iter_mut().filter(|item| items.contains(&item.id)) {
            if lyrics {
                item.lyrics_state = LyricsState::Wanted;
            }
            if style {
                item.style_state = StyleState::Wanted;
                item.heard = None;
            }
        }
        self.save_dataset(&dataset)
    }

    /// The preparation at work, kept on disk so a restart picks it up.
    pub fn prepare_job_path(&self) -> PathBuf {
        self.root.join("prepare.json")
    }

    /// The stored audio of one song of a dataset.
    pub fn item_audio(&self, id: &str, item_id: &str) -> Result<PathBuf> {
        let dataset = self.dataset(id)?;
        let item = dataset.items.iter().find(|item| item.id == item_id).with_context(|| format!("no song {item_id} in the dataset"))?;
        Ok(self.dataset_dir(id)?.join("audio").join(&item.file))
    }

    // The API's earlier dataset_in_use check may predate a reservation. Keep
    // the read guard until deletion finishes so validation cannot race it.
    fn dataset_removal_guard(&self, id: &str) -> Result<tokio::sync::RwLockReadGuard<'_, Option<Active>>> {
        let active = self.active.try_read().context("A training run is being scheduled")?;
        if let Some(run) = active.as_ref() {
            anyhow::ensure!(!same_dataset_id(&self.run(&run.run_id)?.dataset_id, id), "A training run is using this dataset");
        }
        Ok(active)
    }

    pub fn remove_item(&self, id: &str, item_id: &str) -> Result<Dataset> {
        let _reservation = self.dataset_removal_guard(id)?;
        let _edit = self.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut dataset = self.dataset(id)?;
        let position = dataset.items.iter().position(|item| item.id == item_id).with_context(|| format!("no song {item_id} in the dataset"))?;
        let item = dataset.items.remove(position);
        let _ = std::fs::remove_file(self.dataset_dir(id)?.join("audio").join(&item.file));
        let _ = std::fs::remove_dir_all(self.vocals_dir(id)?.join(item.file.trim_end_matches(".wav")));
        self.save_dataset(&dataset)?;
        Ok(dataset)
    }

    /// Takes a dataset another studio of the family wrote: its `dataset.json`
    /// and the WAV files it names. The copy gets an id of its own, so the same
    /// folder can come in twice without the two meeting.
    /// Takes a dataset another studio wrote: its `dataset.json` and the audio
    /// files uploaded beside it, by their file names. Every song is checked
    /// before anything is written, and a failed import leaves nothing behind.
    pub fn import_dataset(&self, manifest: &[u8], files: &[(String, PathBuf)]) -> Result<Dataset> {
        let mut dataset: serde_json::Value = serde_json::from_slice(manifest).context("dataset.json is not a dataset")?;
        settle_states(&mut dataset);
        let mut dataset: Dataset = serde_json::from_value(dataset).context("dataset.json is not a dataset")?;
        if dataset.format != dataset_format() {
            bail!("dataset.json is {}, this studio reads {}", dataset.format, dataset_format());
        }
        if dataset.items.is_empty() {
            bail!("the dataset has no songs");
        }
        for item in &dataset.items {
            item.flash_meta.validate()?;
            if !is_plain_wav_name(&item.file) {
                bail!("{} is not a dataset audio file", item.file);
            }
        }
        let by_name = |name: &str| files.iter().find(|(file, _)| file == name).map(|(_, path)| path);
        let missing: Vec<&str> = dataset.items.iter().map(|item| item.file.as_str()).filter(|file| by_name(file).is_none()).collect();
        if !missing.is_empty() {
            bail!("the folder lacks {} of the dataset's songs: {}", missing.len(), missing.join(", "));
        }
        dataset.id = new_id();
        dataset.created_at = now();
        let dir = self.dataset_dir(&dataset.id)?;
        let written = (|| -> Result<()> {
            let audio = dir.join("audio");
            std::fs::create_dir_all(&audio)?;
            // every song takes a fresh id and file name here, whatever the other
            // studio called it
            for item in &mut dataset.items {
                let source = by_name(&item.file).context("song vanished")?.clone();
                item.id = new_id();
                item.file = format!("{}.wav", item.id);
                std::fs::copy(&source, audio.join(&item.file)).with_context(|| format!("copy {}", item.title))?;
            }
            self.save_dataset(&dataset)
        })();
        if let Err(error) = written {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(error);
        }
        Ok(dataset)
    }

    /// The folder a dataset lives in, to share it with another studio.
    pub fn dataset_folder(&self, id: &str) -> Result<PathBuf> {
        let dir = self.dataset_dir(id)?;
        if !dir.join("dataset.json").is_file() {
            bail!("no dataset {id}");
        }
        Ok(dir)
    }

    pub fn remove_dataset(&self, id: &str) -> Result<()> {
        let _reservation = self.dataset_removal_guard(id)?;
        let dir = self.dataset_dir(id)?;
        if !dir.join("dataset.json").is_file() {
            bail!("no dataset {id}");
        }
        std::fs::remove_dir_all(dir)?;
        Ok(())
    }

    /// Writes the sidecars the recipe reads beside every song, from what the
    /// dataset says now, so an edit made after import is what trains.
    fn write_sidecars(&self, dataset: &Dataset) -> Result<PathBuf> {
        let audio = self.dataset_dir(&dataset.id)?.join("audio");
        for item in &dataset.items {
            let stem = item.file.trim_end_matches(".wav");
            let lyrics = if item.instrumental { "" } else { item.lyrics.as_str() };
            for (extension, text) in yue_train::sidecars(&item.style, lyrics, item.instrumental) {
                std::fs::write(audio.join(format!("{stem}{extension}")), text)?;
            }
        }
        Ok(audio)
    }

    // ── runs ────────────────────────────────────────────────────────────────

    pub fn runs(&self) -> Vec<Run> {
        let Ok(entries) = std::fs::read_dir(self.runs_dir()) else { return Vec::new() };
        let mut list: Vec<Run> = entries.flatten().filter_map(|entry| read_run(&entry.path())).filter(|run: &Run| run.engine == self.engine
            || (self.engine == crate::PRIMARY_MUSIC_ENGINE_ID && matches!(run.engine.as_str(), crate::hotstep_cover::ENGINE | crate::rvc_burn::STAGE))).collect();
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        list
    }

    pub fn run(&self, id: &str) -> Result<Run> {
        read_run(&self.run_dir(id)?).with_context(|| format!("no training run {id}"))
    }

    /// Writes the run; once its steps have a file of their own, they go there
    /// and run.json keeps none.
    fn save_run(&self, run: &Run) -> Result<()> {
        let dir = self.run_dir(&run.id)?;
        std::fs::create_dir_all(&dir)?;
        if !dir.join(STEPS_FILE).is_file() {
            return write_json(&dir.join("run.json"), run);
        }
        write_steps(&dir, &run.steps)?;
        write_json(&dir.join("run.json"), &Run { steps: Vec::new(), ..run.clone() })
    }

    /// Records one trained step by adding a line, not by writing the whole run again.
    fn append_step(&self, run_id: &str, record: TrainingStepRecord) -> Result<()> {
        use std::io::{Read, Seek, SeekFrom, Write};
        let dir = self.run_dir(run_id)?;
        if !dir.join(STEPS_FILE).is_file() {
            let mut run = self.run(run_id)?;
            run.steps.push(record);
            write_steps(&dir, &run.steps)?;
            return write_json(&dir.join("run.json"), &Run { steps: Vec::new(), ..run });
        }
        let mut file = std::fs::OpenOptions::new().read(true).write(true).open(dir.join(STEPS_FILE))?;
        // a line cut off by a stop mid-write ends without its newline: it goes, and the next record takes its place
        let length = file.metadata()?.len();
        if length > 0 {
            let mut last = [0u8; 1];
            file.seek(SeekFrom::End(-1))?;
            file.read_exact(&mut last)?;
            if last[0] != b'\n' {
                let mut text = Vec::new();
                file.seek(SeekFrom::Start(0))?;
                file.read_to_end(&mut text)?;
                let kept = text.iter().rposition(|byte| *byte == b'\n').map_or(0, |end| end + 1);
                file.set_len(kept as u64)?;
            }
        }
        file.seek(SeekFrom::End(0))?;
        file.write_all(format!("{}\n", serde_json::to_string(&record)?).as_bytes())?;
        Ok(())
    }

    /// A run left `running` by a studio that closed is marked interrupted.
    pub fn recover(&self) {
        for mut run in self.runs().into_iter().filter(|run| run.status == RunStatus::Running) {
            run.status = RunStatus::Interrupted;
            run.finished_at = Some(now());
            let _ = self.save_run(&run);
        }
    }

    /// Whether the run going now trains on this dataset.
    pub async fn dataset_in_use(&self, dataset_id: &str) -> bool {
        match self.active_run().await {
            Some(run_id) => self.run(&run_id).is_ok_and(|run| same_dataset_id(&run.dataset_id, dataset_id)),
            None => false,
        }
    }

    pub async fn active_run(&self) -> Option<String> {
        self.active.read().await.as_ref().map(|active| active.run_id.clone())
    }

    /// Only automatic recovery waits. Interactive submissions report a busy card.
    pub(crate) async fn wait_for_card(&self) {
        loop {
            // Register before checking: settle can finish between the check and await.
            let released = self.card_released.notified();
            if self.active.read().await.is_none() {
                return;
            }
            released.await;
        }
    }

    /// The part of a step the training stage is working on now.
    pub fn step_stage(&self) -> Option<yue_train::StepStageNow> {
        self.step_stages.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).now(unix_millis())
    }

    /// Whether the training stage going now took the trainer's F32 path, several times slower (RTX 20xx).
    pub fn f32_path(&self) -> bool {
        self.f32_path.load(std::sync::atomic::Ordering::Relaxed)
    }

    pub fn checkpoints(&self, run_id: &str) -> Vec<yue_train::TrainingCheckpoint> {
        self.run_dir(run_id).map(|dir| yue_train::checkpoints(&dir)).unwrap_or_default()
    }

    /// The last `lines` of a run's log that are not progress JSON, and what
    /// the trainer computes on as the log names it ("CUDA0", "Vulkan0", "CPU";
    /// none before it has said), from one read of the log.
    pub fn log_view(&self, run_id: &str, lines: usize) -> (Vec<String>, Option<String>) {
        let Ok(dir) = self.run_dir(run_id) else { return (Vec::new(), None) };
        let Some(run): Option<Run> = read_json(&dir.join("run.json")) else { return (Vec::new(), None) };
        let recordings = run.flash_settings.as_ref().is_some_and(flash::RunSettings::uses_recordings)
            || run.trainer.as_ref().is_some_and(|trainer| trainer.id == flash::pack::TRAINER_ID);
        let Ok(text) = std::fs::read_to_string(dir.join("run.log")) else { return (Vec::new(), None) };
        // Native diagnostics (including the backend field) can name private WAVs and models.
        let all: Vec<&str> = text.lines().filter(|line| {
            if recordings {
                matches!(line.strip_prefix("==== "), Some(flash::PREPARE | flash::TRAIN | flash::DIT_TRAIN))
            } else {
                !line.trim_start().starts_with('{')
            }
        }).collect();
        let tail = all[all.len().saturating_sub(lines)..].iter().map(|line| line.to_string()).collect();
        let device = trainer_device(&text).filter(|name| {
            !recordings || name.strip_prefix("CUDA").is_some_and(|id| id.parse::<u32>().is_ok())
        });
        (tail, device)
    }

    /// Starts training a dataset; one run at a time, since each wants the card.
    /// `libraries` is where the CUDA runtime the trainer imports lives: the
    /// engine's, fetched on its first start, so it is not downloaded twice.
    pub async fn start(
        self: &Arc<Self>,
        libraries: Option<PathBuf>,
        tokenizer: PathBuf,
        companion: PathBuf,
        separator: Option<Arc<dyn VocalSeparator>>,
        dataset_id: &str,
        name: &str,
        mut recipe: Recipe,
        trainer_id: Option<&str>,
        base_id: Option<&str>,
        card: CardHooks,
    ) -> Result<Run> {
        let (trainer, trainer_identity) = self.select_trainer(trainer_id, None, false).await?;
        resolve_recipe_extension(&mut recipe, &trainer_identity, false)?;
        check_catalogue_trainer_abi(&trainer, libraries.as_deref(), &trainer_identity).await?;
        let (checkpoint, training_base) = self.resolve_training_base(base_id, None, &companion, Some(&tokenizer), &trainer_identity).await?;
        let dataset = self.dataset(dataset_id)?;
        if dataset.items.is_empty() {
            bail!("the dataset has no songs yet");
        }
        let unsung: Vec<&str> = dataset.items.iter().filter(|item| !item.instrumental && item.lyrics.trim().is_empty()).map(|item| item.title.as_str()).collect();
        if !unsung.is_empty() {
            bail!("these songs have no lyrics: {}; prepare the dataset, write them, or mark the songs instrumental", unsung.join(", "));
        }
        // by epochs, the run's steps follow from the songs it has
        recipe.base = recipe.base.for_songs(dataset.items.len());
        if let Err(problem) = recipe.check() {
            bail!("{problem}");
        }
        BuiltinPackages::configured().check_planner_memory(&trainer_identity, &recipe.base)?;
        let missing = if recipe.lyric_timing { self.missing_vocals(&dataset)? } else { Vec::new() };
        if !missing.is_empty() && separator.is_none() {
            bail!("the vocal separator is not installed; lyric timing needs the vocals of every song with lyrics");
        }
        let mut active = self.active.write().await;
        if active.is_some() {
            bail!("a training run is already going");
        }
        let audio = self.write_sidecars(&dataset)?;
        let run_id = new_id();
        let run_dir = self.run_dir(&run_id)?;
        let inputs = yue_train::TrainingInputs {
            audio,
            models: self.models_dir(),
            tokenizer: if training_base.id.starts_with(native_bases::PREFIX) { checkpoint.clone() } else { tokenizer },
            checkpoint,
            companion: if training_base.needs_companion() { companion } else { PathBuf::new() },
            run: run_dir.clone(),
            vocals: self.vocals_dir(&dataset.id)?,
            trigger: dataset.trigger.clone(),
            recipe: recipe.base.clone(),
        };
        let stages = yue_train::training_stages(&inputs);
        let run = Run {
            id: run_id.clone(),
            engine: self.engine.clone(),
            dataset_id: dataset.id.clone(),
            dataset_name: dataset.name.clone(),
            name: if name.trim().is_empty() { dataset.name.clone() } else { name.trim().into() },
            trigger: dataset.trigger.clone(),
            recipe,
            trainer: Some(trainer_identity),
            training_base: Some(training_base),
            status: RunStatus::Running,
            stage: None,
            stages: inputs.recipe.lyric_timing.then_some(VOCALS_STAGE).into_iter().chain(stages.iter().map(|stage| stage.id)).map(str::to_string).collect(),
            steps: Vec::new(),
            error: None,
            created_at: now(),
            finished_at: None,
            installed: Vec::new(),
            continuations: Vec::new(),
            output_adapter: None,
            hotstep_sa3_settings: None,
            hotstep_heartmula_settings: None,
            flash_settings: None,
            rvc_burn_settings: None,
            rvc_voice_id: None,
            install_error: None,
            code: None,
        };
        self.save_run(&run)?;
        let cancel = Arc::new(tokio::sync::Notify::new());
        *active = Some(Active { run_id: run_id.clone(), cancel: cancel.clone() });
        drop(active);

        let training = self.clone();
        tokio::spawn(async move {
            (card.take)().await;
            let outcome = match training.separate_vocals(&run_id, separator, missing, cancel.clone()).await {
                Ok(true) => training.work(&trainer, libraries.as_deref(), &run_dir, &run_id, stages, cancel).await,
                other => other,
            };
            training.settle(&run_id, outcome, (card.give_back)(), None).await;
        });
        Ok(run)
    }

    /// Runs a native HOT-Step trainer and publishes its adapter when it finishes.
    pub(super) async fn start_hotstep(
        self: &Arc<Self>,
        model: crate::hotstep_sa3_training::Model,
        trainer: PathBuf,
        models: PathBuf,
        dataset_id: &str,
        name: &str,
        settings: crate::hotstep_sa3_training::Settings,
        card: CardHooks,
    ) -> Result<Run> {
        use crate::hotstep_sa3_training as sa3;
        use std::sync::atomic::{AtomicBool, Ordering};

        let dataset = self.dataset(dataset_id)?;
        let heart = model == sa3::Model::Heartmula;
        if heart && (dataset.items.is_empty() || dataset.items.iter().any(|item| item.style.trim().is_empty() || (!item.instrumental && item.lyrics.trim().is_empty()))) {
            bail!("HeartMuLa training needs a style on every track and lyrics on tracks with vocals.");
        }
        if !heart && (dataset.items.is_empty() || dataset.items.iter().any(|item| !item.instrumental || item.style.trim().is_empty())) {
            bail!("Stable Audio 3 training needs instrumental songs with a style description on every song.");
        }
        let mut active = self.active.write().await;
        if active.is_some() {
            bail!("a training run is already going");
        }
        let run_id = new_id();
        let run_dir = self.run_dir(&run_id)?;
        let input_audio = self.dataset_dir(&dataset.id)?.join("audio");
        let stages = if heart { sa3::heart_stages(&models, &run_dir, &settings) } else { vec![sa3::stage(&models, &run_dir, &settings)] };
        let stage_names = std::iter::once("prepare").chain(stages.iter().map(|stage| stage.id)).map(str::to_owned).collect();
        let step_goal = settings.steps;
        let run = Run {
            id: run_id.clone(),
            engine: "hotstep".into(),
            dataset_id: dataset.id.clone(),
            dataset_name: dataset.name.clone(),
            name: if name.trim().is_empty() { dataset.name.clone() } else { name.trim().into() },
            trigger: String::new(),
            recipe: yue_train::Recipe {
                preset: if heart { "hotstep-heartmula" } else { "hotstep-sa3" }.into(),
                stop: "steps".into(),
                steps: settings.steps,
                rank: settings.rank,
                alpha: settings.alpha,
                learning_rate: settings.learning_rate,
                seed: settings.seed,
                lyric_timing: false,
                ..yue_train::Recipe::default()
            }.into(),
            trainer: None,
            training_base: None,
            status: RunStatus::Running,
            stage: Some("prepare".into()),
            stages: stage_names,
            steps: Vec::new(),
            error: None,
            created_at: now(),
            finished_at: None,
            installed: Vec::new(),
            continuations: Vec::new(),
            output_adapter: None,
            hotstep_sa3_settings: (!heart).then(|| settings.clone()),
            hotstep_heartmula_settings: heart.then_some(settings),
            flash_settings: None,
            rvc_burn_settings: None,
            rvc_voice_id: None,
            install_error: None,
            code: None,
        };
        self.save_run(&run)?;
        let cancel = Arc::new(tokio::sync::Notify::new());
        *active = Some(Active { run_id: run_id.clone(), cancel: cancel.clone() });
        drop(active);
        let training = self.clone();
        tokio::spawn(async move {
            (card.take)().await;
            let outcome = async {
                let stop = Arc::new(AtomicBool::new(false));
                let (manifest_models, manifest_run, stopped) = (models.clone(), run_dir.clone(), stop.clone());
                let mut preparing = tokio::task::spawn_blocking(move || {
                    if heart { sa3::heart_manifest(&manifest_run, &input_audio, &dataset) }
                    else { sa3::dataset_manifest(&manifest_models, &manifest_run, &input_audio, &dataset, &stopped) }
                });
                tokio::select! {
                    prepared = &mut preparing => prepared??,
                    _ = cancel.notified() => {
                        stop.store(true, Ordering::Relaxed);
                        let _ = preparing.await;
                        return Ok(false);
                    }
                }
                if !training.work(&trainer, None, &run_dir, &run_id, stages, cancel).await? {
                    return Ok(false);
                }
                let (path, id) = (run_dir.clone(), run_id.clone());
                let name = tokio::task::spawn_blocking(move || if heart { sa3::publish_heart(&models, &path, &id, step_goal) } else { sa3::publish(&models, &path, &id) }).await??;
                let _edit = training.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                let mut finished = training.run(&run_id)?;
                finished.output_adapter = Some(name);
                finished.installed.push(step_goal);
                training.save_run(&finished)?;
                Ok(true)
            }.await;
            training.settle(&run_id, outcome, (card.give_back)(), None).await;
        });
        Ok(run)
    }

    /// Uses the existing run scheduler for the native RVC voice trainer.
    pub(super) async fn start_rvc_burn(
        self: &Arc<Self>,
        runtime: crate::rvc_burn::Runtime,
        dataset_id: &str,
        name: &str,
        settings: crate::rvc_burn::Settings,
        voices_root: PathBuf,
        card: CardHooks,
    ) -> Result<Run, rvc_burn::Failure> {
        let mut active = self.active.write().await;
        if let Some(active) = active.as_ref() {
            return Err(self.rvc_burn_already_running(&active.run_id));
        }
        let dataset = self.dataset(dataset_id).map_err(training_failed)?;
        if !dataset.items.iter().any(|item| !item.instrumental) {
            return Err(crate::coded_error(
                crate::StatusCode::CONFLICT,
                "training_no_items",
                "Add at least one isolated voice recording to the dataset.",
            ));
        }
        let (run, run_dir, stage, inputs) = self.prepare_rvc_burn(&runtime, dataset, name, settings)
            .map_err(training_failed)?;
        let run_id = run.id.clone();
        let cancel = Arc::new(tokio::sync::Notify::new());
        *active = Some(Active { run_id: run_id.clone(), cancel: cancel.clone() });
        drop(active);
        let training = self.clone();
        tokio::spawn(async move {
            (card.take)().await;
            let outcome = training.work(&runtime.exe, None, &run_dir, &run_id, vec![stage], cancel).await
                .and_then(|done| {
                    if done && !run_dir.join(rvc_burn::CHECKPOINT).is_file() {
                        bail!("RVC Burn completed without exporting a voice.");
                    }
                    Ok(done)
                });
            drop(inputs);
            training.settle(&run_id, outcome, (card.give_back)(), Some(voices_root)).await;
        });
        Ok(run)
    }

    fn prepare_rvc_burn(
        &self,
        runtime: &rvc_burn::Runtime,
        dataset: Dataset,
        name: &str,
        settings: rvc_burn::Settings,
    ) -> Result<(Run, PathBuf, yue_train::TrainingStage, tempfile::TempDir)> {
        let audio = self.dataset_dir(&dataset.id)?.join("audio");
        let clips = dataset.items.iter().filter(|item| !item.instrumental).map(|item| {
            let name = Path::new(&item.file);
            if name.components().count() != 1 || !matches!(name.components().next(), Some(std::path::Component::Normal(_))) {
                bail!("Invalid RVC recording filename.");
            }
            let path = audio.join(name);
            if !path.is_file() { bail!("Recording does not exist: {}", item.title); }
            Ok(path)
        }).collect::<Result<Vec<_>>>()?;
        let run_id = new_id();
        let run_dir = self.run_dir(&run_id)?;
        std::fs::create_dir_all(run_dir.join("rvc-output"))?;
        // Keep the files available if the dataset changes while the trainer
        // reads them. Its CLI takes file arguments, relative to the run folder.
        let inputs = tempfile::Builder::new().prefix("rvc-").tempdir_in(&run_dir)?;
        let mut staged_clips = Vec::with_capacity(clips.len());
        for (index, path) in clips.into_iter().enumerate() {
            let target = inputs.path().join(format!("{index}.wav"));
            if std::fs::hard_link(&path, &target).is_err() {
                std::fs::copy(&path, &target)?;
            }
            staged_clips.push(target.strip_prefix(&run_dir)?.to_owned());
        }
        let stage = runtime.training_stage(staged_clips, &run_dir, &settings);
        let run = Run {
            id: run_id.clone(), engine: crate::rvc_burn::STAGE.into(),
            dataset_id: dataset.id, dataset_name: dataset.name.clone(),
            name: if name.trim().is_empty() { dataset.name } else { name.trim().to_owned() },
            trigger: String::new(),
            recipe: yue_train::Recipe { preset:"rvc-burn".into(), stop:"epochs".into(), epochs:settings.epochs,
                grad_accum:settings.batch_size, learning_rate:settings.learning_rate, steps:0, ..yue_train::Recipe::default() }.into(),
            trainer: None,
            training_base: None,
            status: RunStatus::Running, stage:Some(stage.id.into()), stages:vec![stage.id.into()],
            steps:vec![], error:None, created_at:now(), finished_at:None,
            installed:vec![], continuations:vec![], output_adapter:None, hotstep_sa3_settings:None,
            hotstep_heartmula_settings:None, flash_settings:None, rvc_burn_settings:Some(settings), rvc_voice_id:None,
            install_error: None, code: None,
        };
        self.save_run(&run)?;
        Ok((run, run_dir, stage, inputs))
    }

    pub(super) fn rvc_burn_already_running(&self, id: &str) -> rvc_burn::Failure {
        match self.run(id) {
            Ok(run) => crate::coded_error(
                crate::StatusCode::CONFLICT,
                "training_already_running",
                format!("Уже идёт обучение «{}».", run.name),
            ),
            Err(error) => training_failed(error),
        }
    }

    pub(super) fn rvc_burn_checkpoint(&self, id: &str) -> Result<PathBuf> {
        let run = self.run(id)?;
        let root = self.run_dir(id)?;
        let path = if matches!(run.status, RunStatus::Done | RunStatus::Completed) { root.join(rvc_burn::CHECKPOINT) }
            else if let Some(saved) = crate::rvc_burn::best_snapshot(&root) { saved.join("voice.safetensors") }
            else { root.join("rvc-output/checkpoint/voice.best.safetensors") };
        if !path.is_file() { bail!("This RVC run has no saved voice."); }
        Ok(path)
    }

    pub(super) fn rvc_burn_best(&self, id: &str) -> Option<serde_json::Value> {
        let root = self.run_dir(id).ok()?;
        crate::rvc_burn::best_snapshot(&root)
            .and_then(|saved| read_json(&saved.join("best.json")))
            .or_else(|| {
                if self.run(id).ok()?.status == RunStatus::Running { return None; }
                read_json(&root.join("rvc-output/checkpoint/voice.best.json"))
            })
    }

    pub(super) fn record_rvc_burn_voice(&self, id: &str, voice: &str) -> Result<()> {
        let _edit = self.edits.lock().unwrap_or_else(|error| error.into_inner());
        let mut run = self.run(id)?;
        run.rvc_voice_id = Some(voice.to_owned());
        run.install_error = None;
        self.save_run(&run)
    }

    /// Where a run can be trained further from, or which [`RESUME_REFUSALS`]
    /// keeps it from going on.
    pub fn resume_point(&self, run_id: &str) -> Result<(u32, PathBuf), &'static str> {
        let dir = self.run_dir(run_id).map_err(|_| "no_run")?;
        if !dir.join("prepared").join("dataset.json").is_file() {
            return Err("prepared_gone");
        }
        yue_train::resume_point(&dir).ok_or("no_checkpoint")
    }

    pub fn low_vram_retry_ready(&self, run: &Run) -> bool {
        run.training_base.is_some() && self.cached_retry_plan(run, BuiltinPackages::configured()).is_ok()
    }

    fn cached_retry_plan(&self, run: &Run, packages: BuiltinPackages) -> Result<(Recipe, Option<(u32, PathBuf)>)> {
        anyhow::ensure!(
            run.engine == self.engine && run.engine == crate::PRIMARY_MUSIC_ENGINE_ID
                && run.flash_settings.is_none() && run.rvc_burn_settings.is_none() && run.rvc_voice_id.is_none()
                && run.hotstep_sa3_settings.is_none() && run.hotstep_heartmula_settings.is_none()
                && run.install_error.is_none() && run.status == RunStatus::Failed
                && run.stage.as_deref() == Some("train") && !run.recipe.low_vram,
            "Only a failed YuE2 training step can be retried in low VRAM mode."
        );
        anyhow::ensure!(run.error.as_deref().is_some_and(TrainerFailure::is_device_memory_error),
            "The trainer did not report a GPU memory shortage.");
        let mut recipe = run.recipe.clone();
        recipe.low_vram = true;
        let trainer = run.trainer.as_ref().context("Missing trainer identity.")?;
        trainer.check_resume_format()?;
        packages.check_planner_memory(trainer, &recipe.base)?;

        // Flattening the extra fields requires JSON objects, not positional arrays.
        #[derive(Deserialize)]
        struct PreparedDataset {
            items: Vec<PreparedItem>,
            #[serde(flatten)]
            _other: std::collections::HashMap<String, serde::de::IgnoredAny>,
        }
        #[derive(Deserialize)]
        struct PreparedItem {
            latent_file: PathBuf,
            #[serde(flatten)]
            _other: std::collections::HashMap<String, serde::de::IgnoredAny>,
        }

        let dir = self.run_dir(&run.id)?;
        let prepared = dir.join("prepared");
        let dataset = prepared.join("dataset.json");
        anyhow::ensure!(dataset.is_file(), refusal("prepared_gone"));
        let root = prepared.canonicalize()?;
        let dataset = dataset.canonicalize()?;
        anyhow::ensure!(dataset.starts_with(&root), "The dataset manifest is outside the prepared directory.");
        let manifest: PreparedDataset = serde_json::from_reader(std::io::BufReader::new(std::fs::File::open(&dataset)?))?;
        anyhow::ensure!(!manifest.items.is_empty(), "The prepared dataset has no songs.");
        let mut names = std::collections::HashSet::new();
        for item in &manifest.items {
            let name = &item.latent_file;
            anyhow::ensure!(!name.as_os_str().is_empty() && name.components().all(|part| matches!(part, std::path::Component::Normal(_))),
                "Invalid prepared latent file name.");
            anyhow::ensure!(names.insert(name), "Duplicate prepared latent file name.");
            let file = prepared.join(name).canonicalize()?;
            anyhow::ensure!(file.starts_with(&root) && file != dataset, "Invalid prepared latent file path.");
            let info = file.metadata()?;
            anyhow::ensure!(info.is_file() && info.len() > 0, "The prepared latent file is not a nonempty file.");
        }
        let point = yue_train::resume_point(&dir);
        anyhow::ensure!(
            recipe.steps > 0 && run.steps.iter().all(|record| record.step < recipe.steps)
                && point.as_ref().is_none_or(|(step, _)| *step < recipe.steps)
                && yue_train::checkpoints(&dir).iter().all(|checkpoint| checkpoint.step < recipe.steps),
            "The run has already reached its target."
        );
        Ok((recipe, point))
    }

    pub async fn retry_low_vram(self: &Arc<Self>, libraries: Option<PathBuf>, companion: PathBuf, run_id: &str, card: CardHooks) -> Result<Run> {
        self.train_prepared(libraries, companion, run_id, None, card).await
    }

    /// Trains a run further, up to `steps` in all, from its latest checkpoint:
    /// the same recipe, the same prepared songs, the steps and the chart go on
    /// where they stopped. Stops by steps only - a likeness target would be
    /// judged on a window the resumed trainer starts empty.
    pub async fn continue_run(self: &Arc<Self>, libraries: Option<PathBuf>, companion: PathBuf, run_id: &str, steps: u32, card: CardHooks) -> Result<Run> {
        self.train_prepared(libraries, companion, run_id, Some(steps), card).await
    }

    async fn train_prepared(self: &Arc<Self>, libraries: Option<PathBuf>, companion: PathBuf, run_id: &str, steps: Option<u32>, card: CardHooks) -> Result<Run> {
        let saved = self.run(run_id)?;
        if steps.is_none() {
            anyhow::ensure!(saved.id == run_id && self.low_vram_retry_ready(&saved), "This run cannot be retried in low VRAM mode.");
        }
        let (trainer, trainer_identity) = self.select_trainer(None, saved.trainer.as_ref(), true).await?;
        check_catalogue_trainer_abi(&trainer, libraries.as_deref(), &trainer_identity).await?;
        let (checkpoint, training_base) = self.resolve_training_base(None, saved.training_base.as_ref(), &companion, None, &trainer_identity).await?;
        let continuation = if let Some(steps) = steps {
            let (from, state) = self.resume_point(run_id).map_err(|code| anyhow::anyhow!(refusal(code)))?;
            if steps <= from {
                bail!("set the steps above {from}, the checkpoint the run goes on from");
            }
            Some((steps, from, state))
        } else {
            None
        };
        let mut active = self.active.write().await;
        if active.is_some() {
            bail!("a training run is already going");
        }
        let run_dir = self.run_dir(run_id)?;
        let edit = self.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut run = self.run(run_id)?;
        let point = if let Some((steps, from, state)) = continuation {
            resolve_recipe_extension(&mut run.recipe, &trainer_identity, true)?;
            run.recipe.steps = steps;
            run.recipe.target_kl = 0.0;
            run.recipe.stop = "kl".into();
            Some((from, state))
        } else {
            // Trainer and base were resolved outside the locks for this exact run.
            anyhow::ensure!(serde_json::to_value(&run)? == serde_json::to_value(&saved)?, "The run changed before retry.");
            let (recipe, point) = self.cached_retry_plan(&run, BuiltinPackages::configured())?;
            run.recipe = recipe;
            resolve_recipe_extension(&mut run.recipe, &trainer_identity, true)?;
            point
        };
        BuiltinPackages::configured().check_planner_memory(&trainer_identity, &run.recipe.base)?;
        let decoder = if training_base.needs_companion() { companion.as_path() } else { Path::new("") };
        let stage = Self::prepared_stage(&mut run, &checkpoint, decoder, &run_dir, point);
        run.trainer = Some(trainer_identity);
        run.training_base = Some(training_base);
        self.save_run(&run)?;
        drop(edit);
        let cancel = Arc::new(tokio::sync::Notify::new());
        *active = Some(Active { run_id: run_id.to_string(), cancel: cancel.clone() });
        drop(active);

        let training = self.clone();
        let run_id = run_id.to_string();
        tokio::spawn(async move {
            (card.take)().await;
            let outcome = training.work(&trainer, libraries.as_deref(), &run_dir, &run_id, vec![stage], cancel).await;
            training.settle(&run_id, outcome, (card.give_back)(), None).await;
        });
        Ok(run)
    }

    fn prepared_stage(run: &mut Run, checkpoint: &Path, decoder: &Path, run_dir: &Path, point: Option<(u32, PathBuf)>) -> yue_train::TrainingStage {
        let output = run_dir.join(format!("output-{}", new_id()));
        let (from, stage) = match point {
            Some((from, state)) => (from, yue_train::continuation_stage(checkpoint, decoder, run_dir, &run.recipe, &output, &state)),
            None => (0, yue_train::prepared_training_stage(checkpoint, decoder, run_dir, &run.recipe, &output)),
        };
        run.status = RunStatus::Running;
        run.stage = None;
        run.stages = vec![stage.id.to_string()];
        run.error = None;
        run.finished_at = None;
        // Steps past the checkpoint are trained again; the chart keeps the new ones.
        run.steps.retain(|record| record.step <= from);
        run.continuations.push(Continuation { from, to: run.recipe.steps, at: now() });
        stage
    }

    /// Records how a run ended and lets the next one start.
    async fn settle(
        &self,
        run_id: &str,
        outcome: Result<bool>,
        restore_engine: impl std::future::Future<Output = ()>,
        voices_root: Option<PathBuf>,
    ) {
        // Restoring the engine can restart its process. Keep the card reserved
        // until then so a song submitted after training survives that restart.
        restore_engine.await;
        let installation = match (&outcome, voices_root) {
            (Ok(true), Some(root)) => Some(async {
                let run = self.run(run_id).map_err(|error| format!("{error:#}"))?;
                let checkpoint = self.run_dir(run_id).map_err(|error| format!("{error:#}"))?
                    .join(rvc_burn::CHECKPOINT);
                crate::rvc_voices::install_trained_burn(root, checkpoint, run.name)
                    .await
                    .map(|(_, voice)| voice.0.id)
                    .map_err(|(_, error)| error.0.error)
            }.await),
            _ => None,
        };
        if let Some(ended) = self.ended.get() {
            match &outcome {
                Ok(true) => ended(Ok(()), false),
                Ok(false) => ended(Err("stopped".to_string()), true),
                Err(error) => ended(Err(format!("{error:#}")), false),
            }
        }
        {
            let _edit = self.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Ok(mut run) = self.run(run_id) {
                run.finished_at = Some(now());
                match outcome {
                    Ok(true) => {
                        run.stage = None;
                        run.status = if let Some(installation) = installation {
                            match installation {
                                Ok(voice) => run.rvc_voice_id = Some(voice),
                                Err(error) => run.install_error = Some(VoiceInstallError {
                                    code: rvc_burn::INSTALL_FAILED.into(),
                                    error,
                                }),
                            }
                            RunStatus::Completed
                        } else {
                            RunStatus::Done
                        };
                    }
                    Ok(false) => run.status = RunStatus::Cancelled,
                    Err(error) => {
                        run.status = RunStatus::Failed;
                        run.error = Some(format!("{error:#}"));
                        if run.engine == rvc_burn::STAGE {
                            run.code = Some("training_failed".into());
                        }
                    }
                }
                if let Err(error) = self.save_run(&run) {
                    crate::studio_log!("Could not save training result {run_id}: {error:#}");
                }
            }
        }
        *self.active.write().await = None;
        self.card_released.notify_waiters();
    }

    /// Separates the vocals still missing, one song at a time; the result is
    /// kept with the dataset, so the next run and lyric recognition reuse it.
    async fn separate_vocals(&self, run_id: &str, separator: Option<Arc<dyn VocalSeparator>>, missing: Vec<(PathBuf, PathBuf)>, cancel: Arc<tokio::sync::Notify>) -> Result<bool> {
        if missing.is_empty() {
            return Ok(true);
        }
        {
            let _edit = self.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let mut run = self.run(run_id)?;
            run.stage = Some(VOCALS_STAGE.into());
            self.save_run(&run)?;
        }
        let Some(separator) = separator else { return Ok(true) };
        for (mix, out) in missing {
            let separator = separator.clone();
            let mut job = tokio::task::spawn_blocking(move || -> Result<()> {
                let folder = out.parent().context("vocals folder")?;
                std::fs::create_dir_all(folder)?;
                let partial = folder.join(format!("vocals.{}.part.wav", new_id()));
                let separated = separator.separate(&mix, &partial).and_then(|()| Ok(std::fs::rename(&partial, &out)?));
                if separated.is_err() {
                    let _ = std::fs::remove_file(&partial);
                }
                separated
            });
            tokio::select! {
                done = &mut job => done.context("vocal separation")?.context("separating the vocals")?,
                _ = cancel.notified() => {
                    // the separator cannot be stopped mid-song; the run ends
                    // once it has let go of the card
                    let _ = job.await;
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }

    /// Runs the stages in order; `Ok(false)` when cancelled.
    async fn work(&self, trainer: &Path, libraries: Option<&Path>, run_dir: &Path, run_id: &str, stages: Vec<yue_train::TrainingStage>, cancel: Arc<tokio::sync::Notify>) -> Result<bool> {
        use tokio::io::AsyncWriteExt;
        let mut log = tokio::fs::OpenOptions::new().create(true).append(true).open(run_dir.join("run.log")).await?;
        for stage in stages {
            #[cfg(windows)]
            let stage = joint_checkpoint_paths(stage)?;
            let (trainer_identity, builtin_package, low_vram, extension) = {
                let _edit = self.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                let mut run = self.run(run_id)?;
                let recording_stage = flash::recording_stage(
                    run.flash_settings.as_ref(), run.trainer.as_ref(), &stage,
                )?;
                run.stage = Some(stage.id.to_string());
                self.save_run(&run)?;
                let identity = run.trainer.as_ref();
                (
                    identity.filter(|identity| identity.generation.is_some()).cloned(),
                    identity.and_then(TrainerIdentity::builtin_package),
                    run.recipe.low_vram,
                    if recording_stage {
                        None
                    } else {
                        recipe_schema::stage_settings(&stage, identity, &run.recipe)?
                    },
                )
            };
            log.write_all(format!("==== {}\n", stage.id).as_bytes()).await?;
            let signed_trainer = trainer_identity.is_some();
            if let Some(identity) = &trainer_identity {
                if identity.id == flash::pack::TRAINER_ID {
                    tokio::select! {
                        biased;
                        _ = cancel.notified() => return Ok(false),
                        result = flash::verify_generation(self, trainer, identity) => result?,
                    }
                } else {
                    let schema = catalogue_schema_for(identity).context("The signed trainer generation is no longer available for this CUDA build.")?;
                    let (asset, digest) = recipe_schema::package(&schema)?;
                    anyhow::ensure!(trainer == self.downloader.picked_into(asset.asset).join(asset.asset.marker)
                        && catalogue_identity(&schema, digest).can_resume(identity)
                        && self.downloader.is_selected_verified(asset), "Reinstall the original signed trainer package before training.");
                }
            }
            let gpu = crate::cached_engine_gpu().map_err(anyhow::Error::msg)?;
            let card = gpu.require_cuda()?;
            let managed_linux_trainer = cfg!(target_os = "linux") && builtin_package.is_some();
            let build = if cfg!(windows) { card.build } else { gpu.cuda_build() };
            let stage_build = stage_cuda_build(build, card.compute, cfg!(windows));
            if let Some(package) = builtin_package {
                let build = stage_build.context("the selected NVIDIA card has no compatible CUDA training package")?;
                let asset = &versioned_pack(Some(build), package)[0];
                anyhow::ensure!(trainer == self.downloader.picked_into(asset).join(asset.marker)
                    && self.downloader.is_verified_install(asset),
                    "the NVIDIA card now selected needs a different CUDA training package; download it before training");
            }
            // Resolve the backend against the installed trainer, even when the
            // stage uses a companion executable from that same package.
            let companion = flash::companion_program(trainer, stage.id);
            let program = companion.as_deref().unwrap_or(trainer);
            let cuda12_runtime = (cfg!(windows) && !signed_trainer
                && self.trainer_backend_for(trainer).is_some()
                && stage_build == Some(crate::hardware::CudaBuild::Cuda12))
                .then(|| -> Result<_> {
                    let asset = self.trainer_backend_for(trainer).context("unknown CUDA 12 training package")?;
                    if !self.downloader.is_verified_install(asset) {
                        bail!("Install the HOT-Step CUDA 12 backend from the training pack");
                    }
                    let directory = tempfile::Builder::new().prefix("cuda12-trainer-").tempdir_in(run_dir)?;
                    let backend = self.downloader.picked_into(asset).join(asset.marker);
                    let executable = stage_cuda12_trainer(program, &backend, directory.path())?;
                    Ok((directory, executable))
                }).transpose()?;
            let trainer = cuda12_runtime.as_ref().map_or(program, |(_, executable)| executable.as_path());
            // A signed generation declares its dependencies and is verified again on resume.
            if !signed_trainer {
                music_core::process::runtime_beside(trainer);
            }
            let mut command = tokio::process::Command::new(trainer);
            BuiltinPackages::configured().apply_planner_memory(&mut command, &stage, builtin_package, low_vram);
            command.env_remove(recipe_schema::ENV);
            if let Some(extension) = extension {
                command.env(recipe_schema::ENV, extension);
            }
            if !managed_linux_trainer && let Some(path) = music_core::process::own_libraries_first(trainer) {
                command.env("LD_LIBRARY_PATH", path);
            }
            dub_core::proc::outside_appimage(command.as_std_mut());
            if managed_linux_trainer {
                command.env("LD_LIBRARY_PATH", trainer.parent().context("HOT-Step runtime folder")?);
            }
            command
                .args(&stage.args)
                .current_dir(run_dir)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .kill_on_drop(true);
            if let Some(libraries) = libraries {
                let mut paths = vec![std::path::PathBuf::from(libraries.as_os_str())];
                paths.extend(std::env::var_os("PATH").iter().flat_map(std::env::split_paths));
                if let Ok(path) = std::env::join_paths(paths) {
                    command.env("PATH", path);
                }
            }
            // The pack carries ggml's processor builds beside CUDA; without this
            // a card whose CUDA does not load would train on the processor.
            training_gpu_command(command.as_std_mut(), card);
            if stage.id == crate::rvc_burn::STAGE {
                let folder = trainer.parent().context("RVC Burn runtime folder")?.to_owned();
                command.envs(crate::rvc_burn::Runtime::from_folder(folder).environment(run_dir));
            }
            #[cfg(windows)]
            command.creation_flags(0x0800_0000);
            let mut child = command.spawn().with_context(|| format!("start {}", trainer.display()))?;
            let stdout = child.stdout.take().context("trainer output")?;
            let stderr = child.stderr.take().context("trainer errors")?;
            let (lines_out, mut lines_in) = tokio::sync::mpsc::unbounded_channel::<String>();
            for stream in [Box::new(stdout) as Box<dyn tokio::io::AsyncRead + Unpin + Send>, Box::new(stderr)] {
                let lines_out = lines_out.clone();
                tokio::spawn(async move {
                    let mut lines = BufReader::new(stream).split(b'\n');
                    while let Ok(Some(bytes)) = lines.next_segment().await {
                        let bytes = bytes.strip_suffix(b"\r").unwrap_or(&bytes);
                        if lines_out.send(String::from_utf8_lossy(bytes).into_owned()).is_err() {
                            break;
                        }
                    }
                });
            }
            drop(lines_out);
            *self.step_stages.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = yue_train::StepStages::default();
            self.f32_path.store(false, std::sync::atomic::Ordering::Relaxed);
            let pid = child.id();
            let mut failure = TrainerFailure::default();
            let status = loop {
                tokio::select! {
                    line = lines_in.recv() => match line {
                        Some(line) => {
                            log.write_all(line.as_bytes()).await?;
                            log.write_all(b"\n").await?;
                            if stage.id == crate::rvc_burn::STAGE
                                && let Some((step, mel)) = crate::rvc_burn::best_report(&line)
                            {
                                let run_dir = run_dir.to_owned();
                                let snapshot = tokio::task::spawn_blocking(move || crate::rvc_burn::snapshot_best(&run_dir, step, mel)).await;
                                if let Err(error) = snapshot.map_err(anyhow::Error::from).and_then(|result| result) {
                                    log.write_all(format!("[studio] the previous RVC checkpoint was kept: {error:#}\n").as_bytes()).await?;
                                }
                            }
                            let step = if stage.id == crate::rvc_burn::STAGE {
                                crate::rvc_burn::progress(&line).map(|(total, step)| {
                                    let _edit = self.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                                    if let Ok(mut run) = self.run(run_id)
                                        && run.recipe.steps != total
                                    {
                                        run.recipe.steps = total;
                                        let _ = self.save_run(&run);
                                    }
                                    step
                                })
                            } else if stage.id == crate::hotstep_sa3_training::STAGE {
                                crate::hotstep_sa3_training::progress(&line)
                            } else if stage.id == crate::hotstep_sa3_training::HEART_STAGE {
                                crate::hotstep_sa3_training::heart_progress(&line)
                            } else if matches!(stage.id, flash::TRAIN | flash::DIT_TRAIN) {
                                flash::progress(&line)
                            } else {
                                yue_train::parse_training_step(&line).map(Into::into)
                            };
                            if let Some(step) = step {
                                let recorded = {
                                    let _edit = self.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                                    self.append_step(run_id, step)
                                };
                                if let Err(error) = recorded {
                                    log.write_all(format!("[studio] the step was not recorded: {error:#}\n").as_bytes()).await?;
                                }
                            } else if let Some((step, stage)) = yue_train::parse_step_stage(&line) {
                                self.step_stages.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).started(step, stage, unix_millis());
                            } else if yue_train::takes_f32_path(&line) {
                                self.f32_path.store(true, std::sync::atomic::Ordering::Relaxed);
                            } else if stage.id == crate::rvc_burn::STAGE {
                                failure.observe_rvc(&line);
                            } else if stage.id == "train" && stage.args.first().is_some_and(|arg| arg == "yue2-joint-train") {
                                failure.observe_joint(&line);
                            } else {
                                failure.observe(&line);
                            }
                        }
                        None => break child.wait().await?,
                    },
                    _ = cancel.notified() => {
                        let _ = child.kill().await;
                        return Ok(false);
                    }
                }
            };
            if !status.success() {
                let ort_cuda_unavailable = failure.ort_cuda_unavailable;
                let mut last_error = failure.message();
                if last_error.contains("GGML_BACKEND=CUDA0 not found") {
                    if matches!(stage.id, crate::hotstep_sa3_training::STAGE | crate::hotstep_sa3_training::HEART_STAGE | crate::hotstep_sa3_training::HEART_PREPARE) {
                        bail!("HOT-Step CUDA did not load; check the NVIDIA driver and the pinned CUDA 12 runtime.");
                    }
                    if cfg!(target_os = "linux") {
                        bail!("{} stopped: the trainer's CUDA did not load; check the NVIDIA driver and the training package. Training does not run on the processor.", stage.id);
                    }
                    bail!("{} stopped: the trainer's CUDA did not load on the graphics card, and training does not run on the processor; it needs NVIDIA driver {} or newer", stage.id, crate::hardware::CUDA13_DRIVER);
                }
                // a crash says where it happened only in Windows' record of it
                if last_error.is_empty() || music_core::process::exited_on_exception(status.code()) {
                    if let Some(pid) = pid {
                        let fault = tokio::task::spawn_blocking(move || music_core::process::fault_of(pid, std::time::Duration::from_secs(5))).await.ok().flatten();
                        if let Some(fault) = fault {
                            last_error = if last_error.is_empty() { fault.to_string() } else { format!("{last_error} | {fault}") };
                        }
                    }
                }
                if last_error.is_empty() && ort_cuda_unavailable {
                    last_error = "ONNX CUDA registration was unavailable; a CPU fallback is configured for feature extraction. No fatal reason was reported. Check run.log for the last completed step.".into();
                }
                bail!("{} stopped ({status}){}", stage.id, if last_error.is_empty() { String::new() } else { format!(": {last_error}") });
            }
        }
        Ok(true)
    }

    pub async fn cancel(&self, run_id: &str) -> Result<()> {
        let active = self.active.read().await;
        match active.as_ref() {
            Some(active) if active.run_id == run_id => {
                active.cancel.notify_one();
                Ok(())
            }
            _ => bail!("run {run_id} is not going"),
        }
    }

    pub fn mark_installed(&self, run_id: &str, step: u32) -> Result<()> {
        let _edit = self.edits.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut run = self.run(run_id)?;
        if !run.installed.contains(&step) {
            run.installed.push(step);
        }
        self.save_run(&run)
    }

    /// Keep a checkpoint and its run record together until a voice is copied and recorded.
    pub(super) async fn hold_rvc_voice_install(&self) -> impl Drop + Send + '_ {
        self.active.read().await
    }

    pub async fn remove_run(&self, run_id: &str, interrupted_rvc: bool) -> Result<()> {
        let retired = {
            // Starts and continuations take this write lock before publishing the active run.
            // Take edits in the same order as continue_run, and do not re-read active here.
            let active = self.active.write().await;
            if active.as_ref().is_some_and(|active| active.run_id == run_id) {
                bail!("stop the run before removing it");
            }
            let _edit = self.edits.lock().unwrap_or_else(|error| error.into_inner());
            let dir = self.run_dir(run_id)?;
            let manifest = dir.join("run.json");
            if !manifest.is_file() {
                bail!("no training run {run_id}");
            }
            if interrupted_rvc {
                let run: Run = read_json(&manifest).with_context(|| format!("no training run {run_id}"))?;
                anyhow::ensure!(
                    run.id == run_id && run.engine == rvc_burn::STAGE
                        && matches!(run.status, RunStatus::Cancelled | RunStatus::Interrupted),
                    "only a cancelled or interrupted RVC training can be removed here"
                );
            }
            // Move the entire run out of the history before cleaning up. A failed move
            // leaves the original intact, and a restart never discovers the retired path.
            let retired = tempfile::Builder::new().prefix(".removed-run-").tempdir_in(&self.root)?;
            fs::rename(&dir, retired.path().join("run"))
                .with_context(|| format!("could not remove training run {run_id}"))?;
            retired
        };
        match tokio::task::spawn_blocking(move || retired.close()).await {
            Ok(Ok(())) => {}
            Ok(Err(error)) => crate::studio_log!("Could not clean up training run {run_id}: {error:#}"),
            Err(error) => crate::studio_log!("Training run cleanup stopped for {run_id}: {error:#}"),
        }
        Ok(())
    }
}

/// Why a run cannot be trained further, by the code the page translates.
fn refusal(code: &str) -> &'static str {
    match code {
        "prepared_gone" => "the prepared songs of this run are gone; train it again from the dataset",
        "no_checkpoint" => "this run saved no checkpoint to continue from",
        _ => "no such training run",
    }
}

/// What an edit of a dataset song may change.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ItemPatch {
    pub flash_meta: Option<FlashMeta>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub lyrics_source: Option<String>,
    pub style: Option<String>,
    pub lyrics: Option<String>,
    pub instrumental: Option<bool>,
    /// Set by the preparation, never by the page.
    #[serde(skip)]
    pub lyrics_state: Option<LyricsState>,
    #[serde(skip)]
    pub style_state: Option<StyleState>,
    #[serde(skip)]
    pub heard: Option<Option<HeardNote>>,
}

/// One song of a cue sheet.
#[derive(Debug, Clone, PartialEq)]
pub struct CueTrack {
    pub title: String,
    /// The track's own performer, or the sheet's.
    pub performer: String,
    /// Where the song starts in the album file, in seconds.
    pub start: f64,
}

/// A cue sheet: the audio file it describes and the songs in it. Rippers
/// write them in the system code page as often as in UTF-8.
pub fn cue_sheet(bytes: &[u8]) -> (Option<String>, Vec<CueTrack>) {
    cue_sheet_text(&crate::legacy_text::decode(bytes))
}

fn cue_sheet_text(text: &str) -> (Option<String>, Vec<CueTrack>) {
    let mut sheet_performer = String::new();
    let mut performer: Option<String> = None;
    let quoted = |rest: &str| rest.trim().trim_matches('"').to_string();
    let mut file = None;
    let mut tracks: Vec<CueTrack> = Vec::new();
    let mut title: Option<String> = None;
    let mut in_track = false;
    for line in text.lines() {
        let line = line.trim();
        let (command, rest) = line.split_once(' ').unwrap_or((line, ""));
        match command.to_ascii_uppercase().as_str() {
            "FILE" if file.is_none() => {
                let rest = rest.trim();
                let name = match rest.strip_prefix('"') {
                    Some(inner) => inner.split('"').next().unwrap_or_default().to_string(),
                    None => rest.rsplit_once(' ').map_or(rest, |(name, _)| name).to_string(),
                };
                file = Some(name);
            }
            "TRACK" => {
                in_track = true;
                title = None;
                performer = None;
            }
            "TITLE" if in_track => title = Some(quoted(rest)),
            "PERFORMER" if in_track => performer = Some(quoted(rest)),
            "PERFORMER" => sheet_performer = quoted(rest),
            "INDEX" if in_track => {
                let mut parts = rest.split_whitespace();
                if parts.next() == Some("01") {
                    let stamp: Vec<f64> = parts.next().unwrap_or_default().split(':').filter_map(|part| part.parse().ok()).collect();
                    if let [minutes, seconds, frames] = stamp[..] {
                        let number = tracks.len() + 1;
                        tracks.push(CueTrack {
                            title: title.clone().filter(|title| !title.is_empty()).unwrap_or_else(|| format!("{number:02}")),
                            performer: performer.clone().filter(|performer| !performer.is_empty()).unwrap_or_else(|| sheet_performer.clone()),
                            start: minutes * 60.0 + seconds + frames / 75.0,
                        });
                    }
                }
            }
            _ => {}
        }
    }
    (file, tracks)
}

/// Artist and title of an audio file: its own tags first, then its name,
/// then the folders it was dropped in. `relative` is the path inside what
/// was dropped ("Artist/2011 - Album/01. Title.flac"), or just the file name.
pub fn identify(path: &Path, relative: &str) -> (String, String) {
    let tags = crate::audio_pcm::tags(path);
    let parts: Vec<&str> = relative.split(['/', '\\']).filter(|part| !part.is_empty()).collect();
    let stem = parts.last().map(|name| Path::new(name).file_stem().and_then(|stem| stem.to_str()).unwrap_or(name)).unwrap_or_default();
    let (named_artist, named_title) = split_file_name(stem);
    let folders = if parts.len() > 1 { &parts[..parts.len() - 1] } else { &[][..] };
    let tag_artist = Some(tags.artist.trim().to_string()).filter(|artist| !artist.is_empty() && !is_various(artist));
    let artist = tag_artist.or(named_artist).or_else(|| artist_from_folders(folders)).unwrap_or_default();
    let title = Some(tags.title.trim().to_string()).filter(|title| !title.is_empty()).unwrap_or(named_title);
    (artist, title)
}

fn is_various(artist: &str) -> bool {
    matches!(artist.trim().to_lowercase().as_str(), "various artists" | "various" | "va" | "v.a." | "сборник" | "разные исполнители")
}

fn dash_split(text: &str) -> Vec<String> {
    let dashes = regex::Regex::new(r"\s+[-–—]\s+").expect("valid regex");
    dashes.split(text).map(|part| part.trim().to_string()).filter(|part| !part.is_empty()).collect()
}

/// "01 Title", "12. Title", "A3 - Title" lose their track number; "99 Luftballons"
/// keeps its own: a number followed by a bare space is a track number only
/// when it is zero-padded or three digits (disc and track).
fn without_track_number(text: &str) -> String {
    static NUMBER: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"^\s*(?:[A-Da-d]?\d{1,3}\s*[.)_\-–]\s*|[A-Da-d]?0\d\s+|\d{3}\s+)").expect("valid regex"));
    let stripped = NUMBER.replace(text, "").trim().to_string();
    if stripped.is_empty() { text.trim().to_string() } else { stripped }
}

/// "01. Artist - Title", "Artist - Album - 06 Title", "03 - Title", "Title".
fn split_file_name(stem: &str) -> (Option<String>, String) {
    let spaced = if stem.contains(' ') { stem.to_string() } else { stem.replace('_', " ") };
    let bare = without_track_number(&spaced);
    let parts = dash_split(&bare);
    match parts.len() {
        0 => (None, bare),
        1 => (None, parts[0].clone()),
        _ => {
            let artist = parts[0].clone();
            let title = without_track_number(parts.last().expect("two parts or more"));
            if artist.chars().all(|c| c.is_ascii_digit()) { (None, title) } else { (Some(artist), title) }
        }
    }
}

/// The artist the folders name, nearest first: "Artist - 2019 - Album",
/// "(2004) Artist - Album", "Artist - Album", "Artist - Discography"; a plain
/// name above an album folder is the artist, unless it names a collection.
fn artist_from_folders(folders: &[&str]) -> Option<String> {
    let brackets = regex::Regex::new(r"\s*[\(\[][^\)\]]*[\)\]]").expect("valid regex");
    let year_first = regex::Regex::new(r"^[\(\[]?\d{4}[\)\]]?(?:\s*[-–—.]\s*|\s+)").expect("valid regex");
    let disc = regex::Regex::new(r"(?i)^(cd|disc|disk|диск)\s*\d+$").expect("valid regex");
    let collection = regex::Regex::new(r"(?i)сборник|трибьют|коллекц|любимые|плейлист|collection|compilation|favorit|playlist|singles|soundtrack|\bost\b|best of|music|lossless|flac|mp3|downloads|spoty|spotify").expect("valid regex");
    let mut under_album = false;
    for folder in folders.iter().rev() {
        let original = folder.trim();
        // "(2004) Sirenia - Album": the year comes first, the artist after it
        if let Some(found) = year_first.find(original) {
            let rest = &original[found.end()..];
            let parts: Vec<String> = dash_split(&brackets.replace_all(rest, "")).into_iter().filter(|part| !disc.is_match(part)).collect();
            if parts.len() >= 2 && !parts[0].chars().all(|c| c.is_ascii_digit()) && !collection.is_match(&parts[0]) {
                return Some(parts[0].clone());
            }
            under_album = true;
            continue;
        }
        let clean = brackets.replace_all(original, "").trim().to_string();
        if clean.is_empty() || disc.is_match(&clean) {
            under_album = true;
            continue;
        }
        let parts = dash_split(&clean);
        if parts.len() >= 2 {
            if !parts[0].chars().all(|c| c.is_ascii_digit()) && !collection.is_match(&parts[0]) {
                return Some(parts[0].clone());
            }
            continue;
        }
        let words = clean.split_whitespace().count();
        if collection.is_match(&clean) || words > 4 {
            continue;
        }
        if under_album || folders.len() == 1 || std::ptr::eq(folder, &folders[0]) {
            return Some(clean);
        }
    }
    None
}


/// Lyrics from a `.txt` or `.lrc` file: time stamps and word timings removed,
/// metadata tags such as `[ar:...]` dropped, section tags kept.
pub fn plain_lyrics(text: &str) -> String {
    let mut out = Vec::new();
    for line in text.lines() {
        let mut rest = line.trim();
        while let Some(stripped) = rest.strip_prefix('[') {
            let Some(end) = stripped.find(']') else { break };
            let tag = &stripped[..end];
            let timed = tag.chars().next().is_some_and(|c| c.is_ascii_digit());
            let meta = tag.contains(':') && !timed;
            if !(timed || meta) {
                break;
            }
            rest = stripped[end + 1..].trim_start();
        }
        let mut clean = String::new();
        let mut inside = false;
        for c in rest.chars() {
            match c {
                '<' => inside = true,
                '>' if inside => inside = false,
                _ if !inside => clean.push(c),
                _ => {}
            }
        }
        out.push(clean.trim().to_string());
    }
    out.join("\n").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn independently_installed_bases_do_not_share_the_stock_path() {
        let stock = Training::training_base_asset(STOCK_BASE).unwrap();
        let tw = Training::training_base_asset(RUACH_TW_BASE).unwrap();
        let fw = Training::training_base_asset(RUACH_FW_BASE).unwrap();
        assert_ne!(stock.relative_path, tw.relative_path);
        assert_ne!(tw.relative_path, fw.relative_path);
        assert!(crate::pin_sha::sha256(tw.url).is_some());
        let identity = TrainingBaseIdentity {
            id: RUACH_TW_BASE.into(),
            checkpoint_sha256: crate::pin_sha::sha256(tw.url).unwrap().into(),
            companion_sha256: "decoder".into(),
            own_backbone_sha256: None,
        };
        assert!(identity.matching_backbone("24d965f6f63656b55e5ff6f004627235b708293e2af9058feb162448197f83c4"));
        assert!(!identity.matching_backbone("41121ce97786d7795a325bcf123ca196956c03bb252c9e75384cfc1f2fc19e6b"));
        assert!(!identity.matching_backbone("25793826e9f28c8894b4f7c7f6d3ed54256cf1fcc1966030ac7b1b6a5918baf3"));
    }

    #[test]
    fn own_base_identifiers_stay_in_the_training_folder() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), "yue2");
        fs::write(training.own_bases_directory().join("local.safetensors"), b"fixture").unwrap();
        assert!(training.own_base_file("own:local.safetensors").is_ok());
        assert!(training.own_base_file("own:../local.safetensors").is_err());
        assert!(training.own_base_file("own:local.gguf").is_err());
    }

    #[test]
    fn the_own_bases_folder_is_made_for_the_file_manager() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), "yue2");
        fs::remove_dir_all(training.own_bases_directory()).ok();
        let folder = training.ensure_own_bases_directory().unwrap();
        assert!(folder.is_dir());
        assert_eq!(folder, training.own_bases_directory());
    }

    #[test]
    fn the_trainer_says_what_it_computes_on() {
        assert_eq!(trainer_device("x\n[Load] YuE2 backend: CUDA0 (shared)\nstep 1"), Some("CUDA0".into()));
        assert_eq!(trainer_device("[Load] VAE-Enc backend: CPU (CPU threads: 16)"), Some("CPU".into()));
        assert_eq!(
            trainer_device("[Load] CondEncoder backend: CUDA0 (shared)\n[Load] DiT backend: CPU (CPU threads: 16)\n[Load] DiT: 32 layers"),
            Some("CUDA0".into()),
            "the base kept in memory is not what the trainer computes on"
        );
        assert_eq!(trainer_device("[Load] DiT backend: CPU (CPU threads: 16)"), None);
        assert_eq!(trainer_device("nothing yet"), None);
    }

    /// The trainer's cleanup keeps the transcriber's CUDA 12.9 and processor
    /// builds of today's release, and takes every folder of an earlier one.
    #[test]
    fn the_cuda12_trainer_stages_its_backend_without_changing_originals() {
        let fixture = tempfile::tempdir().unwrap();
        let original = fixture.path().join("original");
        let staged = fixture.path().join("staged");
        std::fs::create_dir(&original).unwrap();
        std::fs::create_dir(&staged).unwrap();
        for (name, bytes) in [
            ("music-train.exe", "trainer"),
            ("music-midi.exe", "midi"),
            ("ggml.dll", "shared"),
            ("ggml-base.dll", "base"),
            ("ggml-cpu-x64.dll", "cpu"),
            ("ggml-cuda.dll", "cuda13"),
        ] {
            std::fs::write(original.join(name), bytes).unwrap();
        }
        let backend = fixture.path().join("cuda12.dll");
        std::fs::write(&backend, "cuda12").unwrap();

        let executable = stage_cuda12_trainer(&original.join("music-train.exe"), &backend, &staged).unwrap();
        assert_eq!(std::fs::read_to_string(executable).unwrap(), "trainer");
        assert_eq!(std::fs::read_to_string(staged.join("ggml-cuda.dll")).unwrap(), "cuda12");
        assert_eq!(std::fs::read_to_string(staged.join("ggml-cpu-x64.dll")).unwrap(), "cpu");
        assert!(!staged.join("music-midi.exe").exists());
        assert_eq!(std::fs::read_to_string(original.join("ggml-cuda.dll")).unwrap(), "cuda13");
    }

    #[test]
    fn todays_tool_folders_stay_and_earlier_releases_go() {
        let root = std::env::temp_dir().join(format!("yue-tool-folders-{}", uuid::Uuid::now_v7()));
        let shared = root.join("hotstep");
        let downloader = Downloader::with_runtimes(root.join("training"), shared.clone());
        for name in ["hotstep-tools-75923e70-xcr0", "hotstep-tools-75923e70-xcr0-midi-cuda12", "hotstep-tools-75923e70-xcr0-midi-cpu", "hotstep-tools-75923e70", "hotstep-tools-2ef93a1c-midi-cpu", "hotstep-tools-local"] {
            std::fs::create_dir_all(shared.join(name)).unwrap();
        }
        remove_older_tool_folders(&downloader, "hotstep-tools-75923e70-xcr0", None, "music-train");
        let mut left: Vec<String> = std::fs::read_dir(&shared).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, ["hotstep-tools-75923e70-xcr0", "hotstep-tools-75923e70-xcr0-midi-cpu", "hotstep-tools-75923e70-xcr0-midi-cuda12", "hotstep-tools-local"]);
        std::fs::remove_dir_all(&root).ok();
    }

    #[cfg(windows)]
    fn write_trainer_receipt(downloader: &Downloader, asset: &Asset, digest: &str) {
        let directory = downloader.picked_into(asset);
        let mut files = vec![directory.join(asset.marker)];
        for &(name, _) in crate::pin_sha::runtime_libraries(asset.url) {
            let path = directory.join(name);
            if !files.contains(&path) {
                files.push(path);
            }
        }
        for path in &files {
            if !path.try_exists().unwrap() {
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, b"fixture").unwrap();
            }
        }
        let record = downloader.record_of(asset);
        std::fs::create_dir_all(record.parent().unwrap()).unwrap();
        crate::install_record::write(&record, asset.url, digest, &files, downloader.root()).unwrap();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn upgrading_an_already_installed_trainer_preserves_training_inputs() {
        let data = tempfile::tempdir().unwrap();
        let training = Training::new(data.path(), "yue2");
        let obsolete = tools_root(data.path()).join("hotstep-tools-75923e70-xcr0");
        std::fs::create_dir_all(&obsolete).unwrap();
        let previous = training.previous_trainer();
        std::fs::create_dir_all(previous.parent().unwrap()).unwrap();
        std::fs::write(&previous, b"previous trainer").unwrap();
        write_trainer_receipt(training.downloader(), &PREVIOUS_TRAINER, crate::pin_sha::sha256(PREVIOUS_TRAINER.url).unwrap());
        let checkpoint = training.runs_dir().join("previous-run/checkpoints/step-42.safetensors");
        std::fs::create_dir_all(checkpoint.parent().unwrap()).unwrap();
        std::fs::write(&checkpoint, b"resume from step 42").unwrap();
        let trainer = pack().iter().find(|asset| asset.id == "music-train").unwrap();
        for asset in pack().iter().filter(|asset| asset.kind == AssetKind::Model) {
            let file = training.downloader.path_of(asset);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, b"existing weights").unwrap();
        }
        let managed = training.downloader.runtime_dir(trainer_folder()).join(trainer.marker);
        assert!(!training.pack_ready());
        std::fs::create_dir_all(managed.parent().unwrap()).unwrap();
        std::fs::write(&managed, b"current trainer").unwrap();
        training.remove_older_trainers();
        assert!(obsolete.exists(), "an unpacked marker alone cannot retire older runtimes");
        write_trainer_receipt(training.downloader(), trainer, crate::pin_sha::sha256(trainer.url).unwrap());

        let restarted = Training::new(data.path(), "yue2");
        assert!(!obsolete.exists(), "a verified replacement retires obsolete runtimes at startup");
        assert!(restarted.pack_ready());
        std::fs::create_dir_all(&obsolete).unwrap();
        restarted.install_pack().await.unwrap();
        assert!(!obsolete.exists(), "repeat install takes the local ready path and retires obsolete files");
        assert!(restarted.downloader.is_verified_install(&PREVIOUS_TRAINER));
        assert_eq!(std::fs::read(previous).unwrap(), b"previous trainer");
        assert_eq!(std::fs::read(managed).unwrap(), b"current trainer");
        assert_eq!(std::fs::read(checkpoint).unwrap(), b"resume from step 42");
        for asset in pack().iter().filter(|asset| asset.kind == AssetKind::Model) {
            assert_eq!(std::fs::read(restarted.downloader.path_of(asset)).unwrap(), b"existing weights");
        }
    }

    const MEMORY_PACKAGES: BuiltinPackages = BuiltinPackages {
        current: "b31997c16c465af2a1209a70c418b386e22ecf0a",
        local: false,
        macos: false,
    };

    fn memory_identity(version: &str) -> TrainerIdentity {
        TrainerIdentity {
            id: BUILTIN_TRAINER.into(),
            version: version.into(),
            generation: None,
            optimizer_format: YUE2_STATE_FORMAT.into(),
            weights_revision: yue_train::WEIGHTS_REVISION.into(),
        }
    }

    fn cached_failure(training: &Training) -> (Run, PathBuf) {
        let (mut run, dir, _) = rvc_run_for_removal(training);
        run.engine = crate::PRIMARY_MUSIC_ENGINE_ID.into();
        run.rvc_burn_settings = None;
        run.rvc_voice_id = None;
        run.trainer = Some(memory_identity(MEMORY_PACKAGES.current));
        run.recipe.base = yue_train::Recipe {
            preset: "tuned".into(), steps: 75, seed: 314, lyric_timing: false,
            ar_crop_frames: 1500, ..Default::default()
        }.for_songs(3);
        run.status = RunStatus::Failed;
        run.stage = Some("train".into());
        run.error = Some("train stopped: CUDA out of memory".into());
        fs::create_dir_all(dir.join("prepared/payload")).unwrap();
        fs::write(dir.join("prepared/payload/item_0.f32"), b"prepared clip").unwrap();
        fs::write(dir.join("prepared/dataset.json"), br#"{"schema_version":1,"items":[{"latent_file":"payload/item_0.f32"}]}"#).unwrap();
        (run, dir)
    }

    #[test]
    fn cached_retry_trains_only_the_prepared_dataset_with_or_without_state() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), crate::PRIMARY_MUSIC_ENGINE_ID);
        let (mut failed, dir) = cached_failure(&training);
        failed.installed = vec![10];
        failed.continuations.push(Continuation { from: 10, to: 75, at: now() });
        let old = dir.join("output/checkpoint-step25");
        fs::create_dir_all(&old).unwrap();
        let state = old.join("optimizer.resume");
        for from in [0, 25] {
            if from != 0 {
                fs::write(&state, include_bytes!("../../music-engine/tests/fixtures/optimizer-v1.resume")).unwrap();
            }
            let mut run = failed.clone();
            let (recipe, point) = training.cached_retry_plan(&run, MEMORY_PACKAGES).unwrap();
            let mut expected = run.recipe.clone();
            expected.low_vram = true;
            assert_eq!(serde_json::to_value(&recipe).unwrap(), serde_json::to_value(expected).unwrap());
            run.recipe = recipe;
            let stage = Training::prepared_stage(&mut run, Path::new("original.gguf"), Path::new(""), &dir, point);
            assert_eq!(stage.id, "train");
            assert_eq!(stage.args[0], "yue2-joint-train");
            let value = |flag: &str| stage.args.windows(2).find(|pair| pair[0] == flag).map(|pair| pair[1].as_os_str());
            for (flag, arg) in [("--checkpoint", "original.gguf"), ("--steps", "75"), ("--seed", "314"),
                ("--target-kl", "1.4"), ("--ar-crop-frames", "1500")] {
                assert_eq!(value(flag).unwrap(), arg);
            }
            assert_eq!(Path::new(value("--dataset").unwrap()), dir.join("prepared/dataset.json"));
            assert_eq!(value("--resume").map(Path::new), (from != 0).then_some(state.as_path()));
            assert!(value("--companion").is_none());
            let output = Path::new(value("--output").unwrap());
            assert_eq!(output.parent(), Some(dir.as_path()));
            assert!(output.file_name().unwrap().to_str().unwrap().starts_with("output-"));
            assert!(!output.exists());
            assert_eq!(run.status, RunStatus::Running);
            assert!(run.error.is_none() && run.finished_at.is_none() && run.stage.is_none());
            assert_eq!(run.installed, failed.installed);
            assert_eq!(run.continuations.len(), 2);
            assert_eq!(run.continuations[0].from, 10);
            let continuation = run.continuations.last().unwrap();
            assert_eq!((continuation.from, continuation.to), (from, 75));
        }
    }

    #[test]
    fn cached_retry_keeps_joint_memory_diagnostics_through_the_failure_summary() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), crate::PRIMARY_MUSIC_ENGINE_ID);
        let (mut run, _) = cached_failure(&training);
        let summary = "ace-train yue2-joint-train: training failed";
        for diagnostic in ["CUDA out of memory", "CUDA error: out of memory", "CUDA_ERROR_OUT_OF_MEMORY",
            "block workspace allocation failed", "device tape backend allocation failed"] {
            let mut failure = TrainerFailure::default();
            failure.observe_joint(diagnostic);
            failure.observe_joint(summary);
            let message = failure.message();
            assert_eq!(message, format!("{diagnostic} | {summary}"));
            run.error = Some(format!("train stopped (exit code: 1): {message}"));
            assert!(training.cached_retry_plan(&run, MEMORY_PACKAGES).is_ok());
        }
        let mut failure = TrainerFailure::default();
        failure.observe_joint("host tape backend allocation failed");
        failure.observe_joint(summary);
        run.error = Some(failure.message());
        assert!(training.cached_retry_plan(&run, MEMORY_PACKAGES).is_err());
    }

    #[test]
    fn cached_retry_requires_a_failed_native_train_and_device_memory_error() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), crate::PRIMARY_MUSIC_ENGINE_ID);
        let (mut run, _) = cached_failure(&training);
        let ready = |run: &Run| training.cached_retry_plan(run, MEMORY_PACKAGES).is_ok();
        for error in ["out of memory", "host RAM allocation failed", "host tape backend allocation failed",
            "CUDA driver error", "checkpoint write failed"] {
            run.error = Some(error.into());
            assert!(!ready(&run), "{error}");
        }
        for error in ["CUDA_ERROR_OUT_OF_MEMORY", "Block workspace allocation failed", "device tape backend allocation failed"] {
            run.error = Some(error.into());
            assert!(ready(&run), "{error}");
        }
        run.training_base = None;
        assert!(!training.low_vram_retry_ready(&run));
        assert!(!ready(&Run { engine: "flash".into(), ..run.clone() }));
        assert!(!ready(&Run { engine: rvc_burn::STAGE.into(), ..run.clone() }));
        assert!(!ready(&Run { stage: Some("prepare".into()), ..run.clone() }));
        assert!(!ready(&Run { status: RunStatus::Cancelled, ..run.clone() }));
        assert!(!ready(&Run { install_error: Some(VoiceInstallError { code: "install".into(), error: "CUDA out of memory".into() }), ..run.clone() }));
        assert!(!ready(&Run { trainer: None, ..run.clone() }));
        assert!(!ready(&Run { trainer: Some(memory_identity(NATIVE_TRAINER_VERSION)), ..run.clone() }));
        let current = memory_identity(MEMORY_PACKAGES.current);
        for trainer in [
            TrainerIdentity { optimizer_format: "incompatible".into(), ..current.clone() },
            TrainerIdentity { weights_revision: "other".into(), ..current },
        ] {
            assert!(!ready(&Run { trainer: Some(trainer), ..run.clone() }));
        }
        run.recipe.low_vram = true;
        assert!(!ready(&run));
    }

    #[test]
    fn cached_retry_rejects_complete_target_exports_even_without_a_usable_target_state() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), crate::PRIMARY_MUSIC_ENGINE_ID);
        let (run, dir) = cached_failure(&training);
        let ready = || training.cached_retry_plan(&run, MEMORY_PACKAGES).is_ok();
        let target = dir.join("output-2/checkpoint-step75");
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("native-ar.safetensors"), b"ar").unwrap();
        assert!(ready());
        fs::write(target.join("native-nar.safetensors"), b"nar").unwrap();
        assert!(!ready());
        let earlier = dir.join("output/checkpoint-step25");
        fs::create_dir_all(&earlier).unwrap();
        fs::write(earlier.join("optimizer.resume"), include_bytes!("../../music-engine/tests/fixtures/optimizer-v1.resume")).unwrap();
        fs::write(target.join("optimizer.resume"), b"truncated").unwrap();
        assert!(!ready());
    }

    #[test]
    fn cached_retry_requires_each_items_own_nonempty_local_latent_file() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), crate::PRIMARY_MUSIC_ENGINE_ID);
        let (run, dir) = cached_failure(&training);
        let prepared = dir.join("prepared");
        let dataset = prepared.join("dataset.json");
        let ready = || training.cached_retry_plan(&run, MEMORY_PACKAGES).is_ok();
        let second = prepared.join("payload/item_1.f32");
        fs::write(&second, b"").unwrap();
        fs::write(&dataset, br#"{"schema_version":1,"items":[
            {"latent_file":"payload/item_0.f32","style":"../run.json"},
            {"latent_file":"payload/item_1.f32","lyrics":"not a path"}
        ]}"#).unwrap();
        assert!(!ready());
        fs::write(&second, b"second clip").unwrap();
        assert!(ready());
        fs::remove_file(&second).unwrap();
        assert!(!ready());

        for invalid in [
            r#"{"bogus":[{"name":"payload/item_0.f32"}]}"#,
            r#"[[{"latent_file":"payload/item_0.f32"}]]"#,
            r#"{"items":[["payload/item_0.f32"]]}"#,
            r#"{"items":[]}"#,
            r#"{"items":[{"style":"payload/item_0.f32"}]}"#,
            r#"{"items":[{"latent_file":"missing.f32","lyrics":"payload/item_0.f32"}]}"#,
            r#"{"items":[{"latent_file":""}]}"#,
            r#"{"items":[{"latent_file":"payload"}]}"#,
            r#"{"items":[{"latent_file":"dataset.json"}]}"#,
            r#"{"items":[{"latent_file":"../run.json"}]}"#,
            r#"{"items":[{"latent_file":"payload/../payload/item_0.f32"}]}"#,
            r#"{"items":[{"latent_file":"missing","latent_file":"payload/item_0.f32"}]}"#,
            r#"{"items":[{"latent_file":"payload/item_0.f32"},{"latent_file":"payload/item_0.f32"}]}"#,
        ] {
            fs::write(&dataset, invalid).unwrap();
            assert!(!ready(), "{invalid}");
        }
        let absolute = serde_json::json!({"items":[{"latent_file":prepared.join("payload/item_0.f32")}]});
        fs::write(&dataset, absolute.to_string()).unwrap();
        assert!(!ready());

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("run.json"), &second).unwrap();
            fs::write(&dataset, br#"{"items":[{"latent_file":"payload/item_1.f32"}]}"#).unwrap();
            assert!(!ready());
        }
    }

    #[test]
    fn cached_retry_rechecks_the_dataset_and_original_step_limit() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), crate::PRIMARY_MUSIC_ENGINE_ID);
        let (mut run, dir) = cached_failure(&training);
        let ready = |run: &Run| training.cached_retry_plan(run, MEMORY_PACKAGES).is_ok();
        run.recipe.steps = 0;
        assert!(!ready(&run));
        let checkpoint = dir.join("output-2/checkpoint-step75");
        fs::create_dir_all(&checkpoint).unwrap();
        fs::write(checkpoint.join("optimizer.resume"), include_bytes!("../../music-engine/tests/fixtures/optimizer-v1.resume")).unwrap();
        for steps in [74, 75, 76] {
            run.recipe.steps = steps;
            assert_eq!(ready(&run), steps > 75);
        }
        let dataset = dir.join("prepared/dataset.json");
        for invalid in [
            "{", "{}", r#"{"description":"not a dataset"}"#, r#"{"songs":[]}"#,
            r#"{"songs":[null]}"#, r#"{"songs":[{}]}"#, r#"{"songs":[{"path":" "}]}"#,
            r#"{"metadata":[{"label":"not a song"}]}"#, r#"{"songs":[{"path":"missing.safetensors"}]}"#,
            r#"{"songs":[{"path":"dataset.json"}]}"#, r#"{"songs":[{"path":"../run.json"}]}"#,
        ] {
            fs::write(&dataset, invalid).unwrap();
            assert!(!ready(&run), "{invalid}");
        }
        fs::remove_file(dataset).unwrap();
        assert!(!ready(&run));
    }

    #[test]
    fn planner_memory_requires_the_exact_managed_current_package() {
        use BuiltinPackage::{Current, V55, V60};
        let packages = MEMORY_PACKAGES;
        let old = BuiltinPackages { current: &V60.source().commit, ..packages };
        let future = BuiltinPackages { current: "b31997c16c465af2a1209a70c418b386e22ecf0b", ..packages };
        let local = BuiltinPackages { local: true, ..packages };
        assert!(packages.supports_native_bases(Current));
        assert!(packages.supports_native_bases(V60));
        assert!(old.supports_native_bases(Current));
        assert!(!future.supports_native_bases(Current));
        assert!(!local.supports_native_bases(Current));
        let current = memory_identity(packages.current);
        let signed = TrainerIdentity {
            id: "catalogue-external".into(),
            generation: Some("signed".into()),
            ..current.clone()
        };
        let legacy: yue_train::Recipe = serde_json::from_str(r#"{"steps":750}"#).unwrap();
        let tape = yue_train::Recipe { low_vram: true, ..legacy.clone() };
        let crop = yue_train::Recipe { ar_crop_frames: 500, lyric_timing: false, ..legacy.clone() };
        for (source, identity, supported) in [
            (packages, current.clone(), true),
            (packages, memory_identity(&V55.source().commit), false),
            (packages, memory_identity(&V60.source().commit), false),
            (old, memory_identity(old.current), false),
            (future, memory_identity(future.current), false),
            (future, current.clone(), false),
            (local, current, false),
            (local, memory_identity("local-override"), false),
            (packages, signed, false),
        ] {
            assert!(source.check_planner_memory(&identity, &legacy).is_ok());
            for recipe in [&tape, &crop] {
                assert_eq!(source.check_planner_memory(&identity, recipe).is_ok(), supported, "{}", identity.version);
            }
        }
    }

    #[test]
    fn planner_memory_resume_checks_only_the_effective_window_constraints() {
        let identity = memory_identity(MEMORY_PACKAGES.current);
        let mut recipe = yue_train::Recipe {
            preset: "tuned".into(),
            ar_crop_frames: 15_000,
            save_every: 0,
            ..Default::default()
        };
        let check = |recipe: &yue_train::Recipe| MEMORY_PACKAGES.check_planner_memory(&identity, recipe);
        assert!(check(&recipe).unwrap_err().to_string().contains("lyric timing"));
        recipe.cursor_weight = 0.0;
        assert!(check(&recipe).is_ok());
        recipe.ar_crop_frames += 1;
        assert!(check(&recipe).unwrap_err().to_string().contains("15000"));
    }

    #[test]
    fn planner_memory_only_changes_the_verified_joint_command() {
        use BuiltinPackage::{Current, V55, V60};
        use std::ffi::OsStr;
        let key = OsStr::new("YUE2_AITK_HOST_TAPE");
        let packages = MEMORY_PACKAGES;
        for (source, package, subcommand, supported) in [
            (packages, Some(Current), "yue2-joint-train", true),
            (packages, Some(Current), "yue2-prepare-aitk", false),
            (packages, Some(V60), "yue2-joint-train", false),
            (packages, Some(V55), "yue2-joint-train", false),
            (packages, None, "yue2-joint-train", false),
            (BuiltinPackages { local: true, ..packages }, Some(Current), "yue2-joint-train", false),
            (BuiltinPackages { current: NATIVE_TRAINER_VERSION, ..packages }, Some(Current), "yue2-joint-train", false),
        ] {
            let stage = yue_train::TrainingStage { id: "train", args: vec![subcommand.into()] };
            for low_vram in [true, false] {
                let mut command = tokio::process::Command::new("music-train");
                command.env(key, "0");
                source.apply_planner_memory(&mut command, &stage, package, low_vram);
                let expected = if supported { low_vram.then_some(OsStr::new("1")) } else { Some(OsStr::new("0")) };
                assert_eq!(command.as_std().get_envs().collect::<Vec<_>>(), [(key, expected)]);
            }
        }
    }

    #[test]
    fn builtin_resume_uses_the_saved_commit_across_a_pin_change() {
        use BuiltinPackage::{Current, V55, V60};
        let packages = BuiltinPackages {
            current: "1111111111111111111111111111111111111111",
            local: false,
            macos: false,
        };
        let before = BuiltinPackages { current: &V60.source().commit, ..packages };
        assert_eq!(V60.source().commit, "60b27f5ca0b176d5ee20c98f28058e4dc89761db");
        assert_eq!(before.available().collect::<Vec<_>>(), [Current, V55]);
        assert!(before.choice(Some(TRAINER_60)).is_err());
        assert_eq!(packages.available().collect::<Vec<_>>(), [Current, V60, V55]);
        assert_eq!(packages.choice(None).unwrap(), Current);
        assert_eq!(packages.choice(Some(BUILTIN_TRAINER)).unwrap(), Current);
        assert_eq!(packages.choice(Some("music-train-6.0")).unwrap(), V60);
        assert_eq!(packages.choice(Some("music-train-5.5")).unwrap(), V55);
        assert!(packages.choice(Some("unknown")).is_err());
        assert!(!packages.supports_native_bases(Current));
        assert!(packages.supports_native_bases(V60));
        assert!(!packages.supports_native_bases(V55));

        let saved = TrainerIdentity {
            id: BUILTIN_TRAINER.into(),
            version: V60.source().commit.clone(),
            generation: None,
            optimizer_format: YUE2_STATE_FORMAT.into(),
            weights_revision: yue_train::WEIGHTS_REVISION.into(),
        };
        let old = TrainerIdentity { version: V55.source().commit.clone(), ..saved.clone() };
        let latest = TrainerIdentity { version: packages.current.into(), ..saved.clone() };
        let previous = TrainerIdentity { version: PREVIOUS_BUILTIN_VERSION.into(), ..saved.clone() };
        assert_eq!(before.resume(Some(&saved)).unwrap(), Current);
        assert_eq!(packages.resume(Some(&saved)).unwrap(), V60);
        assert_eq!(packages.resume(Some(&latest)).unwrap(), Current);
        assert_eq!(packages.resume(Some(&old)).unwrap(), V55);
        assert_eq!(packages.resume(Some(&previous)).unwrap(), V55);
        assert_eq!(packages.resume(None).unwrap(), V55);
        assert!(old.can_resume(&previous));
        assert!(!saved.can_resume(&previous));
        assert!(!old.can_resume(&saved));
        assert!(!latest.can_resume(&saved));
        assert!(!saved.can_resume(&latest));
        for invalid in [
            TrainerIdentity { id: TRAINER_60.into(), ..saved.clone() },
            TrainerIdentity { version: "unknown".into(), ..saved.clone() },
            TrainerIdentity { generation: Some("signed".into()), ..saved.clone() },
            TrainerIdentity { generation: Some("signed".into()), ..previous },
        ] {
            assert!(packages.resume(Some(&invalid)).is_err());
            assert!(!saved.can_resume(&invalid));
            assert!(!old.can_resume(&invalid));
        }
        for restricted in [
            BuiltinPackages { local: true, ..packages },
            BuiltinPackages { macos: true, ..packages },
        ] {
            assert_eq!(restricted.available().collect::<Vec<_>>(), [Current]);
            assert!(restricted.resume(Some(&saved)).is_err());
            assert!(restricted.resume(Some(&old)).is_err());
            assert!(restricted.resume(None).is_err());
        }
    }

    #[test]
    fn retained_archives_keep_their_own_profiles_hashes_and_backends() {
        use crate::hardware::CudaBuild;
        let data = tempfile::tempdir().unwrap();
        let training = Training::new(data.path(), "yue2");
        let downloader = training.downloader();
        let mut folders = Vec::new();
        for package in [BuiltinPackage::V60, BuiltinPackage::V55] {
            let source = package.source();
            let windows = trainer_asset(package, None);
            assert_eq!(windows.relative_path, source.asset);
            assert_eq!(windows.bytes, source.bytes);
            assert_eq!(windows.unzip_into, Some(source.release_tag.as_str()));
            let folder = downloader.picked_into(&windows);
            let backend = training.trainer_backend_for(&folder.join(windows.marker)).unwrap();
            assert_eq!(backend.unzip_into, Some(source.cuda12_backend_tag.as_str()));
            assert_eq!(backend.bytes, source.cuda12_backend_bytes);
            assert_eq!(backend.relative_path, format!("{}/{}", source.cuda12_backend_tag, source.cuda12_backend_asset));
            assert_eq!(trainer_backend(package).url, backend.url);
            folders.push(folder);
            for (build, profile, archive, bytes, hash) in [
                (CudaBuild::Cuda12, "cuda12", &source.linux_cuda12_asset, source.linux_cuda12_bytes, &source.linux_cuda12_sha256),
                (CudaBuild::Cuda13, "cuda13", &source.linux_asset, source.linux_bytes, &source.linux_sha256),
            ] {
                let asset = trainer_asset(package, Some(build));
                assert_eq!(asset.relative_path, archive.as_str());
                assert_eq!(asset.bytes, bytes);
                assert_eq!(asset.marker, "music-train");
                assert_eq!(asset.unzip_into.unwrap(), format!("{}-linux-{profile}", source.release_tag));
                assert_eq!(linux_trainer_url_sha256(asset.url), Some(hash.as_str()));
                assert_eq!(linux_trainer_url_sha256(&format!("{}.bad", asset.url)), None);
                let selected = &versioned_pack(Some(build), package)[0];
                assert_eq!(selected.url, if cfg!(target_os = "linux") { asset.url } else { windows.url });
                folders.push(downloader.picked_into(&asset));
            }
        }
        for folder in &folders {
            std::fs::create_dir_all(folder).unwrap();
        }
        let obsolete = downloader.runtime_dir("hotstep-tools-12345678-xcr0");
        std::fs::create_dir_all(&obsolete).unwrap();
        remove_older_tool_folders(downloader, "hotstep-tools-11111111-xcr0", None, "music-train");
        assert!(!obsolete.exists());
        for folder in folders {
            assert!(folder.is_dir(), "{}", folder.display());
        }
    }

    #[test]
    fn builtin_stage_rechecks_cuda_build() {
        use crate::hardware::CudaBuild::{Cuda12, Cuda13};

        assert_eq!(stage_cuda_build(Some(Cuda13), (8, 6), true), Some(Cuda13));
        assert_eq!(stage_cuda_build(Some(Cuda12), (6, 1), true), None);
        assert_eq!(stage_cuda_build(Some(Cuda12), (7, 5), true), Some(Cuda12));
        assert_eq!(stage_cuda_build(None, (7, 5), true), None);
        assert_eq!(stage_cuda_build(Some(Cuda12), (6, 1), false), Some(Cuda12));
        assert_eq!(stage_cuda_build(Some(Cuda13), (8, 6), false), Some(Cuda13));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_trainer_reinstall_does_not_skip_an_unverified_receipt() {
        let data = tempfile::tempdir().unwrap();
        let training = Training::new(data.path(), "yue2");
        let downloader = training.downloader();
        for package in BuiltinPackage::ALL {
            for asset in [&selected_version(package)[0], trainer_backend(package)] {
                let record = downloader.record_of(asset);
                for digest in ["", &"0".repeat(64)] {
                    write_trainer_receipt(downloader, asset, digest);
                    assert_eq!(crate::install_record::matches(&record, asset.url, downloader.root()), Some(true));
                    assert!(!downloader.is_verified_install(asset));
                    assert!(!downloader.is_installed(asset));
                    let attempt = downloader.install_all_with_cancel(SCOPE, &[asset], Some(&|| true)).await;
                    assert_eq!(attempt.unwrap_err().to_string(), "cancelled");
                }
                let digest = crate::pin_sha::sha256(asset.url).unwrap();
                write_trainer_receipt(downloader, asset, digest);
                assert!(downloader.is_verified_install(asset));
                downloader.install_all_with_cancel(SCOPE, &[asset], Some(&|| true)).await.unwrap();
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_trainer_requires_every_recorded_runtime_dll() {
        let data = tempfile::tempdir().unwrap();
        let training = Training::new(data.path(), "yue2");
        let downloader = training.downloader();
        let trainer = &pack()[0];
        let name = crate::pin_sha::runtime_libraries(trainer.url).iter()
            .map(|&(name, _)| name)
            .find(|&name| name != trainer.marker && name.to_ascii_lowercase().ends_with(".dll"))
            .expect("the Windows trainer manifest must require a DLL besides the marker");
        write_trainer_receipt(downloader, trainer, crate::pin_sha::sha256(trainer.url).unwrap());
        assert!(downloader.is_verified_install(trainer));

        let directory = downloader.picked_into(trainer);
        let dll = directory.join(name);
        let original = std::fs::read(&dll).unwrap();
        std::fs::remove_file(&dll).unwrap();
        assert!(directory.join(trainer.marker).is_file());
        assert_eq!(crate::install_record::matches(&downloader.record_of(trainer), trainer.url, downloader.root()), Some(false));
        assert!(!downloader.is_verified_install(trainer));
        assert!(!downloader.is_installed(trainer));

        std::fs::write(&dll, original).unwrap();
        assert!(downloader.is_verified_install(trainer));
        assert!(downloader.is_installed(trainer));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn incomplete_retained_install_cannot_resume_or_switch_trainers() {
        let data = tempfile::tempdir().unwrap();
        let training = Training::new(data.path(), "yue2");
        let downloader = training.downloader();
        for package in [BuiltinPackage::V60, BuiltinPackage::V55] {
            let asset = &selected_version(package)[0];
            let program = downloader.picked_into(asset).join(asset.marker);
            let record = downloader.record_of(asset);
            let saved = TrainerIdentity {
                id: BUILTIN_TRAINER.into(),
                version: package.source().commit.clone(),
                generation: None,
                optimizer_format: YUE2_STATE_FORMAT.into(),
                weights_revision: yue_train::WEIGHTS_REVISION.into(),
            };
            std::fs::create_dir_all(program.parent().unwrap()).unwrap();
            crate::install_record::begin(&record).unwrap();
            std::fs::write(&program, b"incomplete").unwrap();
            if std::env::var_os("YUE_TRAIN_BIN").is_some() {
                assert!(training.select_trainer(None, Some(&saved), true).await.is_err());
                continue;
            }
            assert!(training.select_builtin_trainer(Some(&saved), true, package).is_err());
            assert!(training.select_trainer(None, Some(&saved), true).await.unwrap_err()
                .to_string().contains("no completed installation"));
            write_trainer_receipt(downloader, asset, crate::pin_sha::sha256(asset.url).unwrap());
            let (path, identity) = training.select_builtin_trainer(Some(&saved), true, package).unwrap();
            assert_eq!(path, program);
            assert!(identity.can_resume(&saved));
            assert_eq!(identity.supports_native_bases(), package == BuiltinPackage::V60);
            for checkpoint in [Some(&saved), None] {
                assert!(training.select_trainer(Some(BUILTIN_TRAINER), checkpoint, true).await.unwrap_err()
                    .to_string().contains("cannot be overridden"));
            }
        }
    }

    #[test]
    fn only_the_retained_trainer_resumes_the_previous_native_release() {
        assert_eq!(BuiltinPackage::V55.source().commit, BUILTIN_55_VERSION);
        let current = TrainerIdentity {
            id: BUILTIN_TRAINER.into(),
            version: BUILTIN_55_VERSION.into(),
            generation: None,
            optimizer_format: YUE2_STATE_FORMAT.into(),
            weights_revision: yue_train::WEIGHTS_REVISION.into(),
        };
        let mut saved = TrainerIdentity {
            version: PREVIOUS_BUILTIN_VERSION.into(),
            ..current.clone()
        };
        assert!(current.can_resume(&saved));
        assert!(!saved.can_resume(&current));
        let latest = TrainerIdentity { version: trainer_source().commit.clone(), ..current.clone() };
        assert_eq!(latest.builtin_package(), Some(BuiltinPackage::Current));
        assert_eq!(current.builtin_package(), Some(BuiltinPackage::V55));
        assert_eq!(saved.builtin_package(), None);
        let signed = TrainerIdentity { generation: Some("signed".into()), ..current.clone() };
        assert_eq!(signed.builtin_package(), None);
        assert!(!latest.can_resume(&saved));
        assert!(!latest.can_resume(&current));
        assert!(latest.can_resume(&latest));
        saved.generation = Some("previous-generation".into());
        assert!(!current.can_resume(&saved));
        saved.generation = None;
        saved.version = "unknown-native-version".into();
        assert!(!current.can_resume(&saved));
    }

    #[tokio::test]
    #[cfg(windows)]
    async fn a_cancelled_or_failed_upgrade_keeps_saved_runs_on_the_verified_trainer() {
        let data = tempfile::tempdir().unwrap();
        let training = Training::new(data.path(), "yue2");
        let downloader = training.downloader();
        let current = &pack()[0];
        let record = downloader.record_of(current);
        let previous_record = downloader.record_of(&PREVIOUS_TRAINER);
        assert_ne!(record, previous_record);
        assert_ne!(downloader.record_of(cuda12_backend()), downloader.record_of(&PREVIOUS_CUDA12_BACKEND));
        let previous = downloader.picked_into(&PREVIOUS_TRAINER).join(PREVIOUS_TRAINER.marker);
        std::fs::create_dir_all(previous.parent().unwrap()).unwrap();
        std::fs::write(&previous, b"previous trainer").unwrap();
        write_trainer_receipt(downloader, &PREVIOUS_TRAINER, crate::pin_sha::sha256(PREVIOUS_TRAINER.url).unwrap());
        for asset in pack().iter().filter(|asset| asset.kind == AssetKind::Model) {
            let file = downloader.path_of(asset);
            std::fs::write(file, b"existing weights").unwrap();
        }
        let saved = TrainerIdentity {
            id: BUILTIN_TRAINER.into(),
            version: PREVIOUS_BUILTIN_VERSION.into(),
            generation: None,
            optimizer_format: YUE2_STATE_FORMAT.into(),
            weights_revision: yue_train::WEIGHTS_REVISION.into(),
        };
        let attempt = downloader.install_all_with_cancel(SCOPE, &[current], Some(&|| true)).await;
        assert_eq!(attempt.unwrap_err().to_string(), "cancelled");
        let (executable, identity) = training.select_trainer(None, Some(&saved), true).await.unwrap();
        assert_eq!(executable, previous);
        assert_eq!(identity.version, PREVIOUS_BUILTIN_VERSION);
        assert!(training.select_trainer(None, None, false).await.is_err());
        let (executable, identity) = training.select_trainer(None, None, true).await.unwrap();
        assert_eq!(executable, previous);
        assert_eq!(identity.version, PREVIOUS_BUILTIN_VERSION);

        let broken = data.path().join("broken.zip");
        std::fs::write(&broken, b"the wrong archive").unwrap();
        let attempt = downloader.install_local_archive(SCOPE, current, &broken).await;
        assert!(format!("{:#}", attempt.unwrap_err()).contains("differs from the pinned"));
        let program = downloader.picked_into(current).join(current.marker);
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        crate::install_record::begin(&record).unwrap();
        std::fs::write(&program, b"partially extracted trainer").unwrap();

        let restarted = Training::new(data.path(), "yue2");
        let (executable, identity) = restarted.select_trainer(None, Some(&saved), true).await.unwrap();
        assert_eq!(executable, previous);
        assert_eq!(identity.version, PREVIOUS_BUILTIN_VERSION);
        assert_eq!(std::fs::read(&previous).unwrap(), b"previous trainer");
        assert!(!restarted.pack_ready());

        std::fs::write(&program, b"current trainer").unwrap();
        write_trainer_receipt(downloader, current, crate::pin_sha::sha256(current.url).unwrap());
        let restarted = Training::new(data.path(), "yue2");
        let (executable, identity) = restarted.select_trainer(None, Some(&saved), true).await.unwrap();
        if trainer_source().commit != BuiltinPackage::V55.source().commit {
            // The completed upgrade is for new runs only. A previous
            // checkpoint must never be passed to an unverified optimizer.
            assert_eq!(executable, previous);
            assert_eq!(identity.version, PREVIOUS_BUILTIN_VERSION);
            let old = &selected_version(BuiltinPackage::V55)[0];
            let retained = downloader.picked_into(old).join(old.marker);
            assert_ne!(retained, program);
            assert_ne!(downloader.record_of(old), record);
            std::fs::create_dir_all(retained.parent().unwrap()).unwrap();
            std::fs::write(&retained, b"5.5 trainer").unwrap();
            write_trainer_receipt(downloader, old, crate::pin_sha::sha256(old.url).unwrap());
            let restarted = Training::new(data.path(), "yue2");
            restarted.remove_older_trainers();
            let (selected, old_id) = restarted.select_trainer(Some(RETAINED_TRAINER), None, false).await.unwrap();
            assert_eq!(selected, retained);
            assert_eq!(old_id.version, BUILTIN_55_VERSION);
            assert_eq!(old_id.id, BUILTIN_TRAINER);
            assert_eq!(restarted.select_trainer(None, Some(&saved), true).await.unwrap().0, retained);
            assert_eq!(restarted.select_trainer(None, Some(&old_id), true).await.unwrap().0, retained);
            let (executable, id) = restarted.select_trainer(None, None, true).await.unwrap();
            assert_eq!(executable, retained);
            assert_eq!(id.version, BUILTIN_55_VERSION);
            assert_eq!(restarted.select_trainer(None, None, false).await.unwrap().0, program);
            assert!(restarted.validate_version_install(BuiltinPackage::V55, RUACH_FTW_BASE).is_err());
        } else {
            assert_eq!(executable, program);
            assert_eq!(identity.version, BUILTIN_55_VERSION);
        }
        assert!(restarted.downloader().is_verified_install(&PREVIOUS_TRAINER));
        if trainer_source().commit != BuiltinPackage::V55.source().commit {
            std::fs::remove_file(&previous).unwrap();
            let old = &selected_version(BuiltinPackage::V55)[0];
            std::fs::remove_file(downloader.picked_into(old).join(old.marker)).unwrap();
            let unavailable = restarted.select_trainer(None, None, true).await.unwrap_err();
            assert!(unavailable.to_string().contains("install the retained YuE2 5.5 trainer"));
            assert_eq!(restarted.select_trainer(None, None, false).await.unwrap().0, program);
            let incompatible = TrainerIdentity { optimizer_format: "incompatible".into(), ..saved };
            assert!(restarted.select_trainer(None, Some(&incompatible), true).await.unwrap_err().to_string().contains("optimizer format"));
        }
    }

    #[tokio::test]
    #[cfg(windows)]
    async fn upgrading_the_captioner_does_not_download_moss_again() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), "yue2");
        let old_engine = training.previous_trainer().parent().unwrap().to_path_buf();
        std::fs::create_dir_all(&old_engine).unwrap();
        std::fs::write(old_engine.join(CAPTIONER), b"previous captioner").unwrap();
        // The fixed model paths outlive the versioned captioner. A nonempty
        // file represents a completed model download in this fixture.
        for asset in listen_pack().iter().filter(|asset| asset.kind == AssetKind::Model) {
            let path = training.downloader.path_of(asset);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"previous weights").unwrap();
        }
        let processor = crate::listen::Hearing { lm: "moss-lm-q4_k_m.gguf", on_card: false, seconds: 30.0 };
        let missing: Vec<_> = listen_files_for(processor).filter(|asset| !training.listen_installed(asset)).map(|asset| asset.id).collect();
        assert_eq!(missing, ["ace-caption"]);

        let captioner = training.downloader.runtime_dir(trainer_folder()).join(CAPTIONER);
        std::fs::create_dir_all(captioner.parent().unwrap()).unwrap();
        std::fs::write(captioner, b"current captioner").unwrap();
        drop(training);

        let restarted = Training::new(root.path(), "yue2");
        assert!(listen_files_for(processor).all(|asset| restarted.listen_installed(asset)));
        assert!(restarted.downloader.active_for(LISTEN_SCOPE).await.is_none());
    }


    #[test]
    #[cfg(windows)]
    fn a_card_hears_with_the_cuda_captioner_of_the_trainer_archive() {
        let card = crate::listen::Hearing { lm: "moss-lm-q8_0.gguf", on_card: true, seconds: 120.0 };
        let ids: Vec<_> = listen_files_for(card).map(|asset| asset.id).collect();
        assert!(ids.contains(&"music-train"), "{ids:?}");
        assert!(!ids.contains(&"ace-caption"), "the processor build is not downloaded for a card: {ids:?}");
        assert!(ids.contains(&"moss-lm") && !ids.contains(&"moss-lm-q4"), "{ids:?}");
    }

    #[cfg(windows)]
    #[test]
    fn a_deep_joint_run_passes_extended_checkpoint_and_resume_paths() {
        let root = tempfile::tempdir().unwrap();
        let run = root.path().join("a".repeat(100)).join("b".repeat(100)).join("training").join("runs").join("c".repeat(32));
        let output = run.join("output");
        let partial = output.join(".checkpoint-step20.tmp");
        std::fs::create_dir_all(&partial).unwrap();
        let optimizer = include_bytes!("../../music-engine/tests/fixtures/optimizer-v1.resume");
        std::fs::write(partial.join("optimizer.resume"), optimizer).unwrap();
        assert!(yue_train::resume_point(&run).is_none(), "an unpublished checkpoint cannot be resumed");
        std::fs::rename(partial, output.join("checkpoint-step20")).unwrap();
        let (step, resume) = yue_train::resume_point(&run).unwrap();
        assert_eq!(step, 20);

        let fresh = run.join("output-next");
        let stage = yue_train::continuation_stage(&run.join("base.safetensors"), &run.join("companion"), &run, &yue_train::Recipe::default(), &fresh, &resume);
        let stage = joint_checkpoint_paths(stage).unwrap();
        let argument = |name: &str| stage.args.windows(2).find(|pair| pair[0] == name).map(|pair| Path::new(&pair[1])).unwrap();
        let output = argument("--output");
        let source = argument("--resume");
        for path in [output, source] {
            assert!(path.to_string_lossy().starts_with(r"\\?\"));
            assert!(path.to_string_lossy().len() > 260);
        }
        assert!(!output.exists(), "only the trainer creates its output directory");
        assert_eq!(output.file_name().unwrap(), "output-next");
        assert_eq!(std::fs::read(source).unwrap(), optimizer.as_slice());
    }

    #[test]
    fn rvc_optional_onnx_provider_does_not_hide_the_trainer_exit_reason() {
        let registration = "ERROR ort: An error occurred when attempting to register `CUDAExecutionProvider`: CUDA execution provider is not enabled in this build.";
        let mut failed = TrainerFailure::default();
        failed.observe_rvc("Error: cannot load a recording");
        failed.observe_rvc(registration);
        assert!(failed.ort_cuda_unavailable);
        assert_eq!(failed.message(), "Error: cannot load a recording");

        let mut crash = TrainerFailure::default();
        crash.observe_rvc(registration);
        crash.observe_rvc("thread 'main' panicked at device.rs:22:1:");
        crash.observe_rvc("CUDA out of memory");
        assert!(crash.message().ends_with("CUDA out of memory"));

        let mut fatal = TrainerFailure::default();
        fatal.observe_rvc("Error: CUDAExecutionProvider: CUDA execution provider is not enabled in this build.");
        fatal.observe_rvc("ERROR supervisor: trainer returned an error");
        assert!(!fatal.ort_cuda_unavailable);
        assert!(fatal.message().contains("CUDAExecutionProvider"));
    }

    #[test]
    fn checkpoint_write_reason_survives_the_last_trainer_line() {
        let mut failure = TrainerFailure::default();
        failure.observe("[STWrite] cannot open C:/Studio/data/adapter.safetensors for writing: Permission denied");
        failure.observe("ace-train yue2-joint-train: checkpoint publication failed");
        let message = failure.message();
        assert!(message.contains("adapter.safetensors for writing: Permission denied"));
        assert!(message.ends_with("checkpoint publication failed"));
    }

    #[test]
    fn native_preparation_reason_survives_progress_and_shutdown() {
        for reason in [
            "YuE2 native preparation: every track exceeds the YuE2 context; none can train",
            "YuE2 native preparation: cannot write dataset manifest",
            "YuE2 native preparation: native latent size does not match frames",
        ] {
            let mut failure = TrainerFailure::default();
            failure.observe(reason);
            assert_eq!(failure.message(), reason);

            let mut failure = TrainerFailure::default();
            failure.observe(reason);
            failure.observe(r#"{"stage":"prepare","step":3}"#);
            for index in 0..200 {
                failure.observe(&format!("[Safetensors] C:/Studio/{index}.safetensors: 392 tensors"));
            }
            let summary = "ace-train yue2-prepare-aitk: preparation failed";
            failure.observe(summary);
            assert_eq!(failure.message(), format!("{reason} | {summary}"));
        }
    }

    #[test]
    fn native_preparation_requires_an_explicit_reason() {
        let mut failure = TrainerFailure::default();
        failure.observe("YuE2 native preparation:");
        failure.observe("YuE2 native preparation:   ");
        failure.observe("track text: YuE2 native preparation: not a diagnostic");
        assert!(failure.message().is_empty());
    }

    #[test]
    fn native_preparation_error_appears_once_after_the_write_detail() {
        let mut failure = TrainerFailure::default();
        let write = "[STWrite] cannot open dataset: Permission denied";
        let reason = "YuE2 native preparation: dataset write error";
        failure.observe(write);
        failure.observe(reason);
        failure.observe(reason);
        assert_eq!(failure.message(), format!("{write} | {reason}"));
    }

    #[tokio::test]
    async fn a_busy_trainer_keeps_the_engine_and_replay_queue_until_the_card_is_returned() {
        use axum::http::StatusCode;
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), "yue2");
        *training.active.write().await = Some(Active { run_id: "test".into(), cancel: Default::default() });
        let mut pending = std::collections::VecDeque::from([("replay", 1_u32), ("next", 0)]);
        let mut stopped = false;
        let refused = crate::unless_training(&training, async {
            stopped = true;
            pending.pop_front()
        }).await;
        assert_eq!(refused.unwrap_err(), crate::SongError::TrainingOnCard);
        assert!(!stopped);
        assert_eq!(training.active_run().await.as_deref(), Some("test"));
        for code in [Some("card_busy_training"), Some("training_on_card"), None] {
            assert!(crate::training_deferred_resume(&training, StatusCode::CONFLICT, code).await);
        }
        assert!(!crate::training_deferred_resume(&training, StatusCode::BAD_REQUEST, None).await);
        let wait = training.wait_for_card();
        tokio::pin!(wait);
        tokio::select! {
            biased;
            _ = &mut wait => panic!("automatic recovery must wait for the running trainer"),
            _ = std::future::ready(()) => {}
        }
        assert_eq!(pending.front(), Some(&("replay", 1)));
        training.settle("test", Ok(false), async {}, None).await;
        tokio::time::timeout(std::time::Duration::from_secs(1), wait).await.unwrap();
        assert!(!crate::training_deferred_resume(&training, StatusCode::CONFLICT, None).await);
        let resumed = crate::unless_training(&training, async { pending.pop_front() }).await.unwrap();
        assert_eq!(resumed, Some(("replay", 1)));
        assert_eq!(pending.front(), Some(&("next", 0)));
    }

    #[tokio::test]
    async fn a_trainer_start_error_wakes_every_waiting_submit_after_restoration() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), "yue2");
        *training.active.write().await = Some(Active { run_id: "test".into(), cancel: Default::default() });
        let first = training.wait_for_card();
        let second = training.wait_for_card();
        tokio::pin!(first, second);
        assert!(futures_util::poll!(&mut first).is_pending());
        assert!(futures_util::poll!(&mut second).is_pending());
        // A missing run folder fails before spawning any trainer process.
        let failed = training.work(&root.path().join("missing-trainer"), None, &root.path().join("missing-run"),
            "test", vec![], Default::default()).await;
        assert!(failed.is_err());
        training.settle("test", failed, async {
            assert!(training.active_run().await.is_some());
        }, None).await;
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            tokio::join!(first, second);
        }).await.unwrap();
        assert!(training.active_run().await.is_none());
    }

    #[tokio::test]
    async fn the_card_stays_reserved_until_the_engine_is_restored() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), "yue2");
        for outcome in [Ok(true), Ok(false), Err(anyhow::anyhow!("trainer exited"))] {
            *training.active.write().await = Some(Active { run_id: "test".into(), cancel: Default::default() });
            training.settle("test", outcome, async {
                assert_eq!(training.active_run().await.as_deref(), Some("test"));
            }, None).await;
            assert!(training.active_run().await.is_none());
        }
    }

    fn rvc_run_for_removal(training: &Training) -> (Run, PathBuf, PathBuf) {
        let mut dataset = training.create_dataset("Recording set", "").unwrap();
        dataset.items.push(serde_json::from_value(serde_json::json!({
            "id": "clip", "title": "Recording", "file": "clip.wav", "seconds": 10.0,
            "lyrics_state": "wanted", "style_state": "wanted"
        })).unwrap());
        let recording = training.dataset_dir(&dataset.id).unwrap().join("audio/clip.wav");
        fs::write(&recording, b"recording").unwrap();
        training.save_dataset(&dataset).unwrap();
        let runtime = rvc_burn::Runtime::from_folder(training.root.join("burn-fixture"));
        let (mut run, dir, _, _inputs) =
            training.prepare_rvc_burn(&runtime, dataset, "Fixture voice", rvc_burn::Settings::default()).unwrap();
        run.status = RunStatus::Cancelled;
        training.save_run(&run).unwrap();
        (run, dir, recording)
    }

    #[tokio::test]
    async fn rvc_interrupted_removal_waits_for_the_scheduler_and_rechecks_the_run() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), crate::PRIMARY_MUSIC_ENGINE_ID);
        let (mut run, dir, _) = rvc_run_for_removal(&training);
        let mut scheduler = training.active.write().await;
        let deleting = training.remove_run(&run.id, true);
        tokio::pin!(deleting);
        assert!(futures_util::poll!(&mut deleting).is_pending());
        *scheduler = Some(Active { run_id: run.id.clone(), cancel: Default::default() });
        drop(scheduler);
        assert_eq!(deleting.await.unwrap_err().to_string(), "stop the run before removing it");
        assert!(dir.join("run.json").is_file());

        *training.active.write().await = None;
        for status in [RunStatus::Running, RunStatus::Done, RunStatus::Completed, RunStatus::Failed] {
            run.status = status;
            training.save_run(&run).unwrap();
            assert!(training.remove_run(&run.id, true).await.is_err());
            assert_eq!(training.run(&run.id).unwrap().status, status);
        }
        run.status = RunStatus::Interrupted;
        run.engine = crate::PRIMARY_MUSIC_ENGINE_ID.into();
        training.save_run(&run).unwrap();
        assert!(training.remove_run(&run.id, true).await.is_err());
        assert!(dir.join("run.json").is_file());
    }

    #[tokio::test]
    async fn rvc_interrupted_removal_preserves_voices_and_recordings_after_restart() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), crate::PRIMARY_MUSIC_ENGINE_ID);
        let (mut run, dir, recording) = rvc_run_for_removal(&training);
        run.status = RunStatus::Running;
        training.save_run(&run).unwrap();
        training.recover();
        assert_eq!(training.run(&run.id).unwrap().status, RunStatus::Interrupted);
        let (other, other_dir, _) = rvc_run_for_removal(&training);
        *training.active.write().await = Some(Active { run_id: other.id.clone(), cancel: Default::default() });
        let (header, data) = (serde_json::json!({
            "__metadata__": {"producer": "burn"},
            "enc_p.emb_phone.weight": {"shape": [768], "data_offsets": [0, 1]},
            "emb_g.weight": {"data_offsets": [1, 2]},
            "dec.conv_post.weight": {"data_offsets": [2, 3]},
        }).to_string(), [1, 2, 3]);
        let mut weights = (header.len() as u64).to_le_bytes().to_vec();
        weights.extend_from_slice(header.as_bytes());
        weights.extend(data);
        let checkpoint = dir.join("rvc-output/checkpoint/voice.best.safetensors");
        fs::create_dir_all(checkpoint.parent().unwrap()).unwrap();
        fs::write(&checkpoint, &weights).unwrap();
        let voices = root.path().join("rvc/voices");

        let installing = training.hold_rvc_voice_install().await;
        let deleting = training.remove_run(&run.id, true);
        tokio::pin!(deleting);
        assert!(futures_util::poll!(&mut deleting).is_pending());
        let (_, axum::Json(voice)) = crate::rvc_voices::install_trained_burn(
            voices.clone(), training.rvc_burn_checkpoint(&run.id).unwrap(), run.name.clone(),
        ).await.unwrap();
        training.record_rvc_burn_voice(&run.id, &voice.id).unwrap();
        drop(installing);
        deleting.await.unwrap();

        assert!(!dir.exists());
        assert!(other_dir.join("run.json").is_file());
        assert_eq!(training.active_run().await.as_deref(), Some(other.id.as_str()));
        let restarted = Training::new(root.path(), crate::PRIMARY_MUSIC_ENGINE_ID);
        restarted.recover();
        assert!(!restarted.runs().iter().any(|listed| listed.id == run.id));
        assert!(restarted.remove_run(&run.id, true).await.is_err());
        assert_eq!(fs::read(&recording).unwrap(), b"recording");
        assert_eq!(restarted.dataset(&run.dataset_id).unwrap().items[0].id, "clip");
        let voice = crate::rvc_voices::read_voice(&voices, &voice.id).unwrap();
        assert_eq!(fs::read(voices.join(&voice.id).join(voice.weights_file())).unwrap(), weights);
    }

    #[tokio::test]
    async fn rvc_burn_training_completion_installs_the_voice_or_records_the_install_error() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), "yue2");
        let runtime = rvc_burn::Runtime::from_folder(root.path().join("burn"));
        let mut dataset = training.create_dataset("Из набора", "").unwrap();
        dataset.items.push(serde_json::from_value(serde_json::json!({
            "id": "clip", "title": "Recording", "file": "clip.wav", "seconds": 10.0,
            "lyrics_state": "wanted", "style_state": "wanted"
        })).unwrap());
        let audio = training.dataset_dir(&dataset.id).unwrap().join("audio/clip.wav");
        std::fs::write(audio, b"unused recording fixture").unwrap();
        let header = serde_json::to_vec(&serde_json::json!({
            "__metadata__": {"producer": "burn"},
            "enc_p.emb_phone.weight": {"shape": [768], "data_offsets": [0, 1]},
            "emb_g.weight": {"data_offsets": [1, 2]},
            "dec.conv_post.weight": {"data_offsets": [2, 3]},
        })).unwrap();
        let mut voice = (header.len() as u64).to_le_bytes().to_vec();
        voice.extend(header);
        voice.extend([1, 2, 3]);

        let voices_root = root.path().join("rvc/voices");
        for (name, expected, checkpoint_bytes) in [
            ("  ", "Из набора", voice.as_slice()),
            (" Свой голос ", "Свой голос", b"bad checkpoint".as_slice()),
        ] {
            let (run, run_dir, _, _inputs) = training.prepare_rvc_burn(
                &runtime, dataset.clone(), name, rvc_burn::Settings::default(),
            ).unwrap();
            assert_eq!(run.name, expected);
            let checkpoint = run_dir.join(rvc_burn::CHECKPOINT);
            std::fs::write(&checkpoint, checkpoint_bytes).unwrap();
            training.settle(&run.id, Ok(true), async {}, Some(voices_root.clone())).await;

            let completed = training.run(&run.id).unwrap();
            assert_eq!(completed.status, RunStatus::Completed);
            assert_eq!(serde_json::to_value(&completed).unwrap()["status"], "completed");
            assert!(completed.error.is_none());
            assert_eq!(training.rvc_burn_checkpoint(&run.id).unwrap(), checkpoint);
            if checkpoint_bytes == voice.as_slice() {
                assert!(completed.install_error.is_none());
                let installed = crate::rvc_voices::read_voice(&voices_root, &completed.rvc_voice_id.unwrap()).unwrap();
                assert_eq!(serde_json::to_value(installed).unwrap()["model_name"], expected);
            } else {
                assert!(completed.rvc_voice_id.is_none());
                let failure = completed.install_error.unwrap();
                assert_eq!(failure.code, "voice_install_failed");
                assert!(!failure.error.is_empty());

                std::fs::write(&checkpoint, &voice).unwrap();
                let (_, installed) = crate::rvc_voices::install_trained_burn(
                    voices_root.clone(), checkpoint, completed.name,
                ).await.unwrap();
                training.record_rvc_burn_voice(&run.id, &installed.0.id).unwrap();
                let retried = training.run(&run.id).unwrap();
                assert_eq!(retried.rvc_voice_id.as_deref(), Some(installed.0.id.as_str()));
                assert!(retried.install_error.is_none());
            }
        }
    }

    #[tokio::test]
    async fn rvc_burn_training_refuses_empty_and_missing_datasets_with_codes() {
        let root = tempfile::tempdir().unwrap();
        let training = Arc::new(Training::new(root.path(), "yue2"));
        let dataset = training.create_dataset("Empty", "").unwrap();
        for (dataset, code) in [(dataset.id.as_str(), "training_no_items"), ("missing", "training_failed")] {
            let (status, error) = training.start_rvc_burn(
                rvc_burn::Runtime::from_folder(root.path().join("burn")),
                dataset,
                "",
                rvc_burn::Settings::default(),
                root.path().join("rvc/voices"),
                CardHooks {
                    take: Box::new(|| Box::pin(async { panic!("refused training took the card") })),
                    give_back: Box::new(|| Box::pin(async {})),
                },
            ).await.unwrap_err();
            assert_eq!(status, crate::StatusCode::CONFLICT);
            assert_eq!(error.0["code"], code);
            assert!(training.active_run().await.is_none());
        }
    }

    #[test]
    fn a_step_is_a_line_and_a_run_written_before_keeps_its_steps() {
        let root = std::env::temp_dir().join(format!("yue-train-steps-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let training = Training::new(&root, "yue2");
        let record = |step: u32| TrainingStepRecord { step, loss: 1.0, ar_kl: None, step_ms: Some(10.0) };
        let run = Run {
            id: "r1".into(),
            engine: "yue2".into(),
            dataset_id: "d".into(),
            dataset_name: "d".into(),
            name: "n".into(),
            trigger: "t".into(),
            recipe: Recipe::default(),
            trainer: None,
            training_base: None,
            status: RunStatus::Running,
            stage: None,
            stages: Vec::new(),
            steps: vec![record(1), record(2)],
            error: None,
            created_at: now(),
            finished_at: None,
            installed: Vec::new(),
            continuations: Vec::new(),
            output_adapter: None,
            hotstep_sa3_settings: None,
            hotstep_heartmula_settings: None,
            flash_settings: None,
            rvc_burn_settings: None,
            rvc_voice_id: None,
            install_error: None,
            code: None,
        };
        training.save_run(&run).unwrap();
        training.append_step("r1", record(3)).unwrap();
        training.append_step("r1", record(4)).unwrap();
        let dir = training.run_dir("r1").unwrap();
        let kept: Run = read_json(&dir.join("run.json")).unwrap();
        assert!(kept.steps.is_empty());
        assert_eq!(training.run("r1").unwrap().steps.iter().map(|record| record.step).collect::<Vec<_>>(), [1, 2, 3, 4]);
        let mut torn = std::fs::OpenOptions::new().append(true).open(dir.join(STEPS_FILE)).unwrap();
        std::io::Write::write_all(&mut torn, b"{\"step\":5,\"lo").unwrap();
        drop(torn);
        assert_eq!(training.run("r1").unwrap().steps.len(), 4);
        // a stop cut that line off: the run carries on after it
        training.append_step("r1", record(6)).unwrap();
        assert_eq!(training.run("r1").unwrap().steps.iter().map(|record| record.step).collect::<Vec<_>>(), [1, 2, 3, 4, 6]);
        let mut again = training.run("r1").unwrap();
        again.steps.retain(|record| record.step <= 2);
        again.status = RunStatus::Done;
        training.save_run(&again).unwrap();
        assert_eq!(training.runs()[0].steps.iter().map(|record| record.step).collect::<Vec<_>>(), [1, 2]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_trigger_word_is_made_from_the_name() {
        assert_eq!(trigger_from("Нейромонах Феофан"), "nrmnkhffn");
        assert_eq!(trigger_from("Mono Inc."), "mninc");
        assert!(trigger_from("Ария").starts_with("loraar"));
        assert_ne!(trigger_from("周杰伦"), trigger_from("夜に駆ける"));
        assert!(trigger_from("周杰伦").starts_with("lora") && trigger_from("周杰伦").len() == 10);
        assert_eq!(trigger_from("Before The Dawn, Black Sun Aeon"), "bfrthdwnblck");
    }

    #[test]
    fn a_dataset_written_before_the_states_gets_them_from_its_text() {
        let mut dataset = serde_json::json!({"items": [
            {"lyrics": "[Verse 1]\nline", "style": "pop"},
            {"lyrics": "a line\nanother", "style": ""},
            {"lyrics": "", "instrumental": true},
            {"lyrics": ""},
            {"lyrics": "", "lyrics_state": "found", "style_state": "heard"},
        ]});
        settle_states(&mut dataset);
        let states: Vec<(String, String)> = dataset["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| (item["lyrics_state"].as_str().unwrap().to_string(), item["style_state"].as_str().unwrap().to_string()))
            .collect();
        let expected = [("done", "done"), ("found", "wanted"), ("done", "wanted"), ("wanted", "wanted"), ("found", "heard")];
        assert_eq!(states, expected.map(|(lyrics, style)| (lyrics.to_string(), style.to_string())));
    }
    #[test]
    fn flash_metadata_round_trips_without_changing_old_songs() {
        let mut manifest = serde_json::json!({
            "id": "album", "name": "Песни", "created_at": "",
            "items": [{"id": "a", "title": "Зима", "file": "a.wav", "seconds": 32,
                       "lyrics": "Снег\nидёт", "style": "рок"}]
        });
        settle_states(&mut manifest);
        let mut album: super::Dataset = serde_json::from_value(manifest).unwrap();
        let song = &mut album.items[0];
        assert!(song.flash_meta.is_empty());
        assert!(serde_json::to_value(&*song).unwrap().get("flash_meta").is_none());
        let metadata = serde_json::json!({
            "language": "ru", "bpm": 102, "keyscale": "D♭ / C♯", "timesignature": "4/4",
            "abc": "X:1\r\nT:Зима\nK:C\nC2\tD2|\n"
        });
        let patch: super::ItemPatch = serde_json::from_value(serde_json::json!({
            "flash_meta": metadata, "lyrics_state": "done", "style_state": "wanted",
            "heard": {"genre":"", "caption":"", "bpm":80}
        })).unwrap();
        assert!(patch.lyrics_state.is_none() && patch.style_state.is_none() && patch.heard.is_none());
        song.flash_meta.update(patch.flash_meta, None).unwrap();
        let empty: super::ItemPatch = serde_json::from_str("{}").unwrap();
        song.flash_meta.update(empty.flash_meta, None).unwrap();
        let saved = serde_json::to_vec(&album).unwrap();
        let restored: super::Dataset = serde_json::from_slice(&saved).unwrap();
        assert_eq!(restored.format, "music-dataset-v1");
        let song = &restored.items[0];
        assert_eq!(song.lyrics, "Снег\nидёт");
        assert_eq!(song.style, "рок");
        assert_eq!(serde_json::to_value(&song.flash_meta).unwrap(), metadata);
    }
    #[test]
    fn hearing_only_fills_an_unset_tempo_without_an_explicit_metadata_edit() {
        let mut meta = super::FlashMeta::default();
        let mut note = super::HeardNote { genre: String::new(), caption: String::new(), bpm: 0 };
        meta.update(None, Some(&note)).unwrap();
        assert_eq!(meta.bpm, None);
        note.bpm = 110;
        meta.update(None, Some(&note)).unwrap();
        meta.update(None, None).unwrap();
        assert_eq!(meta.bpm, Some(110));
        let manual: super::ItemPatch = serde_json::from_str(r#"{"flash_meta":{"bpm":90,"language":"ru"}}"#).unwrap();
        meta.update(manual.flash_meta, Some(&note)).unwrap();
        note.bpm = 120;
        meta.update(None, Some(&note)).unwrap();
        assert_eq!(meta.bpm, Some(90));
        assert_eq!(meta.language, "ru");
        let clear: super::ItemPatch = serde_json::from_str(r#"{"flash_meta":{}}"#).unwrap();
        meta.update(clear.flash_meta, Some(&note)).unwrap();
        assert!(meta.is_empty());
    }
    #[test]
    fn flash_language_accepts_assigned_codes_without_rewriting_case() {
        for language in ["", "ru", "RU", "rus", "en", "fre", "fra", "fil"] {
            let meta = super::FlashMeta { language: language.into(), ..Default::default() };
            meta.validate().unwrap();
            assert_eq!(meta.language, language);
        }
    }
    #[test]
    fn invalid_flash_metadata_cannot_replace_the_previous_annotation() {
        use serde_json::json;
        assert!(serde_json::from_value::<super::ItemPatch>(json!({"flash_meta":{"path":"song.abc"}})).is_err());
        let original = super::FlashMeta { language: "ru".into(), ..Default::default() };
        let mut meta = original.clone();
        for invalid in [
            json!({"bpm":0}), json!({"language":"рус"}), json!({"language":"a".repeat(17)}),
            json!({"language":"zz"}), json!({"language":"ZZZ"}), json!({"language":"qaa"}),
            json!({"keyscale":"♭".repeat(14)}), json!({"timesignature":"4".repeat(13)}),
            json!({"abc":"x".repeat(65537)}), json!({"abc":"a\u{0}b"}), json!({"keyscale":"C\n"}),
            json!({"abc":"<|end"}), json!({"abc":"<abc>"}), json!({"abc":"</abc>"}),
        ] {
            let replacement = serde_json::from_value(invalid).unwrap();
            assert!(meta.update(Some(replacement), None).is_err());
            assert_eq!(meta, original);
        }
    }

    #[test]
    fn songs_are_named_from_their_paths() {
        let name = |relative: &str| {
            let parts: Vec<&str> = relative.split('/').collect();
            let stem = Path::new(parts.last().unwrap()).file_stem().unwrap().to_str().unwrap().to_string();
            let (artist, title) = split_file_name(&stem);
            (artist.or_else(|| artist_from_folders(&parts[..parts.len() - 1])).unwrap_or_default(), title)
        };
        let cases = [
            ("Нейромонах Феофан/Нейромонах Феофан - Тьма во мне 2018/1. Тьма во мне.flac", "Нейромонах Феофан", "Тьма во мне"),
            ("Нейромонах Феофан - Велики силы добра (FLAC)/01 Нейромонах Феофан - Ураган.flac", "Нейромонах Феофан", "Ураган"),
            ("Adrian von Ziegler/2010 - Requiem/12. A Celtic Tale.mp3", "Adrian von Ziegler", "A Celtic Tale"),
            ("Ария/Сборники, трибьюты, саундтреки, синглы, сольные и концертные альбомы/2007 - Пляска Ада (Live) (CD 1)/01 - Интро.mp3", "Ария", "Интро"),
            ("BrunuhVille/2011 Once Upon A Time/BrunuhVille - Once Upon A Time... - 06 Love Is Pain.flac", "BrunuhVille", "Love Is Pain"),
            ("Adrian von Ziegler/2011 - Mirror Of The Night/01  Into the Shadow Realm.mp3", "Adrian von Ziegler", "Into the Shadow Realm"),
            ("ultra/Garbage - Run Baby Run.mp3", "Garbage", "Run Baby Run"),
            ("Sirenia/(2004) Sirenia - An Elixir For Existence (320 kbps)/07 The Fall Within.mp3", "Sirenia", "The Fall Within"),
            ("April Rain/2014 - One Is Glad To Be Of Service [web]/03 - Last Cry Of A Whale Casted Ashore.flac", "April Rain", "Last Cry Of A Whale Casted Ashore"),
            ("Король и Шут/2001 - Как в старой сказке (2001, Мистерия Звука)/08. Зловещий кузен.mp3", "Король и Шут", "Зловещий кузен"),
            ("Classical/Mozart/2005 - The Very Best Of Mozart - CD2/05. Symphony No.41 'Jupiter'_ Molto allegro.flac", "Mozart", "Symphony No.41 'Jupiter'_ Molto allegro"),
            ("Mono inc/Mono Inc. - 2019 - Symphonic Live (FLAC)/04 - If I Fail.flac", "Mono Inc.", "If I Fail"),
            ("Before The Dawn, Black Sun Aeon, Dawn Of Solace ‎– My Darkness - 1999-2013 - 2015/Before The Dawn/2008 - Soundscape Of Silence/06. Fabrication.flac", "Before The Dawn", "Fabrication"),
            ("Franz Ferdinand -  Take Me Out.mp3", "Franz Ferdinand", "Take Me Out"),
            ("Король и Шут/Мотоцикл.mp3", "Король и Шут", "Мотоцикл"),
            ("Lifelover - Discography (2006-2011)/2006 - Pulver/03 - Nackskott.flac", "Lifelover", "Nackskott"),
            ("Nena/99 Luftballons.mp3", "Nena", "99 Luftballons"),
            ("Youssou N'Dour/7 Seconds.flac", "Youssou N'Dour", "7 Seconds"),
        ];
        for (relative, artist, title) in cases {
            assert_eq!(name(relative), (artist.to_string(), title.to_string()), "{relative}");
        }
    }

    #[test]
    fn a_cue_sheet_reads() {
        let text = "PERFORMER \"Нейромонах Феофан\"\r\nFILE \"Альбом.flac\" WAVE\r\n  TRACK 01 AUDIO\r\n    TITLE \"Ураган\"\r\n    INDEX 01 00:00:00\r\n  TRACK 02 AUDIO\r\n    TITLE \"Пни\"\r\n    INDEX 00 02:29:70\r\n    INDEX 01 02:30:08\r\n";
        let (file, tracks) = cue_sheet_text(text);
        assert_eq!(file.as_deref(), Some("Альбом.flac"));
        assert_eq!(tracks.len(), 2);
        assert_eq!(tracks[1].title, "Пни");
        assert!((tracks[1].start - (150.0 + 8.0 / 75.0)).abs() < 1e-9);
    }

    #[test]
    fn titles_leave_out_track_numbers_and_the_artist() {
        assert_eq!(split_file_name("01 Нейромонах Феофан - Ураган").1, "Ураган");
        assert_eq!(split_file_name("9. Нейромонах Феофан - Петь. Плясать.").1, "Петь. Плясать.");
        assert_eq!(split_file_name("1. Замиренье (feat. Drummatix)").1, "Замиренье (feat. Drummatix)");
        assert_eq!(split_file_name("2077").1, "2077");
        assert_eq!(split_file_name("Song").1, "Song");
    }

    #[test]
    fn lrc_files_become_plain_lyrics() {
        let lrc = "[ar:Someone]\n[00:01.00]First <00:01.50>line\n\n[Chorus]\n[00:05.20]Second line";
        assert_eq!(plain_lyrics(lrc), "First line\n\n[Chorus]\nSecond line");
        assert_eq!(plain_lyrics("[Verse 1]\nplain"), "[Verse 1]\nplain");
    }
}

#[cfg(test)]
mod import_tests {
    use super::*;

    #[test]
    fn a_dataset_names_its_songs_as_bare_wav_files() {
        assert!(is_plain_wav_name("01-song.wav"));
        for bad in ["C:evil.wav", "../x.wav", r"a\b.wav", "a/b.wav", ".wav", "song.mp3", ""] {
            assert!(!is_plain_wav_name(bad), "{bad}");
        }
    }

    /// The HOT-Step tools are one package: `scripts/build-hotstep-tools.ps1` builds it from both source files and
    /// refuses two releases.
    #[test]
    fn the_trainer_and_the_transcriber_are_one_tools_release() {
        let read = |text: &str| serde_json::from_str::<serde_json::Value>(text).unwrap();
        let train = read(include_str!("../../../engines/music-train-source.json"));
        let midi = read(include_str!("../../../engines/music-midi-source.json"));
        for key in ["commit", "release_tag", "asset", "bytes"] {
            assert_eq!(train[key], midi[key], "{key}");
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_training_selects_a_native_archive_for_each_cuda_build() {
        use crate::hardware::CudaBuild;

        let source = trainer_source();
        let cuda13 = &pack_for(Some(CudaBuild::Cuda13))[0];
        let cuda12 = &pack_for(Some(CudaBuild::Cuda12))[0];
        assert_eq!(cuda13.relative_path, source.linux_asset);
        assert_eq!(cuda12.relative_path, source.linux_cuda12_asset);
        assert_ne!(cuda13.unzip_into, cuda12.unzip_into);
        for asset in [cuda13, cuda12] {
            assert!(asset.relative_path.ends_with(".tar.gz"));
            assert!(asset.url.ends_with(asset.relative_path));
            assert_eq!(asset.marker, "music-train");
            assert!(!asset.is_windows_runtime());
            if asset.bytes > 0 {
                crate::downloads::validate_download(asset).unwrap();
            }

            let unpublished = Asset { bytes: 0, ..*asset };
            let error = crate::downloads::validate_download(&unpublished).unwrap_err();
            assert!(error.to_string().contains("training package for Linux has not been published yet"));
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_training_still_downloads_the_shared_zip() {
        use crate::hardware::CudaBuild;

        for build in [CudaBuild::Cuda13, CudaBuild::Cuda12] {
            let asset = &pack_for(Some(build))[0];
            assert_eq!(asset.relative_path, trainer_source().asset);
            assert!(asset.relative_path.ends_with(".zip"));
            assert_eq!(asset.marker, "music-train.exe");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_windows_trainer_archive_is_refused_on_unix() {
        let error = crate::downloads::validate_download(&PREVIOUS_TRAINER).unwrap_err();
        assert!(error.to_string().contains("is a Windows build and is not available on this platform yet"));
    }
}
