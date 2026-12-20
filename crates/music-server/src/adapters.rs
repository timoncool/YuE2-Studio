//! Adapters: LoRA files the engine merges into its model for one request.
//!
//! Each adapter is a folder under `adapters/` in the studio data: the weight
//! files the engine reads, and `adapter.json`, what the studio knows about them
//! - a name, a trigger word, the strength each slot starts at, where it came
//! from. The engine is started with that folder as its adapter directory and a
//! request names folders, so nothing here parses weights: which parts of the
//! model an adapter touches is the engine's answer, asked of it and remembered.
//!
//! The examples are a catalogue shipped with the studio, every file pinned to a
//! revision. Nothing downloads on its own; a catalogue entry is fetched when the
//! user asks for it, through the same resumable downloader as every other extra.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use futures_util::StreamExt;

use std::sync::Arc;

use crate::downloads::{Asset, AssetKind, DownloadAsset, Downloader};
use music_core::adapter_weights::{adapter_format, input_width, tensor_names};
use music_engine::model::AdapterWeights;

/// The downloader scope the adapters page reads its progress under.
pub const SCOPE: &str = "adapters";

const META: &str = "adapter.json";

/// A name or description, one string or one per interface language.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Text {
    Plain(String),
    Localized(BTreeMap<String, String>),
}

impl Default for Text {
    fn default() -> Self {
        Text::Plain(String::new())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CatalogFile {
    url: String,
    file: String,
    bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sha256: Option<String>,
}

const KAGGLE_MODELS: &str = "https://www.kaggle.com/api/v1/models/";

fn catalogue_segment(value: &str) -> bool {
    !value.is_empty() && !value.starts_with('.') && !value.ends_with('.')
        && value.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

fn positive_version(value: &str) -> bool {
    value.bytes().all(|c| c.is_ascii_digit()) && value.parse::<u64>().is_ok_and(|n| n > 0)
}

/// Kaggle's single-file endpoint, never a mutable model page, archive or a
/// signed storage URL. The latter is accepted only as a download redirect.
pub(crate) fn kaggle_model_file(url: &str) -> Option<(&str, &str)> {
    let path = url.strip_prefix(KAGGLE_MODELS)?;
    let (separator, _) = path.match_indices('/').nth(4)?;
    let (variant, download) = path.split_at(separator);
    let file = download.strip_prefix("/download/")?;
    let mut segments = variant.split('/');
    if !(0..4).all(|_| segments.next().is_some_and(catalogue_segment))
        || !segments.next().is_some_and(positive_version) || segments.next().is_some()
        || !file.split('/').all(catalogue_segment)
    {
        return None;
    }
    let name = file.rsplit('/').next()?;
    (name.ends_with(".safetensors") || name == "adapter_config.json").then_some((variant, file))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CatalogueSource {
    HuggingFace,
    Kaggle,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CatalogEntry {
    id: String,
    engine: String,
    kind: String,
    #[serde(default)]
    author: Option<String>,
    #[serde(default)]
    page: Option<String>,
    #[serde(default)]
    trigger: Option<String>,
    name: Text,
    description: Text,
    scales: BTreeMap<String, f64>,
    #[serde(default)]
    range: Option<[f64; 2]>,
    /// The DiT width the weights were trained on: `2b` or `xl`.
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    likes: u64,
    #[serde(default)]
    downloads: u64,
    files: Vec<CatalogFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct CatalogFileFormat {
    version: u32,
    #[serde(default)]
    hub: BTreeMap<String, HubConfig>,
    adapters: Vec<CatalogEntry>,
}

pub(crate) struct AdapterIndex {
    hub: BTreeMap<String, HubConfig>,
    items: Vec<CatalogItem>,
}

/// Built once per signed snapshot, including its HF search configuration.
struct CatalogItem {
    entry: CatalogEntry,
    assets: Vec<DownloadAsset<'static>>,
    sources: Vec<CatalogueSource>,
}

/// An adapter about to be downloaded: what will be recorded, and its files.
struct Planned {
    meta: AdapterMeta,
    assets: Vec<DownloadAsset<'static>>,
}

fn catalog() -> Arc<AdapterIndex> {
    crate::components::adapter_index().unwrap_or_else(embedded_catalog)
}

// A pre-6.0 catalogue only knows YuE2 name searches. Use the bundled family
// rules for discovery in that case, never replace the signed download pins.
fn hub_catalog() -> Arc<AdapterIndex> {
    let current = catalog();
    if current.hub.len() == 1 && current.hub.get(crate::model_manager::ENGINE_ID).is_some_and(|c| c.bases.is_empty()) {
        embedded_catalog()
    } else {
        current
    }
}

fn embedded_catalog() -> Arc<AdapterIndex> {
    static EMBEDDED: OnceLock<Arc<AdapterIndex>> = OnceLock::new();
    EMBEDDED.get_or_init(|| {
        let data: CatalogFileFormat = serde_json::from_str(include_str!("../../../config/adapter-catalog.json"))
            .expect("config/adapter-catalog.json is valid");
        data.validate().expect("valid embedded adapter pins");
        Arc::new(data.into_index())
    }).clone()
}

impl CatalogFileFormat {
    pub(crate) fn validate(&self) -> Result<()> {
        use anyhow::ensure;
        let safe = catalogue_segment;
        ensure!(self.version == 1, "unsupported adapter catalogue");
        let mut ids = std::collections::HashSet::new();
        for entry in &self.adapters {
            ensure!(safe(&entry.id) && ids.insert(entry.id.to_ascii_lowercase()), "invalid or duplicate adapter id");
            ensure!(!entry.scales.is_empty() && entry.files.iter().any(|f| f.file.ends_with(".safetensors")), "incomplete adapter {}", entry.id);
            let mut names = std::collections::HashSet::new();
            let mut size = 0u64;
            for f in &entry.files {
                ensure!(safe(&f.file) && names.insert(f.file.to_ascii_lowercase())
                    && (f.file.ends_with(".safetensors") || f.file == "adapter_config.json")
                    && f.bytes > 0, "invalid file in adapter {}", entry.id);
                ensure!(f.sha256.as_deref().is_none_or(|sha256| sha256.len() == 64
                    && sha256.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())),
                    "invalid SHA-256 for adapter {}/{}", entry.id, f.file);
                size = size.checked_add(f.bytes).context("adapter size overflow")?;
                if let Some((_, source)) = kaggle_model_file(&f.url) {
                    ensure!(f.sha256.is_some(), "missing Kaggle SHA-256 for adapter {}/{}", entry.id, f.file);
                    ensure!(source.ends_with(".safetensors") == f.file.ends_with(".safetensors"),
                        "mismatched Kaggle file type for adapter {}/{}", entry.id, f.file);
                    continue;
                }
                let path = f.url.strip_prefix("https://huggingface.co/").context("expected a pinned Hugging Face or Kaggle model file")?;
                let parts: Vec<_> = path.split('/').collect();
                ensure!(parts.len() >= 5 && safe(parts[0]) && safe(parts[1]) && parts[2] == "resolve"
                    && parts[3].len() == 40 && parts[3].bytes().all(|c| c.is_ascii_hexdigit())
                    && parts[4..].iter().all(|name| safe(name)), "unpinned adapter {}", entry.id);
            }
        }
        Ok(())
    }

    pub(crate) fn into_index(self) -> AdapterIndex {
        let items = self
            .adapters
            .into_iter()
            .map(|mut entry| {
                let mut sources = Vec::new();
                for file in &entry.files {
                    let source = if let Some((variant, _)) = kaggle_model_file(&file.url) {
                        entry.page.get_or_insert_with(|| format!("https://www.kaggle.com/models/{variant}"));
                        CatalogueSource::Kaggle
                    } else {
                        CatalogueSource::HuggingFace
                    };
                    if !sources.contains(&source) {
                        sources.push(source);
                    }
                }
                let assets = entry
                    .files
                    .iter()
                    .map(|file| {
                        let leak = |text: String| -> &'static str { Box::leak(text.into_boxed_str()) };
                        let asset: &'static Asset = Box::leak(Box::new(Asset {
                            id: leak(format!("{}/{}", entry.id, file.file)),
                            label: leak(file.file.clone()),
                            kind: AssetKind::Model,
                            url: leak(file.url.clone()),
                            relative_path: leak(format!("{}/{}", entry.id, file.file)),
                            bytes: file.bytes,
                            unzip_into: None,
                            marker: "",
                            pick: &[],
                            vram_gb: None,
                            note: "",
                        }));
                        DownloadAsset::adapter_catalogue(asset, file.sha256.clone().map(leak))
                    })
                    .collect();
                CatalogItem { entry, assets, sources }
            })
            .collect();
        AdapterIndex { hub: self.hub, items }
    }
}

/// Where an installed adapter came from.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "type")]
pub enum Origin {
    Catalog { catalog_id: String },
    Imported,
    /// A checkpoint of a training run.
    Trained {
        #[serde(default)]
        run: String,
        #[serde(default)]
        step: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        training_base: Option<crate::training::TrainingBaseIdentity>,
    },
    /// A file of a Hugging Face repository, pinned to the commit it came from.
    Hub { repo: String, revision: String, file: String },
}

/// What the studio remembers about an installed adapter.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdapterMeta {
    pub id: String,
    pub engine: String,
    pub name: Text,
    #[serde(default)]
    pub description: Text,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub trigger: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub page: Option<String>,
    /// The strength each slot starts at when the adapter is picked.
    #[serde(default)]
    pub scales: BTreeMap<String, f64>,
    /// The slider range, when the adapter is only meaningful inside one.
    #[serde(default)]
    pub range: Option<[f64; 2]>,
    /// The DiT width the weights fit, `2b` or `xl`, when it is known.
    #[serde(default)]
    pub model: Option<String>,
    /// The slots the engine found weights for, remembered from its last answer
    /// so the page can show them while the engine is not running.
    #[serde(default)]
    pub slots: Vec<String>,
    pub origin: Origin,
    #[serde(default)]
    pub created_at: String,
}

/// An installed adapter as the interface sees it.
#[derive(Debug, Clone, Serialize)]
pub struct Installed {
    #[serde(flatten)]
    pub meta: AdapterMeta,
    pub bytes: u64,
    /// The engine's complaint about the files, when it has one.
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub training_base_matches: Option<bool>,
}

/// A catalogue entry as the interface sees it.
#[derive(Debug, Clone, Serialize)]
pub struct Offered {
    pub id: String,
    pub name: Text,
    pub description: Text,
    pub kind: String,
    pub author: Option<String>,
    pub page: Option<String>,
    pub trigger: Option<String>,
    pub slots: Vec<String>,
    pub bytes: u64,
    pub installed: bool,
    pub model: Option<String>,
    pub likes: u64,
    pub downloads: u64,
    pub sources: Vec<CatalogueSource>,
}

/// What a partial update may change.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Patch {
    pub name: Option<String>,
    pub trigger: Option<String>,
    pub scales: Option<BTreeMap<String, f64>>,
}

/// The engine's view of one entry of the adapter directory, from `/props`.
#[derive(Debug, Clone, Default)]
pub struct EngineView {
    pub slots: Vec<String>,
    pub trigger: Option<String>,
    pub error: Option<String>,
}

/// Reads the `adapters` list of an engine `/props` answer, keyed by folder.
/// The slot of each flag is the engine's own name for that half of its model.
pub fn engine_views(props: &Value, slot_ids: &[&str]) -> BTreeMap<String, EngineView> {
    let mut views = BTreeMap::new();
    for item in props.get("adapters").and_then(Value::as_array).into_iter().flatten() {
        let Some(name) = item.get("name").and_then(Value::as_str) else { continue };
        let slots = slot_ids
            .iter()
            .filter(|slot| item.get(**slot).and_then(Value::as_bool).unwrap_or(false))
            .map(|slot| slot.to_string())
            .collect();
        views.insert(
            name.to_string(),
            EngineView {
                slots,
                trigger: item.get("trigger").and_then(Value::as_str).map(str::to_owned),
                error: item.get("error").and_then(Value::as_str).map(str::to_owned),
            },
        );
    }
    views
}

// Hub targets and engine libraries can point at the same directory.
fn adapter_mutation_guard() -> std::sync::MutexGuard<'static, ()> {
    static MUTATION: std::sync::Mutex<()> = std::sync::Mutex::new(());
    #[cfg(test)]
    if let Some(contended) = tests::ON_MUTATION_CONTENTION.take() {
        if matches!(MUTATION.try_lock(), Err(std::sync::TryLockError::WouldBlock)) {
            contended.send(()).unwrap();
        }
    }
    MUTATION.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Serialize short local mutations across libraries. This lock is not reentrant.
pub(crate) fn with_adapter_mutation<T>(action: impl FnOnce() -> T) -> T {
    let _guard = adapter_mutation_guard();
    action()
}

pub struct AdapterLibrary {
    root: PathBuf,
    engine: String,
    downloader: Downloader,
    /// The catalogue entries of the download running now. Several go as one
    /// set, the way the model screen fetches its components: one progress,
    /// one cancel, the files four at a time.
    installing: Arc<std::sync::Mutex<Vec<String>>>,
    importing_folders: std::sync::Mutex<()>,
}

impl AdapterLibrary {
    /// The library of one engine's adapters, under the studio data root.
    pub fn new(data_root: &Path, engine: &str) -> Self {
        Self::at(data_root.join("adapters"), engine)
    }

    pub(crate) fn at(root: PathBuf, engine: &str) -> Self {
        Self {
            downloader: Downloader::new(root.clone()),
            root,
            engine: engine.to_string(),
            installing: Arc::new(std::sync::Mutex::new(Vec::new())),
            importing_folders: std::sync::Mutex::new(()),
        }
    }

    pub(crate) fn hub_target(self: &Arc<Self>, family: &str, flash_root: Option<PathBuf>) -> Result<Arc<Self>> {
        let root = match family {
            crate::model_manager::ENGINE_ID if family == self.engine => return Ok(self.clone()),
            crate::ace::ENGINE_ID | crate::native_minimax::ENGINE_ID => self.root.join(family),
            FLASH_HUB_FAMILY => flash_root.context("Missing Flash adapter directory")?,
            _ => bail!("Unknown adapter family"),
        };
        anyhow::ensure!(!root.is_symlink(), "Invalid adapter directory");
        Ok(Arc::new(Self {
            downloader: self.downloader.for_adapter_root(root.clone()),
            installing: self.installing.clone(),
            ..Self::at(root, family)
        }))
    }

    fn installing_now(&self) -> std::sync::MutexGuard<'_, Vec<String>> {
        self.installing.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn installing(&self) -> Vec<String> {
        self.installing_now().clone()
    }

    pub fn downloader(&self) -> &Downloader {
        &self.downloader
    }

    /// The folder the engine is pointed at.
    pub fn root(&self) -> &Path {
        &self.root
    }

    fn folder(&self, id: &str) -> Result<PathBuf> {
        if id.is_empty() || id.starts_with('.') || id.contains(['/', '\\', ':']) {
            bail!("not an adapter id: {id}");
        }
        Ok(self.root.join(id))
    }

    /// Reserve an independent folder, cleaned up if the files or metadata cannot be saved.
    fn new_import(&self, name: &str) -> Result<(String, tempfile::TempDir)> {
        fs::create_dir_all(&self.root)?;
        let folder = tempfile::Builder::new().prefix(&format!("{}-", slug(name))).rand_bytes(12).tempdir_in(&self.root)?;
        let id = folder.path().file_name().context("missing adapter folder name")?.to_string_lossy().into_owned();
        Ok((id, folder))
    }

    fn read_meta(&self, id: &str) -> Option<AdapterMeta> {
        let text = fs::read_to_string(self.folder(id).ok()?.join(META)).ok()?;
        #[cfg(test)]
        if let Some(after_read) = tests::AFTER_META_READ.take() {
            after_read();
        }
        serde_json::from_str(&text).ok()
    }

    fn write_meta(&self, meta: &AdapterMeta) -> Result<()> {
        let folder = self.folder(&meta.id)?;
        fs::create_dir_all(&folder)?;
        let temporary = folder.join(format!("{META}.part"));
        fs::write(&temporary, serde_json::to_vec_pretty(meta)?)?;
        fs::rename(&temporary, folder.join(META))?;
        Ok(())
    }

    /// Every adapter of this engine that finished installing, the engine's
    /// view folded in: slots it found are remembered, a complaint is shown.
    pub fn installed(&self, views: Option<&BTreeMap<String, EngineView>>) -> Vec<Installed> {
        let Ok(entries) = fs::read_dir(&self.root) else { return Vec::new() };
        let mut out = Vec::new();
        for entry in entries.flatten() {
            let Some(id) = entry.file_name().to_str().map(str::to_owned) else { continue };
            let mutation = adapter_mutation_guard();
            let Some(mut meta) = self.read_meta(&id) else { continue };
            if meta.engine != self.engine {
                continue;
            }
            let mut error = None;
            // the original file is merged once by the engine; another precision would be a second copy
            if let Origin::Hub { repo, file, .. } = &meta.origin {
                if crate::model_manager::is_companion_file(repo, file) && file != "nar_lora_joint_v9.safetensors" {
                    error = Some("the decoder companion every render already merges; this copy would merge it a second time".to_string());
                }
            }
            if let Some(view) = views.and_then(|views| views.get(&id)).filter(|_| error.is_none()) {
                error = view.error.clone();
                if error.is_none() && view.slots != meta.slots {
                    meta.slots = view.slots.clone();
                    if meta.trigger.is_none() {
                        meta.trigger = view.trigger.clone();
                    }
                    if let Err(problem) = self.write_meta(&meta) {
                        eprintln!("[ERROR] adapters: could not remember the slots of {id}: {problem}");
                    }
                }
            }
            drop(mutation);
            out.push(Installed { bytes: folder_bytes(&entry.path()), meta, error, training_base_matches: None });
        }
        out.sort_by(|a, b| b.meta.created_at.cmp(&a.meta.created_at));
        out
    }

    pub fn offered(&self) -> Vec<Offered> {
        self.offered_from(&catalog())
    }

    fn offered_from(&self, snapshot: &AdapterIndex) -> Vec<Offered> {
        snapshot.items
            .iter()
            .filter(|item| item.entry.engine == self.engine)
            .map(|item| Offered {
                id: item.entry.id.clone(),
                name: item.entry.name.clone(),
                description: item.entry.description.clone(),
                kind: item.entry.kind.clone(),
                author: item.entry.author.clone(),
                page: item.entry.page.clone(),
                trigger: item.entry.trigger.clone(),
                slots: item.entry.scales.keys().cloned().collect(),
                bytes: item.entry.files.iter().map(|file| file.bytes).sum(),
                installed: self.read_meta(&item.entry.id).is_some(),
                model: item.entry.model.clone(),
                likes: item.entry.likes,
                downloads: item.entry.downloads,
                sources: item.sources.clone(),
            })
            .collect()
    }

    /// Starts downloading catalogue entries as one set.
    pub fn begin_install(self: &Arc<Self>, catalog_ids: &[String]) -> Result<()> {
        self.start(self.plan_catalogue_install(&catalog(), catalog_ids)?)
    }

    fn plan_catalogue_install(&self, snapshot: &AdapterIndex, catalog_ids: &[String]) -> Result<Vec<Planned>> {
        let mut planned: Vec<Planned> = Vec::new();
        for id in catalog_ids {
            let item = snapshot.items
                .iter()
                .find(|item| item.entry.id == *id && item.entry.engine == self.engine)
                .with_context(|| format!("no catalogue adapter {id}"))?;
            if !planned.iter().any(|known| known.meta.id == item.entry.id) {
                planned.push(Planned { meta: self.catalog_meta(&item.entry), assets: item.assets.clone() });
            }
        }
        Ok(planned)
    }

    /// Downloads planned adapters as one set, the way the model screen fetches
    /// its components, and records each once its files are there. The record
    /// is written last, so a folder without one is an unfinished download the
    /// list leaves out.
    fn start(self: &Arc<Self>, mut planned: Vec<Planned>) -> Result<()> {
        if planned.is_empty() {
            bail!("choose at least one adapter to download");
        }
        let catalogue = planned[0].assets[0].adapter_catalogue;
        if catalogue {
            for plan in &mut planned {
                for asset in &mut plan.assets {
                    *asset = asset.check_adapter_pin()?;
                }
            }
        }
        {
            let mut installing = self.installing_now();
            if !installing.is_empty() {
                bail!("a LoRA download is already running");
            }
            *installing = planned.iter().map(|plan| plan.meta.id.clone()).collect();
        }
        let library = self.clone();
        let assets = planned.iter().flat_map(|plan| plan.assets.iter().copied()).collect();
        let completed = Arc::new(AtomicBool::new(!catalogue));
        let finalize = {
            let library = library.clone();
            let completed = completed.clone();
            Box::new(move |transferred: bool, cancelled: bool| {
                let (installed, error) = library.finish_install(&planned, transferred, cancelled);
                if installed {
                    completed.store(true, Ordering::Relaxed);
                }
                error.map_or(Ok(()), Err)
            })
        };
        let (_, queued) = library.downloader.queue_selected_set(SCOPE.to_string(), assets, Some(finalize));
        tokio::spawn(async move {
            if let Err(error) = queued.await {
                eprintln!("[ERROR] LoRA download: {error:#}");
            }
            library.installing_now().clear();
            if completed.load(Ordering::Relaxed) {
                crate::mcp::announce("lora_installed");
            }
        });
        Ok(())
    }

    /// A failed transfer can leave other adapters in the same set complete.
    fn finish_install(&self, planned: &[Planned], downloaded: bool, cancelled: bool) -> (bool, Option<anyhow::Error>) {
        let mut installed = false;
        let mut failure = None;
        for plan in planned {
            let result = if plan.assets[0].adapter_catalogue {
                if cancelled {
                    break;
                }
                self.publish_catalogue_adapter(plan)
            } else if plan.assets.iter().all(|&asset| self.downloader.is_selected_installed(asset)) {
                with_adapter_mutation(|| {
                    if let Err(error) = self.drop_replaced_weights(plan) {
                        eprintln!("[ERROR] adapter {} kept the weights of its earlier version: {error:#}", plan.meta.id);
                    }
                    let meta = AdapterMeta { created_at: now(), ..plan.meta.clone() };
                    self.write_meta(&meta).map(|()| true)
                })
            } else {
                continue;
            };
            match result {
                Ok(true) => installed = true,
                Ok(false) if downloaded => {
                    failure.get_or_insert_with(|| anyhow::anyhow!("{} no longer matches its catalogue pins", plan.meta.id));
                }
                Ok(false) => {}
                Err(error) => {
                    eprintln!("[ERROR] adapter {} was not published: {error:#}", plan.meta.id);
                    failure.get_or_insert(error);
                }
            }
        }
        (installed, failure)
    }

    /// Prepare weights and metadata together, then replace the directory as one adapter.
    /// Neither an incomplete download nor a failed publication may mix old and new weights.
    fn publish_catalogue_adapter(&self, plan: &Planned) -> Result<bool> {
        self.downloader.check_cancelled()?;
        let folder = self.folder(&plan.meta.id)?;
        let mut files = Vec::new();
        for &download in &plan.assets {
            let current = self.downloader.path_of(download.asset);
            let staged = self.downloader.adapter_staging_path(download);
            let source = if download.matches_staged_file(&current) {
                current
            } else if download.matches_staged_file(&staged) {
                staged.clone()
            } else {
                return Ok(false);
            };
            files.push((download, source, staged));
        }

        fs::create_dir_all(&self.root)?;
        if self.engine == FLASH_HUB_FAMILY {
            anyhow::ensure!(files.len() == 1 && !self.root.is_symlink(), "Invalid Flash adapter target");
            let (download, source, staged) = &files[0];
            let target = self.downloader.path_of(download.asset);
            anyhow::ensure!(!source.is_symlink() && !target.is_symlink(), "Invalid Flash adapter file");
            let (_, dit) = crate::music_recipes::flash_hub_file(source)?;
            let slot = if dit { "dit" } else { "lm" };
            anyhow::ensure!(plan.meta.slots == [slot], "Unexpected Flash slot");
            self.downloader.check_cancelled()?;
            if source != &target {
                let mut temp = tempfile::NamedTempFile::new_in(&self.root)?;
                std::io::copy(&mut fs::File::open(source)?, temp.as_file_mut())?;
                anyhow::ensure!(download.matches_staged_file(temp.path()), "Invalid Flash adapter copy");
                self.downloader.check_cancelled()?;
                // Hub IDs are stable across revisions. Only a validated adapter
                // in the same managed slot can be replaced, never a user file.
                match target.symlink_metadata() {
                    Ok(meta) => {
                        let Origin::Hub { repo, file, .. } = &plan.meta.origin else {
                            bail!("Cannot replace an unmanaged Flash adapter");
                        };
                        anyhow::ensure!(meta.is_file() && hub_adapter_id(repo, file) == plan.meta.id
                            && target == self.root.join(format!("{}.safetensors", plan.meta.id))
                            && crate::music_recipes::flash_adapter_is_dit(&target)? == (slot == "dit"),
                            "Invalid existing Flash adapter");
                        self.downloader.check_cancelled()?;
                        temp.persist(&target)?;
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => { temp.persist_noclobber(&target)?; }
                    Err(e) => return Err(e.into()),
                }
                let _ = fs::remove_file(staged);
            }
            return Ok(true);
        }
        let staging_root = self.downloader.adapter_staging_root();
        fs::create_dir_all(&staging_root)?;
        let work = tempfile::tempdir_in(&staging_root)?;
        let replacement = work.path().join("replacement");
        let previous = work.path().join("previous");
        fs::create_dir(&replacement)?;
        for (download, source, _) in &files {
            let name = source.file_name().context("missing adapter file name")?;
            let ready = replacement.join(name);
            if fs::hard_link(source, &ready).is_err() {
                fs::copy(source, &ready)?;
            }
            anyhow::ensure!(download.matches_staged_file(&ready), "{} changed before installation", source.display());
        }
        let meta = AdapterMeta { created_at: now(), ..plan.meta.clone() };
        fs::write(replacement.join(META), serde_json::to_vec_pretty(&meta)?)?;

        let mutation = adapter_mutation_guard();
        self.downloader.check_cancelled()?;
        let was_installed = match fs::symlink_metadata(&folder) {
            Ok(metadata) => {
                anyhow::ensure!(metadata.is_dir() && !metadata.file_type().is_symlink(), "{} is not an adapter directory", folder.display());
                fs::rename(&folder, &previous)?;
                true
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(error) => return Err(error.into()),
        };
        let mut retained = Vec::new();
        let publish = (|| -> Result<()> {
            if was_installed {
                let entries = fs::read_dir(&previous)?.collect::<std::io::Result<Vec<_>>>()?;
                for entry in entries {
                    let name = entry.file_name();
                    let is_replaced = name == META || name == "adapter_config.json"
                        || name.to_str().is_some_and(|name| name.ends_with(".safetensors"));
                    if is_replaced && !entry.file_type()?.is_dir() {
                        continue;
                    }
                    let retained_path = replacement.join(&name);
                    anyhow::ensure!(!retained_path.exists(), "{} would be overwritten", entry.path().display());
                    fs::rename(entry.path(), retained_path)?;
                    retained.push(name);
                }
            }
            self.downloader.check_cancelled()?;
            fs::rename(&replacement, &folder).with_context(|| format!("publish {}", folder.display()))
        })();
        if let Err(error) = publish {
            let rollback = (|| -> std::io::Result<()> {
                for name in retained {
                    fs::rename(replacement.join(&name), previous.join(&name))?;
                }
                if was_installed {
                    fs::rename(&previous, &folder)?;
                }
                Ok(())
            })();
            if let Err(rollback) = rollback {
                let backup = work.keep();
                bail!("{error:#}; could not restore the former adapter: {rollback}; files kept at {}", backup.display());
            }
            return Err(error);
        }
        drop(mutation);
        for (_, _, staged) in files {
            let _ = fs::remove_file(staged);
        }
        Ok(true)
    }

    /// The engine reads every weight file in an adapter's folder, and two of
    /// them on one tensor refuse the load; an entry whose files changed leaves
    /// only its own.
    fn drop_replaced_weights(&self, plan: &Planned) -> Result<()> {
        let folder = self.folder(&plan.meta.id)?;
        let own: Vec<&str> = plan.assets.iter().filter_map(|asset| asset.asset.relative_path.rsplit('/').next()).collect();
        for entry in std::fs::read_dir(&folder).with_context(|| format!("read {}", folder.display()))? {
            let path = entry?.path();
            let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
            if name.ends_with(".safetensors") && !own.contains(&name) {
                std::fs::remove_file(&path).with_context(|| format!("remove {}", path.display()))?;
            }
        }
        Ok(())
    }

    fn catalog_meta(&self, entry: &CatalogEntry) -> AdapterMeta {
        AdapterMeta {
            id: entry.id.clone(),
            engine: self.engine.clone(),
            name: entry.name.clone(),
            description: entry.description.clone(),
            kind: entry.kind.clone(),
            trigger: entry.trigger.clone(),
            author: entry.author.clone(),
            page: entry.page.clone(),
            scales: entry.scales.clone(),
            range: entry.range,
            model: entry.model.clone(),
            slots: entry.scales.keys().cloned().collect(),
            origin: Origin::Catalog { catalog_id: entry.id.clone() },
            created_at: String::new(),
        }
    }

    /// Records a trained checkpoint as an adapter, copying its files from the
    /// run so the run can be removed without losing it.
    pub fn import_trained(&self, name: &str, trigger: Option<String>, model: Option<String>, files: &[PathBuf], origin: Origin) -> Result<AdapterMeta> {
        if files.is_empty() {
            bail!("the checkpoint has no adapter files");
        }
        let (id, reserved) = self.new_import(name)?;
        let folder = reserved.path();
        for file in files {
            let name = file.file_name().context("an adapter file without a name")?;
            fs::copy(file, folder.join(name)).with_context(|| format!("copy {}", file.display()))?;
        }
        let meta = AdapterMeta {
            id,
            engine: self.engine.clone(),
            name: Text::Plain(name.trim().to_string()),
            description: Text::default(),
            kind: "trained".into(),
            trigger: trigger.filter(|trigger| !trigger.trim().is_empty()),
            author: None,
            page: None,
            scales: BTreeMap::new(),
            range: None,
            model,
            slots: Vec::new(),
            origin,
            created_at: now(),
        };
        self.write_meta(&meta)?;
        reserved.keep();
        Ok(meta)
    }

    /// Stores uploaded weight files as a new adapter. An `adapter_config.json`
    /// travels with them, since that is where a PEFT export keeps its alpha;
    /// a `lora.json` beside them may name the trigger word.
    pub fn import(&self, name: &str, files: Vec<(String, Vec<u8>)>, origin: Origin) -> Result<AdapterMeta> {
        let weights: Vec<&(String, Vec<u8>)> = files.iter().filter(|(file, _)| file.ends_with(".safetensors")).collect();
        if weights.is_empty() {
            bail!("an adapter needs at least one .safetensors file");
        }
        let (id, reserved) = self.new_import(name)?;
        let folder = reserved.path();
        let mut trigger = None;
        for (file, bytes) in &files {
            let file_name = Path::new(file).file_name().and_then(|value| value.to_str()).context("upload without a name")?;
            match file_name {
                "lora.json" => {
                    trigger = serde_json::from_slice::<Value>(bytes)
                        .ok()
                        .and_then(|value| value.get("trigger").and_then(Value::as_str).map(str::to_owned));
                }
                "adapter_config.json" => fs::write(folder.join(file_name), bytes)?,
                name if name.ends_with(".safetensors") => fs::write(folder.join(name), bytes)?,
                _ => {}
            }
        }
        let meta = AdapterMeta {
            id,
            engine: self.engine.clone(),
            name: Text::Plain(name.trim().to_string()),
            description: Text::default(),
            kind: "other".into(),
            trigger,
            author: None,
            page: None,
            scales: BTreeMap::new(),
            range: None,
            model: None,
            slots: Vec::new(),
            origin,
            created_at: now(),
        };
        self.write_meta(&meta)?;
        reserved.keep();
        Ok(meta)
    }

    /// Recognize the same linked files without re-reading weights. For independent
    /// copies, matching size and contents distinguish them from a different checkpoint.
    fn imported_from(&self, files: &[PathBuf], target: &FolderTarget) -> Option<AdapterMeta> {
        let same = |a: &Path, b: &Path| {
            if same_file::is_same_file(a, b).unwrap_or(false) { return true; }
            let (Ok(left), Ok(right)) = (fs::metadata(a), fs::metadata(b)) else { return false };
            if left.len() != right.len() { return false; }
            matches!((crate::install_record::sha256_of(a), crate::install_record::sha256_of(b)),
                     (Ok(left), Ok(right)) if left == right)
        };
        let weights: Vec<&PathBuf> = files.iter().filter(|file| {
            file.file_name().is_some_and(|name| name != "lora.json" && name != META)
        }).collect();
        if weights.is_empty() { return None; }
        let entries = fs::read_dir(&self.root).ok()?;
        entries.flatten().find_map(|entry| {
            let id = entry.file_name().to_str()?.to_owned();
            let meta = self.read_meta(&id).filter(|meta| meta.engine == self.engine)?;
            if target.engine != crate::model_manager::ENGINE_ID
                && (meta.model != target.model || !target.slots.iter().all(|slot| meta.slots.contains(slot)))
            {
                return None;
            }
            let components = fs::read_dir(entry.path()).ok()?.flatten().filter(|file| {
                let path = file.path();
                is_folder_weight(&path) || file.file_name() == "adapter_config.json"
            }).count();
            if components != weights.len() { return None; }
            weights.iter().all(|file| target.linked_name(file).is_some_and(|name| same(file, &entry.path().join(name)))).then_some(meta)
        })
    }

    /// Installs a LoRA from files on this computer without a second copy: each
    /// file is hard-linked into the adapter's folder, and copied only where the
    /// drive cannot link it. Says whether a copy was taken.
    fn import_linked(&self, name: &str, files: &[PathBuf], target: &FolderTarget) -> Result<(AdapterMeta, bool)> {
        if !files.iter().any(|file| is_folder_weight(file)) {
            bail!("an adapter needs at least one .safetensors file");
        }
        let (id, reserved) = self.new_import(name)?;
        let folder = reserved.path();
        let mut copied = false;
        let mut trigger = None;
        for file in files {
            let file_name = target.linked_name(file).context("a file without a name")?;
            if &*file_name == OsStr::new(META) {
                continue;
            }
            if &*file_name == OsStr::new("lora.json") {
                trigger = fs::read(file).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).and_then(|value| value.get("trigger").and_then(Value::as_str).map(str::to_owned));
                continue;
            }
            let target = folder.join(file_name);
            if fs::hard_link(file, &target).is_err() {
                // A second source with the same basename must never overwrite the first hard link.
                let mut destination = fs::File::create_new(&target)?;
                std::io::copy(&mut fs::File::open(file)?, &mut destination)
                    .with_context(|| format!("copy {}", file.display()))?;
                copied = true;
            }
        }
        let meta = AdapterMeta {
            id,
            engine: self.engine.clone(),
            name: Text::Plain(name.trim().to_string()),
            description: Text::default(),
            kind: "other".into(),
            trigger,
            author: None,
            page: None,
            scales: BTreeMap::new(),
            range: None,
            model: target.model.clone(),
            slots: target.slots.clone(),
            origin: Origin::Imported,
            created_at: now(),
        };
        self.write_meta(&meta)?;
        reserved.keep();
        Ok((meta, copied))
    }

    pub(crate) fn import_folder(&self, folder: &Path) -> Result<Vec<FolderImport>> {
        let candidates = found_in(folder, 2)?;
        if candidates.is_empty() {
            bail!("no LoRA adapter weights (.safetensors) in {}", folder.display());
        }
        let planned = candidates.into_iter()
            .map(|(name, files)| {
                let target = FolderTarget::detect(&files)
                    .with_context(|| format!("cannot import LoRA {name}"))?;
                Ok((name, files, target))
            })
            .collect::<Result<Vec<_>>>()?;
        let ace = Self::at(self.root.join(crate::ace::ENGINE_ID), crate::ace::ENGINE_ID);
        let minimax = Self::at(self.root.join(crate::native_minimax::ENGINE_ID), crate::native_minimax::ENGINE_ID);
        let _importing = self.importing_folders.lock()
            .map_err(|_| anyhow::anyhow!("the LoRA folder import lock is poisoned"))?;
        let mut imported = Vec::new();
        for (name, files, target) in planned {
            let library = match target.engine {
                crate::ace::ENGINE_ID => &ace,
                crate::native_minimax::ENGINE_ID => &minimax,
                crate::model_manager::ENGINE_ID => self,
                engine => bail!("unsupported LoRA engine {engine}"),
            };
            if let Some(meta) = library.imported_from(&files, &target) {
                imported.push(FolderImport { id: meta.id, name, copied: false, already: Some(true) });
            } else {
                let (meta, copied) = library.import_linked(&name, &files, &target)?;
                imported.push(FolderImport { id: meta.id, name, copied, already: None });
            }
        }
        Ok(imported)
    }

    pub fn update(&self, id: &str, patch: Patch) -> Result<AdapterMeta> {
        let _guard = adapter_mutation_guard();
        let mut meta = self.read_meta(id).with_context(|| format!("no adapter {id}"))?;
        if let Some(name) = patch.name.map(|name| name.trim().to_string()).filter(|name| !name.is_empty()) {
            meta.name = Text::Plain(name);
        }
        if let Some(trigger) = patch.trigger {
            let trigger = trigger.trim().to_string();
            meta.trigger = (!trigger.is_empty()).then_some(trigger);
        }
        if let Some(scales) = patch.scales {
            meta.scales = scales;
        }
        self.write_meta(&meta)?;
        Ok(meta)
    }

    /// Removes an adapter's folder. Songs made with it keep their audio; only
    /// an exact re-render of them needs it back.
    pub fn remove(&self, id: &str) -> Result<()> {
        with_adapter_mutation(|| self.remove_locked(id))
    }

    /// Caller must hold the adapter mutation lock.
    pub(crate) fn remove_locked(&self, id: &str) -> Result<()> {
        let folder = self.folder(id)?;
        if self.read_meta(id).is_none() {
            bail!("no adapter {id}");
        }
        fs::remove_dir_all(&folder).with_context(|| format!("remove {}", folder.display()))
    }

    /// The word that switches an installed adapter on, when it has one.
    pub fn trigger_of(&self, id: &str) -> Option<String> {
        self.read_meta(id).and_then(|meta| meta.trigger).filter(|trigger| !trigger.trim().is_empty())
    }

    pub(super) fn training_base(&self, id: &str) -> Option<crate::training::TrainingBaseIdentity> {
        match self.read_meta(id)?.origin {
            Origin::Trained { training_base, .. } => training_base,
            _ => None,
        }
    }

    /// Whether the adapter came out of the studio's own trainer, which keeps
    /// the decoder companion frozen under every LoRA it trains: such a LoRA
    /// sounds as trained only over the companion.
    pub fn trained_over_companion(&self, id: &str) -> bool {
        self.read_meta(id).is_some_and(|meta| matches!(meta.origin, Origin::Trained { .. }))
    }

    /// Whether the adapter was trained with its trigger inside HOT-Step's style
    /// sentence, as its weights record (`style_template: upstream`).
    pub fn trained_in_sentence(&self, id: &str) -> bool {
        let Ok(entries) = self.folder(id).and_then(|folder| Ok(fs::read_dir(folder)?)) else {
            return false;
        };
        entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("safetensors")))
            .any(|path| {
                local_header(&path).is_ok_and(|header| header.get("__metadata__").and_then(|meta| meta.get("style_template")).and_then(Value::as_str) == Some("upstream"))
            })
    }

    pub fn exists(&self, id: &str) -> bool {
        self.read_meta(id).is_some_and(|meta| meta.engine == self.engine)
    }

    /// The strengths an adapter starts at when a request gives none, as the
    /// create page picks them: its own, else full on every slot it touches
    /// (every slot while the engine has not said which).
    pub fn starting_scales(&self, id: &str, all_slots: &[&str]) -> BTreeMap<String, f64> {
        let Some(meta) = self.read_meta(id) else { return BTreeMap::new() };
        let touched: Vec<String> = if meta.slots.is_empty() { all_slots.iter().map(|slot| slot.to_string()).collect() } else { meta.slots.clone() };
        touched.into_iter().map(|slot| {
            let scale = meta.scales.get(&slot).copied().unwrap_or(1.0);
            (slot, scale)
        }).collect()
    }
}

/// The Hugging Face tags that mark an engine's adapters, from the catalogue
/// file. A repository matches when it carries every tag of one set: trainers
/// tag the same model differently, and the site only ANDs its filters.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct HubConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    adapter_format: Option<String>,
    #[serde(default)]
    exclude_tags: Vec<String>,
    /// Exact Hub repository IDs, not model-name prefixes.
    #[serde(default)]
    bases: Vec<String>,
    #[serde(default)]
    tags: Vec<String>,
    /// Further tag sets, searched besides `tags`.
    #[serde(default)]
    also: Vec<Vec<String>>,
    /// Words searched in repository names, for the many adapters published
    /// with no tag at all; what they find is kept only when it looks like an
    /// adapter and the typed words are in its name.
    #[serde(default)]
    search: Vec<String>,
}

impl HubConfig {
    fn accepts_repo(&self, repo: &str, tags: &[&str], by_name: bool, words: &[String]) -> bool {
        let excluded = ["gguf", "tokenizer", "audio-tokenizer", "vae", "merge", "lora-merged", "quantized"];
        let any_tag = |tag: &str| tags.iter().any(|actual| actual.eq_ignore_ascii_case(tag));
        let name = repo.to_ascii_lowercase();
        let model = name.split_once('/').map_or(name.as_str(), |(_, model)| model);
        if excluded.iter().any(|tag| any_tag(tag)) || self.exclude_tags.iter().any(|tag| any_tag(tag))
            || model.split(|ch: char| !ch.is_ascii_alphanumeric())
                .any(|word| matches!(word, "gguf" | "tokenizer" | "merge" | "merged"))
            || !words.iter().all(|word| name.contains(word))
            || self.bases.iter().any(|base| repo.eq_ignore_ascii_case(base))
            || !looks_like_adapter(model, tags)
        {
            return false;
        }
        let mut direct = false;
        let mut adapter = false;
        let mut full = false;
        for tag in tags.iter().map(|tag| tag.to_ascii_lowercase()) {
            let Some(value) = tag.strip_prefix("base_model:") else { continue };
            let (kind, base) = value.split_once(':').unwrap_or(("", value));
            if !self.knows_base(base) {
                return false;
            }
            direct = true;
            adapter |= kind == "adapter";
            full |= matches!(kind, "finetune" | "quantized" | "merge");
        }
        if full && !adapter {
            return false;
        }
        if by_name {
            self.search.iter().any(|term| model.contains(term))
        } else {
            direct || self.tag_sets().any(|set| set.iter().all(|tag| any_tag(tag)))
        }
    }

    fn tag_sets(&self) -> impl Iterator<Item = &Vec<String>> {
        std::iter::once(&self.tags).chain(&self.also).filter(|set| !set.is_empty())
    }

    fn knows_base(&self, base: &str) -> bool {
        self.bases.iter().any(|known| base.eq_ignore_ascii_case(known))
    }
}

const HUB: &str = "https://huggingface.co";
const FLASH_HUB_FAMILY: &str = "ace-music-v1-flash";

impl HubConfig {
    // A new family can reuse a known tensor reader, never name a disk path.
    fn reader(&self, id: &str) -> Option<&'static str> {
        let builtin = |key: &str| [crate::model_manager::ENGINE_ID, crate::ace::ENGINE_ID,
            crate::native_minimax::ENGINE_ID, FLASH_HUB_FAMILY].into_iter().find(|name| *name == key);
        if let Some(name) = builtin(id) { return Some(name); }
        if !catalogue_segment(id) || self.label.as_ref()?.trim().is_empty() || self.bases.is_empty() { return None; }
        builtin(self.adapter_format.as_deref()?)
    }
}

pub(crate) fn hub_reader(id: &str) -> Option<&'static str> {
    hub_catalog().hub.get(id)?.reader(id)
}

pub(crate) fn hub_families() -> BTreeMap<String, String> {
    hub_catalog().hub.iter().filter_map(|(id, config)| {
        config.reader(id)?;
        Some((id.clone(), config.label.clone().unwrap_or_default()))
    }).collect()
}

/// Whether a repository found by name holds an adapter rather than a model:
/// its tags or its name say LoRA, LoKr, PEFT or a slider.
fn looks_like_adapter(repo: &str, tags: &[&str]) -> bool {
    let name = repo.to_lowercase();
    name.split(|ch: char| !ch.is_ascii_alphanumeric())
        .any(|word| matches!(word, "lora" | "loras" | "lokr" | "loha" | "lycoris" | "slider" | "sliders"))
        || tags.iter().map(|tag| tag.to_ascii_lowercase()).any(|tag| {
            matches!(tag.as_str(), "lora" | "lokr" | "peft" | "lycoris") || tag.starts_with("base_model:adapter:")
        })
}

/// A repository of adapters on Hugging Face, as a search lists it.
#[derive(Debug, Clone, Serialize)]
pub struct HubRepo {
    pub repo: String,
    pub author: String,
    pub likes: u64,
    pub downloads: u64,
    pub updated: Option<String>,
    pub tags: Vec<String>,
}

/// One weight file of a repository, and the adapter it becomes.
#[derive(Debug, Clone, Serialize)]
pub struct HubFile {
    pub path: String,
    pub bytes: u64,
    pub adapter_id: String,
    pub installed: bool,
    /// The decoder companion every render already merges, in some precision.
    pub built_in: bool,
    pub slots: Vec<String>,
    #[serde(flatten)]
    pub weights: AdapterWeights,
}

struct HubHeader {
    tensors: serde_json::Map<String, Value>,
    payload: u64,
}

/// Download exactly the length prefix and the JSON, not any tensor data.
async fn hub_header(http: &reqwest::Client, url: &str, size: u64, max_header: u64) -> Result<HubHeader> {
    anyhow::ensure!(size > 8, "missing safetensors length or file size");
    let url = crate::net::model_url(url);
    let prefix = hub_range(http, &url, 0, 7, size).await?;
    let length = u64::from_le_bytes(prefix.as_slice().try_into()?);
    let end = hub_header_end(length, size, max_header)?;
    let body = hub_range(http, &url, 8, end, size).await?;
    Ok(HubHeader { tensors: serde_json::from_slice(&body)?, payload: size - (end + 1) })
}

fn hub_header_end(length: u64, size: u64, max_header: u64) -> Result<u64> {
    anyhow::ensure!((2..=max_header).contains(&length), "invalid safetensors header length: {length}");
    anyhow::ensure!(size > length + 8, "truncated safetensors header or missing weights");
    Ok(7 + length)
}

async fn hub_range(http: &reqwest::Client, url: &str, start: u64, end: u64, size: u64) -> Result<Vec<u8>> {
    let mut answer = http.get(url)
        .header(reqwest::header::RANGE, format!("bytes={start}-{end}"))
        .header(reqwest::header::ACCEPT_ENCODING, "identity")
        .send().await?;
    let expected_range = format!("bytes {start}-{end}/{size}");
    anyhow::ensure!(answer.status() == reqwest::StatusCode::PARTIAL_CONTENT,
        "the server answered {} to a range request", answer.status());
    let actual_range = answer.headers().get(reqwest::header::CONTENT_RANGE)
        .and_then(|value| value.to_str().ok());
    anyhow::ensure!(actual_range == Some(expected_range.as_str()), "missing or incorrect Content-Range");
    let length = (end - start + 1) as usize;
    anyhow::ensure!(answer.content_length().is_none_or(|bytes| bytes == length as u64), "incorrect range length");
    let mut body = Vec::with_capacity(length);
    while let Some(chunk) = answer.chunk().await? {
        anyhow::ensure!(chunk.len() <= length - body.len(), "oversized range response");
        body.extend_from_slice(&chunk);
    }
    anyhow::ensure!(body.len() == length, "truncated range response");
    Ok(body)
}

fn describe_hub_file(
    header: Result<HubHeader>,
    family: &str,
    config: &HubConfig,
    repo_base: Option<bool>,
) -> (AdapterWeights, Vec<String>) {
    let header = match header {
        Ok(header) => header,
        Err(error) => return (AdapterWeights::refused(&format!("unreadable header: {error:#}")), Vec::new()),
    };
    match hub_file_target(header, family, config, repo_base, crate::music_recipes::flash_hub_header) {
        Ok((format, model, slots)) => (AdapterWeights { format: Some(format), model, problem: None }, slots),
        Err(error) => (AdapterWeights::refused(&format!("{error:#}")), Vec::new()),
    }
}

fn hub_file_target(
    header: HubHeader,
    family: &str,
    config: &HubConfig,
    repo_base: Option<bool>,
    flash_policy: impl FnOnce(&BTreeMap<String, Value>, u64) -> Result<(&'static str, bool)>,
) -> Result<(String, Option<String>, Vec<String>)> {
    if family == FLASH_HUB_FAMILY {
        let tensors = header.tensors.into_iter().collect();
        let (kind, dit) = flash_policy(&tensors, header.payload)
            .context("invalid or unsupported native Flash LM or DiT adapter")?;
        let slot = if dit { "dit" } else { "lm" };
        return Ok((kind.into(), None, vec![slot.into()]));
    }

    let tensors = &header.tensors;
    let weights = music_engine::model::describe_adapter(tensors);
    if let Some(problem) = weights.problem {
        bail!("{problem}");
    }
    let format = weights.format.context("unrecognized adapter format")?;
    let metadata = tensors.get("__metadata__");
    let header_base = metadata.and_then(|meta| meta.get("base_model").and_then(Value::as_str));
    let known_base = header_base.map(|base| config.knows_base(base)).or(repo_base);
    anyhow::ensure!(known_base != Some(false), "the declared base is unknown or belongs to a different family");

    let mut modules = Vec::new();
    for name in tensor_names(tensors) {
        if let Some((module, suffix)) = name.split_once(".lora_") {
            let counterpart = [("A", "B"), ("B", "A"), ("down", "up"), ("up", "down")]
                .iter().find_map(|&(side, other)| {
                    let tail = suffix.strip_prefix(side)?;
                    matches!(tail, "" | ".weight" | ".default.weight").then(|| format!("{module}.lora_{other}{tail}"))
                });
            anyhow::ensure!(counterpart.is_some_and(|other| tensors.contains_key(&other)), "unrecognized or unpaired LoRA tensor: {name}");
            modules.push(module.trim_start_matches("base_model.model."));
        } else if let Some((module, _)) = name.split_once(".lokr_w") {
            modules.push(module.trim_start_matches("base_model.model."));
        } else if !(name.ends_with(".alpha") || (family == crate::model_manager::ENGINE_ID
            && [".diff", ".diff_b"].iter().any(|&ending| name.ends_with(ending))))
        {
            bail!("unrecognized adapter tensor: {name}");
        }
    }
    anyhow::ensure!(!modules.is_empty(), "no adapter tensors");
    let yue_nar = |name: &str| name.starts_with("diffusion_model.model.layers.")
        || (name.contains(".nar_") && ["model.layers.", "layers.", "yue2.blk.", "blk."]
            .iter().any(|&prefix| name.starts_with(prefix)));
    let yue_native = modules.iter().any(|name| name.starts_with("yue2.blk.") || yue_nar(name))
        || metadata.is_some_and(|meta| meta.get("yue2_lora_meta").is_some());
    let ace_decoder = modules.iter().any(|name| name.starts_with("decoder.layers.") || name.contains(".cross_attn."));
    let mut slots = Vec::new();
    for name in modules {
        let has_base = known_base == Some(true);
        let slot = match family {
            crate::model_manager::ENGINE_ID if yue_nar(name) => "nar",
            crate::model_manager::ENGINE_ID if name.starts_with("yue2.blk.") || ((has_base || yue_native)
                && ["model.layers.", "layers.", "text_encoders.model.layers.", "adapters.model-layers-", "blk."]
                    .iter().any(|&prefix| name.starts_with(prefix))) => "ar",
            crate::ace::ENGINE_ID if name.starts_with("decoder.layers.") || ((has_base || ace_decoder)
                && ["layers.", "diffusion_model.layers.", "lycoris_layers_"].iter().any(|&prefix| name.starts_with(prefix))) => "dit",
            crate::native_minimax::ENGINE_ID if ["diffusion_model.diffusion_transformer.", "diffusion_transformer.",
                "model.diffusion_model.diffusion_transformer.", "transformer.transformer_blocks."].iter().any(|&prefix| name.starts_with(prefix))
                || (has_base && name.starts_with("transformer_blocks.")) => "dit",
            crate::native_minimax::ENGINE_ID if name.starts_with("language_model.model.layers.")
                || (has_base && ["model.layers.", "layers.", "text_encoders.model.layers.", "lycoris_layers_"]
                    .iter().any(|&prefix| name.starts_with(prefix))) => "lm",
            _ => bail!("tensor {name} does not identify a supported {family} adapter"),
        };
        if !slots.iter().any(|known| known == slot) {
            slots.push(slot.to_owned());
        }
    }
    slots.sort_by_key(|slot| match slot.as_str() {
        "ar" | "lm" => 0,
        _ => 1,
    });
    let model = if family == crate::ace::ENGINE_ID {
        Some(match input_width(tensors) {
            Some(2048) => "2b",
            Some(2560) => "xl",
            _ => bail!("cannot identify the ACE-Step 1.5 DiT width (2B or XL)"),
        }.to_owned())
    } else {
        None
    };
    Ok((format, model, slots))
}

/// The header of a safetensors file on disk.
pub(super) fn local_header(path: &Path) -> Result<serde_json::Map<String, Value>> {
    use std::io::Read;
    let mut file = fs::File::open(path)?;
    let mut length = [0u8; 8];
    file.read_exact(&mut length)?;
    let length = u64::from_le_bytes(length);
    if length > 64 << 20 {
        bail!("a safetensors header of {length} bytes");
    }
    let mut header = vec![0u8; length as usize];
    file.read_exact(&mut header)?;
    Ok(serde_json::from_slice(&header)?)
}

/// Spaces, tabs and line breaks run together as the trainer's squash does; other
/// whitespace is the caption's own.
fn squash(text: &str) -> String {
    text.split([' ', '\t', '\r', '\n']).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ")
}

fn strip_opener<'a>(style: &'a str, trigger: &str) -> Option<&'a str> {
    [format!("{trigger}, in the style of {trigger}."), format!("{trigger},")]
        .iter()
        .find_map(|opener| style.get(..opener.len()).filter(|head| head.eq_ignore_ascii_case(opener)).map(|_| &style[opener.len()..]))
        .or_else(|| style.eq_ignore_ascii_case(trigger).then_some(""))
}

/// Whether the style already opens with the trigger, as `<trigger>, ` or in the trained sentence.
pub fn opens_with(style: &str, trigger: &str) -> bool {
    let trigger = trigger.trim();
    !trigger.is_empty() && strip_opener(&squash(style), trigger).is_some()
}

/// The style as HOT-Step's trainers write it into every training row of an adapter
/// with a trigger: `<trigger>, in the style of <trigger>. <style>`, the trigger alone
/// for an empty style. A style that already opens with the trigger is not wrapped twice.
pub fn upstream_style(style: &str, trigger: &str) -> String {
    let trigger = trigger.trim();
    let style = squash(style);
    if trigger.is_empty() {
        return style;
    }
    let rest = squash(strip_opener(&style, trigger).unwrap_or(&style));
    if rest.is_empty() {
        trigger.to_string()
    } else {
        format!("{trigger}, in the style of {trigger}. {rest}")
    }
}

/// A repository's adapter files at one commit.
#[derive(Debug, Clone, Serialize)]
pub struct HubListing {
    pub repo: String,
    pub revision: String,
    pub page: String,
    pub files: Vec<HubFile>,
    /// Every file of the commit with its size, for the configs that travel along.
    #[serde(skip)]
    all: BTreeMap<String, u64>,
    /// LFS SHA-256 pins at this commit, indexed by file path.
    #[serde(skip)]
    pub(crate) digests: BTreeMap<String, String>,
}

/// `owner/name` of a repository, from a bare id or any huggingface.co link to
/// it or to one of its files; the file path comes back when the link names one.
pub fn hub_reference(text: &str) -> Option<(String, Option<String>)> {
    let text = text.trim().trim_end_matches('/');
    let rest = text
        .strip_prefix("https://huggingface.co/")
        .or_else(|| text.strip_prefix("http://huggingface.co/"))
        .or_else(|| text.strip_prefix("huggingface.co/"))
        .unwrap_or(text);
    let rest = rest.split(['?', '#']).next()?;
    let parts: Vec<&str> = rest.split('/').collect();
    if parts.len() < 2 || matches!(parts[0], "datasets" | "spaces") {
        return None;
    }
    let valid = |part: &str| !part.is_empty() && !part.starts_with('.') && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !valid(parts[0]) || !valid(parts[1]) {
        return None;
    }
    let file = match parts.get(2) {
        Some(&"resolve") | Some(&"blob") if parts.len() > 4 => Some(parts[4..].join("/")),
        _ => None,
    };
    Some((format!("{}/{}", parts[0], parts[1]), file))
}

/// A stable adapter id for a file of a repository: readable, and unique even
/// where two long names share their start.
fn safe_hub_path(path: &str) -> bool {
    !path.contains(['\\', ':', '?', '#', '%']) && !path.chars().any(char::is_control)
        && path.split('/').all(|p| !p.is_empty() && !p.ends_with(['.', ' ']))
}

async fn hub_digest(http: &reqwest::Client, listing: &HubListing, path: &str, bytes: u64) -> Result<String> {
    use sha2::{Digest, Sha256};
    if let Some(digest) = listing.digests.get(path) {
        return Ok(digest.clone());
    }
    // Small git blobs (notably adapter_config.json) lack an LFS digest.
    // Pin them too: a replacement revision can have exactly the same size.
    anyhow::ensure!((1..=16_777_216).contains(&bytes), "Missing LFS digest for {path}");
    let url = format!("{HUB}/{}/resolve/{}/{path}", listing.repo, listing.revision);
    let mut response = http.get(crate::net::model_url(&url)).send().await?.error_for_status()?;
    let mut remaining = bytes;
    let mut hash = Sha256::new();
    while let Some(chunk) = response.chunk().await? {
        remaining = remaining.checked_sub(chunk.len() as u64).context("Oversized adapter file")?;
        hash.update(chunk);
    }
    anyhow::ensure!(remaining == 0, "Incomplete adapter file");
    Ok(hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

fn flash_file_matches(local: &Path, hash: &str, dit: bool) -> bool {
    local.symlink_metadata().is_ok_and(|m| m.is_file())
        && crate::music_recipes::flash_hub_file(local).is_ok_and(|(_, actual)| actual == dit)
        && crate::pin_sha::accepts_expected(Some(hash), local)
}

fn hub_adapter_id(repo: &str, path: &str) -> String {
    let stem = Path::new(path).file_stem().and_then(|stem| stem.to_str()).unwrap_or("adapter");
    let mut hash: u32 = 0x811c9dc5;
    for byte in format!("{repo}/{path}").bytes() {
        hash = (hash ^ byte as u32).wrapping_mul(0x0100_0193);
    }
    format!("hf-{}-{hash:08x}", slug(stem))
}

impl AdapterLibrary {
    /// Adapters for this engine on Hugging Face, the most liked first and
    /// the most downloaded among equals; the query narrows them by name.
    pub async fn hub_search(&self, http: &reqwest::Client, query: &str) -> Result<Vec<HubRepo>> {
        self.hub_search_for(http, query, &self.engine).await
    }

    pub(crate) async fn hub_search_for(&self, http: &reqwest::Client, query: &str, family: &str) -> Result<Vec<HubRepo>> {
        let snapshot = hub_catalog();
        let config = snapshot.hub.get(family).with_context(|| format!("unknown Hugging Face adapter family: {family}"))?;
        let known: Vec<&String> = config.tag_sets().flatten().collect();
        let query = query.trim();
        let words: Vec<String> = query.to_lowercase().split_whitespace().map(str::to_owned).collect();
        let url = |tags: &[String], search: &str| -> Result<reqwest::Url> {
            let mut url = reqwest::Url::parse(&crate::net::model_url(&format!("{HUB}/api/models")))?;
            {
                let mut pairs = url.query_pairs_mut();
                for tag in tags {
                    pairs.append_pair("filter", tag);
                }
                if !search.is_empty() {
                    pairs.append_pair("search", search);
                }
                pairs.append_pair("sort", "likes").append_pair("direction", "-1").append_pair("limit", "1000");
                for field in ["likes", "downloads", "lastModified", "tags"] {
                    pairs.append_pair("expand[]", field);
                }
            }
            Ok(url)
        };
        // (url, found by a name search rather than by tags)
        let mut requests: Vec<(reqwest::Url, bool)> = Vec::new();
        for set in config.tag_sets() {
            requests.push((url(set, query)?, false));
        }
        for base in &config.bases {
            requests.push((url(&[format!("base_model:{base}")], query)?, false));
        }
        for term in &config.search {
            requests.push((url(&[], term)?, true));
        }
        let answers = futures_util::future::join_all(requests.iter().map(|(url, _)| async move {
            let found: Vec<Value> = http.get(url.clone()).send().await?.error_for_status()?.json().await?;
            anyhow::Ok(found)
        }))
        .await;
        let mut repos: Vec<HubRepo> = Vec::new();
        for ((_, by_name), answer) in requests.iter().zip(answers) {
            for model in answer? {
                let Some(repo) = model.get("id").and_then(Value::as_str).map(str::to_owned) else { continue };
                if repos.iter().any(|known| known.repo == repo) {
                    continue;
                }
                let tags: Vec<&str> = model.get("tags").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
                if !config.accepts_repo(&repo, &tags, *by_name, &words)
                    || snapshot.hub.iter().any(|(other, config)| other != family && config.accepts_repo(&repo, &tags, true, &[]))
                {
                    continue;
                }
                let skip = |tag: &str| known.iter().any(|known| known.as_str() == tag) || tag.contains(':');
                repos.push(HubRepo {
                    author: repo.split('/').next().unwrap_or_default().to_string(),
                    likes: model.get("likes").and_then(Value::as_u64).unwrap_or(0),
                    downloads: model.get("downloads").and_then(Value::as_u64).unwrap_or(0),
                    updated: model.get("lastModified").and_then(Value::as_str).map(str::to_owned),
                    tags: tags.iter().filter(|tag| !skip(tag)).take(6).map(|tag| tag.to_string()).collect(),
                    repo,
                });
            }
        }
        repos.sort_by(|a, b| b.likes.cmp(&a.likes).then(b.downloads.cmp(&a.downloads)).then(a.repo.cmp(&b.repo)));
        Ok(repos)
    }

    /// The weight files of a repository at its current commit.
    pub async fn hub_files(&self, http: &reqwest::Client, repo: &str) -> Result<HubListing> {
        self.hub_files_for(http, repo, &self.engine).await
    }

    pub(crate) async fn hub_files_for(&self, http: &reqwest::Client, repo: &str, family: &str) -> Result<HubListing> {
        let snapshot = hub_catalog();
        let config = snapshot.hub.get(family).with_context(|| format!("unknown Hugging Face adapter family: {family}"))?;
        let requested_family = family;
        let family = config.reader(family).context("Unsupported adapter format")?;
        anyhow::ensure!(family == self.engine, "The adapter target changed. Reload the catalogue.");
        let (repo, _) = hub_reference(repo).with_context(|| format!("not a Hugging Face repository: {repo}"))?;
        let info: Value = http.get(crate::net::model_url(&format!("{HUB}/api/models/{repo}"))).send().await?.error_for_status()?.json().await?;
        let revision = info.get("sha").and_then(Value::as_str).context("the repository names no commit")?.to_string();
        anyhow::ensure!(revision.len() == 40 && revision.bytes().all(|byte| byte.is_ascii_hexdigit()),
            "the repository did not return a valid commit SHA");
        let bases: Vec<&str> = info.get("tags").and_then(Value::as_array).into_iter().flatten()
            .filter_map(Value::as_str).filter_map(|tag| tag.strip_prefix("base_model:"))
            .map(|base| base.split_once(':').map_or(base, |(_, base)| base)).collect();
        let known_base = (!bases.is_empty()).then(|| bases.iter().all(|base| config.knows_base(base)));
        anyhow::ensure!(requested_family == family || known_base == Some(true),
            "The repository must declare a compatible base for this catalogue family.");
        let tree: Vec<Value> = http
            .get(crate::net::model_url(&format!("{HUB}/api/models/{repo}/tree/{revision}?recursive=true")))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let mut all = BTreeMap::new();
        let mut digests = BTreeMap::new();
        for item in &tree {
            if item.get("type").and_then(Value::as_str) != Some("file") {
                continue;
            }
            let Some(path) = item.get("path").and_then(Value::as_str) else { continue };
            if !safe_hub_path(path) { continue; }
            let bytes = item.pointer("/lfs/size").or_else(|| item.get("size")).and_then(Value::as_u64).unwrap_or(0);
            all.insert(path.to_string(), bytes);
            if let Some(oid) = item.pointer("/lfs/oid").and_then(Value::as_str)
                .filter(|oid| oid.len() == 64 && oid.bytes().all(|byte| byte.is_ascii_hexdigit()))
            {
                digests.insert(path.to_string(), oid.to_ascii_lowercase());
            }
        }
        let weights: Vec<(&String, &u64)> = all.iter().filter(|(path, _)| path.ends_with(".safetensors")).collect();
        let requests: Vec<_> = weights.iter().map(|(path, size)| {
            (format!("{HUB}/{repo}/resolve/{revision}/{path}"), **size)
        }).collect();
        let max_header = if family == FLASH_HUB_FAMILY { crate::music_recipes::adapter::MAX_HEADER_BYTES } else { 64 << 20 };
        // Retain only small descriptors, not every parsed tensor header.
        let descriptors: Vec<_> = futures_util::stream::iter(requests.into_iter().map(|(url, size)| {
            let http = http.clone();
            async move {
                let header = hub_header(&http, &url, size, max_header).await;
                describe_hub_file(header, family, config, known_base)
            }
        }))
        .buffered(6)
        .collect()
        .await;
        let files = weights
            .into_iter()
            .zip(descriptors)
            .map(|((path, bytes), (weights, slots))| {
                let adapter_id = hub_adapter_id(&repo, path);
                HubFile {
                    installed: if family == FLASH_HUB_FAMILY {
                        false // Check the exact pinned bytes below, off the async executor.
                    } else {
                        self.read_meta(&adapter_id).is_some_and(|meta| meta.engine == family)
                    },
                    built_in: crate::model_manager::is_companion_file(&repo, path),
                    path: path.clone(),
                    bytes: *bytes,
                    adapter_id,
                    weights,
                    slots,
                }
            })
            .collect();
        let mut listing = HubListing { page: format!("{HUB}/{repo}"), repo, revision, files, all, digests };
        if family == FLASH_HUB_FAMILY && !self.root.is_symlink() {
            for index in 0..listing.files.len() {
                let file = &listing.files[index];
                let local = self.root.join(format!("{}.safetensors", file.adapter_id));
                if file.slots.len() != 1 || !local.symlink_metadata().is_ok_and(|m| m.is_file() && m.len() == file.bytes) {
                    continue;
                }
                let Ok(hash) = hub_digest(http, &listing, &file.path, file.bytes).await else { continue };
                let dit = file.slots[0] == "dit";
                listing.files[index].installed = tokio::task::spawn_blocking(move || {
                    flash_file_matches(&local, &hash, dit)
                }).await?;
            }
        }
        Ok(listing)
    }

    /// Downloads files of a repository as one set, each its own adapter; an
    /// `adapter_config.json` beside a file goes with it, since that is where
    /// a PEFT export keeps its alpha.
    pub async fn begin_hub_install(self: &Arc<Self>, http: &reqwest::Client, repo: &str, paths: &[String], revision: Option<&str>, family: &str) -> Result<()> {
        let listing = self.hub_files_for(http, repo, family).await?;
        anyhow::ensure!(revision.is_none_or(|sha| sha == listing.revision), "Repository changed; refresh the file list");
        let mut seen = std::collections::HashSet::new();
        let flash = self.engine == FLASH_HUB_FAMILY;
        let leak = |text: String| -> &'static str { Box::leak(text.into_boxed_str()) };
        // one asset per file the user fetches; leaked like the catalogue's,
        // because the shared downloader works on 'static assets
        let asset = |id: &str, path: &str, file: &str, bytes: u64| -> &'static Asset {
            Box::leak(Box::new(Asset {
                id: leak(format!("{id}/{file}")),
                label: leak(file.to_string()),
                kind: AssetKind::Model,
                url: leak(format!("{HUB}/{}/resolve/{}/{path}", listing.repo, listing.revision)),
                relative_path: leak(if flash { format!("{id}.safetensors") } else { format!("{id}/{file}") }),
                bytes,
                unzip_into: None,
                marker: "",
                pick: &[],
                vram_gb: None,
                note: "",
            }))
        };
        let mut planned = Vec::new();
        for path in paths {
            let file = listing.files.iter().find(|file| file.path == *path).with_context(|| format!("{} has no file {path}", listing.repo))?;
            if file.built_in {
                bail!("{path} is the decoder companion every render already merges; a second copy would merge it twice");
            }
            if let Some(problem) = &file.weights.problem {
                bail!("{path}: {problem}");
            }
            anyhow::ensure!(!file.slots.is_empty(), "{path} has no compatible adapter slot");
            anyhow::ensure!(seen.insert(&file.adapter_id), "Duplicate adapter in request");
            let name = if self.engine == crate::ace::ENGINE_ID {
                if file.weights.format.as_deref() == Some("lokr") { "lokr_weights.safetensors" } else { "adapter_model.safetensors" }
            } else {
                path.rsplit('/').next().unwrap()
            };
            let digest = hub_digest(http, &listing, path, file.bytes).await?;
            let mut assets = vec![DownloadAsset::adapter_catalogue(asset(&file.adapter_id, path, name, file.bytes), Some(leak(digest)))];
            let folder = Path::new(&file.path).parent().and_then(|parent| parent.to_str()).unwrap_or("");
            let config = if folder.is_empty() { "adapter_config.json".to_string() } else { format!("{folder}/adapter_config.json") };
            if let Some(bytes) = listing.all.get(&config).filter(|_| !flash) {
                let digest = hub_digest(http, &listing, &config, *bytes).await?;
                assets.push(DownloadAsset::adapter_catalogue(asset(&file.adapter_id, &config, "adapter_config.json", *bytes), Some(leak(digest))));
            }
            let stem = Path::new(&file.path).file_stem().and_then(|stem| stem.to_str()).unwrap_or("adapter");
            planned.push(Planned {
                meta: AdapterMeta {
                    id: file.adapter_id.clone(),
                    engine: self.engine.clone(),
                    name: Text::Plain(stem.replace(['_', '-'], " ")),
                    description: Text::Plain(format!("{} · {}", listing.repo, file.path)),
                    kind: "other".into(),
                    trigger: None,
                    author: listing.repo.split('/').next().map(str::to_owned),
                    page: Some(listing.page.clone()),
                    scales: BTreeMap::new(),
                    range: None,
                    model: file.weights.model.clone(),
                    slots: file.slots.clone(),
                    origin: Origin::Hub { repo: listing.repo.clone(), revision: listing.revision.clone(), file: file.path.clone() },
                    created_at: String::new(),
                },
                assets,
            });
        }
        self.start(planned)
    }
}

fn folder_bytes(folder: &Path) -> u64 {
    fs::read_dir(folder)
        .map(|entries| entries.flatten().filter_map(|entry| entry.metadata().ok()).map(|meta| meta.len()).sum())
        .unwrap_or(0)
}

fn slug(name: &str) -> String {
    let slug: String = name
        .trim()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
        .collect();
    let slug = slug.split('-').filter(|part| !part.is_empty()).collect::<Vec<_>>().join("-");
    if slug.is_empty() { "adapter".into() } else { slug.chars().take(40).collect() }
}

#[derive(Debug, Serialize)]
pub(crate) struct FolderImport {
    id: String,
    name: String,
    copied: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    already: Option<bool>,
}

#[derive(PartialEq)]
struct FolderTarget {
    engine: &'static str,
    model: Option<String>,
    slots: Vec<String>,
    weight_name: Option<&'static str>,
}

impl FolderTarget {
    const YUE: Self = Self {
        engine: crate::model_manager::ENGINE_ID,
        model: None,
        slots: Vec::new(),
        weight_name: None,
    };

    fn linked_name<'a>(&self, path: &'a Path) -> Option<Cow<'a, OsStr>> {
        if is_folder_weight(path) {
            if let Some(name) = self.weight_name {
                return Some(Cow::Borrowed(OsStr::new(name)));
            }
            if path.extension() != Some(OsStr::new("safetensors")) {
                let mut name = path.file_stem()?.to_os_string();
                name.push(".safetensors");
                return Some(Cow::Owned(name));
            }
        }
        path.file_name().map(Cow::Borrowed)
    }

    fn detect(files: &[PathBuf]) -> Result<Self> {
        use crate::{ace, model_manager, native_minimax};

        let read_metadata = |name: &str| -> Result<Option<Value>> {
            files.iter()
                .find(|file| file.file_name() == Some(OsStr::new(name)))
                .map(|file| {
                    let contents = fs::read(file).with_context(|| format!("read {}", file.display()))?;
                    let metadata: Value = serde_json::from_slice(&contents)
                        .with_context(|| format!("invalid JSON in {}", file.display()))?;
                    anyhow::ensure!(metadata.is_object(), "{} is not a JSON object", file.display());
                    Ok(metadata)
                })
                .transpose()
        };
        let manifest = read_metadata(META)?;
        let declared_engine = manifest.as_ref().and_then(|meta| meta["engine"].as_str());
        let declared_model = manifest.as_ref().and_then(|meta| meta["model"].as_str());
        let declared_slots = manifest.as_ref().and_then(|meta| meta["slots"].as_array());
        let declares_dit = declared_slots.is_some_and(|slots| slots.iter().any(|slot| slot == "dit"));
        let has_file = |name| files.iter().any(|file| file.file_name() == Some(OsStr::new(name)));
        let weights: Vec<_> = files.iter()
            .filter(|file| is_folder_weight(file))
            .collect();
        let has_loader_name = weights.iter().any(|path| {
            matches!(path.file_stem().and_then(OsStr::to_str), Some("adapter_model" | "lokr_weights"))
        });
        let ace_layout = has_loader_name || (has_file("adapter_config.json") && weights.len() == 1);
        let ace_target = |model: &str, weight_name| Self {
            engine: ace::ENGINE_ID,
            model: Some(model.to_owned()),
            slots: vec!["dit".to_owned()],
            weight_name,
        };
        match declared_engine {
            Some(model_manager::ENGINE_ID) | None => {}
            Some(ace::ENGINE_ID) => {
                if declared_model == Some("lm")
                    || (declared_slots.is_some_and(|slots| !slots.is_empty()) && !declares_dit)
                {
                    bail!("the ACE-Step adapter manifest has no DiT slot");
                }
                if let Some(model @ ("2b" | "xl")) = declared_model.filter(|_| ace_layout) {
                    return Ok(ace_target(model, None));
                }
            }
            Some(native_minimax::ENGINE_ID) => {
                let slots: Vec<String> = ["lm", "dit"].into_iter().filter(|slot| {
                    declared_slots.is_some_and(|slots| slots.iter().any(|value| value.as_str() == Some(*slot)))
                }).map(str::to_owned).collect();
                if slots.is_empty() {
                    bail!("the MiniMax adapter manifest needs an LM or DiT slot");
                }
                return Ok(Self { engine: native_minimax::ENGINE_ID, model: declared_model.map(str::to_owned), slots, weight_name: None });
            }
            Some(engine) => bail!("unsupported LoRA engine {engine}"),
        }

        let config = read_metadata("adapter_config.json")?;
        let config_base = config.as_ref().and_then(|config| config["base_model_name_or_path"].as_str());
        let mut detected: Option<Self> = None;
        for file in weights {
            let header = local_header(file).with_context(|| format!("unreadable LoRA weights: {}", file.display()))?;
            let format = adapter_format(&header).map_err(|problem| anyhow::anyhow!("{}: {problem}", file.display()))?;
            let names = tensor_names(&header);
            let base = config_base.or_else(|| {
                header.get("__metadata__").and_then(|metadata| metadata["base_model"].as_str())
            }).map(str::to_ascii_lowercase);
            let ace_base = base.as_deref().filter(|base| base.contains("acestep") || base.contains("ace-step"));
            let has = |part| names.iter().any(|name| name.contains(part));
            let yue = names.iter().all(|name| name.starts_with("yue2.blk."))
                || base.as_deref().is_some_and(|base| base.contains("yue2"));
            let minimax = base.as_deref().is_some_and(|base| base.contains("minimax"));
            let minimax_dit = has("diffusion_transformer.")
                || (minimax && has("transformer_blocks."));
            let ace_dit = has("cross_attn") || has("decoder.") || has("diffusion_model.")
                || ace_base.is_some_and(|base| !base.contains("5hz-lm") && base.contains("acestep-v15-"))
                || (declared_engine == Some(ace::ENGINE_ID)
                    && (declares_dit || matches!(declared_model, Some("2b" | "xl"))));
            let target = if yue && declared_engine != Some(ace::ENGINE_ID) {
                Self::YUE
            } else if minimax || minimax_dit {
                let mut slots = Vec::new();
                if has("model.layers.") || has("lycoris_layers_") {
                    slots.push("lm".to_owned());
                }
                if minimax_dit {
                    slots.push("dit".to_owned());
                }
                if slots.is_empty() {
                    bail!("no MiniMax LM or DiT tensors in {}", file.display());
                }
                Self { engine: native_minimax::ENGINE_ID, model: None, slots, weight_name: None }
            } else if ace_dit {
                if has("lyric_encoder.") || has("transformer_blocks.") {
                    bail!("unsupported ACE-Step v1 weights in {}", file.display());
                }
                let model = match declared_model {
                    Some(model @ ("2b" | "xl")) => model,
                    _ => match input_width(&header) {
                        Some(2048) => "2b",
                        Some(2560) => "xl",
                        _ => match ace_base {
                            Some(base) if base.contains("-xl") => "xl",
                            Some(base) if base.contains("-2b") || base.contains("acestep-v15-") => "2b",
                            _ => bail!("cannot identify the ACE-Step DiT model (2B or XL) in {}", file.display()),
                        },
                    },
                };
                let weight_name = (!ace_layout).then_some(if format == "lokr" {
                    "lokr_weights.safetensors"
                } else {
                    "adapter_model.safetensors"
                });
                ace_target(model, weight_name)
            } else if declared_engine == Some(ace::ENGINE_ID) || ace_base.is_some() {
                bail!("cannot identify ACE-Step DiT tensors in {}", file.display());
            } else if declared_engine == Some(model_manager::ENGINE_ID) {
                Self::YUE
            } else {
                bail!("unrecognized LoRA model in {}; expected ACE-Step, YuE2 or MiniMax", file.display());
            };
            if let Some(previous) = &mut detected {
                if previous.engine == native_minimax::ENGINE_ID && target.engine == previous.engine {
                    previous.slots.extend(target.slots);
                    previous.slots.sort();
                    previous.slots.dedup();
                } else if previous != &target {
                    bail!("adapter folder contains weights for different models");
                } else if target.weight_name.is_some() {
                    bail!("ACE-Step needs a single weight file or an adapter_model.safetensors / lokr_weights.safetensors file");
                }
            } else {
                detected = Some(target);
            }
        }
        detected.context("no LoRA weights in adapter folder")
    }
}

fn is_folder_weight(path: &Path) -> bool {
    path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("safetensors"))
}

/// A folder with an adapter manifest or PEFT config is one LoRA. Otherwise
/// each weight file is a separate candidate.
fn found_in(folder: &Path, depth: usize) -> Result<Vec<(String, Vec<PathBuf>)>> {
    let entries = fs::read_dir(folder).with_context(|| format!("read {}", folder.display()))?;
    let mut files = Vec::new();
    let mut folders = Vec::new();
    for entry in entries {
        let path = entry?.path();
        if path.is_dir() {
            folders.push(path);
        } else {
            files.push(path);
        }
    }
    files.sort();
    folders.sort();
    let named = |path: &Path| path.file_name().and_then(|name| name.to_str()).map(str::to_owned).unwrap_or_default();
    let mut found = Vec::new();
    if files.iter().any(|file| matches!(named(file).as_str(), META | "adapter_config.json")) {
        let kept: Vec<PathBuf> = files.iter().filter(|file| matches!(named(file).as_str(), META | "adapter_config.json" | "lora.json") || is_folder_weight(file)).cloned().collect();
        if kept.iter().any(|file| is_folder_weight(file)) {
            found.push((named(folder), kept));
        }
    } else {
        let config = files.iter().find(|file| named(file) == "lora.json").cloned();
        for file in files.iter().filter(|file| is_folder_weight(file)) {
            let stem = file.file_stem().and_then(|stem| stem.to_str()).unwrap_or_default().to_owned();
            found.push((stem, std::iter::once(file.clone()).chain(config.clone()).collect()));
        }
    }
    if depth > 0 {
        for child in folders {
            found.extend(found_in(&child, depth - 1)?);
        }
    }
    Ok(found)
}

fn now() -> String {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    std::thread_local! {
        pub(super) static AFTER_META_READ: std::cell::Cell<Option<Box<dyn FnOnce()>>> = const { std::cell::Cell::new(None) };
        pub(super) static ON_MUTATION_CONTENTION: std::cell::Cell<Option<std::sync::mpsc::Sender<()>>> = const { std::cell::Cell::new(None) };
    }

    #[test]
    fn hub_long_header_range_stops_at_the_last_json_byte() {
        let cap = crate::music_recipes::adapter::MAX_HEADER_BYTES;
        assert_eq!(hub_header_end(cap, cap + 8 + 20, cap).unwrap(), cap + 7);
        assert!(hub_header_end(cap, cap + 7, cap).is_err());
        assert!(hub_header_end(cap + 1, cap + 100, cap).is_err());
        assert!(hub_header_end(0, cap + 100, cap).is_err());
    }

    #[tokio::test]
    async fn hub_reads_exact_ranges_and_refuses_a_second_response_with_no_range_header() {
        let mut json = br#"{"__metadata__":{"format":"test"}}"#.to_vec();
        json.resize(300 << 10, b' ');
        let length = json.len() as u64;
        let size = length + 8 + 20;
        let prefix = length.to_le_bytes();
        let handler = move |uri: axum::http::Uri, headers: axum::http::HeaderMap| {
            let json = json.clone();
            async move {
                let range = headers.get("range").unwrap().to_str().unwrap();
                let mut response = axum::http::Response::builder().status(206);
                let body = if range == "bytes=0-7" {
                    response = response.header("content-range", format!("bytes 0-7/{size}"));
                    prefix.to_vec()
                } else {
                    assert_eq!(range, format!("bytes=8-{}", length + 7));
                    if uri.path() == "/valid" {
                        response = response.header("content-range", format!("bytes 8-{}/{size}", length + 7));
                    }
                    json
                };
                response.body(axum::body::Body::from(body)).unwrap()
            }
        };
        let router = axum::Router::new().route("/{file}", axum::routing::get(handler));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let limit = crate::music_recipes::adapter::MAX_HEADER_BYTES;
        let header = hub_header(&http, &format!("http://{addr}/valid"), size, limit).await.unwrap();
        assert_eq!(header.payload, 20);
        assert_eq!(header.tensors["__metadata__"]["format"], "test");
        let missing = hub_header(&http, &format!("http://{addr}/missing"), size, limit).await;
        let config = HubConfig::default();
        let (weights, slots) = describe_hub_file(missing, FLASH_HUB_FAMILY, &config, None);
        assert!(weights.problem.unwrap().contains("Content-Range"));
        assert!(slots.is_empty());
        server.abort();
    }

    fn hub_peft_fixture(modules: &[&str], width: u64) -> HubHeader {
        let mut tensors = serde_json::Map::new();
        let mut offset = 0;
        for module in modules {
            let bytes = 4 * width;
            tensors.insert(format!("{module}.lora_A.weight"), serde_json::json!({
                "dtype": "F32", "shape": [1, width], "data_offsets": [offset, offset + bytes],
            }));
            offset += bytes;
            tensors.insert(format!("{module}.lora_B.weight"), serde_json::json!({
                "dtype": "F32", "shape": [width, 1], "data_offsets": [offset, offset + bytes],
            }));
            offset += bytes;
        }
        HubHeader { tensors, payload: offset }
    }

    #[test]
    fn hub_ruach_equal_sizes_do_not_collapse_files_and_both_halves_come_from_tensor_keys() {
        let repo = "goldhub/Ruach_Studio_LoRAs";
        let files = [
            ("instruments/shofar-yt-r16/shofar-yt-r16-e110.safetensors", 58_780_032),
            ("instruments/duduk-yt-r16/duduk-yt-r16-e140.safetensors", 58_780_032),
        ];
        assert_eq!(files[0].1, files[1].1);
        assert_ne!(hub_adapter_id(repo, files[0].0), hub_adapter_id(repo, files[1].0));
        let config = HubConfig::default();
        let (weights, slots) = describe_hub_file(Ok(hub_peft_fixture(&[
            "text_encoders.model.layers.0.self_attn.qkv_proj",
            "diffusion_model.model.layers.0.mlp.gate_up_proj",
        ], 2048)), crate::model_manager::ENGINE_ID, &config, None);
        assert_eq!(weights.format.as_deref(), Some("lora"));
        assert_eq!(slots, ["ar", "nar"]);
    }

    fn flash_hub_fixture(module: &str, kind: &str) -> (BTreeMap<String, Value>, u64) {
        use serde_json::json;
        let mut tensors = BTreeMap::from([
            ("lora.scale".into(), json!({"dtype":"F32","shape":[1],"data_offsets":[0,4]})),
        ]);
        let payload = match kind {
            "lora" | "dora" => {
                tensors.insert(format!("{module}.lora_a"), json!({"dtype":"F32","shape":[1,2],"data_offsets":[4,12]}));
                tensors.insert(format!("{module}.lora_b"), json!({"dtype":"F32","shape":[2,1],"data_offsets":[12,20]}));
                if kind == "dora" {
                    tensors.insert(format!("{module}.lora_magnitude_vector"), json!({"dtype":"F32","shape":[2],"data_offsets":[20,28]}));
                    28
                } else {
                    20
                }
            }
            "lokr" => {
                tensors.insert(format!("{module}.lokr_w1"), json!({"dtype":"F32","shape":[1,2],"data_offsets":[4,12]}));
                tensors.insert(format!("{module}.lokr_w2"), json!({"dtype":"F32","shape":[2,1],"data_offsets":[12,20]}));
                tensors.insert(format!("{module}.lokr_scale"), json!({"dtype":"F32","shape":[1],"data_offsets":[20,24]}));
                24
            }
            _ => panic!("unknown fixture kind"),
        };
        (tensors, payload)
    }

    #[test]
    fn flash_hub_update_checks_the_digest_even_when_size_and_slot_match() {
        let tmp = tempfile::tempdir().unwrap();
        let main = Arc::new(AdapterLibrary::new(tmp.path(), crate::model_manager::ENGINE_ID));
        let root = tmp.path().join("flash");
        let flash = main.hub_target(FLASH_HUB_FAMILY, Some(root.clone())).unwrap();
        fs::create_dir_all(&root).unwrap();
        let repo = "test/flash";
        let file = "example.safetensors";
        let id = hub_adapter_id(repo, file);
        let relative = format!("{id}.safetensors");
        let target = root.join(&relative);
        let header = br#"{"lora.scale":{"dtype":"F32","shape":[1],"data_offsets":[0,4]},"blk.0.attn_q.lora_a":{"dtype":"F32","shape":[1,2],"data_offsets":[4,12]},"blk.0.attn_q.lora_b":{"dtype":"F32","shape":[2,1],"data_offsets":[12,20]}}"#;
        let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
        bytes.extend_from_slice(header);
        bytes.extend_from_slice(&[0; 20]);
        fs::write(&target, &bytes).unwrap();
        let old = crate::install_record::sha256_of(&target).unwrap();
        assert!(flash_file_matches(&target, &old, false));
        assert!(!flash_file_matches(&target, &old, true));
        *bytes.last_mut().unwrap() = 1;
        let incoming = tmp.path().join("new");
        fs::write(&incoming, &bytes).unwrap();
        let hash = crate::install_record::sha256_of(&incoming).unwrap();
        assert!(!flash_file_matches(&target, &hash, false));
        let asset = Box::leak(Box::new(Asset {
            id: "test/flash/example.safetensors", label: "example", kind: AssetKind::Model,
            url: "https://example.invalid/example.safetensors", relative_path: relative.leak(),
            bytes: bytes.len() as u64, unzip_into: None, marker: "", pick: &[], vram_gb: None, note: "",
        }));
        let download = DownloadAsset::adapter_catalogue(asset, Some(hash.clone().leak()));
        let stage = flash.downloader.adapter_staging_path(download);
        fs::create_dir_all(stage.parent().unwrap()).unwrap();
        let mut meta = flash.catalog_meta(&catalog().items[0].entry);
        meta.id = id;
        meta.slots = vec!["lm".into()];
        meta.origin = Origin::Hub { repo: repo.into(), revision: "a".repeat(40), file: file.into() };
        let plan = Planned { meta, assets: vec![download] };
        fs::write(&stage, b"partial").unwrap();
        assert!(!flash.publish_catalogue_adapter(&plan).unwrap());
        assert!(flash_file_matches(&target, &old, false));
        fs::write(&stage, &bytes).unwrap();
        assert!(flash.publish_catalogue_adapter(&plan).unwrap());
        assert!(flash_file_matches(&target, &hash, false));
        assert!(!stage.exists());
        assert!(flash.publish_catalogue_adapter(&plan).unwrap());

        for (kind, scale) in [("dora", 1.0f32), ("lokr", 1.0), ("lora", f32::NAN)] {
            let (tensors, payload) = flash_hub_fixture("blk.0.attn_q", kind);
            let allowed = crate::music_recipes::flash_hub_header(&tensors, payload).is_ok();
            let header = serde_json::to_vec(&tensors).unwrap();
            let mut candidate = (header.len() as u64).to_le_bytes().to_vec();
            candidate.extend_from_slice(&header);
            candidate.extend_from_slice(&scale.to_le_bytes());
            candidate.resize(8 + header.len() + payload as usize, 0);
            fs::write(&incoming, &candidate).unwrap();
            let digest = crate::install_record::sha256_of(&incoming).unwrap();
            let accepted = allowed && scale.is_finite();
            assert_eq!(flash_file_matches(&incoming, &digest, false), accepted);
            let replacement = Box::leak(Box::new(Asset {
                id: asset.id, label: asset.label, kind: AssetKind::Model, url: asset.url,
                relative_path: asset.relative_path, bytes: candidate.len() as u64,
                unzip_into: None, marker: "", pick: &[], vram_gb: None, note: "",
            }));
            let update = DownloadAsset::adapter_catalogue(replacement, Some(digest.leak()));
            let staged = flash.downloader.adapter_staging_path(update);
            fs::create_dir_all(staged.parent().unwrap()).unwrap();
            fs::write(&staged, &candidate).unwrap();
            let proposed = Planned { meta: plan.meta.clone(), assets: vec![update] };
            let result = flash.publish_catalogue_adapter(&proposed);
            if accepted {
                assert!(result.unwrap());
                assert_eq!(fs::read(&target).unwrap(), candidate);
            } else {
                assert!(result.is_err(), "published rejected {kind}");
                assert_eq!(fs::read(&target).unwrap(), bytes);
                if scale.is_finite() {
                    // A once-supported managed file must still be replaceable.
                    fs::write(&target, &candidate).unwrap();
                }
            }
            fs::write(&stage, &bytes).unwrap();
            assert!(flash.publish_catalogue_adapter(&plan).unwrap());
            assert!(flash_file_matches(&target, &hash, false));
        }
    }

    #[test]
    fn flash_hub_preserves_kind_and_slot_under_a_permissive_policy() {
        let config = HubConfig::default();
        for (module, slot) in [("blk.0.attn_q", "lm"), ("backbone.layer.1.gdn.qkv", "dit")] {
            for kind in ["lora", "dora", "lokr"] {
                let (mut tensors, payload) = flash_hub_fixture(module, kind);
                // Native validation checks the declared kind against every tensor site.
                tensors.insert("__metadata__".into(), serde_json::json!({"format": format!("flash-{slot}-{kind}-v1")}));
                let header = HubHeader { tensors: tensors.into_iter().collect(), payload };
                let (format, model, slots) = hub_file_target(
                    header, FLASH_HUB_FAMILY, &config, None,
                    |tensors, payload| {
                        let dit = crate::music_recipes::adapter::validate(tensors, payload)?;
                        Ok((kind, dit))
                    },
                ).unwrap();
                assert_eq!(format, kind);
                assert_eq!(slots, [slot]);
                assert!(model.is_none());
            }
        }
    }

    #[test]
    fn hub_flash_only_accepts_the_native_lm_and_dit_names_and_payload() {
        let config = HubConfig::default();
        for (module, slot) in [("blk.0.attn_q", "lm"), ("backbone.layer.1.gdn.qkv", "dit")] {
            for kind in ["lora", "dora", "lokr"] {
                let (mut tensors, payload) = flash_hub_fixture(module, kind);
                tensors.insert("__metadata__".into(), serde_json::json!({"format": format!("flash-{slot}-{kind}-v1")}));
                let policy = crate::music_recipes::flash_hub_header(&tensors, payload);
                let tensors = tensors.into_iter().collect::<serde_json::Map<_, _>>();
                let header = HubHeader { tensors: tensors.clone(), payload };
                let (weights, slots) = describe_hub_file(Ok(header), FLASH_HUB_FAMILY, &config, None);
                match policy {
                    Ok(result) => {
                        assert_eq!(result, (kind, slot == "dit"));
                        assert_eq!(weights.format.as_deref(), Some(kind));
                        assert!(weights.problem.is_none());
                        assert_eq!(slots, [slot]);
                    }
                    Err(error) => {
                        assert_ne!(kind, "lora");
                        assert!(error.to_string().contains("No Flash profile"), "{error}");
                        assert!(weights.problem.is_some() && slots.is_empty());
                    }
                }
                let short = HubHeader { tensors, payload: payload - 1 };
                let (truncated, slots) = describe_hub_file(Ok(short), FLASH_HUB_FAMILY, &config, None);
                assert!(truncated.problem.is_some() && slots.is_empty());
            }
        }
        // HoppouAI uses the external <layer>/<module>/A|B layout, while
        // LvW DiT applies its own LoRA hook rather than the native Flash layout.
        let mut hoppou = HubHeader { tensors: serde_json::Map::new(), payload: 16 };
        hoppou.tensors.insert("0/attn_q/A".into(), serde_json::json!({"dtype": "F32", "shape": [1, 2], "data_offsets": [0, 8]}));
        hoppou.tensors.insert("0/attn_q/B".into(), serde_json::json!({"dtype": "F32", "shape": [2, 1], "data_offsets": [8, 16]}));
        let lvw = hub_peft_fixture(&["backbone.layers.0.attn.q_proj"], 2048);
        for (repo, header) in [("HoppouAI", hoppou), ("LvW-Music-f4", lvw)] {
            let (weights, slots) = describe_hub_file(Ok(header), FLASH_HUB_FAMILY, &config, Some(true));
            assert!(weights.problem.is_some() && slots.is_empty(), "accepted {repo}");
        }
    }

    #[test]
    fn hub_ace_and_minimax_do_not_share_slots_or_infer_a_base_from_generic_keys() {
        let ace = crate::ace::ENGINE_ID;
        let minimax = crate::native_minimax::ENGINE_ID;
        let config = HubConfig::default();
        let ace_header = || hub_peft_fixture(&["decoder.layers.0.cross_attn.q_proj"], 2048);
        let minimax_header = || hub_peft_fixture(&[
            "language_model.model.layers.0.self_attn.q_proj",
            "diffusion_model.diffusion_transformer.transformer.layers.0.self_attn.to_qkv",
        ], 2048);
        let (weights, slots) = describe_hub_file(Ok(ace_header()), ace, &config, None);
        assert_eq!(weights.model.as_deref(), Some("2b"));
        assert_eq!(slots, ["dit"]);
        let (weights, slots) = describe_hub_file(Ok(minimax_header()), minimax, &config, None);
        assert!(weights.problem.is_none());
        assert_eq!(slots, ["lm", "dit"]);
        let mut unknown_base = hub_peft_fixture(&["model.layers.0.self_attn.q_proj"], 2048);
        unknown_base.tensors.insert("__metadata__".into(), serde_json::json!({"base_model": "Unknown/Audio-Base"}));
        for (header, family) in [(ace_header(), minimax), (minimax_header(), ace), (unknown_base, minimax)] {
            let (weights, slots) = describe_hub_file(Ok(header), family, &config, None);
            assert!(weights.problem.is_some() && slots.is_empty());
        }
    }

    #[test]
    fn hub_links_name_the_repository_and_the_file() {
        assert_eq!(hub_reference("monsterovich/yue2-steps-from-hell"), Some(("monsterovich/yue2-steps-from-hell".into(), None)));
        assert_eq!(
            hub_reference("https://huggingface.co/becausereasons/yue2-mltnt-militant-reggae/tree/main"),
            Some(("becausereasons/yue2-mltnt-militant-reggae".into(), None))
        );
        assert_eq!(
            hub_reference("https://huggingface.co/monsterovich/yue2-steps-from-hell/resolve/main/adapter-ar-195/lora.safetensors?download=true"),
            Some(("monsterovich/yue2-steps-from-hell".into(), Some("adapter-ar-195/lora.safetensors".into())))
        );
        assert_eq!(hub_reference("https://huggingface.co/datasets/a/b"), None);
        assert_eq!(hub_reference("not a link"), None);
        assert_eq!(hub_reference("../etc"), None);
    }

    #[test]
    fn hub_targets_are_separate_but_cancel_is_shared() {
        let temp = tempfile::tempdir().unwrap();
        let main = Arc::new(AdapterLibrary::new(temp.path(), crate::model_manager::ENGINE_ID));
        let flash_dir = temp.path().join("models/flash/adapters");
        let flash = main.hub_target(FLASH_HUB_FAMILY, Some(flash_dir.clone())).unwrap();
        assert_eq!(flash.root(), flash_dir);
        assert!(main.hub_target(FLASH_HUB_FAMILY, None).is_err());
        assert!(main.hub_target("../bad", None).is_err());
        for family in [crate::ace::ENGINE_ID, crate::native_minimax::ENGINE_ID] {
            let target = main.hub_target(family, None).unwrap();
            assert_eq!(target.root(), main.root().join(family));
            assert_eq!(target.engine, family);
            assert!(Arc::ptr_eq(&target.installing, &flash.installing));
        }
        assert!(!flash_dir.exists());
        main.downloader.cancel();
        assert!(flash.downloader.check_cancelled().is_err());
        for path in ["../a", "x//a", "x/./a", "x\\a", "x?y", "a#b", "x%2fa"] {
            assert!(!safe_hub_path(path));
        }
        assert!(safe_hub_path("группа/voice 1.safetensors"));
    }

    #[test]
    fn hub_adapter_ids_are_stable_and_tell_same_named_files_apart() {
        let ar = hub_adapter_id("monsterovich/yue2-steps-from-hell", "adapter-ar-195/lora.safetensors");
        let nar = hub_adapter_id("monsterovich/yue2-steps-from-hell", "adapter-nar-194/lora.safetensors");
        assert_ne!(ar, nar);
        assert_eq!(ar, hub_adapter_id("monsterovich/yue2-steps-from-hell", "adapter-ar-195/lora.safetensors"));
        assert!(ar.starts_with("hf-lora-"));
    }


    #[test]
    fn a_folder_of_loras_is_taken_without_a_copy() {
        let root = std::env::temp_dir().join(format!("adapters-{}", uuid::Uuid::now_v7()));
        let kept = root.join("comfyui").join("loras");
        let peft = kept.join("bossa").join("checkpoint");
        fs::create_dir_all(&peft).unwrap();
        fs::write(kept.join("metal.safetensors"), b"weights").unwrap();
        fs::write(kept.join("notes.txt"), b"not a lora").unwrap();
        fs::write(peft.join("adapter_config.json"), b"{}").unwrap();
        fs::write(peft.join("adapter_model.safetensors"), b"peft weights").unwrap();
        let found = found_in(&kept, 2).unwrap();
        let names: Vec<&str> = found.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["metal", "checkpoint"], "a loose file is one LoRA, a folder with adapter_config.json is one");
        assert_eq!(found[1].1.len(), 2, "the PEFT folder brings its config with its weights");
        assert!(found_in(&kept, 0).unwrap().iter().all(|(name, _)| name == "metal"), "subfolders are searched only as deep as asked");

        let library = AdapterLibrary::new(&root.join("data"), "yue2");
        let (meta, copied) = library.import_linked("metal", &found[0].1, &FolderTarget::YUE).unwrap();
        assert!(!copied, "the same drive takes a hard link");
        let linked = root.join("data").join("adapters").join(&meta.id).join("metal.safetensors");
        assert_eq!(fs::read(&linked).unwrap(), b"weights");
        fs::write(kept.join("metal.safetensors"), b"WEIGHTS").unwrap();
        assert_eq!(fs::read(&linked).unwrap(), b"WEIGHTS", "a link, not a copy: both names are one file");
        assert_eq!(library.imported_from(&found[0].1, &FolderTarget::YUE).map(|known| known.id), Some(meta.id), "the same folder taken again finds what it gave");
        assert!(library.imported_from(&found[1].1, &FolderTarget::YUE).is_none());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn folder_import_routes_manifests_and_tensor_names_to_the_right_library() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("Старый ACE-Step");
        let legacy = source.join("saved-lora");
        let peft = source.join("ace-peft");
        let minimax = source.join("minimax");
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir(&peft).unwrap();
        fs::create_dir(&minimax).unwrap();
        fs::write(legacy.join("adapter_config.json"), b"{}").unwrap();
        fs::write(legacy.join("saved-lora.SafeTensors"), b"fixture").unwrap();
        fs::write(legacy.join(META), serde_json::json!({
            "id": "saved-lora", "engine": crate::ace::ENGINE_ID, "name": "saved-lora", "model": "2b",
            "slots": ["dit"], "origin": {"type": "imported"}
        }).to_string()).unwrap();
        fs::write(minimax.join("model.safetensors"), b"fixture").unwrap();
        fs::write(minimax.join(META), serde_json::json!({
            "engine": crate::native_minimax::ENGINE_ID, "slots": ["lm"]
        }).to_string()).unwrap();
        fs::write(peft.join("adapter_config.json"),
            br#"{"base_model_name_or_path":"ACE-Step/acestep-v15-turbo"}"#).unwrap();
        let write_lora = |path: &Path, module: &str, width: usize| {
            crate::comfy_export::write(path, &BTreeMap::from([
                (format!("{module}.lora_A.weight"), crate::comfy_export::Tensor { shape: vec![1, width], data: vec![0.0; width] }),
                (format!("{module}.lora_B.weight"), crate::comfy_export::Tensor { shape: vec![width, 1], data: vec![0.0; width] }),
            ]), &BTreeMap::new()).unwrap();
        };
        write_lora(&source.join("planner.safetensors"), "yue2.blk.0.attn_q", 2048);
        write_lora(&source.join("xl.safetensors"), "base_model.model.layers.0.cross_attn.q_proj", 2560);
        write_lora(&peft.join("adapter_model.SAFETENSORS"), "base_model.model.layers.0.self_attn.q_proj", 2048);

        let library = AdapterLibrary::new(&root.path().join("data"), crate::model_manager::ENGINE_ID);
        let imported = library.import_folder(&source).unwrap();
        assert_eq!(imported.len(), 5);
        let entry = |name: &str| imported.iter().find(|entry| entry.name == name).unwrap();
        let yue = library.read_meta(&entry("planner").id).unwrap();
        assert_eq!(yue.engine, crate::model_manager::ENGINE_ID);
        assert!(yue.model.is_none());
        assert!(yue.slots.is_empty());
        assert!(!library.exists(&entry("saved-lora").id));

        let ace = AdapterLibrary::at(library.root().join(crate::ace::ENGINE_ID), crate::ace::ENGINE_ID);
        let base = ace.read_meta(&entry("saved-lora").id).unwrap();
        assert_eq!(base.engine, crate::ace::ENGINE_ID);
        assert_eq!(base.model.as_deref(), Some("2b"));
        assert_eq!(base.slots, ["dit"]);
        assert!(matches!(base.origin, Origin::Imported));
        assert!(ace.folder(&base.id).unwrap().join("saved-lora.safetensors").is_file());
        let xl = ace.read_meta(&entry("xl").id).unwrap();
        assert_eq!(xl.model.as_deref(), Some("xl"));
        assert_eq!(xl.slots, ["dit"]);
        assert!(ace.folder(&xl.id).unwrap().join("adapter_model.safetensors").is_file());
        let peft = ace.read_meta(&entry("ace-peft").id).unwrap();
        assert_eq!(peft.model.as_deref(), Some("2b"));
        assert!(ace.folder(&peft.id).unwrap().join("adapter_model.safetensors").is_file());
        assert!(legacy.join("saved-lora.SafeTensors").is_file());
        assert_eq!(peft.slots, ["dit"]);
        assert_eq!(ace.installed(None).len(), 3);

        let minimax = AdapterLibrary::at(library.root().join(crate::native_minimax::ENGINE_ID), crate::native_minimax::ENGINE_ID);
        assert_eq!(minimax.read_meta(&entry("minimax").id).unwrap().slots, ["lm"]);
        for repeated in library.import_folder(&source).unwrap() {
            assert_eq!(repeated.id, entry(&repeated.name).id);
            assert_eq!(repeated.already, Some(true));
        }
    }

    #[test]
    fn folder_import_rejects_unrecognized_weights_instead_of_recording_yue2() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("unrecognized");
        fs::create_dir(&source).unwrap();
        let library = AdapterLibrary::new(root.path(), crate::model_manager::ENGINE_ID);
        assert!(library.import_folder(&source).unwrap_err().to_string().contains("no LoRA adapter weights"));

        fs::write(source.join("junk.safetensors"), b"not a safetensors file").unwrap();
        let error = library.import_folder(&source).unwrap_err();
        assert!(format!("{error:#}").contains("unreadable LoRA weights"));

        let foreign = BTreeMap::from([(
            "foreign.layers.0.q_proj.lora_A.weight".to_owned(),
            crate::comfy_export::Tensor { shape: vec![1, 1], data: vec![0.0] },
        )]);
        crate::comfy_export::write(&source.join("other.safetensors"), &foreign, &BTreeMap::new()).unwrap();
        fs::remove_file(source.join("junk.safetensors")).unwrap();
        let error = library.import_folder(&source).unwrap_err();
        assert!(format!("{error:#}").contains("unrecognized LoRA model"));
        assert!(!library.root().exists());
    }

    fn library(label: &str) -> AdapterLibrary {
        let root = std::env::temp_dir().join(format!("adapters-test-{label}-{}", uuid::Uuid::now_v7().simple()));
        AdapterLibrary::new(&root, "yue2-cpp")
    }

    const ABC_SHA: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    const KAGGLE_FIXTURE: &str = "https://www.kaggle.com/api/v1/models/test/model/pyTorch/main/2/download/weights/main.safetensors";

    fn catalogue_fixture() -> CatalogFileFormat {
        serde_json::from_str(r#"{
            "version": 1,
            "adapters": [{
                "id": "fixture", "engine": "yue2-cpp", "kind": "other",
                "name": "Fixture", "description": "Test adapter", "scales": {"ar": 1},
                "files": [{
                    "url": "https://huggingface.co/test/repo/resolve/0000000000000000000000000000000000000000/main.safetensors",
                    "file": "main.safetensors", "bytes": 3
                }]
            }]
        }"#).unwrap()
    }

    #[test]
    fn catalogue_v1_accepts_size_only_and_rejects_malformed_sha256() {
        let mut fixture = catalogue_fixture();
        assert_eq!(fixture.adapters[0].files[0].sha256, None);
        assert!(fixture.validate().is_ok());
        let legacy = fixture.clone().into_index();
        let root = tempfile::tempdir().unwrap();
        let library = AdapterLibrary::new(root.path(), "yue2-cpp");
        let download = legacy.items[0].assets[0];
        let target = library.downloader.path_of(download.asset);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(&target, b"ab").unwrap();
        assert!(!library.downloader.is_selected_installed(download));
        fs::write(&target, b"abc").unwrap();
        assert!(library.downloader.is_selected_installed(download));

        for invalid in [String::new(), "a".repeat(63), "a".repeat(65), "g".repeat(64), ABC_SHA.to_uppercase()] {
            fixture.adapters[0].files[0].sha256 = Some(invalid);
            assert!(fixture.validate().unwrap_err().to_string().contains("fixture/main.safetensors"));
        }
        fixture.adapters[0].files[0].sha256 = Some(ABC_SHA.into());
        assert!(fixture.validate().is_ok());
    }

    #[test]
    fn remote_hub_family_requires_an_existing_reader_and_declared_bases() {
        let mut config: HubConfig = serde_json::from_value(serde_json::json!({
            "label":"Orchid", "adapter_format":"yue2-cpp", "bases":["studio/Orchid"]
        })).unwrap();
        assert_eq!(config.reader("orchid"), Some("yue2-cpp"));
        assert_eq!(config.reader("../other"), None);
        config.adapter_format = Some("../other".into());
        assert_eq!(config.reader("orchid"), None);
        config.adapter_format = Some("yue2-cpp".into());
        config.bases.clear();
        assert_eq!(config.reader("orchid"), None);
    }

    #[test]
    fn kaggle_catalogue_requires_a_public_versioned_file_size_and_sha256() {
        let mut fixture = catalogue_fixture();
        let file = &mut fixture.adapters[0].files[0];
        file.url = KAGGLE_FIXTURE.into();
        assert!(fixture.validate().unwrap_err().to_string().contains("missing Kaggle SHA-256"));
        fixture.adapters[0].files[0].sha256 = Some(ABC_SHA.into());
        fixture.validate().unwrap();

        for url in [
            KAGGLE_FIXTURE.replace("www.kaggle.com/", "www.kaggle.com.example.org/"),
            KAGGLE_FIXTURE.replace("www.kaggle.com/", "www.kaggle.com@example.org/"),
            KAGGLE_FIXTURE.replace("https:", "http:"),
            KAGGLE_FIXTURE.replace("/main/2/", "/main/latest/"),
            KAGGLE_FIXTURE.replace("/main/2/", "/main/0/"),
            KAGGLE_FIXTURE.replace("/weights/main.safetensors", ""),
            KAGGLE_FIXTURE.replace("weights/main.safetensors", "%2e%2e/main.safetensors"),
            KAGGLE_FIXTURE.replace("main.safetensors", "archive.zip"),
            KAGGLE_FIXTURE.replace("main.safetensors", "adapter_config.json"),
            format!("{KAGGLE_FIXTURE}?token=not-from-catalogue"),
        ] {
            fixture.adapters[0].files[0].url = url.clone();
            assert!(fixture.validate().is_err(), "accepted {url}");
        }
        fixture.adapters[0].files[0].url = KAGGLE_FIXTURE.into();
        fixture.adapters[0].files[0].bytes = 0;
        assert!(fixture.validate().is_err());
    }

    #[test]
    fn kaggle_catalogue_snapshot_supplies_new_cards_and_their_download_pins() {
        let temp = tempfile::tempdir().unwrap();
        let library = AdapterLibrary::new(temp.path(), "yue2-cpp");
        let mut next = catalogue_fixture();
        let previous = next.clone().into_index();
        let mut item = next.adapters[0].clone();
        item.id = "kaggle-addon".into();
        item.files[0].url = KAGGLE_FIXTURE.into();
        item.files[0].sha256 = Some(ABC_SHA.into());
        next.adapters.push(item);
        next.validate().unwrap();
        let next = next.into_index();
        let ids = vec!["kaggle-addon".into()];

        assert_eq!(library.offered_from(&previous)[0].sources, [CatalogueSource::HuggingFace]);
        assert!(library.plan_catalogue_install(&previous, &ids).is_err());
        let offered = library.offered_from(&next);
        let card = offered.iter().find(|card| card.id == "kaggle-addon").unwrap();
        assert_eq!(card.sources, [CatalogueSource::Kaggle]);
        assert_eq!(card.page.as_deref(), Some("https://www.kaggle.com/models/test/model/pyTorch/main/2"));

        let planned = library.plan_catalogue_install(&next, &ids).unwrap();
        let asset = planned[0].assets[0].check_adapter_pin().unwrap();
        assert_eq!(asset.asset.url, KAGGLE_FIXTURE);
        let staged = library.downloader.adapter_staging_path(asset);
        fs::create_dir_all(staged.parent().unwrap()).unwrap();
        fs::write(&staged, b"bad").unwrap();
        assert!(!library.publish_catalogue_adapter(&planned[0]).unwrap());
        fs::write(staged, b"abc").unwrap();
        assert!(library.publish_catalogue_adapter(&planned[0]).unwrap());
        assert!(library.offered_from(&next).iter().any(|card| card.id == "kaggle-addon" && card.installed));
    }

    #[test]
    fn catalogue_group_keeps_complete_adapters_and_preserves_an_incomplete_upgrade() {
        let root = tempfile::tempdir().unwrap();
        let library = AdapterLibrary::new(root.path(), "yue2-cpp");
        let mut data = catalogue_fixture();
        data.adapters[0].files[0].sha256 = Some(ABC_SHA.into());
        let mut upgrade = data.adapters[0].clone();
        upgrade.id = "upgrade".into();
        upgrade.files.push(CatalogFile {
            url: "https://huggingface.co/test/repo/resolve/0000000000000000000000000000000000000000/adapter_config.json".into(),
            file: "adapter_config.json".into(), bytes: 2, sha256: None,
        });
        data.adapters.push(upgrade);
        data.validate().unwrap();
        let snapshot = data.into_index();
        let planned: Vec<_> = snapshot.items.iter().map(|item| Planned {
            meta: library.catalog_meta(&item.entry), assets: item.assets.clone(),
        }).collect();
        let current = library.folder("upgrade").unwrap();
        fs::create_dir_all(&current).unwrap();
        fs::write(current.join("main.safetensors"), b"old").unwrap();
        fs::write(current.join("previous.safetensors"), b"previous").unwrap();
        fs::write(current.join("adapter_config.json"), b"old config").unwrap();
        fs::write(current.join("notes.txt"), b"keep").unwrap();
        let previous_meta = AdapterMeta { created_at: "earlier".into(), ..planned[1].meta.clone() };
        library.write_meta(&previous_meta).unwrap();
        let put_staged = |download, bytes: &[u8]| {
            let staged = library.downloader.adapter_staging_path(download);
            fs::create_dir_all(staged.parent().unwrap()).unwrap();
            fs::write(staged, bytes).unwrap();
        };
        put_staged(planned[0].assets[0], b"abc");
        put_staged(planned[1].assets[0], b"abc");
        put_staged(planned[1].assets[1], b"{");

        let (installed, failure) = library.finish_install(&planned, false, false);
        assert!(installed && failure.is_none());
        assert!(library.read_meta("fixture").is_some());
        assert_eq!(fs::read(library.root().join("fixture/main.safetensors")).unwrap(), b"abc");
        assert_eq!(library.read_meta("upgrade").unwrap().created_at, "earlier");
        assert_eq!(fs::read(current.join("main.safetensors")).unwrap(), b"old");
        assert_eq!(fs::read(current.join("adapter_config.json")).unwrap(), b"old config");
        assert!(current.join("previous.safetensors").is_file());

        put_staged(planned[1].assets[1], b"{}");
        assert!(library.publish_catalogue_adapter(&planned[1]).unwrap());
        assert_ne!(library.read_meta("upgrade").unwrap().created_at, "earlier");
        assert_eq!(fs::read(current.join("main.safetensors")).unwrap(), b"abc");
        assert_eq!(fs::read(current.join("adapter_config.json")).unwrap(), b"{}");
        assert_eq!(fs::read(current.join("notes.txt")).unwrap(), b"keep");
        assert!(!current.join("previous.safetensors").exists());
    }

    #[test]
    fn update_and_catalogue_replacement_share_the_mutation_lock_across_libraries() {
        use std::sync::mpsc;
        use std::time::Duration;

        let root = tempfile::tempdir().unwrap();
        let library = Arc::new(AdapterLibrary::new(root.path(), "yue2-cpp"));
        let publisher = AdapterLibrary::new(root.path(), "yue2-cpp");
        let mut data = catalogue_fixture();
        data.adapters[0].files[0].sha256 = Some(ABC_SHA.into());
        let snapshot = data.into_index();
        let item = &snapshot.items[0];
        let plan = Planned { meta: publisher.catalog_meta(&item.entry), assets: item.assets.clone() };
        let staged = publisher.downloader.adapter_staging_path(plan.assets[0]);
        fs::create_dir_all(staged.parent().unwrap()).unwrap();
        fs::write(staged, b"abc").unwrap();
        library.write_meta(&AdapterMeta {
            origin: Origin::Imported,
            slots: vec!["old".into()],
            range: Some([0.1, 0.2]),
            created_at: "earlier".into(),
            ..plan.meta.clone()
        }).unwrap();
        let folder = library.folder("fixture").unwrap();
        fs::write(folder.join("main.safetensors"), b"old").unwrap();
        fs::write(folder.join("notes.txt"), b"keep").unwrap();

        let timeout = Duration::from_secs(5);
        let (read, old_meta_read) = mpsc::channel();
        let (contended, publisher_blocked) = mpsc::channel();
        let (finished, done) = mpsc::channel();
        let editor = library.clone();
        let edited = finished.clone();
        let update = std::thread::spawn(move || {
            AFTER_META_READ.set(Some(Box::new(move || {
                read.send(()).unwrap();
                publisher_blocked.recv_timeout(timeout).expect("publication must contend with the metadata read");
            })));
            let patch = Patch { trigger: Some("edited".into()), ..Patch::default() };
            let meta = editor.update("fixture", patch).unwrap();
            assert_eq!(meta.created_at, "earlier");
            assert_eq!(meta.trigger.as_deref(), Some("edited"));
            edited.send(()).unwrap();
        });
        old_meta_read.recv_timeout(timeout).unwrap();
        let publish = std::thread::spawn(move || {
            ON_MUTATION_CONTENTION.set(Some(contended));
            assert!(publisher.publish_catalogue_adapter(&plan).unwrap());
            finished.send(()).unwrap();
        });
        done.recv_timeout(timeout).unwrap();
        done.recv_timeout(timeout).unwrap();
        update.join().unwrap();
        publish.join().unwrap();

        let meta = library.read_meta("fixture").unwrap();
        assert!(matches!(meta.origin, Origin::Catalog { catalog_id } if catalog_id == "fixture"));
        assert_eq!(meta.slots, ["ar"]);
        assert_eq!(meta.range, None);
        assert_ne!(meta.created_at, "earlier");
        assert_eq!(meta.trigger, None);
        assert_eq!(fs::read(folder.join("main.safetensors")).unwrap(), b"abc");
        assert_eq!(fs::read(folder.join("notes.txt")).unwrap(), b"keep");
    }

    #[test]
    fn failed_publication_restores_the_folder_and_releases_the_mutation_lock() {
        let root = tempfile::tempdir().unwrap();
        let library = AdapterLibrary::new(root.path(), "yue2-cpp");
        let snapshot = catalogue_fixture().into_index();
        let item = &snapshot.items[0];
        let plan = Planned { meta: library.catalog_meta(&item.entry), assets: item.assets.clone() };
        let staged = library.downloader.adapter_staging_path(plan.assets[0]);
        fs::create_dir_all(staged.parent().unwrap()).unwrap();
        fs::write(staged, b"abc").unwrap();
        library.write_meta(&plan.meta).unwrap();
        let folder = library.folder("fixture").unwrap();
        fs::create_dir(folder.join("main.safetensors")).unwrap();
        fs::write(folder.join("notes.txt"), b"keep").unwrap();

        let (finished, done) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let error = library.publish_catalogue_adapter(&plan).unwrap_err();
            assert!(error.to_string().contains("would be overwritten"));
            assert!(folder.join("main.safetensors").is_dir());
            assert_eq!(fs::read(folder.join("notes.txt")).unwrap(), b"keep");
            assert!(library.update("missing", Patch::default()).is_err());
            assert!(library.remove("missing").is_err());
            with_adapter_mutation(|| library.remove_locked("fixture")).unwrap();
            assert!(!folder.exists());
            finished.send(()).unwrap();
        });
        done.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
        worker.join().unwrap();
    }

    #[test]
    fn a_fresh_catalogue_adapter_creates_its_library_only_when_ready() {
        let root = tempfile::tempdir().unwrap();
        let library = AdapterLibrary::new(root.path(), "yue2-cpp");
        let snapshot = catalogue_fixture().into_index();
        let item = &snapshot.items[0];
        let staged = library.downloader.adapter_staging_path(item.assets[0]);
        let plan = Planned { meta: library.catalog_meta(&item.entry), assets: item.assets.clone() };
        fs::create_dir_all(staged.parent().unwrap()).unwrap();
        fs::write(&staged, b"ab").unwrap();
        assert!(!library.publish_catalogue_adapter(&plan).unwrap());
        assert!(!library.root().exists());

        fs::write(&staged, b"abc").unwrap();
        assert!(library.publish_catalogue_adapter(&plan).unwrap());
        assert_eq!(fs::read(library.root().join("fixture/main.safetensors")).unwrap(), b"abc");
        assert!(library.read_meta("fixture").is_some());
        assert!(!staged.exists());
    }

    #[tokio::test]
    async fn cancelled_catalogue_request_does_not_publish_even_when_its_files_are_ready() {
        let root = tempfile::tempdir().unwrap();
        let library = Arc::new(AdapterLibrary::new(root.path(), "yue2-cpp"));
        let snapshot = catalogue_fixture().into_index();
        let item = &snapshot.items[0];
        let staged = library.downloader.adapter_staging_path(item.assets[0]);
        assert!(!staged.starts_with(library.root()), "the engine only scans the adapter root");
        fs::create_dir_all(staged.parent().unwrap()).unwrap();
        fs::write(&staged, b"abc").unwrap();
        let plan = Planned { meta: library.catalog_meta(&item.entry), assets: item.assets.clone() };
        let current = library.folder("fixture").unwrap();
        fs::create_dir_all(&current).unwrap();
        fs::write(current.join("main.safetensors"), b"old weights").unwrap();
        fs::write(current.join("former.safetensors"), b"keep").unwrap();
        library.write_meta(&AdapterMeta { created_at: "earlier".into(), ..plan.meta.clone() }).unwrap();
        library.start(vec![plan]).unwrap();
        library.downloader.cancel();
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while !library.installing().is_empty() {
                tokio::task::yield_now().await;
            }
        }).await.unwrap();

        assert!(staged.is_file());
        assert_eq!(fs::read(current.join("main.safetensors")).unwrap(), b"old weights");
        assert_eq!(fs::read(current.join("former.safetensors")).unwrap(), b"keep");
        assert_eq!(library.read_meta("fixture").unwrap().created_at, "earlier");
        let progress = library.downloader.active_for(SCOPE).await.unwrap();
        assert!(progress.done);
        assert_eq!(progress.error.as_deref(), Some("cancelled"));
    }

    #[test]
    fn hub_finds_untagged_loras_but_not_tokenizers_or_base_models() {
        let data: CatalogFileFormat = serde_json::from_str(include_str!("../../../config/adapter-catalog.json")).unwrap();
        let config = &data.hub["yue2-cpp"];
        assert!(config.search.iter().any(|s| s == "yue2"));
        let repo = "pduncan/YuE2_Deathmetalv1_lora";
        assert!(config.accepts_repo(repo, &["region:us"], true, &["metal".into()]));
        assert!(!config.accepts_repo(repo, &[], true, &["jazz".into()]));
        assert!(!config.accepts_repo("m-a-p/YuE2-3B", &[], true, &[]));
        for by_name in [true, false] {
            assert!(!config.accepts_repo("Mothersuperior/yue2-mothersuperior-realaudio-tokenizer-v4",
                &["yue2", "lora", "tokenizer"], by_name, &[]));
        }
    }

    #[test]
    fn hub_direct_bases_are_family_specific_and_full_models_are_not_adapters() {
        let snapshot = hub_catalog();
        assert_eq!(snapshot.hub.len(), 4);
        for (family, base) in [
            (crate::model_manager::ENGINE_ID, "m-a-p/YuE2-3B"),
            (crate::ace::ENGINE_ID, "ACE-Step/Ace-Step1.5"),
            (crate::ace::ENGINE_ID, "ACE-Music/Ace-Step1.5"),
            (crate::native_minimax::ENGINE_ID, "MiniMaxAI/MiniMax-Music3"),
            (FLASH_HUB_FAMILY, "ACE-Music/ACE-Music-V1-Flash"),
        ] {
            let direct = format!("base_model:{base}");
            let adapter = format!("base_model:adapter:{base}");
            let finetune = format!("base_model:finetune:{base}");
            for (known, config) in &snapshot.hub {
                assert_eq!(config.accepts_repo("someone/style", &[&direct, &adapter], false, &[]), known == family);
                assert!(!config.accepts_repo("someone/a-lora-merge", &[&direct, &finetune, "lora"], false, &[]));
                assert!(!config.accepts_repo("someone/full-checkpoint", &[&direct, &finetune], false, &[]));
            }
        }
        let ace = &snapshot.hub[crate::ace::ENGINE_ID];
        assert!(ace.accepts_repo("someone/ace-step-raga-lora", &[], true, &["raga".into()]));
        assert!(!ace.accepts_repo("someone/ace-step-raga-lora", &["base_model:Other/Unsupported"], true, &[]));
        let flash = &snapshot.hub[FLASH_HUB_FAMILY];
        assert!(flash.accepts_repo("someone/ACE-Music-v1-Flash-LM-LoRA", &[], true, &[]));
        assert!(!ace.accepts_repo("someone/ACE-Music-v1-Flash-LM-LoRA", &[], true, &[]));
    }

    #[test]
    fn the_catalogue_is_complete_and_pinned() {
        let snapshot = catalog();
        let entries = &snapshot.items;
        assert!(entries.len() > 10);
        for item in entries {
            let entry = &item.entry;
            assert!(!entry.files.is_empty(), "{} has no files", entry.id);
            assert!(!entry.scales.is_empty(), "{} starts at no strength", entry.id);
            for file in &entry.files {
                assert!(file.url.contains("/resolve/") && !file.url.contains("/resolve/main/"), "{} is not pinned", file.url);
                assert!(file.bytes > 0);
                assert!(file.file.ends_with(".safetensors") || file.file == "adapter_config.json", "{} is not an adapter file", file.file);
            }
            assert!(entry.files.iter().any(|file| file.file.ends_with(".safetensors")), "{} has no weights", entry.id);
            // a model with several sizes names the one each adapter fits
            let families = music_engine::model::MODEL_FAMILIES;
            assert!(families.is_empty() || families.iter().any(|(name, _)| entry.model.as_deref() == Some(*name)), "{} names no model size", entry.id);
            if let Text::Localized(names) = &entry.name {
                for lang in ["en", "ru", "zh", "ja", "ko", "pt"] {
                    assert!(names.contains_key(lang), "{} has no {lang} name", entry.id);
                }
            }
            // a curated entry is described in every interface language
            let Text::Localized(descriptions) = &entry.description else { panic!("{} is not described per language", entry.id) };
            for lang in ["en", "ru", "zh", "ja", "ko", "pt"] {
                assert!(descriptions.get(lang).is_some_and(|text| !text.trim().is_empty()), "{} has no {lang} description", entry.id);
            }
        }
        let mut ids: Vec<&str> = entries.iter().map(|item| item.entry.id.as_str()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), entries.len(), "catalogue ids repeat");
    }

    #[test]
    fn two_imports_named_alike_keep_independent_weights() {
        let root = tempfile::tempdir().unwrap();
        let library = AdapterLibrary::new(root.path(), "yue2");
        let upload = |bytes| library.import("voice", vec![("voice.safetensors".into(), vec![bytes])], Origin::Imported).unwrap();
        let a = upload(1);
        let b = upload(2);
        assert_ne!(a.id, b.id);
        assert_eq!(fs::read(library.root().join(a.id).join("voice.safetensors")).unwrap(), [1]);
        assert_eq!(fs::read(library.root().join(b.id).join("voice.safetensors")).unwrap(), [2]);
    }

    #[test]
    fn same_size_and_timestamp_do_not_merge_different_checkpoint_weights() {
        let root = tempfile::tempdir().unwrap();
        let library = AdapterLibrary::new(root.path(), "yue2");
        let a = root.path().join("voice.safetensors");
        let folder = root.path().join("other");
        fs::create_dir(&folder).unwrap();
        let b = folder.join("voice.safetensors");
        fs::write(&a, [1]).unwrap();
        fs::write(&b, [2]).unwrap();
        let stamp = a.metadata().unwrap().modified().unwrap();
        fs::File::options().write(true).open(&b).unwrap().set_modified(stamp).unwrap();
        library.import_linked("voice", std::slice::from_ref(&a), &FolderTarget::YUE).unwrap();
        assert!(library.imported_from(std::slice::from_ref(&b), &FolderTarget::YUE).is_none());
        assert!(library.import_linked("collision", &[a.clone(), b.clone()], &FolderTarget::YUE).is_err());
        assert_eq!(fs::read(&a).unwrap(), [1]);
        assert_eq!(fs::read(&b).unwrap(), [2]);
        assert_eq!(fs::read_dir(library.root()).unwrap().count(), 1);
    }

    #[test]
    fn an_import_is_listed_patched_and_removed() {
        let library = library("import");
        let meta = library
            .import(
                "My Voice!",
                vec![
                    ("voice.safetensors".into(), b"weights".to_vec()),
                    ("lora.json".into(), br#"{"trigger":"sv_me"}"#.to_vec()),
                    ("notes.txt".into(), b"ignored".to_vec()),
                ],
                Origin::Imported,
            )
            .unwrap();
        assert!(meta.id.starts_with("my-voice-"));
        assert_eq!(meta.trigger.as_deref(), Some("sv_me"));
        assert!(library.root().join(&meta.id).join("voice.safetensors").is_file());
        assert!(!library.root().join(&meta.id).join("notes.txt").exists());

        let mut views = BTreeMap::new();
        views.insert(meta.id.clone(), EngineView { slots: vec!["ar".into()], trigger: None, error: None });
        let listed = library.installed(Some(&views));
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].meta.slots, vec!["ar".to_string()]);
        // remembered for when the engine is not there to ask
        assert_eq!(library.installed(None)[0].meta.slots, vec!["ar".to_string()]);

        let patched = library.update(&meta.id, Patch { name: Some("Voice".into()), trigger: Some(String::new()), scales: None }).unwrap();
        assert!(matches!(patched.name, Text::Plain(ref name) if name == "Voice"));
        assert_eq!(patched.trigger, None);

        library.remove(&meta.id).unwrap();
        assert!(library.installed(None).is_empty());
        let _ = fs::remove_dir_all(library.root().parent().unwrap());
    }

    #[test]
    fn a_catalogue_update_leaves_only_the_new_weights() {
        let library = library("update");
        let snapshot = catalog();
        let item = snapshot.items.iter().find(|item| item.entry.id == "yue2-slider-metal").expect("the metal slider is catalogued");
        let plan = Planned { meta: library.catalog_meta(&item.entry), assets: item.assets.clone() };
        let folder = library.root().join("yue2-slider-metal");
        fs::create_dir_all(&folder).unwrap();
        let new_file = item.assets[0].asset.relative_path.rsplit('/').next().unwrap();
        fs::write(folder.join("metal_distilled_refined_rank8.safetensors"), b"old").unwrap();
        fs::write(folder.join(new_file), b"new").unwrap();
        fs::write(folder.join("adapter.json"), b"{}").unwrap();

        library.drop_replaced_weights(&plan).unwrap();

        assert!(!folder.join("metal_distilled_refined_rank8.safetensors").exists());
        assert!(folder.join(new_file).is_file());
        assert!(folder.join("adapter.json").is_file());
        let _ = fs::remove_dir_all(library.root().parent().unwrap());
    }

    #[test]
    fn an_import_without_weights_is_refused_and_ids_cannot_escape() {
        let library = library("refuse");
        assert!(library.import("x", vec![("a.txt".into(), vec![1])], Origin::Imported).is_err());
        assert!(library.folder("../escape").is_err());
        assert!(library.folder("..").is_err());
        assert!(library.remove("missing").is_err());
    }

    #[test]
    fn engine_views_read_the_props_list() {
        let props = serde_json::json!({ "adapters": [
            { "name": "a", "ok": true, "ar": true, "nar": false, "trigger": "t" },
            { "name": "b", "ok": false, "ar": false, "nar": false, "error": "no key" },
        ]});
        let views = engine_views(&props, &["ar", "nar"]);
        assert_eq!(views["a"].slots, vec!["ar".to_string()]);
        assert_eq!(views["a"].trigger.as_deref(), Some("t"));
        assert_eq!(views["b"].error.as_deref(), Some("no key"));
    }

    #[test]
    fn a_trained_trigger_is_sent_inside_the_trained_sentence_once() {
        let sentence = "nrmn, in the style of nrmn. synth pop, male vocal";
        assert_eq!(upstream_style("nrmn, synth pop, male vocal", "nrmn"), sentence);
        assert_eq!(upstream_style("synth pop,  male\nvocal", "nrmn"), sentence);
        assert_eq!(upstream_style(sentence, "nrmn"), sentence);
        assert_eq!(upstream_style("NRMN, In The Style Of NRMN. synth pop, male vocal", "nrmn"), sentence);
        assert_eq!(upstream_style("nrmn, ", "nrmn"), "nrmn");
        assert_eq!(upstream_style("", "nrmn"), "nrmn");
        assert_eq!(upstream_style("synth pop", " "), "synth pop");
        assert_eq!(upstream_style("феофан, рок", "феофан"), "феофан, in the style of феофан. рок");
        assert!(opens_with("nrmn, synth pop", "nrmn") && opens_with(sentence, "nrmn") && !opens_with("synth pop, nrmn", "nrmn"));
    }

    #[test]
    fn the_trained_sentence_is_read_from_the_weights() {
        let library = library("sentence");
        let folder = library.root.join("trained");
        fs::create_dir_all(&folder).unwrap();
        let header = br#"{"__metadata__":{"trigger":"nrmn","style_template":"upstream"}}"#;
        let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
        bytes.extend_from_slice(header);
        fs::write(folder.join("native-nar.safetensors"), bytes).unwrap();
        assert!(library.trained_in_sentence("trained"));
        assert!(!library.trained_in_sentence("missing"));
    }
}
