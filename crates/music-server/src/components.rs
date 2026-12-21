//! The component catalogue: one JSON file listing every file the studio downloads (engines,
//! runtimes, model weights) and the model sets each engine offers, signed with the studio's
//! own updater key. New weights, a moved address or a new set are published by changing this
//! file (`scripts/publish-components.ps1`), without a studio release.
//!
//! The signed copy built into this binary is the starting point; the newest verified copy
//! downloaded from the studio's site replaces it, and an older one is never accepted.

use crate::downloads::{Asset, AssetKind};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, RwLock};

/// The minisign keys the studio's updater already trusts (`desktop/src-tauri/tauri.conf.json`).
/// A new key is added here in a release signed with the old one, before catalogues move to it.
const PUBLIC_KEYS: &[&str] = &["RWQqzubo1F9uGuZI4bU3aVssDQdhaF2CslTB/RwL7ScrRiVnOQQOjddd"];
/// The program a catalogue is for: the same key signs other studios' files.
const PRODUCT: &str = "yue2-studio";
/// Where the catalogue is published, tried in order. The `1` is the format: a change older studios
/// cannot read is published under `2/`, and `1/` keeps being served for them.
const URLS: &[&str] = &[
    "https://timoncool.github.io/YuE2-Studio/components/1/components.json",
    "https://raw.githubusercontent.com/timoncool/YuE2-Studio/main/docs/components/1/components.json",
];
const FORMAT: &str = "1";
const FILE: &str = "components.json";
const SIGNATURE: &str = "components.json.sig";
const SNAPSHOT: &str = "components.snapshot";
const PREVIOUS_SNAPSHOT: &str = "components.previous.snapshot";
const CHANNEL_OFFLINE: &str = "component_channel_offline";
const CHANNEL_REPAIRED: &str = "component_channel_repaired";
const CHANNEL_STALE: &str = "component_channel_stale";
const LIMIT: usize = 4 * 1024 * 1024;
const REFRESH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
const BUILT_IN: &[u8] = include_bytes!("../../../docs/components/1/components.json");
const BUILT_IN_SIGNATURE: &[u8] = include_bytes!("../../../docs/components/1/components.json.sig");

#[derive(Debug, Clone, Deserialize, Serialize)]
pub(crate) struct FileEntry {
    pub label: String,
    pub kind: AssetKind,
    pub url: String,
    pub bytes: u64,
    pub sha256: String,
    /// Where the file lands, relative to the root of the part of the studio that uses it.
    pub path: String,
    #[serde(default)]
    pub unzip_into: Option<String>,
    #[serde(default)]
    pub marker: Option<String>,
    #[serde(default)]
    pub pick: Vec<String>,
    #[serde(default)]
    pub vram_gb: Option<u32>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub mirrors: Vec<String>,
    /// What the file is to its engine, where the engine tells its files apart (`backbone`, `vae`, ...).
    #[serde(default)]
    pub part: Option<String>,
    /// SHA-256 of files inside an archive, by name: what a pick takes out, and what an
    /// unpacked archive must still hold to count as installed.
    #[serde(default)]
    pub contents: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub(crate) struct ModelSet {
    pub id: String,
    /// The set's name by language code.
    pub label: BTreeMap<String, String>,
    /// Video memory the set needs to run, in gigabytes; 0 where it is not measured yet.
    #[serde(default)]
    pub vram_gb: f64,
    /// What the set needs besides memory, such as `cuda13`.
    #[serde(default)]
    pub requires: Vec<String>,
    /// A variant for particular cards or for comparison, offered under "all variants" rather than among the main
    /// choices.
    #[serde(default)]
    pub advanced: bool,
    /// File ids by the role the engine gives them (`dit`, `lm`, ...).
    pub roles: BTreeMap<String, String>,
    /// Optional versioned, declarative music profile. Unknown schemas are ignored
    /// independently, so an older client can still use the rest of this snapshot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recipe: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Catalogue {
    pub product: String,
    pub sequence: u64,
    pub published: String,
    pub files: BTreeMap<String, FileEntry>,
    pub sets: BTreeMap<String, Vec<ModelSet>>,
    /// The native engine builds by platform, checked by `native_music_runtime` when they are read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub engines: Option<serde_json::Value>,
    /// The RVC voice catalogue, checked by `rvc_catalog` when it is read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voices: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adapter_catalog: Option<crate::adapters::CatalogFileFormat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub community_models: Option<crate::community::CatalogFile>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub training_schemas: Option<serde_json::Value>,
    /// Entries this studio cannot use (an unknown kind, a set without a role it needs), left out.
    #[serde(skip)]
    pub skipped: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct State {
    pub sequence: u64,
    pub pending_sequence: Option<u64>,
    pub pending_changes: Vec<String>,
    pub published: String,
    /// Where the catalogue in use came from: `built-in` or `downloaded`.
    pub source: &'static str,
    pub built_in_sequence: u64,
    pub files: usize,
    pub sets: usize,
    /// Entries of the catalogue in use this studio left out, and why.
    pub skipped: Vec<String>,
    /// When the published catalogue was last read, in seconds since 1970.
    pub checked_at: Option<i64>,
    /// The address it was read from.
    pub checked_url: Option<&'static str>,
    /// Why the last refresh did not replace it, when it did not.
    pub refresh_error: Option<String>,
    /// The kind of that failure, for the window's words.
    pub refresh_problem: Option<RefreshProblem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<&'static str>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RefreshProblem {
    /// No address answered: offline, refused, timed out.
    Unreachable,
    /// No address supplied a catalogue at least as recent as the one in use.
    NotFound,
    /// A catalogue came but was not taken: its signature or contents did not verify.
    Rejected,
}

fn problem_of(error: &anyhow::Error) -> RefreshProblem {
    match error.chain().find_map(|cause| cause.downcast_ref::<reqwest::Error>()) {
        Some(http) if http.status() == Some(reqwest::StatusCode::NOT_FOUND) => RefreshProblem::NotFound,
        Some(_) => RefreshProblem::Unreachable,
        None => RefreshProblem::Rejected,
    }
}

fn worst(problems: &[RefreshProblem]) -> RefreshProblem {
    if problems.iter().all(|problem| *problem == RefreshProblem::NotFound) {
        RefreshProblem::NotFound
    } else if problems.contains(&RefreshProblem::Unreachable) {
        RefreshProblem::Unreachable
    } else {
        RefreshProblem::Rejected
    }
}

struct Loaded {
    community: std::sync::OnceLock<&'static [crate::community::Model]>,
    adapters: std::sync::OnceLock<Arc<crate::adapters::AdapterIndex>>,
    catalogue: Catalogue,
    source: &'static str,
    assets: Mutex<HashMap<String, &'static Asset>>,
    shas: Mutex<HashMap<String, &'static str>>,
    contents: Mutex<HashMap<String, &'static [(&'static str, &'static str)]>>,
}

#[derive(Clone, Copy)]
pub(crate) struct AssetPin {
    pub sha256: &'static str,
    pub bytes: u64,
}

// The leaked URL's allocation identifies the file even when its Asset is copied or the
// catalogue is replaced. Equal URL text can name different files in different snapshots.
static ASSET_PINS: LazyLock<Mutex<HashMap<(usize, usize), AssetPin>>> = LazyLock::new(Mutex::default);
type ArchiveContents = &'static [(&'static str, &'static str)];
static ASSET_CONTENTS: LazyLock<Mutex<HashMap<(usize, usize), ArchiveContents>>> = LazyLock::new(Mutex::default);

pub(crate) fn register_pin(url: &'static str, pin: AssetPin) {
    ASSET_PINS.lock().expect("component asset pins").insert((url.as_ptr() as usize, url.len()), pin);
}

pub(crate) fn asset_pin(url: &str) -> Option<AssetPin> {
    ASSET_PINS.lock().expect("component asset pins").get(&(url.as_ptr() as usize, url.len())).copied()
}

pub(crate) fn asset_contents(url: &str) -> Option<ArchiveContents> {
    ASSET_CONTENTS.lock().expect("component asset contents").get(&(url.as_ptr() as usize, url.len())).copied()
}

#[derive(Clone)]
pub(crate) struct ModelSets {
    loaded: Arc<Loaded>,
    engine: &'static str,
}

impl ModelSets {
    #[cfg(test)]
    pub(crate) fn fixture(engine: &'static str, mut table: serde_json::Value) -> Self {
        table["product"] = serde_json::json!(PRODUCT);
        table["sequence"] = serde_json::json!(123);
        table["published"] = serde_json::json!("2026-12-14");
        let catalogue = parse(&serde_json::to_vec(&table).unwrap()).unwrap();
        assert!(catalogue.skipped.is_empty(), "{:?}", catalogue.skipped);
        Self { loaded: Loaded::new(catalogue, "fixture"), engine }
    }
    pub(crate) fn asset(&self, id: &str) -> Result<&'static Asset> {
        self.loaded.asset(id)?.with_context(|| format!("Missing catalogue component {id}"))
    }

    pub(crate) fn sequence(&self) -> u64 {
        self.loaded.catalogue.sequence
    }

    pub(crate) fn same_snapshot(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.loaded, &other.loaded)
    }

    pub(crate) fn sets(&self) -> Result<&[ModelSet]> {
        self.loaded.catalogue.sets.get(self.engine).map(Vec::as_slice)
            .with_context(|| format!("the component catalogue has no model sets for {}", self.engine))
    }

    pub(crate) fn role_file(&self, set: &ModelSet, role: &str) -> Result<&FileEntry> {
        let id = set.roles.get(role)
            .with_context(|| format!("model set {}/{} has no role {role}", self.engine, set.id))?;
        entry(&self.loaded.catalogue, id)
            .with_context(|| format!("model set {}/{} has no file {id} for {role}", self.engine, set.id))
    }
}

impl Loaded {
    fn new(catalogue: Catalogue, source: &'static str) -> Arc<Self> {
        Arc::new(Self { catalogue, source, community: Default::default(), adapters: Default::default(), assets: Default::default(), shas: Default::default(), contents: Default::default() })
    }

    fn community_models(&self) -> Option<&'static [crate::community::Model]> {
        let data = self.catalogue.community_models.as_ref()?;
        Some(*self.community.get_or_init(|| data.clone().into_models()))
    }

    fn adapter_index(&self) -> Option<Arc<crate::adapters::AdapterIndex>> {
        let data = self.catalogue.adapter_catalog.as_ref()?;
        Some(self.adapters.get_or_init(|| Arc::new(data.clone().into_index())).clone())
    }

    fn asset(&self, id: &str) -> Result<Option<&'static Asset>> {
        let mut assets = self.assets.lock().expect("component catalogue assets");
        if let Some(&asset) = assets.get(id) {
            return Ok(Some(asset));
        }
        let Some(file) = entry(&self.catalogue, id) else { return Ok(None) };
        ensure!(valid_sha256(&file.sha256), "catalogue file {id} has no valid SHA-256");
        let pick: Vec<&'static str> = file.pick.iter().map(|name| leak(name)).collect();
        let asset: &'static Asset = Box::leak(Box::new(Asset {
            id: leak(id),
            label: leak(&file.label),
            kind: file.kind,
            url: leak(&file.url),
            relative_path: leak(&file.path),
            bytes: file.bytes,
            unzip_into: file.unzip_into.as_deref().map(leak),
            marker: leak(file.marker.as_deref().unwrap_or("")),
            pick: Box::leak(pick.into_boxed_slice()),
            vram_gb: file.vram_gb,
            note: leak(&file.note),
        }));
        let pin = AssetPin { sha256: leak(&file.sha256.to_ascii_lowercase()), bytes: file.bytes };
        if !file.contents.is_empty() {
            let contents: Vec<_> = file.contents.iter()
                .map(|(name, sha)| (leak(name), leak(&sha.to_ascii_lowercase())))
                .collect();
            let key = (asset.url.as_ptr() as usize, asset.url.len());
            ASSET_CONTENTS.lock().expect("component asset contents")
                .insert(key, Box::leak(contents.into_boxed_slice()));
        }
        register_pin(asset.url, pin);
        assets.insert(id.to_owned(), asset);
        Ok(Some(asset))
    }
}

static CATALOGUES: CatalogueStore = CatalogueStore::new();

#[derive(Debug)]
struct ChannelOffline;

impl std::fmt::Display for ChannelOffline {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("The component channel is offline; a fresh catalogue could not be downloaded.")
    }
}

impl std::error::Error for ChannelOffline {}

#[derive(Debug)]
struct StaleCatalogue(String);

impl std::fmt::Display for StaleCatalogue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for StaleCatalogue {}

fn refresh_error_code(error: &anyhow::Error) -> Option<&'static str> {
    if error.is::<ChannelOffline>() {
        Some(CHANNEL_OFFLINE)
    } else if error.is::<StaleCatalogue>() {
        Some(CHANNEL_STALE)
    } else {
        None
    }
}

fn leak(text: &str) -> &'static str {
    Box::leak(text.to_owned().into_boxed_str())
}

fn valid_sha256(sha: &str) -> bool {
    sha.len() == 64 && sha.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// The roles each engine's sets must fill for this studio to load them.
fn required_roles(engine: &str) -> &'static [&'static str] {
    match engine {
        crate::ace::ENGINE_ID => &crate::ace::ROLES,
        crate::native_minimax::ENGINE_ID => &crate::native_minimax::ROLES,
        crate::model_manager::ENGINE_ID => &crate::model_manager::ROLES,
        _ => &[],
    }
}

/// Checks the signature, then reads what this studio understands. A file or set it cannot use
/// is left out and named in `skipped`, so a catalogue made for a newer studio still loads; the
/// publishing script holds every entry to the full rules before signing.
fn verify(json: &[u8], signature: &[u8]) -> Result<Catalogue> {
    verify_with_keys(json, signature, PUBLIC_KEYS)
}

fn verify_with_keys(json: &[u8], signature: &[u8], keys: &[&str]) -> Result<Catalogue> {
    use base64::Engine;
    ensure!(json.len() <= LIMIT, "the component catalogue is larger than {LIMIT} bytes");
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(signature.trim_ascii())
        .context("the component catalogue signature is not base64")?;
    let text = std::str::from_utf8(&decoded).context("the component catalogue signature is not text")?;
    let signature = minisign_verify::Signature::decode(text).context("read the component catalogue signature")?;
    let signed = keys.iter().any(|key| {
        minisign_verify::PublicKey::from_base64(key).is_ok_and(|key| key.verify(json, &signature, false).is_ok())
    });
    ensure!(signed, "the component catalogue signature does not match");
    parse(json)
}

fn parse(json: &[u8]) -> Result<Catalogue> {
    #[derive(Deserialize)]
    struct Raw {
        product: String,
        sequence: u64,
        published: String,
        #[serde(default)]
        files: BTreeMap<String, serde_json::Value>,
        #[serde(default)]
        sets: BTreeMap<String, Vec<serde_json::Value>>,
        #[serde(default)]
        voices: Option<serde_json::Value>,
        #[serde(default)]
        adapter_catalog: Option<crate::adapters::CatalogFileFormat>,
        #[serde(default)]
        community_models: Option<crate::community::CatalogFile>,
        #[serde(default)]
        training_schemas: Option<serde_json::Value>,
        #[serde(default)]
        engines: Option<serde_json::Value>,
    }
    let raw: Raw = serde_json::from_slice(json).context("read the component catalogue")?;
    ensure!(raw.product == PRODUCT, "the component catalogue is for {}, not {PRODUCT}", raw.product);
    let mut skipped = Vec::new();
    let mut files = BTreeMap::new();
    for (id, value) in raw.files {
        let file = match serde_json::from_value::<FileEntry>(value) {
            Ok(file) => file,
            Err(error) => {
                skipped.push(format!("file {id}: {error}"));
                continue;
            }
        };
        if !file.url.starts_with("https://") {
            skipped.push(format!("file {id}: not served over HTTPS"));
        } else if ![&file.sha256].into_iter().chain(file.contents.values()).all(|sha| valid_sha256(sha)) {
            skipped.push(format!("file {id}: no SHA-256"));
        } else {
            files.insert(id, file);
        }
    }
    let mut sets = BTreeMap::new();
    for (engine, values) in raw.sets {
        let mut usable = Vec::new();
        for value in values {
            let set = match serde_json::from_value::<ModelSet>(value) {
                Ok(set) => set,
                Err(error) => {
                    skipped.push(format!("set {engine}: {error}"));
                    continue;
                }
            };
            let missing_role = required_roles(&engine).iter().find(|role| !set.roles.contains_key(**role));
            let unknown_file = set.roles.values().find(|file| !files.contains_key(*file));
            if let Some(role) = missing_role {
                skipped.push(format!("set {engine}/{}: no {role}", set.id));
            } else if let Some(file) = unknown_file {
                skipped.push(format!("set {engine}/{}: file {file} is not usable", set.id));
            } else if engine == crate::hotstep_cover::ENGINE && set.roles.is_empty() {
                skipped.push(format!("set {engine}/{}: no model files", set.id));
            } else if !set.label.contains_key("en") {
                skipped.push(format!("set {engine}/{}: no English name", set.id));
            } else if let Err(error) = crate::music_recipes::validate_set(&engine, &set) {
                skipped.push(format!("recipe {engine}/{}: {error}", set.id));
            } else {
                usable.push(set);
            }
        }
        sets.insert(engine, usable);
    }
    if let Some(data) = &raw.adapter_catalog {
        data.validate()?;
    }
    if let Some(data) = &raw.community_models {
        data.validate()?;
    }
    let training_schemas = raw.training_schemas.filter(|data| {
        if crate::training::valid_catalogue(data) {
            return true;
        }
        skipped.push("training_schemas: unsupported or ambiguous trainer definitions".into());
        false
    });
    Ok(Catalogue { product: raw.product, sequence: raw.sequence, published: raw.published, files, sets, engines: raw.engines, voices: raw.voices, adapter_catalog: raw.adapter_catalog, community_models: raw.community_models, training_schemas, skipped })
}

pub(crate) fn training_schemas() -> Option<serde_json::Value> {
    current().catalogue.training_schemas.clone()
}

/// The signed copy built into this binary.
fn built_in() -> Arc<Loaded> {
    static BUILT: std::sync::OnceLock<Arc<Loaded>> = std::sync::OnceLock::new();
    BUILT.get_or_init(|| {
        Loaded::new(verify(BUILT_IN, BUILT_IN_SIGNATURE).expect("the built-in component catalogue is signed"), "built-in")
    }).clone()
}

struct CatalogueStore {
    pending: Mutex<Option<Pending>>,
    current: RwLock<Option<Arc<Loaded>>>,
    publication: tokio::sync::Mutex<()>,
    checked: Mutex<Option<(i64, &'static str)>>,
    refresh_status: Mutex<RefreshStatus>,
}

#[derive(Clone)]
struct Pending {
    sequence: u64,
    changes: Vec<String>,
    json: axum::body::Bytes,
    signature: axum::body::Bytes,
}

#[derive(Debug, PartialEq, Eq)]
enum Publication {
    Published,
    Current,
    Stale { accepted: u64 },
}

struct RefreshStatus {
    repair_pending: bool,
    problem: Option<(RefreshProblem, String)>,
    code: Option<&'static str>,
}

impl CatalogueStore {
    const fn new() -> Self {
        Self {
            pending: Mutex::new(None),
            current: RwLock::new(None),
            publication: tokio::sync::Mutex::const_new(()),
            checked: Mutex::new(None),
            refresh_status: Mutex::new(RefreshStatus { repair_pending: false, problem: None, code: None }),
        }
    }

    fn current(&self) -> Arc<Loaded> {
        self.current.read().expect("component catalogue lock").clone().unwrap_or_else(built_in)
    }

    fn model_sets(&self, engine: &'static str) -> Result<ModelSets> {
        let loaded = [self.current(), built_in()].into_iter()
            .find(|loaded| loaded.catalogue.sets.get(engine).is_some_and(|sets| !sets.is_empty()))
            .with_context(|| format!("the component catalogue has no model sets for {engine}"))?;
        Ok(ModelSets { loaded, engine })
    }

    fn hotstep_set_files(&self, id: &str) -> Result<Vec<(&'static Asset, &'static str)>> {
        for loaded in [self.current(), built_in()] {
            let set = loaded.catalogue.sets.get(crate::hotstep_cover::ENGINE)
                .and_then(|sets| sets.iter().find(|set| set.id == id));
            if let Some(set) = set {
                return set.roles.values().map(|file| {
                    let asset = loaded.asset(file)?
                        .with_context(|| format!("The HOT-Step set '{id}' has no usable file '{file}'."))?;
                    let pin = asset_pin(asset.url)
                        .with_context(|| format!("The HOT-Step set '{id}' has no SHA-256 for '{file}'."))?;
                    Ok((asset, pin.sha256))
                }).collect();
            }
        }
        bail!("The HOT-Step set '{id}' is unavailable in both the current and built-in component catalogues.")
    }

    fn install(&self, catalogue: Catalogue) {
        for entry in &catalogue.skipped {
            crate::studio_log!("[components] left out of catalogue {}: {entry}", catalogue.sequence);
        }
        *self.current.write().expect("component catalogue lock") = Some(Loaded::new(catalogue, "downloaded"));
    }

    fn load_cached(&self, dir: &Path, retired_channel: &Path) -> Result<()> {
        let catalogue = match read_snapshot(&dir.join(SNAPSHOT))? {
            Some((catalogue, _)) => Some(catalogue),
            None => {
                // The retired TUF layout is not a trust source for the current catalogue.
                self.refresh_status.lock().expect("component refresh status").repair_pending =
                    dir.try_exists()? || retired_channel.try_exists()?;
                match read_snapshot(&dir.join(PREVIOUS_SNAPSHOT))? {
                    Some((catalogue, _)) => Some(catalogue),
                    None => read_legacy_pair(dir)?,
                }
            }
        };
        if let Some(catalogue) = catalogue.filter(|catalogue| catalogue.sequence >= self.current().catalogue.sequence) {
            self.install(catalogue);
        }
        Ok(())
    }

    fn refresh_failed(&self, problem: RefreshProblem, error: anyhow::Error) -> Result<()> {
        let mut status = self.refresh_status.lock().expect("component refresh status");
        if problem == RefreshProblem::Unreachable {
            status.problem = Some((problem, ChannelOffline.to_string()));
            status.code = Some(CHANNEL_OFFLINE);
            if status.repair_pending && self.current().source == "downloaded" {
                crate::studio_log!("[components] {CHANNEL_OFFLINE}: using the last verified catalogue");
                return Ok(());
            }
            return Err(ChannelOffline.into());
        }
        status.problem = Some((problem, format!("{error:#}")));
        status.code = refresh_error_code(&error);
        Err(error)
    }

    async fn publish(
        &self,
        json: &[u8],
        signature: &[u8],
        catalogue: Catalogue,
        directory: impl FnOnce() -> Result<PathBuf>,
    ) -> Result<Publication> {
        let _publication = self.publication.lock().await;
        let accepted = self.current().catalogue.sequence;
        if catalogue.sequence < accepted {
            return Ok(Publication::Stale { accepted });
        }
        let repair_pending = self.refresh_status.lock().expect("component refresh status").repair_pending;
        let changed = catalogue.sequence > accepted || repair_pending;
        if changed {
            let dir = directory()?;
            std::fs::create_dir_all(&dir)?;
            let next = stage_snapshot(&dir, json, signature)?;
            let path = dir.join(SNAPSHOT);
            if let Some((_, bytes)) = read_snapshot(&path)? {
                let (previous_json, previous_signature) = snapshot_parts(&bytes)?;
                stage_snapshot(&dir, previous_json, previous_signature)?.persist(dir.join(PREVIOUS_SNAPSHOT))?;
            }
            next.persist(path)?;
            self.install(catalogue);
        }
        let mut status = self.refresh_status.lock().expect("component refresh status");
        status.repair_pending = false;
        status.problem = None;
        if repair_pending {
            status.code = Some(CHANNEL_REPAIRED);
            crate::studio_log!("[components] {CHANNEL_REPAIRED}: rebuilt the verified catalogue cache");
        } else if status.code != Some(CHANNEL_REPAIRED) {
            status.code = None;
        }
        Ok(if changed { Publication::Published } else { Publication::Current })
    }

    fn pending_sequence(&self) -> Option<u64> {
        let active = self.current().catalogue.sequence;
        self.pending.lock().unwrap().as_ref().map(|p| p.sequence).filter(|seq| *seq > active)
    }

    async fn accept(&self, sequence: u64, directory: impl FnOnce() -> Result<PathBuf>) -> Result<()> {
        let pending = self.pending.lock().unwrap().as_ref().filter(|p| p.sequence == sequence)
            .cloned().context("Check the available catalogue version again.")?;
        let verified = verify(&pending.json, &pending.signature)?;
        ensure!(verified.sequence == sequence, "Different catalogue version");
        let result = self.publish(&pending.json, &pending.signature, verified, directory).await?;
        ensure!(!matches!(result, Publication::Stale { .. }), "An older catalogue cannot replace this version");
        self.pending.lock().unwrap().take_if(|p| p.sequence == sequence);
        Ok(())
    }

    async fn refresh_from<F>(
        &self,
        urls: &[&'static str],
        read: impl Fn(&'static str) -> F,
        directory: impl Fn() -> Result<PathBuf>,
    ) -> Result<()>
    where
        F: Future<Output = Result<(axum::body::Bytes, axum::body::Bytes, Catalogue)>>,
    {
        let mut failures = Vec::new();
        let mut problems = Vec::new();
        let mut checked = None;
        let mut current = None;
        let mut stale = false;
        for &url in urls {
            let (json, signature, catalogue) = match tokio::time::timeout(REFRESH_TIMEOUT, read(url)).await {
                Ok(Ok(read)) => read,
                Ok(Err(error)) => {
                    problems.push(problem_of(&error));
                    failures.push(format!("{url}: {error:#}"));
                    continue;
                }
                Err(_) => {
                    problems.push(RefreshProblem::Unreachable);
                    failures.push(format!("{url}: no answer in {} s", REFRESH_TIMEOUT.as_secs()));
                    continue;
                }
            };
            let attempt = (chrono::Utc::now().timestamp(), url);
            checked.get_or_insert(attempt);
            let sequence = catalogue.sequence;
            // Checking for updates (including the periodic watcher and RVC)
            // never activates a new engine or a new form on the user's behalf.
            // A same-version repair still uses the normal publication path.
            if sequence > self.current().catalogue.sequence {
                {
                    let mut pending = self.pending.lock().unwrap();
                    if pending.as_ref().is_none_or(|p| p.sequence < sequence) {
                        let before = self.current();
                        let changes = catalogue_changes(&before.catalogue, &catalogue);
                        *pending = Some(Pending { sequence, changes, json, signature });
                    }
                }
                *self.checked.lock().unwrap() = Some(attempt);
                let mut status = self.refresh_status.lock().unwrap();
                status.problem = None;
                status.code = None;
                return Ok(());
            }
            match self.publish(&json, &signature, catalogue, &directory).await {
                Ok(Publication::Published) => {
                    *self.checked.lock().expect("component check") = Some(attempt);
                    return Ok(());
                }
                Ok(Publication::Current) => {
                    current.get_or_insert(attempt);
                }
                Ok(Publication::Stale { accepted }) => {
                    stale = true;
                    failures.push(format!("{url}: the published component catalogue {sequence} is older than the one in use ({accepted})"));
                }
                Err(error) => {
                    *self.checked.lock().expect("component check") = Some(attempt);
                    return self.refresh_failed(RefreshProblem::Rejected, error);
                }
            }
        }
        if let Some(attempt) = current.or(checked) {
            *self.checked.lock().expect("component check") = Some(attempt);
        }
        if current.is_some() {
            return Ok(());
        }
        let message = format!("the component catalogue could not be read: {}", failures.join("; "));
        if stale {
            return self.refresh_failed(RefreshProblem::NotFound, StaleCatalogue(message).into());
        }
        self.refresh_failed(worst(&problems), anyhow::Error::msg(message))
    }
}

fn current() -> Arc<Loaded> {
    CATALOGUES.current()
}

/// The entry for `id` on this platform: `id@windows`, `id@linux` or `id@macos` where the
/// file differs by platform, else `id` itself. The studio keeps calling it `id`.
fn entry<'a>(catalogue: &'a Catalogue, id: &str) -> Option<&'a FileEntry> {
    catalogue.files.get(&format!("{id}@{}", std::env::consts::OS)).or_else(|| catalogue.files.get(id))
}

/// The catalogue in use first, then the one built in: an id a newer catalogue dropped still
/// resolves for the code of this studio that asks for it.
fn both() -> [Arc<Loaded>; 2] {
    [current(), built_in()]
}

/// The file with this id, as a download the studio's downloader understands.
pub(crate) fn asset(id: &str) -> Result<&'static Asset> {
    for loaded in both() {
        if let Some(asset) = loaded.asset(id)? {
            return Ok(asset);
        }
    }
    bail!("the component catalogue {} has no file {id}", sequence())
}


/// The catalogue ids this build of the studio downloads by name. Each is in the built-in
/// catalogue (a test holds it to that), so `required` cannot miss.
pub(crate) const REQUIRED: &[&str] = &[
    "engine-cuda-cublas", "engine-cuda12-cublas",
    "engine-cuda-cudart-linux", "engine-cuda-cublas-linux", "engine-cuda12-cudart-linux", "engine-cuda12-cublas-linux",
    "crisperwhisper-turbo", "crisperwhisper-turbo-license", "crisperwhisper-turbo-readme", "crisperwhisper-turbo-added-tokens",
    "crisperwhisper-turbo-config", "crisperwhisper-turbo-generation-config", "crisperwhisper-turbo-merges",
    "crisperwhisper-turbo-normalizer", "crisperwhisper-turbo-preprocessor-config", "crisperwhisper-turbo-special-tokens-map",
    "crisperwhisper-turbo-tokenizer", "crisperwhisper-turbo-tokenizer-config", "crisperwhisper-turbo-vocab",
    "parakeet-tdt-int8", "parakeet-ultra-int8", "onnxruntime",
    "gemma-4-e4b-q4_0", "gemma-4-12b-q4_0", "gemma-4-12b-q5_k_m", "gemma-4-12b-q6_k", "gemma-4-12b-q8_0",
    "llama-cuda", "llama-cuda-runtime", "llama-cuda12", "llama-cuda12-runtime", "llama-vulkan", "llama-cpu",
    "htdemucs-6s", "roformer", "apollo", "rvc-f16",
    "yue2-convrot-base", "yue2-vae-encoder", "yue2-semantic-tokenizer", "yue2-sheetsage", "yue2-lyric-aligner",
    "moss-audio", "moss-lm", "moss-lm-q4", "beat-this", "ruach-rs-tw-2.0x0.75", "ruach-rs-fw-2.4x0.75", "ruach-rs-ftw-4.6b", "ruach-rs-ftw-4.6b-v2",
    "muscriptor-small-config", "muscriptor-small-model", "muscriptor-medium-config", "muscriptor-medium-model",
    "muscriptor-large-config", "muscriptor-large-model", "rosvot",
];

/// A file this build downloads by id: one of `REQUIRED`.
/// A small immutable pack lives as long as the download tasks using it. Only
/// replace the cached slice when the signed snapshot actually changes.
pub(crate) struct Pack(std::sync::Mutex<Option<(Arc<Loaded>, &'static [Asset])>>);

impl Pack {
    pub(crate) const fn new() -> Self { Self(std::sync::Mutex::new(None)) }

    pub(crate) fn get(&self, assemble: impl FnOnce(&dyn Fn(&str) -> &'static Asset) -> Vec<Asset>) -> &'static [Asset] {
        let mut saved = self.0.lock().expect("component pack");
        let loaded = current();
        if let Some((old, files)) = saved.as_ref() && Arc::ptr_eq(old, &loaded) { return files; }
        let resolve = |id: &str| {
            debug_assert!(REQUIRED.contains(&id), "{id} is not in components::REQUIRED");
            loaded.asset(id).ok().flatten().or_else(|| built_in().asset(id).ok().flatten()).expect("required component")
        };
        let pack: &'static [Asset] = Box::leak(assemble(&resolve).into_boxed_slice());
        *saved = Some((loaded, pack));
        pack
    }
}

pub(crate) fn required(id: &str) -> &'static Asset {
    debug_assert!(REQUIRED.contains(&id), "{id} is not in components::REQUIRED");
    asset(id).unwrap_or_else(|error| panic!("{error:#}"))
}

/// The pinned SHA-256 of a catalogue file, by any of its addresses.
pub(crate) fn sha256(url: &str) -> Option<&'static str> {
    if let Some(pin) = asset_pin(url) {
        return Some(pin.sha256);
    }
    both().into_iter().find_map(|loaded| {
        let mut shas = loaded.shas.lock().expect("component catalogue hashes");
        if let Some(sha) = shas.get(url) {
            return Some(*sha);
        }
        let file = loaded.catalogue.files.values()
            .find(|file| file.url == url || file.mirrors.iter().any(|mirror| mirror == url))?;
        let sha = leak(&file.sha256);
        shas.insert(url.to_owned(), sha);
        Some(sha)
    })
}

pub(crate) fn mirrors(url: &str) -> Vec<String> {
    both().into_iter()
        .find_map(|loaded| loaded.catalogue.files.values().find(|file| file.url == url).map(|file| file.mirrors.clone()))
        .unwrap_or_default()
}


/// The files inside the archive at `url` with their SHA-256, as the catalogue lists them.
pub(crate) fn contents(url: &str) -> Option<&'static [(&'static str, &'static str)]> {
    both().into_iter().find_map(|loaded| {
        let mut cache = loaded.contents.lock().expect("component catalogue contents");
        if let Some(list) = cache.get(url) {
            return Some(*list);
        }
        let file = loaded.catalogue.files.values().find(|file| file.url == url && !file.contents.is_empty())?;
        let list: Vec<(&'static str, &'static str)> = file.contents.iter().map(|(name, sha)| (leak(name), leak(sha))).collect();
        let list: &'static [(&'static str, &'static str)] = Box::leak(list.into_boxed_slice());
        cache.insert(url.to_owned(), list);
        Some(list)
    })
}

pub(crate) fn sets(engine: &str) -> Vec<ModelSet> {
    both().into_iter()
        .find_map(|loaded| loaded.catalogue.sets.get(engine).filter(|sets| !sets.is_empty()).cloned())
        .unwrap_or_default()
}

pub(crate) fn model_sets(engine: &'static str) -> Result<ModelSets> {
    CATALOGUES.model_sets(engine)
}

/// Every file of a set with its pinned SHA-256; none when the catalogue has no such set.
pub(crate) fn set_files(engine: &str, set: &str) -> Option<Vec<(&'static Asset, &'static str)>> {
    let loaded = both().into_iter()
        .find(|loaded| loaded.catalogue.sets.get(engine).is_some_and(|sets| !sets.is_empty()))?;
    let set = loaded.catalogue.sets.get(engine)?.iter().find(|candidate| candidate.id == set)?;
    set.roles.values().map(|id| {
        let asset = loaded.asset(id).ok()??;
        Some((asset, asset_pin(asset.url)?.sha256))
    }).collect()
}

pub(crate) fn hotstep_set_files(id: &str) -> Result<Vec<(&'static Asset, &'static str)>> {
    CATALOGUES.hotstep_set_files(id)
}


/// The files of the catalogue in use whose id starts with `prefix`, by id.
pub(crate) fn files_under(prefix: &str) -> Vec<(String, FileEntry)> {
    current().catalogue.files.range(prefix.to_owned()..).take_while(|(id, _)| id.starts_with(prefix)).map(|(id, file)| (id.clone(), file.clone())).collect()
}


pub(crate) fn community_models() -> Option<&'static [crate::community::Model]> {
    both().into_iter().find_map(|loaded| loaded.community_models())
}

pub(crate) fn adapter_index() -> Option<Arc<crate::adapters::AdapterIndex>> {
    both().into_iter().find_map(|loaded| loaded.adapter_index())
}

/// The RVC voice catalogue in use, as JSON.
pub(crate) fn voices() -> Option<String> {
    both().into_iter().find_map(|loaded| loaded.catalogue.voices.as_ref().map(serde_json::Value::to_string))
}

/// The RVC voice catalogue built into this binary, as JSON.
pub(crate) fn built_in_voices() -> String {
    built_in().catalogue.voices.as_ref().map(serde_json::Value::to_string).unwrap_or_default()
}


/// The native engine builds of the catalogue in use, as JSON, with its sequence.
pub(crate) fn engines() -> Option<(u64, String)> {
    both().into_iter().find_map(|loaded| loaded.catalogue.engines.as_ref().map(|engines| (loaded.catalogue.sequence, engines.to_string())))
}

pub(crate) fn sequence() -> u64 {
    current().catalogue.sequence
}

pub(crate) fn pending_sequence() -> Option<u64> {
    CATALOGUES.pending_sequence()
}

fn catalogue_changes(before: &Catalogue, after: &Catalogue) -> Vec<String> {
    let changed = |id: &str| before.files.get(id).map(|f| &f.sha256) != after.files.get(id).map(|f| &f.sha256);
    let mut labels = std::collections::BTreeSet::new();
    for (engine, sets) in &after.sets {
        for set in sets {
            let old = before.sets.get(engine).and_then(|items| items.iter().find(|s| s.id == set.id));
            let recipe = set.recipe.as_ref();
            let runtime = recipe.and_then(|r| r["runtimes"].as_object()).into_iter().flat_map(|r| r.values())
                .filter_map(|ids| ids.as_array()).flatten().filter_map(|id| id.as_str()).any(changed);
            if runtime || set.roles.values().any(|id| changed(id))
                || old.is_none_or(|s| s.recipe != set.recipe || s.roles != set.roles || s.label != set.label) {
                let title = recipe.and_then(|r| r["title"].as_str()).unwrap_or(&set.label["en"]);
                let name = recipe.and_then(|r| r["engine_title"].as_str()).unwrap_or(engine);
                labels.insert(format!("{title} · {name}"));
            }
        }
    }
    for (engine, sets) in &before.sets {
        for set in sets {
            if after.sets.get(engine).is_some_and(|items| items.iter().any(|s| s.id == set.id)) {
                continue;
            }
            let recipe = set.recipe.as_ref();
            let title = recipe.and_then(|r| r["title"].as_str()).unwrap_or(&set.label["en"]);
            let name = recipe.and_then(|r| r["engine_title"].as_str()).unwrap_or(engine);
            labels.insert(format!("− {title} · {name}"));
        }
    }
    if before.voices != after.voices { labels.insert("RVC".into()); }
    if serde_json::to_value(&before.community_models).ok() != serde_json::to_value(&after.community_models).ok() {
        labels.insert("Community".into());
    }
    // An explicitly empty section offers the same trainers as an absent
    // section. A skipped section is already removed by parse().
    fn trainer_rows(catalogue: &Catalogue) -> Option<&[serde_json::Value]> {
        catalogue.training_schemas.as_ref()?.as_array().filter(|rows| !rows.is_empty()).map(Vec::as_slice)
    }
    if trainer_rows(before) != trainer_rows(after) { labels.insert("Training".into()); }
    if serde_json::to_value(&before.adapter_catalog).ok() != serde_json::to_value(&after.adapter_catalog).ok() {
        labels.insert("LoRA".into());
    }
    if before.engines != after.engines { labels.insert("Runtime".into()); }
    labels.into_iter().collect()
}

pub(crate) fn state() -> State {
    let loaded = current();
    let (pending_sequence, pending_changes) = CATALOGUES.pending.lock().unwrap().as_ref()
        .filter(|p| p.sequence > loaded.catalogue.sequence)
        .map(|p| (Some(p.sequence), p.changes.clone())).unwrap_or_default();
    let checked = *CATALOGUES.checked.lock().expect("component check");
    let refresh = CATALOGUES.refresh_status.lock().expect("component refresh status");
    State {
        pending_sequence,
        pending_changes,
        sequence: loaded.catalogue.sequence,
        published: loaded.catalogue.published.clone(),
        source: loaded.source,
        built_in_sequence: built_in().catalogue.sequence,
        files: loaded.catalogue.files.len(),
        sets: loaded.catalogue.sets.values().map(Vec::len).sum(),
        skipped: loaded.catalogue.skipped.clone(),
        checked_at: checked.map(|(at, _)| at),
        checked_url: checked.map(|(_, url)| url),
        refresh_error: refresh.problem.as_ref().map(|(_, text)| text.clone()),
        refresh_problem: refresh.problem.as_ref().map(|(problem, _)| *problem),
        code: refresh.code,
    }
}

fn cache_dir(root: &Path) -> PathBuf {
    root.join("components").join(FORMAT)
}

fn stage_snapshot(dir: &Path, json: &[u8], signature: &[u8]) -> Result<tempfile::NamedTempFile> {
    // The verified signature is base64, so a newline can delimit it without changing the signed JSON.
    let mut next = tempfile::NamedTempFile::new_in(dir)?;
    next.write_all(signature.trim_ascii())?;
    next.write_all(b"\n")?;
    next.write_all(json)?;
    next.as_file().sync_all()?;
    Ok(next)
}

fn snapshot_parts(bytes: &[u8]) -> Result<(&[u8], &[u8])> {
    let mut parts = bytes.splitn(2, |byte| *byte == b'\n');
    let signature = parts.next().context("the cached catalogue has no signature")?;
    let json = parts.next().context("the cached catalogue has no JSON")?;
    Ok((json, signature))
}

fn read_snapshot(path: &Path) -> Result<Option<(Catalogue, Vec<u8>)>> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    match snapshot_parts(&bytes).and_then(|(json, signature)| verify(json, signature)) {
        Ok(catalogue) => Ok(Some((catalogue, bytes))),
        Err(error) => {
            crate::studio_log!("[components] rejected cached snapshot {}: {error:#}", path.display());
            Ok(None)
        }
    }
}

fn read_legacy_pair(dir: &Path) -> Result<Option<Catalogue>> {
    // An existing installation may only have the old cache pair. Refreshes never write it.
    let json = match std::fs::read(dir.join(FILE)) {
        Ok(json) => json,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let signature = match std::fs::read(dir.join(SIGNATURE)) {
        Ok(signature) => signature,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            crate::studio_log!("[components] rejected the cached catalogue pair: signature is missing");
            return Ok(None);
        }
        Err(error) => return Err(error.into()),
    };
    match verify(&json, &signature) {
        Ok(catalogue) => Ok(Some(catalogue)),
        Err(error) => {
            crate::studio_log!("[components] rejected the cached catalogue pair: {error:#}");
            Ok(None)
        }
    }
}

/// Use the newest verified catalogue on this computer: the one downloaded last, when it is
/// newer than the one built in. A downloaded copy that does not verify is reported and skipped.
pub(crate) fn load_downloaded() {
    let result = crate::studio_data_root().context("missing studio data folder").and_then(|root| {
        CATALOGUES.load_cached(&cache_dir(&root), &root.join("component-channel"))
    });
    if let Err(error) = result {
        crate::studio_log!("The downloaded component catalogue was rejected: {error:#}");
        CATALOGUES.refresh_status.lock().expect("component refresh status").problem =
            Some((RefreshProblem::Rejected, format!("{error:#}")));
    }
}

/// Download the published catalogue, check its signature and keep it when it is newer.
/// The addresses are tried in order until a verified catalogue advances the sequence or repairs the cache.
async fn fetch_signed(http: &reqwest::Client, url: &str) -> Result<(axum::body::Bytes, axum::body::Bytes, Catalogue)> {
    let fetch = |url: String| async move {
        let response = http.get(&url).header("Cache-Control", "no-cache").send().await
            .with_context(|| format!("download {url}"))?.error_for_status()?;
        let bytes = response.bytes().await?;
        ensure!(bytes.len() <= LIMIT, "{url} is larger than {LIMIT} bytes");
        anyhow::Ok(bytes)
    };
    let json = fetch(url.to_owned()).await?;
    let signature = fetch(format!("{url}.sig")).await?;
    let catalogue = verify(&json, &signature)?;
    Ok((json, signature, catalogue))
}

pub(crate) async fn refresh(http: &reqwest::Client) -> Result<State> {
    let read = |url: &'static str| fetch_signed(http, url);
    let directory = || crate::studio_data_root().map(|root| cache_dir(&root)).context("missing studio data folder");
    CATALOGUES.refresh_from(URLS, read, directory).await?;
    Ok(state())
}


/// Checks for a newer published catalogue at startup and once a day after.
pub(crate) async fn watch() {
    let mut every = tokio::time::interval(std::time::Duration::from_secs(24 * 3600));
    loop {
        every.tick().await;
        if let Err(error) = refresh(&crate::net::download_client()).await {
            crate::studio_log!("[ERROR] the component catalogue was not refreshed: {error:#}");
        }
    }
}


pub(crate) fn sweep_retired(data_root: &Path) {
    if data_root.join("component-channel").is_dir() {
        crate::studio_log!("[components] the retired channel is not used; its files and installed packages were left in place");
    }
}

pub(crate) async fn status() -> axum::Json<State> {
    axum::Json(state())
}

pub(crate) async fn apply_pending(axum::extract::Path(sequence): axum::extract::Path<u64>)
    -> Result<axum::Json<State>, (axum::http::StatusCode, axum::Json<crate::ApiError>)> {
    CATALOGUES.accept(sequence, || crate::studio_data_root().map(|root| cache_dir(&root))
        .context("missing studio data folder")).await
        .map_err(|e| crate::api_error(axum::http::StatusCode::CONFLICT, format!("{e:#}")))?;
    Ok(axum::Json(state()))
}

pub(crate) async fn refresh_now() -> Result<axum::Json<State>, (axum::http::StatusCode, axum::Json<crate::ApiError>)> {
    refresh(&crate::net::download_client())
        .await
        .map(axum::Json)
        .map_err(|error| {
            let code = refresh_error_code(&error);
            let error = format!("{error:#}");
            (axum::http::StatusCode::BAD_GATEWAY, axum::Json(crate::ApiError { error, code }))
        })
}

#[cfg(all(test, windows))]
#[path = "recipe_release.rs"]
mod recipe_release;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_model_set_labels_cover_all_window_languages() -> Result<()> {
        #[derive(Deserialize)]
        struct SourceCatalogue {
            #[serde(default)]
            sets: BTreeMap<String, Vec<serde_json::Value>>,
        }

        let source_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../distribution/components-src");
        for entry in std::fs::read_dir(source_dir)? {
            let path = entry?.path();
            if !path.extension().is_some_and(|ext| ext == "json") {
                continue;
            }
            let catalogue: SourceCatalogue = serde_json::from_reader(std::fs::File::open(&path)?)
                .with_context(|| format!("read component source {}", path.display()))?;
            for (engine, sets) in catalogue.sets {
                for set in sets {
                    let Some(label) = set.get("label") else {
                        continue;
                    };
                    for language in ["en", "ru", "zh", "ja", "ko", "pt", "hu", "de"] {
                        assert!(
                            label[language].as_str().is_some_and(|text| !text.trim().is_empty()),
                            "{}: {engine}/{} has no nonempty label for {language}",
                            path.display(),
                            set["id"],
                        );
                    }
                }
            }
        }
        Ok(())
    }

    #[test]
    fn hotstep_recovers_only_the_set_skipped_by_a_refresh() -> Result<()> {
        let store = CatalogueStore::new();
        let cover = store.hotstep_set_files("mulacover")?;
        let sa3 = store.hotstep_set_files("stable-audio-3")?;
        let mut replacement = built_in().catalogue.clone();
        replacement.sequence += 1;
        let sets = replacement.sets.get_mut(crate::hotstep_cover::ENGINE).unwrap();
        let cover_set = sets.iter_mut().find(|set| set.id == "mulacover").unwrap();
        cover_set.roles.insert("unknown-role".into(), "missing-file".into());
        let new_sha = "a".repeat(64);
        for (asset, _) in cover.iter().chain(&sa3) {
            let file = replacement.files.get_mut(asset.id).unwrap();
            file.bytes += 1;
            file.sha256.clone_from(&new_sha);
        }
        let refreshed = parse(&serde_json::to_vec(&replacement)?)?;
        assert!(refreshed.skipped.iter().any(|entry| entry.contains("set hotstep/mulacover:")));
        assert!(refreshed.sets[crate::hotstep_cover::ENGINE].iter().any(|set| set.id == "stable-audio-3"));
        store.install(refreshed);

        let recovered = store.hotstep_set_files("mulacover")?;
        assert_eq!(recovered.len(), cover.len());
        for ((actual, sha), (expected, expected_sha)) in recovered.into_iter().zip(cover) {
            assert!(std::ptr::eq(actual, expected));
            assert_eq!(sha, expected_sha);
        }
        let refreshed = store.hotstep_set_files("stable-audio-3")?;
        assert_eq!(refreshed.len(), sa3.len());
        for ((actual, sha), (previous, _)) in refreshed.into_iter().zip(sa3) {
            assert_eq!(actual.id, previous.id);
            assert_eq!(actual.bytes, previous.bytes + 1);
            assert_eq!(sha, new_sha.as_str());
        }
        Ok(())
    }

    #[test]
    fn hotstep_names_a_set_missing_from_both_catalogues() {
        let store = CatalogueStore::new();
        store.install(built_in().catalogue.clone());
        let error = store.hotstep_set_files("unknown-pack").unwrap_err();
        assert_eq!(
            error.to_string(),
            "The HOT-Step set 'unknown-pack' is unavailable in both the current and built-in component catalogues.",
        );
    }

    #[test]
    fn native_profile_role_files_stay_with_their_sets_during_refresh() -> Result<()> {
        for (engine, role) in [(crate::ace::ENGINE_ID, "dit"), (crate::native_minimax::ENGINE_ID, "lm")] {
            let store = CatalogueStore::new();
            let mut replacement = built_in().catalogue.clone();
            let mut original = replacement.clone();
            let set = &mut original.sets.get_mut(engine).unwrap()[0];
            let new_id = set.roles.insert(role.into(), "retired-model".into()).unwrap();
            let mut retired_file = original.files[&new_id].clone();
            retired_file.path = "models/retired.gguf".into();
            original.files.insert("retired-model".into(), retired_file);
            store.install(original);

            let snapshot = store.model_sets(engine)?;
            let set = &snapshot.sets()?[0];
            replacement.sequence += 1;
            store.install(replacement);

            assert!(!store.current().catalogue.files.contains_key("retired-model"));
            assert_eq!(snapshot.role_file(set, role)?.path, "models/retired.gguf");
            let refreshed = store.model_sets(engine)?;
            assert!(!snapshot.same_snapshot(&refreshed));
            assert!(refreshed.role_file(set, role).unwrap_err().to_string().contains("retired-model"));
            assert_ne!(refreshed.role_file(&refreshed.sets()?[0], role)?.path, "models/retired.gguf");
        }
        Ok(())
    }

    #[tokio::test]
    async fn concurrent_refreshes_publish_the_highest_revision_in_either_order() -> Result<()> {
        let baseline = built_in().catalogue.sequence;
        for [first, second] in [[baseline + 1, baseline + 2], [baseline + 2, baseline + 1]] {
            let dir = tempfile::tempdir()?;
            let store = CatalogueStore::new();
            let hold = store.publication.lock().await;
            let publish = |revision: u64| {
                let store = &store;
                let dir = dir.path();
                async move {
                    let json = serde_json::to_vec(&serde_json::json!({
                        "product": PRODUCT, "sequence": revision, "published": "test"
                    }))?;
                    let catalogue = parse(&json)?;
                    store.publish(&json, b"fixture", catalogue, || Ok(dir.to_owned())).await
                }
            };
            let (first_result, second_result, ()) = tokio::join!(biased;
                publish(first), publish(second), async { drop(hold) },
            );
            assert_eq!(first_result?, Publication::Published);
            let expected = if second < first {
                Publication::Stale { accepted: first }
            } else {
                Publication::Published
            };
            assert_eq!(second_result?, expected);
            assert_eq!(store.current().catalogue.sequence, baseline + 2);
            let bytes = std::fs::read(dir.path().join(SNAPSHOT))?;
            let (json, signature) = snapshot_parts(&bytes)?;
            assert_eq!(parse(json)?.sequence, baseline + 2);
            assert_eq!(signature, b"fixture");
        }
        Ok(())
    }

    #[tokio::test]
    async fn refresh_tries_the_next_source_after_a_signed_catalogue_that_does_not_advance() -> Result<()> {
        const SOURCES: [&str; 2] = ["pages", "raw"];
        const TEST_KEYS: &[&str] = &["RWR0ZXN0LWtleddamAGCsQq31Uv+08lkBzoO4XLz2qYjJa8CGmj3B1Ea"];
        const JSON_0: &str = r#"{"product":"yue2-studio","sequence":23,"published":"test"}"#;
        const SIGNATURE_0: &str = concat!(
            "dW50cnVzdGVkIGNvbW1lbnQ6IHRlc3QKUlVSMFpYTjBMV3RsZVpLdXo0N25xWHlNenh6cU9JRXpPMXp3WEtYM1pB",
            "TUJQQTROam41RmZUVW1vRUVzc0ZVaFpUWllRNnB3Z2FlWTA4cldFZHg0ZkF6Y3ZLS2hiTUZhNEE0PQp0cnVzdGVk",
            "IGNvbW1lbnQ6IGNhdGFsb2d1ZSB0ZXN0IGZpeHR1cmUKam1wRkoyK2VNdTB4TmhkMDR3SW1lRDdMUStrMFhCc1lz",
            "U3I5dXJJcGt1R0dGeG9KcXhnVVQzdWxCVWdxcXBzcXJrbEFBMDkvZjJOQXd0T1RiVGowQ0E9PQ==",
        );
        const JSON_1: &str = r#"{"product":"yue2-studio","sequence":24,"published":"test"}"#;
        const SIGNATURE_1: &str = concat!(
            "dW50cnVzdGVkIGNvbW1lbnQ6IHRlc3QKUlVSMFpYTjBMV3RsZWZSU3EvSUtrdEV0RkVqRkFsUkxNOHhxbTliSFlv",
            "TWkvVXQ3Uk9wN0hmUVdubUE1cmloQ2RiOHlzdXBHN0VNTThqdENZRkxSdUp5N2hNc01YQWMzN0E4PQp0cnVzdGVk",
            "IGNvbW1lbnQ6IGNhdGFsb2d1ZSB0ZXN0IGZpeHR1cmUKUDc0bnNrNTRuYzBIYlZGakMyd0FMSTlPU1VDbCtESTlp",
            "OEUwejRJemxWNVJtNVFQTE9VZWRmbWNjakZxbWlCTGtMbmYzNDZta3FLeG1PUnZoNmJZQlE9PQ==",
        );

        let fixtures = [(JSON_0, SIGNATURE_0), (JSON_1, SIGNATURE_1)];
        for (installed, repair_pending) in [(fixtures[0], false), (fixtures[1], true)] {
            let dir = tempfile::tempdir()?;
            let store = CatalogueStore::new();
            store.install(verify_with_keys(installed.0.as_bytes(), installed.1.as_bytes(), TEST_KEYS)?);
            store.refresh_status.lock().unwrap().repair_pending = repair_pending;

            let read = |url| async move {
                let (json, signature) = match url {
                    "pages" => fixtures[0],
                    "raw" => fixtures[1],
                    _ => bail!("unexpected source {url}"),
                };
                let json = axum::body::Bytes::from_static(json.as_bytes());
                let signature = axum::body::Bytes::from_static(signature.as_bytes());
                let catalogue = verify_with_keys(&json, &signature, TEST_KEYS)?;
                Ok((json, signature, catalogue))
            };
            let directory = || Ok(dir.path().to_owned());
            if repair_pending {
                let error = store.refresh_from(&SOURCES[..1], read, directory).await.unwrap_err();
                assert_eq!(refresh_error_code(&error), Some(CHANNEL_STALE));
                assert!(!dir.path().join(SNAPSHOT).exists());
            }
            store.refresh_from(&SOURCES, read, directory).await?;

            if !repair_pending {
                assert_eq!(store.pending_sequence(), Some(24));
                assert!(!dir.path().join(SNAPSHOT).exists());
                assert_eq!(store.checked.lock().unwrap().unwrap().1, "raw");
                continue;
            }
            assert_eq!(store.current().catalogue.sequence, 24);
            assert_eq!(store.checked.lock().unwrap().unwrap().1, "raw");
            let bytes = std::fs::read(dir.path().join(SNAPSHOT))?;
            let (json, signature) = snapshot_parts(&bytes)?;
            assert_eq!(verify_with_keys(json, signature, TEST_KEYS)?.sequence, 24);
            let status = store.refresh_status.lock().unwrap();
            assert!(!status.repair_pending);
            assert!(status.problem.is_none());
            assert_eq!(status.code, repair_pending.then_some(CHANNEL_REPAIRED));
        }
        Ok(())
    }

    #[test]
    fn an_interrupted_snapshot_publish_leaves_the_previous_verified_pair() -> Result<()> {
        let dir = tempfile::tempdir()?;
        stage_snapshot(dir.path(), BUILT_IN, BUILT_IN_SIGNATURE)?.persist(dir.path().join(SNAPSHOT))?;

        // The staged file would not verify if a reader accidentally read it instead.
        let interrupted = stage_snapshot(dir.path(), b"unpublished JSON", BUILT_IN_SIGNATURE)?;
        let read = || -> Result<()> {
            let bytes = std::fs::read(dir.path().join(SNAPSHOT))?;
            assert_eq!(snapshot_parts(&bytes)?, (BUILT_IN, BUILT_IN_SIGNATURE.trim_ascii()));
            assert_eq!(read_snapshot(&dir.path().join(SNAPSHOT))?.unwrap().0.sequence, built_in().catalogue.sequence);
            Ok(())
        };
        read()?;
        drop(interrupted);
        read()
    }

    #[tokio::test]
    async fn startup_replaces_a_retired_channel_with_missing_snapshot_metadata() -> Result<()> {
        for snapshot_exists in [false, true] {
            let data = tempfile::tempdir()?;
            let retired = data.path().join("component-channel");
            let channel = retired.join("music-engines");
            let metadata = channel.join("snapshot-fixture").join("metadata");
            std::fs::create_dir_all(&channel)?;
            if snapshot_exists {
                std::fs::create_dir_all(&metadata)?;
            }
            let installed = ["music-engines", "music-models", "music-model-objects"].map(|folder| {
                data.path().join(folder).join("installed")
            });
            for path in &installed {
                std::fs::create_dir_all(path)?;
            }
            sweep_retired(data.path());

            let dir = cache_dir(data.path());
            let store = CatalogueStore::new();
            store.load_cached(&dir, &retired)?;
            let remote = verify(BUILT_IN, BUILT_IN_SIGNATURE)?;
            let sequence = remote.sequence;
            store.publish(BUILT_IN, BUILT_IN_SIGNATURE, remote, || Ok(dir.clone())).await?;

            assert_eq!(store.refresh_status.lock().unwrap().code, Some(CHANNEL_REPAIRED));
            assert_eq!(read_snapshot(&dir.join(SNAPSHOT))?.unwrap().0.sequence, sequence);
            assert_eq!(metadata.is_dir(), snapshot_exists);
            assert!(installed.iter().all(|path| path.is_dir()));
        }
        Ok(())
    }

    #[test]
    fn offline_repair_keeps_the_previous_verified_snapshot_in_use() -> Result<()> {
        let data = tempfile::tempdir()?;
        let dir = cache_dir(data.path());
        std::fs::create_dir_all(&dir)?;
        stage_snapshot(&dir, BUILT_IN, BUILT_IN_SIGNATURE)?.persist(dir.join(PREVIOUS_SNAPSHOT))?;
        std::fs::write(dir.join(SNAPSHOT), b"incomplete signature and no catalogue")?;

        let store = CatalogueStore::new();
        store.load_cached(&dir, &data.path().join("component-channel"))?;
        store.refresh_failed(RefreshProblem::Unreachable, anyhow::anyhow!("transport failure"))?;

        assert_eq!(store.current().source, "downloaded");
        assert_eq!(store.current().catalogue.sequence, built_in().catalogue.sequence);
        let status = store.refresh_status.lock().unwrap();
        assert_eq!(status.code, Some(CHANNEL_OFFLINE));
        assert!(status.repair_pending);
        Ok(())
    }

    #[test]
    fn offline_repair_without_a_verified_snapshot_returns_a_coded_failure() -> Result<()> {
        let data = tempfile::tempdir()?;
        let retired = data.path().join("component-channel").join("music-engines");
        std::fs::create_dir_all(&retired)?;
        let store = CatalogueStore::new();
        store.load_cached(&cache_dir(data.path()), retired.parent().unwrap())?;

        let error = store.refresh_failed(RefreshProblem::Unreachable, anyhow::anyhow!("os error 3")).unwrap_err();
        assert!(error.is::<ChannelOffline>());
        assert!(!error.to_string().contains("os error 3"));
        assert_eq!(store.refresh_status.lock().unwrap().code, Some(CHANNEL_OFFLINE));
        assert_eq!(store.current().source, "built-in");
        Ok(())
    }

    #[test]
    fn a_refresh_failure_is_named_by_its_kind() {
        use RefreshProblem::*;
        assert_eq!(worst(&[NotFound, NotFound]), NotFound);
        assert_eq!(worst(&[NotFound, Unreachable]), Unreachable);
        assert_eq!(worst(&[Rejected, NotFound]), Rejected);
        assert_eq!(worst(&[Rejected, Unreachable]), Unreachable);
        assert_eq!(problem_of(&anyhow::anyhow!("bad signature")), Rejected);
        let answered = |status: u16| {
            let response = axum::http::Response::builder().status(status).body(String::new()).unwrap();
            anyhow::Error::from(reqwest::Response::from(response).error_for_status().unwrap_err())
        };
        assert_eq!(problem_of(&answered(404)), NotFound);
        assert_eq!(problem_of(&answered(500)), Unreachable);
        assert_eq!(problem_of(&answered(403)), Unreachable);
    }

    #[test]
    fn archive_contents_follow_the_asset_across_snapshots_and_shared_urls() -> Result<()> {
        let mut source = complete_sample();
        let load = |source: &serde_json::Value| -> Result<_> {
            let catalogue = parse(&serde_json::to_vec(source)?)?;
            assert!(catalogue.skipped.is_empty(), "{:?}", catalogue.skipped);
            Ok(Loaded::new(catalogue, "test"))
        };
        source["files"]["known"]["contents"] = serde_json::json!({"tool": "A".repeat(64)});
        let first = load(&source)?;
        let original = first.asset("known")?.unwrap();
        let copied = *original;
        let members = asset_contents(original.url).unwrap();
        assert!(std::ptr::eq(original, first.asset("known")?.unwrap()));
        assert!(std::ptr::eq(members, asset_contents(copied.url).unwrap()));

        source["sequence"] = 10.into();
        source["files"]["known"]["sha256"] = "1".repeat(64).into();
        source["files"]["known"]["bytes"] = 2.into();
        source["files"]["known"]["contents"] = serde_json::json!({"tool": "B".repeat(64)});
        source["files"]["empty"] = source["files"]["future"].clone();
        source["files"]["future"]["contents"] = serde_json::json!({"library": "C".repeat(64)});
        let second = load(&source)?;
        let updated = second.asset("known")?.unwrap();
        let sibling = second.asset("future")?.unwrap();
        let empty = second.asset("empty")?.unwrap();
        drop(first);
        drop(second);

        assert_eq!(copied.url, updated.url);
        assert_eq!(updated.url, sibling.url);
        assert_eq!(updated.url, empty.url);
        for (asset, sha, bytes) in [(&copied, "0".repeat(64), 1), (updated, "1".repeat(64), 2)] {
            let pin = asset_pin(asset.url).unwrap();
            assert_eq!(pin.sha256, sha);
            assert_eq!(pin.bytes, bytes);
        }
        assert!(std::ptr::eq(members, asset_contents(copied.url).unwrap()));
        assert_eq!(members, &[("tool", "a".repeat(64).as_str())]);
        assert_eq!(asset_contents(updated.url).unwrap(), &[("tool", "b".repeat(64).as_str())]);
        assert_eq!(asset_contents(sibling.url).unwrap(), &[("library", "c".repeat(64).as_str())]);
        assert!(asset_contents(empty.url).is_none());
        let text_copy = copied.url.to_owned();
        assert!(asset_pin(&text_copy).is_none());
        assert!(asset_contents(&text_copy).is_none());
        Ok(())
    }

    #[test]
    fn community_snapshot_keeps_the_original_download_and_rejects_duplicate_paths() -> Result<()> {
        let mut raw: serde_json::Value = serde_json::from_slice(BUILT_IN)?;
        raw["community_models"] = serde_json::from_str(include_str!("../../../config/community-models.json"))?;
        let load = |raw: &serde_json::Value| -> Result<_> {
            Ok(Loaded::new(parse(&serde_json::to_vec(raw)?)?, "test"))
        };
        let models = load(&raw)?.community_models().unwrap();
        let first = &models[0].files[0];
        raw["community_models"]["models"][0]["files"][0]["sha256"] = "a".repeat(64).into();
        let next = load(&raw)?.community_models().unwrap();
        let changed = &next[0].files[0];
        assert_eq!(first.asset.url, changed.asset.url);
        assert_ne!(first.sha256, changed.sha256);
        assert_eq!(asset_pin(first.asset.url).unwrap().sha256, first.sha256);
        assert_eq!(asset_pin(changed.asset.url).unwrap().sha256, changed.sha256);
        for bad in ["../bad.gguf".to_owned(), first.asset.id.to_ascii_uppercase().replace(".GGUF", ".gguf")] {
            raw["community_models"]["models"][0]["files"][1]["file"] = bad.into();
            assert!(load(&raw).is_err());
        }
        Ok(())
    }

    #[test]
    fn adapter_index_tracks_the_snapshot_and_rejects_bad_pins() -> Result<()> {
        let mut raw: serde_json::Value = serde_json::from_slice(BUILT_IN)?;
        raw.as_object_mut().unwrap().remove("adapter_catalog");
        let load = |raw: &serde_json::Value| -> Result<_> {
            Ok(Loaded::new(parse(&serde_json::to_vec(raw)?)?, "test"))
        };
        assert!(load(&raw)?.adapter_index().is_none());
        raw["adapter_catalog"] = serde_json::from_str(include_str!("../../../config/adapter-catalog.json"))?;
        let first = load(&raw)?;
        let held = first.adapter_index().unwrap();
        assert!(Arc::ptr_eq(&held, &first.adapter_index().unwrap()));
        raw["adapter_catalog"]["adapters"][0]["id"] = "new-adapter".into();
        let next = load(&raw)?;
        assert!(!Arc::ptr_eq(&held, &next.adapter_index().unwrap()));
        let mut invalid = raw.clone();
        invalid["adapter_catalog"]["adapters"][0]["files"][0]["file"] = "../bad.safetensors".into();
        assert!(load(&invalid).is_err());
        raw["adapter_catalog"]["adapters"][0]["files"][0]["url"] =
            "https://huggingface.co/artist/repo/resolve/main/file.safetensors".into();
        assert!(load(&raw).is_err());
        Ok(())
    }

    #[test]
    fn the_built_in_catalogue_verifies_and_leaves_nothing_out() {
        let catalogue = verify(BUILT_IN, BUILT_IN_SIGNATURE).unwrap();
        crate::music_recipes::check_catalogue(&catalogue).unwrap();
        assert!(catalogue.sequence >= 1);
        assert!(catalogue.skipped.is_empty(), "{:?}", catalogue.skipped);
        for (engine, sets) in &catalogue.sets {
            assert!(!sets.is_empty(), "{engine} lost its sets");
        }
    }

    #[tokio::test]
    #[ignore = "requires YUE_FLASH_CATALOGUES with previous and candidate signed pairs"]
    async fn signed_flash_update_survives_restart_and_rejects_rollback() -> Result<()> {
        let root = PathBuf::from(std::env::var_os("YUE_FLASH_CATALOGUES").context("YUE_FLASH_CATALOGUES")?);
        let dir = tempfile::tempdir()?;
        let read = |name: &str| -> Result<_> {
            let json = std::fs::read(root.join(name).join("components.json"))?;
            let sig = std::fs::read(root.join(name).join("components.json.sig"))?;
            let catalogue = verify(&json, &sig)?;
            ensure!(catalogue.skipped.is_empty(), "{:?}", catalogue.skipped);
            Ok((json, sig, catalogue))
        };
        let (old, old_sig, previous) = read("previous")?;
        let (new, new_sig, candidate) = read("candidate")?;
        let next = candidate.sequence;
        assert!(next > previous.sequence);
        let store = CatalogueStore::new();
        stage_snapshot(dir.path(), &old, &old_sig)?.persist(dir.path().join(SNAPSHOT))?;
        store.install(previous);
        let original = store.current();
        assert!(!original.catalogue.sets.contains_key("acemusic-cpp"));
        assert!(original.adapter_index().is_none());
        assert!(original.community_models().is_none());
        let directory = || Ok(dir.path().to_owned());
        // Exercise the same HTTP client, detached signature check and mirror
        // fallback as a running studio. Never publish the candidate to test it.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        let serve = |bytes: Vec<u8>| axum::routing::get(move || async move { bytes });
        let routes = axum::Router::new()
            .route("/partial", serve(new.clone()))
            .route("/partial.sig", serve(old_sig.clone()))
            .route("/candidate", serve(new))
            .route("/candidate.sig", serve(new_sig));
        let server = tokio::spawn(async move { axum::serve(listener, routes).await });
        let http = reqwest::Client::builder().no_proxy().build()?;
        let load = |source: &'static str| {
            let client = http.clone();
            async move { fetch_signed(&client, &format!("http://{addr}/{source}")).await }
        };
        assert!(store.refresh_from(&["partial"], load, directory).await.is_err());
        assert_eq!(store.current().catalogue.sequence, original.catalogue.sequence);
        store.refresh_from(&["partial", "candidate"], load, directory).await?;
        server.abort();
        assert_eq!(store.current().catalogue.sequence, original.catalogue.sequence);
        assert_eq!(store.pending_sequence(), Some(next));
        assert!(store.accept(next + 1, directory).await.is_err());
        assert_eq!(store.current().catalogue.sequence, original.catalogue.sequence);
        store.accept(next, directory).await?;
        assert_eq!(store.pending_sequence(), None);
        assert_eq!(store.current().catalogue.sequence, next);
        crate::music_recipes::check_catalogue(&store.current().catalogue)?;
        assert!(store.current().adapter_index().is_some());
        assert!(store.current().community_models().unwrap().iter().any(|m| m.id == crate::model_manager::FTW_MODEL));
        for engine in ["hotstep", "audio.cpp", "acemusic-cpp"] {
            let sets = store.model_sets(engine)?;
            assert_eq!(sets.sequence(), next);
            assert!(sets.sets()?.iter().filter(|set| set.recipe.is_some()).count() >= 3);
        }
        assert!(store.hotstep_set_files("hotstep-flash-q8_0")?.len() >= 3);
        let native = store.model_sets("acemusic-cpp")?;
        let preset_name = if next >= 24 { "acemusic.cpp" } else { "Serveurperso" };
        for variant in ["Q8_0", "BF16", "Q6_K", "Q5_K_M"] {
            let id = format!("acemusic-flash-{}", variant.to_ascii_lowercase());
            let set = native.sets()?.iter().find(|set| set.id == id).context("missing Serveurperso set")?;
            let recipe = set.recipe.as_ref().context("missing Serveurperso recipe")?;
            assert_eq!(recipe["variant"], variant);
            assert_eq!(recipe["recommended"], variant == "Q8_0");
            assert_eq!(recipe["default_for_family"], variant == "Q8_0");
            assert_eq!(recipe["presets"][0]["label"]["ru"], format!("{preset_name} · {variant}"));
            assert_eq!(set.roles.len(), 3);
            for (role, q) in [("lm", variant), ("dit", variant), ("decoder", "F32")] {
                let file = native.role_file(set, role)?;
                let name = format!("ACE-Music-V1-Flash-{role}-{q}.gguf");
                assert!(file.url.starts_with("https://huggingface.co/Serveurperso/ACE-Music-V1-Flash-GGUF/resolve/"));
                assert!(file.url.ends_with(&name) && file.path.ends_with(&name));
            }
        }
        assert!(matches!(store.publish(&old, &old_sig, verify(&old, &old_sig)?, directory).await?,
            Publication::Stale { accepted } if accepted == next));
        let (cached, _) = read_snapshot(&dir.path().join(SNAPSHOT))?.context("missing or invalid candidate snapshot")?;
        assert_eq!(cached.sequence, next);
        let restarted = CatalogueStore::new();
        restarted.load_cached(dir.path(), &dir.path().join("retired"))?;
        let active = restarted.current();
        let embedded = built_in();
        if next < embedded.catalogue.sequence {
            assert!(Arc::ptr_eq(&active, &embedded));
            assert_eq!(active.source, "built-in");
        } else {
            assert_eq!(active.catalogue.sequence, next);
            assert_eq!(active.source, "downloaded");
        }
        assert!(active.adapter_index().is_some());
        assert!(active.community_models().is_some());
        let (backup, _) = read_snapshot(&dir.path().join(PREVIOUS_SNAPSHOT))?.unwrap();
        assert_eq!(backup.sequence, original.catalogue.sequence);
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires YUE_FLASH_CATALOGUES with previous and candidate signed pairs"]
    async fn signed_component_generation_roundtrip() -> Result<()> {
        let root = PathBuf::from(std::env::var_os("YUE_FLASH_CATALOGUES").context("YUE_FLASH_CATALOGUES")?);
        let read = |name: &str| -> Result<_> {
            let path = root.join(name);
            let json = std::fs::read(path.join(FILE))?;
            let signature = std::fs::read(path.join(SIGNATURE))?;
            let catalogue = verify(&json, &signature).with_context(|| format!("verify {name}"))?;
            ensure!(catalogue.skipped.is_empty(), "{name}: {:?}", catalogue.skipped);
            Ok((json, signature, catalogue))
        };
        let (old, old_sig, previous) = read("previous")?;
        let (new, new_sig, candidate) = read("candidate")?;
        let first = previous.sequence;
        let next = candidate.sequence;
        ensure!(next > first, "expected a newer candidate: {first} -> {next}");
        let before = serde_json::to_value(&previous)?;
        let after = serde_json::to_value(&candidate)?;
        let sections = ["files", "sets", "engines", "voices", "adapter_catalog", "community_models", "training_schemas"];
        let changed: Vec<_> = sections.into_iter().filter(|&key| before[key] != after[key]).collect();
        println!("components {first} -> {next}: {} changed sections: {}", changed.len(), changed.join(", "));
        ensure!(!changed.is_empty(), "no component data changed");

        let dir = tempfile::tempdir()?;
        let directory = || Ok(dir.path().to_owned());
        let snapshot = dir.path().join(SNAPSHOT);
        stage_snapshot(dir.path(), &old, &old_sig)?.persist(&snapshot)?;
        let retired = dir.path().join("retired");
        let store = CatalogueStore::new();
        let embedded = built_in();
        if first < embedded.catalogue.sequence {
            let startup = CatalogueStore::new();
            startup.load_cached(dir.path(), &retired)?;
            assert!(Arc::ptr_eq(&startup.current(), &embedded));
            println!("built-in {} rejected cache {first}; simulating a running studio at {first}",
                embedded.catalogue.sequence);
            // Only the update scenario starts at the signed release's floor.
            // Both cold starts use the actual binary's embedded catalogue.
            *store.current.write().unwrap() = Some(Loaded::new(previous, "signed-baseline"));
        }
        store.load_cached(dir.path(), &retired)?;
        let held = store.current();
        ensure!(held.source == "downloaded" && held.catalogue.sequence == first,
            "previous snapshot {first} not activated: using {} catalogue {} (built-in {})",
            held.source, held.catalogue.sequence, built_in().catalogue.sequence);
        assert_eq!(serde_json::to_value(&held.catalogue)?, before);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        let serve = |bytes: Vec<u8>| axum::routing::get(move || async move { bytes });
        let routes = axum::Router::new()
            .route("/partial", serve(new.clone()))
            .route("/partial.sig", serve(old_sig.clone()))
            .route("/candidate", serve(new))
            .route("/candidate.sig", serve(new_sig));
        let server = tokio::spawn(async move { axum::serve(listener, routes).await });
        let http = reqwest::Client::builder().no_proxy().build()?;
        let load = |source: &'static str| {
            let client = http.clone();
            async move { fetch_signed(&client, &format!("http://{addr}/{source}")).await }
        };
        let error = store.refresh_from(&["partial"], load, directory).await.unwrap_err();
        assert!(error.to_string().contains("signature does not match"), "{error:#}");
        assert!(Arc::ptr_eq(&held, &store.current()));
        assert_eq!(store.pending_sequence(), None);
        store.refresh_from(&["partial", "candidate"], load, directory).await?;
        server.abort();
        assert!(Arc::ptr_eq(&held, &store.current()));
        assert_eq!(store.pending_sequence(), Some(next));
        assert!(store.accept(first, directory).await.is_err());
        assert!(Arc::ptr_eq(&held, &store.current()));
        assert_eq!(store.pending_sequence(), Some(next));
        let original = std::fs::read(&snapshot)?;
        assert_eq!(snapshot_parts(&original)?, (old.as_slice(), old_sig.trim_ascii()));

        store.accept(next, directory).await?;
        assert_eq!(store.pending_sequence(), None);
        let check_candidate = |loaded: &Loaded| -> Result<()> {
            assert_eq!(loaded.source, "downloaded");
            assert!(loaded.catalogue.skipped.is_empty(), "{:?}", loaded.catalogue.skipped);
            assert_eq!(serde_json::to_value(&loaded.catalogue)?, after);
            crate::music_recipes::check_catalogue(&loaded.catalogue)?;
            Ok(())
        };
        check_candidate(&store.current())?;
        assert_eq!(serde_json::to_value(&held.catalogue)?, before);
        assert_eq!(store.publish(&old, &old_sig, verify(&old, &old_sig)?, directory).await?,
            Publication::Stale { accepted: next });
        assert_eq!(store.current().catalogue.sequence, next);
        let (backup, bytes) = read_snapshot(&dir.path().join(PREVIOUS_SNAPSHOT))?
            .context("missing or invalid previous snapshot")?;
        assert_eq!(bytes, original);
        assert_eq!(serde_json::to_value(&backup)?, before);

        let restarted = CatalogueStore::new();
        restarted.load_cached(dir.path(), &retired)?;
        check_candidate(&restarted.current())
    }

    fn analysis_source() -> Result<Arc<Loaded>> {
        let mut source: serde_json::Value = serde_json::from_str(include_str!(
            "../../../distribution/components-src/analysis.json"
        ))?;
        source["sequence"] = serde_json::json!(1);
        source["product"] = serde_json::json!(PRODUCT);
        source["published"] = serde_json::json!("2026-12-14");
        let catalogue = parse(&serde_json::to_vec(&source)?)?;
        assert!(catalogue.skipped.is_empty(), "{:?}", catalogue.skipped);
        for platform in ["windows", "linux", "macos"] {
            let file = &catalogue.files[&format!("analysis-ffmpeg@{platform}")];
            let name = if platform == "windows" { "ffmpeg.exe" } else { "ffmpeg" };
            assert_eq!(file.pick, [name]);
            assert_eq!(file.marker.as_deref(), Some(name));
            assert!(file.bytes > 0);
        }
        Ok(Loaded::new(catalogue, "test"))
    }

    #[test]
    fn analysis_uses_a_pinned_native_executable_on_each_platform() -> Result<()> {
        let loaded = analysis_source()?;
        let asset = loaded.asset("analysis-ffmpeg")?.unwrap();
        assert_eq!(asset.marker, format!("ffmpeg{}", std::env::consts::EXE_SUFFIX));
        assert_eq!(asset_pin(asset.url).unwrap().bytes, asset.bytes);
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires YUE_ANALYSIS_ARCHIVE for the host platform"]
    async fn analysis_archive_installs_without_path() -> Result<()> {
        let loaded = analysis_source()?;
        let archive = PathBuf::from(std::env::var_os("YUE_ANALYSIS_ARCHIVE").unwrap());
        let temp = tempfile::tempdir()?;
        let dl = crate::downloads::Downloader::new(temp.path().join("Анализ звука"));
        let asset = loaded.asset("analysis-ffmpeg")?.unwrap();
        assert!(!dl.is_verified_install(asset));
        dl.install_local_archive("sound-tools", asset, &archive).await?;
        assert!(dl.is_verified_install(asset));
        let exe = dl.picked_into(asset).join(asset.marker);
        let result = dub_core::proc::host_command(&exe).arg("-version").output()?;
        assert!(result.status.success());
        assert!(result.stdout.starts_with(b"ffmpeg version "));
        std::fs::remove_file(exe)?;
        assert!(!dl.is_verified_install(asset));
        Ok(())
    }

    #[test]
    fn recipe_sources_check_other_platforms_before_signing() -> Result<()> {
        let mut source: serde_json::Value = serde_json::from_str(include_str!(
            "../../../distribution/components-src/ace-music.json"
        ))?;
        source["sequence"] = serde_json::json!(1);
        source["product"] = serde_json::json!(PRODUCT);
        source["published"] = serde_json::json!("2026-12-14");
        let mut catalogue = parse(&serde_json::to_vec(&source)?)?;
        assert!(catalogue.skipped.is_empty(), "{:?}", catalogue.skipped);
        crate::music_recipes::check_catalogue(&catalogue)?;
        let key = catalogue.files.keys().find(|k| k.ends_with("-windows-x86_64-vulkan")).unwrap().clone();
        catalogue.files.remove(&key);
        assert!(crate::music_recipes::check_catalogue(&catalogue).unwrap_err().to_string().contains(&key));
        Ok(())
    }

    #[test]
    fn every_required_id_is_in_the_built_in_catalogue() {
        let catalogue = verify(BUILT_IN, BUILT_IN_SIGNATURE).unwrap();
        let missing: Vec<_> = REQUIRED.iter().filter(|id| entry(&catalogue, id).is_none()).collect();
        assert!(missing.is_empty(), "not in the built-in catalogue: {missing:?}");
    }

    #[test]
    fn one_changed_byte_breaks_the_signature() {
        let mut json = BUILT_IN.to_vec();
        let digit = json.iter().position(u8::is_ascii_digit).unwrap();
        json[digit] = if json[digit] == b'9' { b'8' } else { json[digit] + 1 };
        assert!(verify(&json, BUILT_IN_SIGNATURE).is_err());
    }

    #[test]
    fn a_file_becomes_a_download_with_its_catalogue_address() {
        let catalogue = verify(BUILT_IN, BUILT_IN_SIGNATURE).unwrap();
        let (id, file) = catalogue.files.iter().next().unwrap();
        let asset = asset(id).unwrap();
        assert_eq!(asset.url, file.url);
        assert_eq!(asset.bytes, file.bytes);
        assert_eq!(sha256(&file.url), Some(file.sha256.as_str()));
        assert!(std::ptr::eq(sha256(&file.url).unwrap(), sha256(&file.url).unwrap()), "a hash is kept, not copied again");
    }

    #[tokio::test]
    async fn catalogue_download_keeps_its_pin_when_refreshed_before_queueing() -> Result<()> {
        use crate::downloads::{Downloader, failure_code};

        const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        const ABCD: &str = "88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589";
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let base = format!("http://{}", listener.local_addr()?);
        let server = tokio::spawn(async move {
            let app = axum::Router::new()
                .route("/removed", axum::routing::get(|| async { "def" }))
                .route("/shared", axum::routing::get(|| async { "abc" }));
            axum::serve(listener, app).await.unwrap();
        });

        let store = CatalogueStore::new();
        let mut original = built_in().catalogue.clone();
        let mut removed = original.files.values().find(|file| file.kind == AssetKind::Model).unwrap().clone();
        removed.url = format!("{base}/removed");
        removed.path = "pin-regression-removed.bin".into();
        removed.sha256 = ABC.into();
        removed.bytes = 3;
        let mut old_variant = removed.clone();
        old_variant.url = format!("{base}/shared");
        old_variant.path = "pin-regression-variant.bin".into();
        old_variant.sha256 = ABCD.into();
        old_variant.bytes = 4;
        original.files = BTreeMap::from([("removed".into(), removed), ("variant".into(), old_variant)]);
        let mut refreshed = original.clone();
        refreshed.sequence += 1;
        refreshed.files.remove("removed");
        let variant = refreshed.files.get_mut("variant").unwrap();
        variant.bytes = 3;
        variant.sha256 = ABC.into();
        store.install(original);
        let removed = store.current().asset("removed")?.unwrap();
        let old_variant: &'static Asset = Box::leak(Box::new(*store.current().asset("variant")?.unwrap()));
        store.install(refreshed);
        assert!(store.current().asset("removed")?.is_none());
        let new_variant = store.current().asset("variant")?.unwrap();
        assert_eq!(old_variant.url, new_variant.url);
        assert_eq!(sha256(old_variant.url), Some(ABCD));
        assert_eq!(sha256(new_variant.url), Some(ABC));

        let root = tempfile::tempdir()?;
        let downloader = Downloader::new(root.path().to_owned())
            .with_test_http(reqwest::Client::builder().no_proxy().build()?);
        for (asset, expected) in [(removed, "hash_mismatch"), (old_variant, "catalogue_size_mismatch")] {
            let error = downloader.install_all("pin-regression", &[asset]).await.unwrap_err();
            assert_eq!(failure_code(&error), expected, "{error:#}");
            assert!(!downloader.path_of(asset).exists());
        }
        downloader.install_all("pin-regression", &[new_variant]).await?;
        assert_eq!(std::fs::read(downloader.path_of(new_variant))?, b"abc");

        let installed = downloader.path_of(removed);
        std::fs::write(&installed, b"existing weights")?;
        assert!(downloader.is_installed(removed));
        downloader.install_all("pin-regression", &[removed]).await?;
        assert_eq!(std::fs::read(installed)?, b"existing weights");
        server.abort();
        Ok(())
    }

    fn sample(product: &str, kind: &str, roles: serde_json::Value) -> Vec<u8> {
        let file = |kind: &str| serde_json::json!({"label": "x", "kind": kind, "url": "https://example.org/x",
            "bytes": 1, "sha256": "0".repeat(64), "path": "models/x"});
        serde_json::to_vec(&serde_json::json!({
            "product": product, "sequence": 9, "published": "2026-11-23",
            "files": {"known": file("model"), "future": file(kind)},
            "sets": {crate::ace::ENGINE_ID: [{"id": "s", "label": {"en": "S"}, "vram_gb": 4.0, "roles": roles}]}
        })).unwrap()
    }

    fn complete_sample() -> serde_json::Value {
        let roles = serde_json::json!({"dit": "known", "lm": "known", "text_encoder": "known", "vae": "known"});
        serde_json::from_slice(&sample(PRODUCT, "model", roles)).unwrap()
    }

    fn sample_training_schema() -> serde_json::Value {
        serde_json::json!({
            "schema": 1, "id": "training-test", "trainer_id": crate::training::BUILTIN_TRAINER,
            "trainer_version": "fixture-1"
        })
    }

    #[test]
    fn one_invalid_training_schema_skips_the_whole_section_without_dropping_a_model_set() {
        let mut source = complete_sample();
        let supported = sample_training_schema();
        source["training_schemas"] = serde_json::json!([supported.clone()]);
        let valid = parse(&serde_json::to_vec(&source).unwrap()).unwrap();
        assert_eq!(valid.training_schemas, Some(serde_json::json!([supported.clone()])));
        assert!(valid.skipped.is_empty());

        source["training_schemas"] = serde_json::json!([supported, { "schema": 2, "id": "future" }]);
        let mixed = parse(&serde_json::to_vec(&source).unwrap()).unwrap();
        assert!(mixed.training_schemas.is_none());
        assert_eq!(mixed.skipped, ["training_schemas: unsupported or ambiguous trainer definitions"]);
        let retired = serde_json::to_value(&mixed).unwrap();
        assert!(retired.get("training_schemas").is_none());
        assert!(mixed.files.contains_key("known"));
        assert_eq!(mixed.sets[crate::ace::ENGINE_ID][0].id, "s");
    }

    #[test]
    fn training_change_labels_follow_effective_definitions_not_skipped_sections() {
        let mut source = complete_sample();
        let parse_sample = |value: &serde_json::Value| parse(&serde_json::to_vec(value).unwrap()).unwrap();
        let absent = parse_sample(&source);
        assert!(absent.training_schemas.is_none() && absent.skipped.is_empty());

        source["sequence"] = serde_json::json!(10);
        source["training_schemas"] = serde_json::json!([]);
        let empty = parse_sample(&source);
        assert_eq!(empty.training_schemas, Some(serde_json::json!([])));
        assert!(empty.skipped.is_empty());
        assert!(catalogue_changes(&absent, &empty).is_empty());

        source["training_schemas"] = serde_json::json!([sample_training_schema()]);
        let supported = parse_sample(&source);
        source["sequence"] = serde_json::json!(11);
        source["training_schemas"].as_array_mut().unwrap().push(serde_json::json!({ "schema": 2 }));
        let skipped = parse_sample(&source);
        assert_eq!(skipped.skipped.len(), 1);
        assert!(catalogue_changes(&absent, &skipped).is_empty());
        assert!(catalogue_changes(&skipped, &absent).is_empty());
        assert!(catalogue_changes(&empty, &skipped).is_empty());
        assert_eq!(catalogue_changes(&supported, &skipped), ["Training"]);
        assert_eq!(catalogue_changes(&skipped, &supported), ["Training"]);
    }

    #[test]
    fn catalogue_change_labels_cover_deleted_sets_engines_and_voice_only_updates() {
        let mut before = parse(&serde_json::to_vec(&complete_sample()).unwrap()).unwrap();
        let engine = crate::ace::ENGINE_ID;
        let models = before.sets.get_mut(engine).unwrap();
        models[0].recipe = Some(serde_json::json!({ "title": "Studio preset", "engine_title": "Studio engine" }));
        let mut second = models[0].clone();
        second.id = "other".into();
        second.label.insert("en".into(), "Second preset".into());
        second.recipe = None;
        models.push(second);
        assert!(catalogue_changes(&before, &before.clone()).is_empty());

        let mut one_removed = before.clone();
        one_removed.sets.get_mut(engine).unwrap().remove(0);
        assert_eq!(catalogue_changes(&before, &one_removed), ["− Studio preset · Studio engine"]);

        let mut engine_removed = before.clone();
        engine_removed.sets.remove(engine);
        let mut removed = vec![format!("− Second preset · {engine}"), "− Studio preset · Studio engine".into()];
        removed.sort();
        assert_eq!(catalogue_changes(&before, &engine_removed), removed);

        let mut duplicate = before.sets[engine][0].clone();
        duplicate.id = "duplicate-label".into();
        before.sets.get_mut(engine).unwrap().push(duplicate);
        assert_eq!(catalogue_changes(&before, &engine_removed), removed, "identical descriptions appear once");

        let mut voices_only = before.clone();
        voices_only.voices = Some(serde_json::json!([{"id": "voice-one"}]));
        assert_eq!(catalogue_changes(&before, &voices_only), ["RVC"]);
        assert_eq!(catalogue_changes(&voices_only, &before), ["RVC"]);
        engine_removed.voices = voices_only.voices;
        removed.push("RVC".into());
        removed.sort();
        assert_eq!(catalogue_changes(&before, &engine_removed), removed);
    }

    #[test]
    fn what_a_newer_studio_adds_is_left_out_and_the_rest_loads() {
        let all = serde_json::json!({"dit": "known", "lm": "known", "text_encoder": "known", "vae": "known"});
        let catalogue = parse(&sample(PRODUCT, "hologram", all)).unwrap();
        assert!(catalogue.files.contains_key("known"));
        assert!(!catalogue.files.contains_key("future"));
        assert_eq!(catalogue.sets[crate::ace::ENGINE_ID].len(), 1);
        assert_eq!(catalogue.skipped.len(), 1, "{:?}", catalogue.skipped);
    }

    #[test]
    fn a_set_missing_a_role_or_naming_a_dropped_file_is_left_out() {
        let short = serde_json::json!({"dit": "known", "lm": "known", "text_encoder": "known"});
        assert!(parse(&sample(PRODUCT, "model", short)).unwrap().sets[crate::ace::ENGINE_ID].is_empty());
        let dropped = serde_json::json!({"dit": "future", "lm": "known", "text_encoder": "known", "vae": "known"});
        assert!(parse(&sample(PRODUCT, "hologram", dropped)).unwrap().sets[crate::ace::ENGINE_ID].is_empty());
    }

    #[test]
    fn another_programs_catalogue_is_refused() {
        let all = serde_json::json!({"dit": "known", "lm": "known", "text_encoder": "known", "vae": "known"});
        assert!(parse(&sample("dub-studio", "model", all)).is_err());
    }
}


/// One-off export of the studio's built-in download definitions into a table of
/// `distribution/components-src`, run when a family moves into the catalogue:
/// `cargo test -p music-server --lib components::export:: -- --ignored`.
#[cfg(test)]
mod export {
    use crate::downloads::{Asset, AssetKind};
    use serde_json::{Value, json};

    fn entry(asset: &Asset, mirrors: &[&str]) -> Value {
        // hashes the studio never pinned, read from the Hugging Face LFS record of the pinned revision
        const LOOKED_UP: &[(&str, &str)] = &[
            ("https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/73ce4162f6cce370dd533c6782b772135c1b2a8e/Apollo-GGUF/apollo-orig.gguf", "41ee9eb6c5c265f126c1baaa3aca94d506dd604f4750f6da46d3cec00310df00"),
        ];
        let sha = crate::pin_sha::sha256(asset.url)
            .or_else(|| LOOKED_UP.iter().find(|(url, _)| *url == asset.url).map(|(_, sha)| *sha))
            .unwrap_or_else(|| panic!("{} has no pinned SHA-256", asset.id));
        let mut entry = json!({
            "label": asset.label,
            "kind": match asset.kind { AssetKind::Model => "model", AssetKind::Runtime => "runtime" },
            "url": asset.url, "bytes": asset.bytes, "sha256": sha, "path": asset.relative_path,
        });
        let object = entry.as_object_mut().unwrap();
        if let Some(folder) = asset.unzip_into { object.insert("unzip_into".into(), json!(folder)); }
        if !asset.marker.is_empty() { object.insert("marker".into(), json!(asset.marker)); }
        if !asset.pick.is_empty() { object.insert("pick".into(), json!(asset.pick)); }
        if let Some(vram) = asset.vram_gb { object.insert("vram_gb".into(), json!(vram)); }
        if !asset.note.is_empty() { object.insert("note".into(), json!(asset.note)); }
        if !mirrors.is_empty() { object.insert("mirrors".into(), json!(mirrors)); }
        let mut contents = serde_json::Map::new();
        for (name, sha) in crate::pin_sha::runtime_libraries(asset.url) { contents.insert((*name).into(), json!(sha)); }
        for entry in asset.pick {
            let name = crate::downloads::picked_file_name(entry);
            if let Some(sha) = crate::pin_sha::picked(asset.url, name) { contents.insert(name.into(), json!(sha)); }
        }
        if !contents.is_empty() { object.insert("contents".into(), Value::Object(contents)); }
        entry
    }

    fn write(table: &str, assets: &[(String, &Asset, Vec<&str>)]) {
        let mut files = serde_json::Map::new();
        for (key, asset, mirrors) in assets {
            assert!(files.insert(key.clone(), entry(asset, mirrors)).is_none(), "{key} twice");
        }
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../distribution/components-src").join(format!("{table}.json"));
        std::fs::write(&path, serde_json::to_string_pretty(&json!({ "files": files })).unwrap() + "\n").unwrap();
    }









}
