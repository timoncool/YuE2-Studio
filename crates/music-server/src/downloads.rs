//! Resumable downloads for the optional native extras.
//!
//! Every optional capability - the writing assistant, the karaoke aligner -
//! fetches the same way: a pinned URL, a `.part` file that survives an
//! interrupted run, and a zip that unpacks into its own directory so two
//! runtimes never mix. Nothing here starts on its own; a download happens only
//! when the user asks for it.
//!
//! How much a file weighs is asked of the server serving it, never assumed -
//! see `sizes` for what assuming it cost.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex as QueueMutex};
use std::time::SystemTime;

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, MutexGuard, Notify};
pub(crate) mod flash_tools;
mod flash_turn;

/// What a downloadable asset is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetKind {
    /// Model weights.
    Model,
    /// Executables and their libraries, delivered as an archive.
    Runtime,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Asset {
    pub id: &'static str,
    pub label: &'static str,
    pub kind: AssetKind,
    pub url: &'static str,
    /// Where the file lands, relative to the capability's root.
    pub relative_path: &'static str,
    /// About what it weighs, for showing a size before anything is fetched.
    /// The real one comes from the server; see `sizes`.
    pub bytes: u64,
    /// Unpacked into this sub-directory of `runtime/` when set.
    pub unzip_into: Option<&'static str>,
    /// A file name prefix that proves this asset is unpacked. Without it a
    /// companion archive would look installed as soon as its neighbour was,
    /// because both land in the same directory.
    pub marker: &'static str,
    /// When set, only these files are taken out of the archive, by name, over
    /// range requests - the rest is never downloaded. NVIDIA's libraries come
    /// in archives several times larger than the parts anyone uses.
    pub pick: &'static [&'static str],
    /// Roughly how much VRAM the asset wants; informational only.
    pub vram_gb: Option<u32>,
    pub note: &'static str,
}

impl Asset {
    /// A runtime that is a Windows build, by what it is downloaded from and
    /// what marks it installed.
    pub fn is_windows_runtime(&self) -> bool {
        let windows_file = |name: &str| name.ends_with(".exe") || name.ends_with(".dll");
        self.kind == AssetKind::Runtime && (self.url.to_ascii_lowercase().contains("windows") || self.url.contains("-win-") || windows_file(self.marker) || self.pick.iter().any(|name| windows_file(name)))
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AssetStatus {
    pub id: &'static str,
    pub label: &'static str,
    pub kind: AssetKind,
    pub bytes: u64,
    pub vram_gb: Option<u32>,
    pub note: &'static str,
    pub installed: bool,
    pub queued: bool,
    /// Bytes already on disk, so a resumed download reports honestly.
    pub downloaded_bytes: u64,
    /// The program (yue2, dub...) it was taken from in this run instead of being downloaded.
    pub taken_from: Option<String>,
}

/// What a whole set calls itself while it downloads. A capability is usually
/// several files - a runtime, a provider, the weights - and they arrive as one
/// thing, so they report as one thing.
pub const SET: &str = "set";
const ADAPTER_DOWNLOADS_SUFFIX: &str = "-catalogue-downloads";

#[derive(Debug, Clone, Serialize)]
pub struct DownloadProgress {
    pub asset_id: String,
    /// Which panel asked for this. The karaoke recogniser and the separator
    /// share one downloader - they share the ONNX runtime and the CUDA
    /// libraries on disk, so they must - and without this the separator's panel
    /// showed the recogniser's download as its own: its button disappeared and
    /// a percentage of somebody else's gigabytes appeared in its place.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub done: bool,
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual_archive: Option<ManualArchive>,
}

impl DownloadProgress {
    fn pending(scope: &str, assets: &[DownloadAsset<'_>]) -> Self {
        Self {
            asset_id: if assets.len() == 1 { assets[0].asset.id } else { SET }.to_owned(),
            scope: Some(scope.to_owned()),
            downloaded_bytes: 0,
            total_bytes: 0,
            done: false,
            error: None,
            manual_archive: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ManualArchive {
    url: &'static str,
    path: PathBuf,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<AssetKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sha256: Option<&'static str>,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct RequestId(u64);

#[derive(Default)]
struct DownloadQueue {
    running: bool,
    waiting: VecDeque<Arc<QueuedDownload>>,
    last_request_id: u64,
    finished: HashMap<String, FinishedDownload>,
    latest_result: Option<String>,
}

impl DownloadQueue {
    fn wake_next(&self) {
        if !self.running && let Some(next) = self.waiting.front() {
            next.ready.notify_one();
        }
    }

    fn next_request_id(&mut self) -> RequestId {
        self.last_request_id += 1;
        RequestId(self.last_request_id)
    }

    fn publish_result(&mut self, request_id: RequestId, result: DownloadProgress) {
        let scope = result.scope.clone().expect("download result has no scope");
        if self.finished.get(&scope).is_some_and(|finished| finished.request_id > request_id) {
            return;
        }
        self.latest_result = Some(scope.clone());
        self.finished.insert(scope, FinishedDownload { request_id, progress: result });
    }

    fn cancel_queued(&mut self, request: Arc<QueuedDownload>) {
        let mut result = request.progress.clone();
        result.done = true;
        result.error = Some("cancelled".into());
        self.publish_result(request.id, result);
        request.cancelled.store(true, Ordering::Relaxed);
        request.ready.notify_one();
    }
}

struct FinishedDownload {
    request_id: RequestId,
    progress: DownloadProgress,
}

#[derive(Clone, Copy)]
pub(crate) struct DownloadAsset<'a> {
    pub(crate) asset: &'a Asset,
    sha256: Option<&'static str>,
    expected_bytes: Option<u64>,
    pub(crate) adapter_catalogue: bool,
    verify_model_bytes: bool,
}

impl<'a> DownloadAsset<'a> {
    /// Keep the exact checksum from the selected signed component snapshot.
    pub(crate) fn pinned(asset: &'a Asset, sha256: &'static str) -> Self {
        Self { asset, sha256: Some(sha256), expected_bytes: Some(asset.bytes), adapter_catalogue: false, verify_model_bytes: false }
    }

    pub(crate) fn select(asset: &'a Asset) -> Self {
        if asset.kind == AssetKind::Runtime
            && let Some(sha256) = crate::native_music_runtime::sha256(asset.url)
        {
            return Self::pinned(asset, sha256);
        }
        if let Some(pin) = crate::components::asset_pin(asset.url) {
            return Self { expected_bytes: Some(pin.bytes), ..Self::pinned(asset, pin.sha256) };
        }
        let sha256 = match crate::training::linux_trainer_sha256(asset) {
            Some(pin) => (pin.len() == 64 && pin.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())).then_some(pin),
            None => crate::pin_sha::sha256(asset.url),
        };
        Self { asset, sha256, expected_bytes: is_native_model_file(asset).then_some(asset.bytes), adapter_catalogue: false, verify_model_bytes: false }
    }

    fn select_verified(asset: &'a Asset) -> Self {
        let mut download = Self::select(asset);
        download.verify_model_bytes = download.is_model_file();
        download
    }

    /// Keep the size and optional digest from the selected adapter snapshot, not the URL registry.
    pub(crate) fn adapter_catalogue(asset: &'a Asset, sha256: Option<&'static str>) -> Self {
        Self { asset, sha256, expected_bytes: Some(asset.bytes), adapter_catalogue: true, verify_model_bytes: false }
    }

    pub(crate) fn check_adapter_pin(mut self) -> Result<Self> {
        if crate::adapters::kaggle_model_file(self.asset.url).is_some() {
            anyhow::ensure!(self.sha256.is_some() && self.expected_bytes.is_some_and(|bytes| bytes > 0),
                "{} is missing its Kaggle size or SHA-256 pin", self.asset.label);
        }
        let established = Self::select(self.asset);
        if let Some(bytes) = established.expected_bytes {
            self.check_size(bytes)?;
        }
        if let Some(sha256) = established.sha256 {
            anyhow::ensure!(self.sha256.is_none_or(|expected| expected == sha256),
                "{} has conflicting catalogue SHA-256 pins", self.asset.label);
            self.sha256 = Some(sha256);
        }
        Ok(self)
    }

    fn is_model_file(self) -> bool {
        self.asset.kind == AssetKind::Model && self.asset.pick.is_empty() && self.asset.unzip_into.is_none()
    }

    fn model_size(self) -> Option<u64> {
        self.expected_bytes.filter(|_| self.is_model_file())
    }

    fn requires_model_check(self) -> bool {
        self.verify_model_bytes || self.model_size().is_some()
    }

    fn check_size(self, actual: u64) -> Result<()> {
        if let Some(expected) = self.expected_bytes.filter(|&expected| actual != expected) {
            return Err(CatalogueSizeMismatch { label: self.asset.label, actual, expected }.into());
        }
        Ok(())
    }

    // A restored file can retain both its old timestamp and a matching installation record.
    fn matches_file_bytes(self, path: &Path) -> bool {
        let Ok(state) = ModelFileState::read(path) else { return false };
        self.check_size(state.size).is_ok()
            && crate::pin_sha::accepts_expected(self.sha256, path)
            && ModelFileState::read(path).is_ok_and(|current| current == state)
    }

    pub(crate) fn matches_staged_file(self, path: &Path) -> bool {
        if self.adapter_catalogue || self.verify_model_bytes {
            return self.matches_file_bytes(path);
        }
        if let Some(bytes) = self.model_size() {
            return model_file_matches(bytes, self.sha256, path);
        }
        self.expected_bytes.is_none_or(|bytes| fs::metadata(path).is_ok_and(|meta| meta.len() == bytes))
            && crate::pin_sha::accepts_expected(self.sha256, path)
    }
}

struct QueuedDownload {
    id: RequestId,
    progress: DownloadProgress,
    assets: Vec<DownloadAsset<'static>>,
    ready: Notify,
    cancelled: AtomicBool,
}

struct DownloadTurn {
    queue: Arc<QueueMutex<DownloadQueue>>,
    request: Arc<QueuedDownload>,
    started: bool,
}

pub(crate) type FinalizeSet = Box<dyn FnOnce(bool, bool) -> Result<()> + Send>;

// A failed safety check must stop the turn, not schedule the file for replacement.
trait Readiness: 'static {
    fn checked(self) -> Result<bool>;
}

impl Readiness for bool {
    fn checked(self) -> Result<bool> { Ok(self) }
}

impl Readiness for Result<bool> {
    fn checked(self) -> Result<bool> { self }
}

impl DownloadTurn {
    fn try_start(&mut self, cancel: &AtomicBool) -> Result<bool> {
        let mut queue = self.queue.lock().expect("download queue poisoned");
        if self.request.cancelled.load(Ordering::Relaxed) {
            bail!("cancelled");
        }
        if queue.running || !queue.waiting.front().is_some_and(|next| Arc::ptr_eq(next, &self.request)) {
            return Ok(false);
        }
        queue.waiting.pop_front();
        queue.running = true;
        // Reset under the queue lock so cancellation cannot be lost during a handoff.
        cancel.store(false, Ordering::Relaxed);
        self.started = true;
        Ok(true)
    }
}

impl Drop for DownloadTurn {
    fn drop(&mut self) {
        let mut queue = self.queue.lock().expect("download queue poisoned");
        if self.started {
            queue.running = false;
        } else {
            queue.waiting.retain(|request| !Arc::ptr_eq(request, &self.request));
        }
        queue.wake_next();
    }
}

/// Owns one capability's download directory.
#[derive(Clone)]
pub struct Downloader {
    root: PathBuf,
    /// Where runtimes unpack, one folder per flavour: `root/runtime` unless
    /// several capabilities share one build of a tool.
    runtime_root: PathBuf,
    http: reqwest::Client,
    progress: Arc<Mutex<Option<DownloadProgress>>>,
    queue: Arc<QueueMutex<DownloadQueue>>,
    /// Raised to stop whatever is downloading. What has already arrived stays
    /// on disk with its manifest, so pressing this is a pause as much as a
    /// cancel: the next attempt carries on from the last finished piece.
    cancel: Arc<AtomicBool>,
}

impl Downloader {
    /// Adapter families share one download queue, progress feed and cancel button.
    pub(crate) fn for_adapter_root(&self, root: PathBuf) -> Self {
        Self { runtime_root: root.join("runtime"), root, ..self.clone() }
    }

    pub fn new(root: PathBuf) -> Self {
        let runtime_root = root.join("runtime");
        Self::with_runtimes(root, runtime_root)
    }

    /// A downloader whose runtimes unpack under `runtime_root`, where another
    /// capability's downloader finds the same build.
    pub fn with_runtimes(root: PathBuf, runtime_root: PathBuf) -> Self {
        Self {
            root,
            runtime_root,
            http: crate::net::download_client(),
            progress: Arc::new(Mutex::new(None)),
            queue: Default::default(),
            cancel: Arc::new(AtomicBool::new(false)),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_test_http(mut self, http: reqwest::Client) -> Self {
        self.http = http;
        self
    }

    #[cfg(test)]
    pub(crate) async fn hold_test_download(&self, scope: &str, asset: &'static Asset) -> impl Drop {
        let assets = [DownloadAsset::select(asset)];
        let mut turn = self.enqueue(scope, assets.to_vec(), None);
        let mut progress = self.wait_for_turn(&mut turn, None).await.unwrap();
        self.register_set(&turn.request, &assets, &mut progress).unwrap();
        turn
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn path_of(&self, asset: &Asset) -> PathBuf {
        self.root.join(asset.relative_path)
    }

    pub(crate) fn adapter_staging_root(&self) -> PathBuf {
        let mut name = std::ffi::OsString::from(".");
        name.push(self.root.file_name().unwrap_or_else(|| std::ffi::OsStr::new("adapters")));
        name.push(ADAPTER_DOWNLOADS_SUFFIX);
        self.root.with_file_name(name)
    }

    pub(crate) fn adapter_staging_path(&self, download: DownloadAsset<'_>) -> PathBuf {
        let asset = download.asset;
        let revision = asset.url.split('/').nth(6)
            .filter(|revision| revision.len() == 40 && revision.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .unwrap_or("local");
        self.adapter_staging_root().join(revision).join(asset.relative_path)
    }

    pub fn runtime_dir(&self, flavour: &str) -> PathBuf {
        self.runtime_root.join(flavour)
    }

    /// Where an asset's picked files land. Without a flavour they land in the
    /// root itself, which is how the engine's CUDA libraries end up beside
    /// `yue-server.exe` - the only place Windows looks without being told.
    pub fn picked_into(&self, asset: &Asset) -> PathBuf {
        match asset.unzip_into {
            Some(flavour) => self.runtime_dir(flavour),
            None => self.root.clone(),
        }
    }

    /// Installed when its files are there and, for a runtime, its record names
    /// today's pin (`install_record`), or its files are today's pin byte for byte
    /// whichever address put them there; a runtime from before records counts as
    /// in `take_over`. Native catalogue weights must also match their pin.
    pub fn is_installed(&self, asset: &Asset) -> bool {
        self.is_selected_installed(DownloadAsset::select(asset))
    }

    pub(crate) fn is_selected_installed(&self, download: DownloadAsset<'_>) -> bool {
        let asset = download.asset;
        if asset.kind == AssetKind::Runtime
            && let Some(verified) = crate::native_music_runtime::verified_install(self, asset, download.sha256)
        {
            return verified;
        }
        if crate::training::linux_trainer_sha256(asset).is_some() || asset.unzip_into.is_some_and(|name| name.starts_with("recipe-"))
            || (asset.kind == AssetKind::Runtime && !asset.pick.is_empty()
                && matches!(asset.marker, "audiocpp_server.exe" | "audiocpp_server")) {
            return asset.bytes > 0 && self.is_selected_verified(download);
        }
        if download.adapter_catalogue || is_native_model_file(asset) {
            return download.matches_staged_file(&self.path_of(asset));
        }
        if !self.present(asset) {
            return false;
        }
        if asset.kind == AssetKind::Model {
            if asset.id == "beat-this" && manual_beat_model(download, &self.path_of(asset)).is_some() {
                return !crate::install_record::under_way(&self.record_of(asset));
            }
            return true;
        }
        let record = self.record_of(asset);
        if crate::engine_runtime::is_shared_windows_cublas(asset) {
            return self.is_selected_verified(download) || self.holds_pinned_bytes(download, &record);
        }
        match crate::install_record::matches(&record, asset.url, &self.root) {
            Some(true) => true,
            Some(false) => self.holds_pinned_bytes(download, &record),
            None => self.take_over(download, &record) || self.holds_pinned_bytes(download, &record),
        }
    }

    fn is_selected_ready(&self, download: DownloadAsset<'_>) -> bool {
        self.is_selected_installed(download)
            || (download.adapter_catalogue && download.matches_staged_file(&self.adapter_staging_path(download)))
    }

    /// Checks an installation record with the pinned checksum, without adopting files by size.
    pub(crate) fn is_verified_install(&self, asset: &Asset) -> bool {
        self.is_selected_verified(DownloadAsset::select(asset))
    }

    pub(crate) fn is_selected_verified(&self, DownloadAsset { asset, sha256, verify_model_bytes, .. }: DownloadAsset<'_>) -> bool {
        let Some(expected) = sha256 else { return false };
        let record = self.record_of(asset);
        self.present(asset)
            && crate::install_record::read(&record).is_some_and(|record| {
                if record.sha256 != expected {
                    return false;
                }
                if crate::rvc_burn_install::is_ort_asset(asset) {
                    let destination = self.picked_into(asset);
                    let Ok(relative) = destination.strip_prefix(&self.root) else { return false };
                    if record.files.len() != asset.pick.len() || !asset.pick.iter().all(|name| {
                        let path = relative.join(name).to_string_lossy().replace('\\', "/");
                        record.files.iter().any(|file| file.path == path)
                    }) {
                        return false;
                    }
                }
                !verify_model_bytes
                    || matches!(record.files.as_slice(), [file] if file.path == asset.relative_path.replace('\\', "/"))
            })
            && crate::install_record::matches(&record, asset.url, &self.root) == Some(true)
    }

    /// Today's pin already on disk byte for byte, from whichever address: the files a pick takes out of its
    /// package by the hashes the package lists, or a single file by the pin's own. Its record is then written for
    /// today's pin, so the next look reads the record.
    fn holds_pinned_bytes(&self, DownloadAsset { asset, sha256, .. }: DownloadAsset<'_>, record: &Path) -> bool {
        if crate::install_record::under_way(record) {
            return false;
        }
        let libraries = crate::pin_sha::runtime_libraries(asset.url);
        let mut file_sha256 = "";
        let files: Vec<PathBuf> = if !libraries.is_empty() {
            let destination = self.picked_into(asset);
            let mut files = Vec::new();
            for &(name, sha) in libraries {
                let path = destination.join(name);
                if !crate::pin_sha::holds(&path, sha) { return false; }
                files.push(path);
            }
            if crate::engine_runtime::is_shared_windows_cublas(asset) {
                // Keep the archive identity after verifying all of its pinned members.
                file_sha256 = sha256.unwrap_or_default();
            }
            files
        } else if !asset.pick.is_empty() {
            let destination = self.picked_into(asset);
            let mut files = Vec::new();
            for entry in asset.pick {
                let name = picked_file_name(entry);
                let path = destination.join(name);
                match crate::pin_sha::picked(asset.url, name) {
                    Some(sha256) if crate::pin_sha::holds(&path, sha256) => files.push(path),
                    _ => return false,
                }
            }
            files
        } else if asset.unzip_into.is_none() {
            let path = self.path_of(asset);
            match sha256 {
                Some(sha256) if crate::pin_sha::holds(&path, sha256) => {
                    file_sha256 = sha256;
                    vec![path]
                }
                _ => return false,
            }
        } else {
            return false;
        };
        if let Err(error) = crate::install_record::write(record, asset.url, file_sha256, &files, &self.root) {
            eprintln!("[ERROR] {}: the record of today's files already on disk was not written: {error:#}", asset.label);
        }
        true
    }

    /// What an earlier release left of `asset` for today's pin to replace: `Some(Some(url))` when its record names
    /// the URL it came from, `Some(None)` when its files lie there without a record of it; `None` when it is today's
    /// or not there. A model counts by its file, so it has no earlier release.
    pub fn earlier(&self, asset: &Asset) -> Option<Option<String>> {
        if asset.kind == AssetKind::Model || self.is_installed(asset) {
            return None;
        }
        if let Some(record) = crate::install_record::read(&self.record_of(asset)) {
            if record.url != asset.url {
                return Some(Some(record.url));
            }
        }
        self.present(asset).then_some(None)
    }

    /// Where the record of an asset's download lies: beside its file or archive.
    pub fn record_of(&self, asset: &Asset) -> PathBuf {
        crate::install_record::record_path(&self.path_of(asset))
    }

    /// A download from before records existed. A model counts by its presence;
    /// a runtime only when the file its pin names has the pinned size - a single
    /// file its own, an archive its key file - and its record is then written.
    fn take_over(&self, DownloadAsset { asset, sha256, .. }: DownloadAsset<'_>, record: &Path) -> bool {
        if asset.kind == AssetKind::Model {
            return true;
        }
        if !crate::pin_sha::runtime_libraries(asset.url).is_empty() { return false; }
        // A pin for a complete file can prove the actual bytes. Let
        // holds_pinned_bytes do that before adopting it from an older install.
        if asset.pick.is_empty() && asset.unzip_into.is_none() && sha256.is_some() {
            return false;
        }
        let key = if asset.pick.is_empty() && asset.unzip_into.is_none() {
            Some((self.path_of(asset), asset.bytes))
        } else {
            crate::install_record::key_file(asset.url).map(|(file, size)| (self.picked_into(asset).join(file), size))
        };
        let Some((path, _)) = key.filter(|(path, size)| fs::metadata(path).is_ok_and(|meta| meta.len() == *size)) else {
            return false;
        };
        if let Err(error) = crate::install_record::write(record, asset.url, "", &[path], &self.root) {
            eprintln!("[ERROR] {}: the record of the download already on disk was not written: {error:#}", asset.label);
        }
        true
    }

    /// The files of the asset are on disk, whichever pin put them there.
    fn present(&self, asset: &Asset) -> bool {
        let libraries = crate::pin_sha::runtime_libraries(asset.url);
        if !libraries.is_empty() {
            let destination = self.picked_into(asset);
            return libraries.iter().all(|(name, _)| destination.join(name).is_file());
        }
        if !asset.pick.is_empty() {
            let destination = self.picked_into(asset);
            return asset.pick.iter().all(|name| destination.join(picked_file_name(name)).is_file());
        }
        if let Some(flavour) = asset.unzip_into {
            let marker = asset.marker.to_ascii_lowercase();
            return fs::read_dir(self.runtime_dir(flavour))
                .map(|entries| {
                    entries
                        .flatten()
                        .any(|entry| entry.file_name().to_string_lossy().to_ascii_lowercase().starts_with(&marker))
                })
                .unwrap_or(false);
        }
        // Presence, not size. A file only appears here after being downloaded
        // into `.part` and checked against the length the server itself
        // declared, so it being here is the proof that it arrived whole. Judging
        // it by a figure compiled into the studio meant that re-uploading a file
        // on someone else's repository - a routine thing, and none of our
        // business - made it permanently un-installable.
        fs::metadata(self.path_of(asset)).map(|meta| meta.len() > 0).unwrap_or(false)
    }

    pub fn partial_bytes(&self, asset: &Asset) -> u64 {
        let part = if asset.pick.is_empty() {
            self.path_of(asset).with_extension("part")
        } else {
            picked_archive_partial(&self.picked_into(asset), asset)
        };
        crate::chunked::on_disk(&part)
    }

    fn selected_partial_bytes(&self, download: DownloadAsset<'_>) -> u64 {
        if download.adapter_catalogue {
            return crate::chunked::on_disk(&partial_for_download(download, &self.adapter_staging_path(download)));
        }
        self.partial_bytes(download.asset)
    }

    pub fn status_of(&self, assets: &[Asset]) -> Vec<AssetStatus> {
        // Ask the servers what these actually weigh. The answers land in time
        // for the next poll a second from now; nothing waits on them.
        crate::sizes::ask(&self.http, assets.iter().map(|asset| asset.url.to_string()).collect());
        self.link_from_neighbors(
            assets.iter().copied().filter(|asset| asset.kind == AssetKind::Model && asset.pick.is_empty() && asset.unzip_into.is_none() && !self.is_installed(asset)).collect(),
        );
        let queued: std::collections::HashSet<_> = self.queue.lock().expect("download queue poisoned")
            .waiting.iter().flat_map(|request| request.assets.iter().map(|download| download.asset.id)).collect();
        assets
            .iter()
            .map(|asset| AssetStatus {
                id: asset.id,
                label: asset.label,
                kind: asset.kind,
                bytes: crate::sizes::or_listed(asset.url, asset.bytes),
                vram_gb: asset.vram_gb,
                note: asset.note,
                installed: self.is_installed(asset),
                queued: queued.contains(asset.id),
                downloaded_bytes: if self.is_installed(asset) { crate::sizes::or_listed(asset.url, asset.bytes) } else { self.partial_bytes(asset) },
                taken_from: taken_from(asset.id),
            })
            .collect()
    }

    /// Links in what another program already has off the async workers: the walk of its folders, and the wait for a
    /// file another caller is taking, must not hold a status poll. What is found shows from the next poll.
    fn link_from_neighbors(&self, assets: Vec<Asset>) {
        static LINKING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        struct Linking;
        impl Drop for Linking {
            fn drop(&mut self) {
                LINKING.store(false, std::sync::atomic::Ordering::Release);
            }
        }
        if assets.is_empty() || LINKING.swap(true, std::sync::atomic::Ordering::AcqRel) {
            return;
        }
        let downloader = self.clone();
        let work = move || {
            let _linking = Linking;
            for asset in &assets {
                downloader.link_from_neighbor(asset);
            }
        };
        match tokio::runtime::Handle::try_current() {
            Ok(runtime) => drop(runtime.spawn_blocking(work)),
            Err(_) => work(),
        }
    }

    /// A model another program of timoncool's already has (the same name and the size the server gives) is linked
    /// in without asking: a hard link costs no disk and no download. A copy waits for the person to ask (`fetch`).
    fn link_from_neighbor(&self, asset: &Asset) {
        let download = DownloadAsset::select(asset);
        if self.is_selected_installed(download) {
            return;
        }
        let target = self.path_of(asset);
        let (Some(bytes), Some(name)) = (download.expected_bytes.or_else(|| crate::sizes::known(asset.url)), target.file_name()) else { return };
        if let Some((source, app)) = studio_hub_client::neighbors::find_file(name, bytes, target.parent().and_then(Path::file_name)) {
            match studio_hub_client::neighbors::take_file(&source, &target, false, |staged| download.matches_staged_file(staged)) {
                Ok(()) => note_taken(asset.id, &target, &app),
                Err(error) => report_take_failure(&target, &app, &error),
            }
        }
    }

    /// Deletes an installed asset, whatever shape it took on disk.
    ///
    /// A single file is a file; a runtime is a directory of unpacked libraries;
    /// a picked set is the named files inside one. Anything half-downloaded goes
    /// with it - a `.part` occupies exactly as much disk as a finished file.
    pub fn remove(&self, asset: &Asset) -> Result<u64> {
        // A free function rather than a closure: the running total is read while
        // the directory walk below is still adding to it.
        fn drop_file(path: PathBuf) -> Result<u64> {
            match fs::symlink_metadata(&path) {
                Ok(meta) => {
                    // A library picked by its loader name is a link; the
                    // versioned file it names is what takes the disk.
                    let size = match fs::read_link(&path) {
                        Ok(target) if meta.file_type().is_symlink() => match path.parent() {
                            Some(directory) => drop_file(directory.join(target))?,
                            None => 0,
                        },
                        _ => meta.len(),
                    };
                    fs::remove_file(&path).with_context(|| format!("remove {}", path.display()))?;
                    Ok(size)
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(0),
                Err(error) => Err(error).with_context(|| format!("inspect {}", path.display())),
            }
        }

        let mut freed = 0u64;

        if !asset.pick.is_empty() {
            let destination = self.runtime_root.join(asset.unzip_into.unwrap_or("."));
            for name in asset.pick {
                freed += drop_file(destination.join(picked_file_name(name)))?;
            }
        } else if let Some(flavour) = asset.unzip_into {
            let directory = self.runtime_dir(flavour);
            if let Ok(entries) = fs::read_dir(&directory) {
                for entry in entries.flatten() {
                    if let Ok(meta) = entry.metadata() {
                        if meta.is_file() {
                            freed += meta.len();
                        }
                    }
                }
            }
            match fs::remove_dir_all(&directory) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error).with_context(|| format!("remove {}", directory.display())),
            }
        } else {
            freed += drop_file(self.path_of(asset))?;
        }

        let part = self.path_of(asset).with_extension("part");
        freed += drop_file(crate::chunked::manifest_path(&part))?;
        freed += drop_file(part)?;
        drop_file(self.record_of(asset))?;
        Ok(freed)
    }

    pub async fn active(&self) -> Option<DownloadProgress> {
        let active = self.progress.lock().await;
        if active.is_some() {
            return active.clone();
        }
        let queue = self.queue.lock().expect("download queue poisoned");
        queue.waiting.front().map(|request| request.progress.clone())
            .or_else(|| {
                queue.latest_result.as_ref().and_then(|scope| queue.finished.get(scope))
                    .map(|finished| finished.progress.clone())
            })
    }

    /// Stops the running download and cancels all requests waiting on this downloader.
    pub fn cancel(&self) {
        let mut queue = self.queue.lock().expect("download queue poisoned");
        self.cancel.store(true, Ordering::Relaxed);
        while let Some(request) = queue.waiting.pop_front() {
            queue.cancel_queued(request);
        }
    }

    pub(crate) fn check_cancelled(&self) -> Result<()> {
        anyhow::ensure!(!self.cancel.load(Ordering::Relaxed), "cancelled");
        Ok(())
    }

    /// The running or next queued download for this panel, or its last result.
    pub async fn active_for(&self, scope: &str) -> Option<DownloadProgress> {
        let active = self.progress.lock().await;
        if let Some(ours) = active.as_ref().filter(|progress| progress.scope.as_deref() == Some(scope)) {
            return Some(ours.clone());
        }
        let queue = self.queue.lock().expect("download queue poisoned");
        queue.waiting.iter().find(|request| request.progress.scope.as_deref() == Some(scope))
            .map(|request| request.progress.clone())
            .or_else(|| queue.finished.get(scope).map(|finished| finished.progress.clone()))
    }

    /// Clear an earlier result before accepting a new background transfer.
    pub(crate) async fn clear_finished(&self, scope: &str) {
        let mut queue = self.queue.lock().expect("download queue poisoned");
        if queue.latest_result.as_deref() == Some(scope) {
            queue.latest_result = None;
        }
        queue.finished.remove(scope);
    }

    /// Stops the panel's active download or, if it is waiting, removes its next queued download.
    pub async fn cancel_for(&self, scope: &str) -> bool {
        let active = self.progress.lock().await;
        if active.as_ref().is_some_and(|progress| progress.scope.as_deref() == Some(scope)) {
            self.cancel.store(true, Ordering::Relaxed);
            return true;
        }
        let mut queue = self.queue.lock().expect("download queue poisoned");
        let Some(index) = queue.waiting.iter().position(|request| request.progress.scope.as_deref() == Some(scope)) else {
            return false;
        };
        let request = queue.waiting.remove(index).expect("queued download disappeared");
        queue.cancel_queued(request);
        queue.wake_next();
        true
    }

    /// Reserve an ID when setup starts, even if it needs no transfer.
    pub(crate) fn reserve_attempt(&self) -> RequestId {
        self.queue.lock().expect("download queue poisoned").next_request_id()
    }

    pub(crate) fn fail_attempt(&self, scope: &str, request_id: RequestId, error: String) {
        let mut queue = self.queue.lock().expect("download queue poisoned");
        let mut failed = queue.finished.get(scope)
            .filter(|finished| finished.request_id == request_id)
            .map_or_else(|| DownloadProgress::pending(scope, &[]), |finished| finished.progress.clone());
        failed.done = true;
        failed.error = Some(error);
        queue.publish_result(request_id, failed);
    }

    fn enqueue(&self, scope: &str, assets: Vec<DownloadAsset<'static>>, request_id: Option<RequestId>) -> DownloadTurn {
        let mut queue = self.queue.lock().expect("download queue poisoned");
        let request = Arc::new(QueuedDownload {
            id: request_id.unwrap_or_else(|| queue.next_request_id()),
            progress: DownloadProgress::pending(scope, &assets),
            assets,
            ready: Notify::new(),
            cancelled: AtomicBool::new(false),
        });
        queue.waiting.push_back(request.clone());
        DownloadTurn { queue: self.queue.clone(), request, started: false }
    }

    async fn wait_for_turn(
        &self, turn: &mut DownloadTurn, cancelled: Option<&(dyn Fn() -> bool + Sync)>,
    ) -> Result<MutexGuard<'_, Option<DownloadProgress>>> {
        loop {
            let progress = self.progress.lock().await;
            if cancelled.is_some_and(|check| check()) {
                bail!("cancelled");
            }
            if turn.try_start(&self.cancel)? {
                return Ok(progress);
            }
            drop(progress);
            tokio::select! {
                _ = turn.request.ready.notified() => {},
                _ = tokio::time::sleep(std::time::Duration::from_millis(50)), if cancelled.is_some() => {},
            }
        }
    }

    /// Installs a whole set, several files at a time.
    ///
    /// One at a time was the reason a recogniser took as long as its slowest
    /// file and the panel showed whichever download happened to be current -
    /// the progress is one figure per downloader, so a queue of eight made it
    /// jump between them. Four at once saturates the line, and the set reports
    /// as one download: how much of everything it needs has arrived.
    ///
    /// That reporting is not decoration. The panel decides there is a download
    /// running by looking at this one figure, so a set that downloaded without
    /// touching it looked like nothing had happened at all: the request
    /// succeeded, the files arrived, and the interface redrew the same row with
    /// the same download button. That is what "the button does nothing" was.
    pub async fn install_all(&self, scope: &str, assets: &[&'static Asset]) -> Result<()> {
        self.install_with_hint(scope, assets, &mut None).await
    }

    pub(crate) async fn install_all_for_attempt(
        &self, scope: &str, request_id: RequestId, assets: &[&'static Asset], cancelled: Option<&(dyn Fn() -> bool + Sync)>,
    ) -> Result<()> {
        self.install_set(scope, assets, Some(request_id), None, &mut None, cancelled).await
    }

    pub(crate) fn queue_set(
        &self, scope: String, assets: Vec<&'static Asset>,
    ) -> impl std::future::Future<Output = ()> + use<> {
        let queued = self.queue_set_checked(scope, assets);
        async move { queued.await; }
    }

    /// Register synchronously so a panel can cancel even before the task
    /// starts. Only start dependent transfers if this specific turn succeeded.
    pub(crate) fn queue_set_checked(
        &self, scope: String, assets: Vec<&'static Asset>,
    ) -> impl std::future::Future<Output = bool> + use<> {
        self.queue_set_with_id(scope, assets).1
    }

    /// Post-install checks must report against the same turn as the transfer.
    pub(crate) fn queue_set_with_id(
        &self, scope: String, assets: Vec<&'static Asset>,
    ) -> (RequestId, impl std::future::Future<Output = bool> + use<>) {
        let assets: Vec<_> = assets.into_iter().map(DownloadAsset::select).collect();
        let (request_id, queued) = self.queue_selected_set(scope, assets, None);
        (request_id, async move { queued.await.is_ok() })
    }

    pub(crate) fn queue_verified_set_with_id(
        &self, scope: String, assets: Vec<&'static Asset>, ready: fn(&Downloader, &Asset) -> bool,
    ) -> Result<(RequestId, impl std::future::Future<Output = bool> + use<>)> {
        let assets: Vec<_> = assets.into_iter().map(DownloadAsset::select_verified).collect();
        anyhow::ensure!(!assets.is_empty(), "verified installation requires at least one component");
        anyhow::ensure!(assets.iter().all(|download| download.is_model_file()),
            "verified installation accepts only single-file models");
        anyhow::ensure!(assets.iter().all(|download| download.sha256.is_some()),
            "verified installation requires a checksum for each component");
        assets.iter().try_fold(0u64, |total, download| total.checked_add(download.asset.bytes))
            .context("verified installation size overflows u64")?;
        let (request_id, queued) = self.queue_selected_set_by(scope, assets, None, move |downloader, download| {
            let asset = download.asset;
            downloader.is_selected_verified(download)
                && download.matches_file_bytes(&downloader.path_of(asset))
                && ready(downloader, asset)
        });
        Ok((request_id, async move { queued.await.is_ok() }))
    }

    pub(crate) fn queue_selected_set(
        &self, scope: String, assets: Vec<DownloadAsset<'static>>, finalize: Option<FinalizeSet>,
    ) -> (RequestId, impl std::future::Future<Output = Result<()>> + use<>) {
        self.queue_selected_set_by(scope, assets, finalize, Self::is_selected_ready)
    }

    fn queue_selected_set_by<F, R: Readiness>(
        &self, scope: String, assets: Vec<DownloadAsset<'static>>, finalize: Option<FinalizeSet>, is_installed: F,
    ) -> (RequestId, impl std::future::Future<Output = Result<()>> + use<F, R>)
    where
        F: Fn(&Self, DownloadAsset<'static>) -> R + Copy + Send + 'static,
    {
        let turn = self.enqueue(&scope, assets.clone(), None);
        let request_id = turn.request.id;
        let downloader = self.clone();
        (request_id, async move {
            let outcome = downloader.install_queued_set(turn, assets, None, &mut None, None, is_installed, finalize).await;
            if let Err(error) = &outcome {
                downloader.fail_attempt(&scope, request_id, format!("{error:#}"));
            }
            outcome
        })
    }

    pub(crate) async fn install_with_hint(&self, scope: &str, assets: &[&'static Asset], hint: &mut Option<ManualArchive>) -> Result<()> {
        self.install_set(scope, assets, None, None, hint, None).await
    }

    pub(crate) async fn install_all_with_cancel(
        &self, scope: &str, assets: &[&'static Asset], cancelled: Option<&(dyn Fn() -> bool + Sync)>,
    ) -> Result<()> {
        self.install_set(scope, assets, None, None, &mut None, cancelled).await
    }

    pub(crate) async fn install_local_archive(&self, scope: &str, asset: &'static Asset, source: &Path) -> Result<()> {
        self.install_set(scope, &[asset], None, Some(source), &mut None, None).await
    }

    pub(crate) async fn install_local_archive_for_attempt(
        &self, scope: &str, request_id: RequestId, asset: &'static Asset, source: &Path, cancelled: Option<&(dyn Fn() -> bool + Sync)>,
    ) -> Result<()> {
        self.install_set(scope, &[asset], Some(request_id), Some(source), &mut None, cancelled).await
    }

    /// Reserve the verified transfer before acknowledging that it has started.
    pub(crate) async fn start_verified(&self, scope: &str, assets: Vec<&'static Asset>) -> Result<bool> {
        self.start_verified_selected(scope, assets.into_iter().map(DownloadAsset::select).collect()).await
    }

    pub(crate) async fn start_verified_selected(&self, scope: &str, assets: Vec<DownloadAsset<'static>>) -> Result<bool> {
        anyhow::ensure!(assets.iter().all(|download| download.sha256.is_some()),
            "verified installation requires a checksum for each component");
        self.start_background(scope, assets, true).await
    }

    async fn start_background(&self, scope: &str, assets: Vec<DownloadAsset<'static>>, verified: bool) -> Result<bool> {
        let mut progress = self.progress.lock().await;
        if verified && (
            progress.as_ref().is_some_and(|active| active.scope.as_deref() == Some(scope))
                || self.queue.lock().expect("download queue poisoned").waiting.iter()
                    .any(|request| request.progress.scope.as_deref() == Some(scope))
        ) {
            return Ok(true);
        }
        let pending: Vec<_> = assets.iter().copied().filter(|&download| !verified || !self.is_selected_verified(download)).collect();
        if pending.is_empty() {
            return Ok(false);
        }
        let mut turn = self.enqueue(scope, pending, None);
        let mut pending = turn.request.assets.clone();
        let total = if turn.try_start(&self.cancel)? {
            Some(self.register_set(&turn.request, &pending, &mut progress)?)
        } else {
            None
        };
        drop(progress);

        let downloader = self.clone();
        let scope = scope.to_owned();
        tokio::spawn(async move {
            let outcome = async {
                let total = match total {
                    Some(total) => total,
                    None => {
                        let mut progress = downloader.wait_for_turn(&mut turn, None).await?;
                        if verified {
                            pending.retain(|&download| !downloader.is_selected_verified(download));
                        }
                        downloader.register_set(&turn.request, &pending, &mut progress)?
                    }
                };
                if verified {
                    downloader.finish_set(&turn.request, &assets, &pending, total, None, &mut None, Self::is_selected_verified, None).await
                } else {
                    downloader.finish_single(&turn.request, pending[0]).await
                }
            }.await;
            if verified && let Err(error) = outcome {
                crate::studio_log!("Verified install failed for {scope}: {error:#}");
            }
        });
        Ok(true)
    }

    async fn install_set(
        &self, scope: &str, assets: &[&'static Asset], request_id: Option<RequestId>, source: Option<&Path>,
        hint: &mut Option<ManualArchive>, cancelled: Option<&(dyn Fn() -> bool + Sync)>,
    ) -> Result<()> {
        *hint = None;
        let assets: Vec<_> = assets.iter().copied().map(DownloadAsset::select).collect();
        if source.is_some() {
            anyhow::ensure!(assets.len() == 1 && selected_archive_name(assets[0]).is_some(),
                "this component has no pinned runtime archive");
        }
        let pending = self.missing_in_set(&assets, Self::is_selected_installed).await?;
        if pending.is_empty() {
            if let Some(request_id) = request_id {
                let mut result = DownloadProgress::pending(scope, &assets);
                result.done = true;
                self.queue.lock().expect("download queue poisoned").publish_result(request_id, result);
            }
            return Ok(());
        }
        let turn = self.enqueue(scope, pending, request_id);
        self.install_queued_set(turn, assets, source, hint, cancelled, Self::is_selected_ready, None).await
    }

    async fn install_queued_set<R: Readiness>(
        &self, mut turn: DownloadTurn, assets: Vec<DownloadAsset<'static>>, source: Option<&Path>,
        hint: &mut Option<ManualArchive>, cancelled: Option<&(dyn Fn() -> bool + Sync)>,
        is_installed: impl Fn(&Self, DownloadAsset<'static>) -> R + Copy + Send + 'static, finalize: Option<FinalizeSet>,
    ) -> Result<()> {
        let mut progress = self.wait_for_turn(&mut turn, cancelled).await?;
        let pending = self.missing_in_set(&turn.request.assets, is_installed).await?;
        let total = self.register_set(&turn.request, &pending, &mut progress)?;
        drop(progress);

        // Once active, the worker owns the turn and progress even if the caller stops waiting.
        let downloader = self.clone();
        let source = source.map(Path::to_owned);
        let (outcome, archive) = tokio::spawn(async move {
            let mut archive = None;
            let outcome = downloader.finish_set(&turn.request, &assets, &pending, total, source.as_deref(), &mut archive, is_installed, finalize).await;
            drop(turn);
            (outcome, archive)
        }).await.context("download worker stopped")?;
        *hint = archive;
        outcome
    }

    async fn missing_in_set<R: Readiness>(
        &self, assets: &[DownloadAsset<'static>], is_installed: impl Fn(&Self, DownloadAsset<'static>) -> R + Send + 'static,
    ) -> Result<Vec<DownloadAsset<'static>>> {
        let missing = move |assets: &[DownloadAsset<'static>], downloader: &Self| {
            let mut pending = Vec::new();
            for &download in assets {
                if !is_installed(downloader, download).checked()? {
                    pending.push(download);
                }
            }
            Ok(pending)
        };
        if assets.iter().any(|download| download.adapter_catalogue || is_native_model_file(download.asset)
            || download.verify_model_bytes) {
            let (assets, downloader) = (assets.to_vec(), self.clone());
            return tokio::task::spawn_blocking(move || missing(&assets, &downloader))
                .await.context("the model file check stopped")?;
        }
        missing(assets, self)
    }

    fn register_set(
        &self, request: &QueuedDownload, pending: &[DownloadAsset<'static>], progress: &mut Option<DownloadProgress>,
    ) -> Result<u64> {
        let total = pending.iter().map(|download| download.asset.bytes).sum();
        let validation = pending.iter().try_for_each(|download| validate_download(download.asset));
        let mut active = request.progress.clone();
        active.total_bytes = total;
        if let Err(error) = &validation {
            active.done = true;
            active.error = Some(format!("{error:#}"));
            self.queue.lock().expect("download queue poisoned").publish_result(request.id, active);
        } else {
            active.downloaded_bytes = pending.iter().map(|&download| self.selected_partial_bytes(download)).sum();
            *progress = Some(active);
        }
        validation.map(|()| total)
    }

    async fn finish_set<R: Readiness>(
        &self, request: &QueuedDownload, assets: &[DownloadAsset<'static>], pending: &[DownloadAsset<'static>], total: u64,
        source: Option<&Path>, hint: &mut Option<ManualArchive>, is_installed: impl Fn(&Self, DownloadAsset<'static>) -> R + Send + 'static,
        finalize: Option<FinalizeSet>,
    ) -> Result<()> {
        const AT_ONCE: usize = 4;
        let mut finished = 0u64;
        let mut failure = None;
        let mut manual_archive = None;
        for batch in pending.chunks(AT_ONCE) {
            // One cell per download, summed by the reporter below: four
            // downloads writing to one counter is what made the bar jump
            // between files and reset.
            let cells: Vec<Arc<Mutex<Option<DownloadProgress>>>> = batch
                .iter()
                .map(|download| {
                    let asset = download.asset;
                    Arc::new(Mutex::new(Some(DownloadProgress {
                        asset_id: asset.id.to_string(),
                        scope: request.progress.scope.clone(),
                        downloaded_bytes: self.selected_partial_bytes(*download),
                        total_bytes: asset.bytes,
                        done: false,
                        error: None,
                        manual_archive: None,
                    })))
                })
                .collect();
            let reporter = self.publish_sum(finished, total, cells.clone());
            let outcomes =
                futures_util::future::join_all(batch.iter().zip(&cells).map(|(&download, cell)| async move {
                    let asset = download.asset;
                    match source {
                        Some(archive) => {
                            let into = (!asset.pick.is_empty() || asset.unzip_into.is_some()).then(|| self.picked_into(asset));
                            settle_apart(download, archive.to_owned(), self.record_of(asset), self.root.clone(), into, true, self.cancel.clone()).await
                        }
                        None => self.fetch_now(download, cell).await,
                    }
                })).await;
            reporter.abort();
            let _ = reporter.await;
            finished += batch.iter().map(|download| download.asset.bytes).sum::<u64>();
            if let Some((download, error)) = batch.iter().zip(outcomes).find_map(|(&download, result)| result.err().map(|error| (download, error))) {
                manual_archive = manual_archive_hint(download, &self.path_of(download.asset), &error);
                failure = Some(error);
                break;
            }
        }

        let mut outcome = match failure {
            Some(error) if self.cancel.load(std::sync::atomic::Ordering::Relaxed) => {
                let _ = error;
                Err(anyhow::anyhow!("cancelled"))
            }
            Some(error) => Err(error),
            None => match self.missing_in_set(assets, is_installed).await {
                Ok(missing) => match missing.first() {
                    Some(download) => Err(anyhow::anyhow!("{} finished downloading but its files are not on disk", download.asset.label)),
                    None => Ok(()),
                },
                Err(error) => Err(error),
            },
        };
        let has_finalizer = finalize.is_some();
        if let Some(finalize) = finalize {
            // Keep this turn and its progress through publication. A later request
            // must not reset cancellation while this one still commits its files.
            let cancelled = self.cancel.load(Ordering::Relaxed);
            if cancelled {
                outcome = Err(anyhow::anyhow!("cancelled"));
            }
            let transferred = outcome.is_ok();
            let finalized = tokio::task::spawn_blocking(move || finalize(transferred, cancelled))
                .await.context("the download finalizer stopped").and_then(|result| result);
            outcome = outcome.and(finalized);
        }
        *hint = manual_archive.filter(|_| !self.cancel.load(std::sync::atomic::Ordering::Relaxed));
        let mut progress = self.progress.lock().await;
        if !has_finalizer && outcome.is_ok() && assets.iter().any(|download| download.verify_model_bytes) {
            outcome = self.check_cancelled();
        }
        let mut queue = self.queue.lock().expect("download queue poisoned");
        if let Some(mut active) = progress.take() {
            active.done = true;
            active.error = outcome.as_ref().err().map(|error| format!("{error:#}"));
            active.manual_archive = hint.clone();
            if outcome.is_ok() {
                active.downloaded_bytes = total;
            }
            queue.publish_result(request.id, active);
        }
        outcome
    }

    /// Reports what a running batch has fetched, as one figure for the set.
    ///
    /// Aborted by the caller when the batch ends, which is why it may loop for
    /// ever: it has nothing to decide, only something to add up.
    fn publish_sum(&self, finished: u64, total: u64, cells: Vec<Arc<Mutex<Option<DownloadProgress>>>>) -> tokio::task::JoinHandle<()> {
        let progress = self.progress.clone();
        tokio::spawn(async move {
            loop {
                let mut written = finished;
                for cell in &cells {
                    if let Some(active) = cell.lock().await.as_ref() {
                        written += active.downloaded_bytes;
                    }
                }
                if let Some(active) = progress.lock().await.as_mut() {
                    active.downloaded_bytes = written.min(total);
                }
                tokio::time::sleep(std::time::Duration::from_millis(400)).await;
            }
        })
    }

    /// Downloads one asset into the given progress cell, which can be private
    /// to that asset when several are running as one set.
    async fn fetch_now(&self, download: DownloadAsset<'static>, cell: &Arc<Mutex<Option<DownloadProgress>>>) -> Result<()> {
        let asset = download.asset;
        if download.adapter_catalogue {
            // An adapter can have several coupled files. Hold them outside the engine's
            // directory until the library can publish the entire adapter together.
            let staged = self.adapter_staging_path(download);
            return fetch(&self.http, download, &staged, cell, self.cancel.clone()).await.map(|_| ());
        }
        let target = self.path_of(asset);
        let record = self.record_of(asset);
        if !asset.pick.is_empty() {
            // The whole archive over the resumable downloader, then the wanted
            // files extracted locally. Reading named files straight out of a
            // remote zip over range requests was clever and fragile: a separate
            // client with no resume, no retry and no rate-limit handling, so a
            // slow or interrupted connection sat at nought bytes until a ten
            // minute timeout. NVIDIA's cuBLAS archive is almost all the two
            // libraries anyway - nineteen megabytes of difference bought a
            // download that survives a bad line.
            let (sha256, files) = download_and_extract_named(&self.http, download, &target, &self.picked_into(asset), cell, self.cancel.clone(), &record, &self.root).await?;
            make_programs_executable(asset.marker, &files)?;
            return crate::install_record::write(&record, asset.url, &sha256, &files, &self.root);
        }
        if let Some((staged, bytes, sha256)) = manual_beat_model(download, &target) {
            let destination = target.clone();
            let cancel = self.cancel.clone();
            let published = tokio::task::spawn_blocking(move || {
                publish_manual_beat(download, &staged, &destination, bytes, &cancel)
                    .with_context(|| format!("{}: expected {bytes} bytes, SHA-256 {sha256}", staged.display()))
            }).await??;
            if published {
                let verified = DownloadAsset { verify_model_bytes: true, ..download };
                // Cancellation stops at publication; a failed receipt keeps the installing mark for retry.
                let finish_receipt = Arc::new(AtomicBool::new(false));
                return settle_apart(verified, target, record, self.root.clone(), None, false, finish_receipt).await;
            }
        }
        let target = fetch(&self.http, download, &target, cell, self.cancel.clone()).await?;
        settle_apart(download, target, record, self.root.clone(), asset.unzip_into.map(|flavour| self.runtime_dir(flavour)), false, self.cancel.clone()).await
    }

    /// Queues one download in the background. An interrupted file resumes
    /// from what is already on disk.
    pub async fn install(&self, scope: &str, asset: &'static Asset) -> Result<()> {
        validate_download(asset)?;
        self.start_background(scope, vec![DownloadAsset::select(asset)], false).await.map(|_| ())
    }

    async fn finish_single(&self, request: &QueuedDownload, download: DownloadAsset<'static>) -> Result<()> {
        let asset = download.asset;
        // The archive is normally discarded after unpacking. A repeated
        // setup request must also work offline after moving the data folder.
        let already_installed = asset.id == "onnxruntime" && self.is_selected_installed(download);
        let outcome = if already_installed { Ok(()) } else { self.fetch_now(download, &self.progress).await };
        let mut progress = self.progress.lock().await;
        let mut queue = self.queue.lock().expect("download queue poisoned");
        if let Some(mut active) = progress.take() {
            active.done = true;
            active.error = outcome.as_ref().err().map(|error| error.to_string());
            active.manual_archive = outcome.as_ref().err().and_then(|error| manual_archive_hint(download, &self.path_of(asset), error));
            if already_installed {
                active.downloaded_bytes = 0;
                active.total_bytes = 0;
            }
            queue.publish_result(request.id, active);
        }
        outcome
    }
}

fn is_native_model_file(asset: &Asset) -> bool {
    if crate::separation::stem_weight_family(asset).is_some() {
        return true;
    }
    asset.kind == AssetKind::Model && Path::new(asset.relative_path).strip_prefix("models").is_ok_and(|path| {
        path.starts_with(crate::ace::ENGINE_ID) || path.starts_with(crate::native_minimax::ENGINE_ID) || path.starts_with("recipes")
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct ModelFileState {
    size: u64,
    modified: SystemTime,
}

type ModelVerdict = Arc<QueueMutex<Option<(ModelFileState, bool)>>>;

fn model_verdict(path: &Path, pinned: &'static str) -> ModelVerdict {
    type Verdicts = HashMap<(PathBuf, &'static str), ModelVerdict>;
    static VERDICTS: LazyLock<QueueMutex<Verdicts>> = LazyLock::new(QueueMutex::default);
    VERDICTS.lock().expect("native model cache poisoned")
        .entry((path.to_owned(), pinned)).or_default().clone()
}

impl ModelFileState {
    fn read(path: &Path) -> io::Result<Self> {
        let metadata = fs::metadata(path)?;
        if !metadata.is_file() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a regular file"));
        }
        Ok(Self { size: metadata.len(), modified: metadata.modified()? })
    }
}

/// Call on the blocking pool when invoked from the async runtime.
pub(crate) fn model_file_matches(bytes: u64, pinned: Option<&'static str>, path: &Path) -> bool {
    let Some(pinned) = pinned else {
        return fs::metadata(path).is_ok_and(|metadata| metadata.is_file() && metadata.len() == bytes);
    };
    let verdict = model_verdict(path, pinned);
    let mut verdict = verdict.lock().expect("native model verdict poisoned");
    let Ok(state) = ModelFileState::read(path) else {
        *verdict = None;
        return false;
    };
    if state.size != bytes {
        *verdict = None;
        return false;
    }
    // A receipt can change independently of the weight file, so cache only hash verdicts.
    let record_path = crate::install_record::record_path(path);
    if let Ok(record_state) = ModelFileState::read(&record_path)
        && record_state.modified >= state.modified
        && !crate::install_record::under_way(&record_path)
        && let Some(record) = crate::install_record::read(&record_path)
        && record.sha256 == pinned
        && let [file] = record.files.as_slice()
        && file.size == bytes
    {
        let recorded_path = Path::new(&file.path);
        // The downloader writes paths relative to the Studio root, not to the receipt.
        let names_model = path.file_name() == Some(recorded_path.as_os_str())
            || (recorded_path.starts_with("models") && path.ends_with(recorded_path));
        if names_model
            && ModelFileState::read(&record_path).is_ok_and(|current| current == record_state)
            && !crate::install_record::under_way(&record_path)
            && ModelFileState::read(path).is_ok_and(|current| current == state)
        {
            return true;
        }
    }
    if let Some((known, matches)) = *verdict && known == state {
        return matches;
    }
    let actual = match crate::install_record::sha256_of(path) {
        Ok(actual) => actual,
        Err(error) => {
            eprintln!("[ERROR] {} could not be hashed: {error:#}", path.display());
            return false;
        }
    };
    if !ModelFileState::read(path).is_ok_and(|current| current == state) {
        return false;
    }
    let matches = actual == pinned;
    *verdict = Some((state, matches));
    matches
}

async fn fetch(
    http: &reqwest::Client,
    download: DownloadAsset<'_>,
    target: &Path,
    progress: &Arc<Mutex<Option<DownloadProgress>>>,
    cancel: Arc<std::sync::atomic::AtomicBool>,
) -> Result<PathBuf> {
    let DownloadAsset { asset, sha256, expected_bytes, adapter_catalogue, verify_model_bytes } = download;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).with_context(|| format!("create {}", parent.display()))?;
    }
    if adapter_catalogue {
        if target.is_file() {
            let (asset, path) = (*asset, target.to_path_buf());
            let reusable = tokio::task::spawn_blocking(move || {
                DownloadAsset { asset: &asset, sha256, expected_bytes, adapter_catalogue, verify_model_bytes }.matches_staged_file(&path)
            }).await?;
            anyhow::ensure!(!cancel.load(Ordering::Relaxed), "cancelled");
            if reusable {
                return Ok(target.to_path_buf());
            }
            // Only a rejected staging file is discarded; the installed adapter is untouched.
            fs::remove_file(target).with_context(|| format!("discard {}", target.display()))?;
        }
        fetch_absent(http, download, target, progress, cancel).await?;
        return Ok(target.to_path_buf());
    }
    let reusable = if download.requires_model_check() {
        let (asset, path) = (*asset, target.to_path_buf());
        tokio::task::spawn_blocking(move || {
            DownloadAsset { asset: &asset, sha256, expected_bytes, adapter_catalogue, verify_model_bytes }.matches_staged_file(&path)
        }).await?
    } else {
        holds_selected(asset.kind == AssetKind::Model, sha256, target).await
    };
    if reusable {
        return Ok(target.to_path_buf());
    }
    if let Some(archive) = release_archive_alias(download, target).filter(|path| path.is_file()) {
        let (asset, local) = (*asset, archive.clone());
        tokio::task::spawn_blocking(move || check_staged_archive(DownloadAsset { asset: &asset, sha256, expected_bytes, adapter_catalogue, verify_model_bytes }, &local)).await??;
        return Ok(archive);
    }
    // an earlier pin's file of this name waits beside it, and comes back when today's does not arrive
    let earlier = PathBuf::from(format!("{}.earlier", target.display()));
    let set_aside = target.is_file();
    if set_aside {
        fs::rename(target, &earlier).with_context(|| format!("set {} aside", target.display()))?;
    }
    let mut outcome = fetch_absent(http, download, target, progress, cancel).await;
    if set_aside && outcome.is_ok() {
        let (asset, file) = (*asset, target.to_path_buf());
        outcome = tokio::task::spawn_blocking(move || check_downloaded_file(DownloadAsset { asset: &asset, sha256, expected_bytes, adapter_catalogue, verify_model_bytes }, &file).map(|_| ()))
            .await
            .unwrap_or_else(|error| Err(anyhow::anyhow!("the check of {} failed: {error}", target.display())));
    }
    if set_aside {
        if outcome.is_ok() {
            fs::remove_file(&earlier).ok();
        } else if !target.exists() {
            if let Err(error) = fs::rename(&earlier, target) {
                eprintln!("[ERROR] {} was not put back after the download failed: {error}", target.display());
            }
        }
    }
    outcome.map(|()| target.to_path_buf())
}

pub(crate) fn release_archive_name(asset: &Asset) -> Option<&'static str> {
    selected_archive_name(DownloadAsset::select(asset))
}

fn selected_archive_name(DownloadAsset { asset, sha256, .. }: DownloadAsset<'_>) -> Option<&'static str> {
    if asset.kind != AssetKind::Runtime || (asset.unzip_into.is_none() && asset.pick.is_empty()) || sha256.is_none() {
        return None;
    }
    let filename = asset.url.rsplit('/').next()?;
    if ![".zip", ".tgz", ".tar.gz", ".tar.xz", ".whl"].iter().any(|suffix| filename.ends_with(suffix)) {
        return None;
    }
    Some(filename)
}

/// Recognize an archive saved under its release filename beside the studio's download path.
fn release_archive_alias(download: DownloadAsset<'_>, target: &Path) -> Option<PathBuf> {
    let alias = target.with_file_name(selected_archive_name(download)?);
    (alias != target).then_some(alias)
}

fn manual_beat_model(download: DownloadAsset<'_>, target: &Path) -> Option<(PathBuf, u64, &'static str)> {
    let asset = download.asset;
    if asset.id != "beat-this" || asset.relative_path != "models/audio-facts/beat_this.onnx"
        || download.adapter_catalogue || !download.is_model_file()
    {
        return None;
    }
    let bytes = download.expected_bytes.filter(|&bytes| bytes > 0)?;
    let sha256 = download.sha256.filter(|pin| pin.len() == 64 && pin.bytes().all(|byte| byte.is_ascii_hexdigit()))?;
    let pin = crate::components::asset_pin(asset.url)?;
    if pin.bytes != bytes || pin.sha256 != sha256 {
        return None;
    }
    Some((target.with_file_name("manual").join("beat_this.onnx"), bytes, sha256))
}

#[cfg(windows)]
fn open_manual_beat(staged: &Path) -> io::Result<fs::File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
    };

    // Deny write/delete sharing on the directory until the child handle is open.
    let mut options = fs::File::options();
    options.read(true).share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
    let directory = options.open(staged.parent().unwrap())?;
    let metadata = directory.metadata()?;
    if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "expected a plain manual directory"));
    }
    let file = options.open(staged)?;
    if file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "manual model is a reparse point"));
    }
    Ok(file)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn open_manual_beat(staged: &Path) -> io::Result<fs::File> {
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::fs::OpenOptionsExt;
    #[cfg(target_os = "linux")]
    use libc::{openat, O_CLOEXEC, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK};
    #[cfg(target_os = "macos")]
    const O_DIRECTORY: i32 = 0x100000;
    #[cfg(target_os = "macos")]
    const O_NOFOLLOW: i32 = 0x100;
    #[cfg(target_os = "macos")]
    const O_CLOEXEC: i32 = 0x1000000;
    #[cfg(target_os = "macos")]
    const O_NONBLOCK: i32 = 0x4;
    #[cfg(target_os = "macos")]
    unsafe extern "C" {
        fn openat(fd: i32, path: *const std::ffi::c_char, flags: i32, ...) -> i32;
    }
    let directory = fs::File::options().read(true).custom_flags(O_DIRECTORY | O_NOFOLLOW).open(staged.parent().unwrap())?;
    // The directory descriptor pins the parent even if renamed. Nonblocking open also
    // lets us reject a FIFO by handle without waiting for a writer.
    let flags = O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK;
    let fd = unsafe { openat(directory.as_raw_fd(), c"beat_this.onnx".as_ptr(), flags) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: openat returned a fresh descriptor owned by this call.
    Ok(unsafe { fs::File::from_raw_fd(fd) })
}

fn publish_manual_beat(
    download: DownloadAsset<'_>, staged: &Path, target: &Path, bytes: u64, cancel: &AtomicBool,
) -> Result<bool> {
    use std::io::Read;

    let record = crate::install_record::record_path(target);
    if crate::install_record::under_way(&record) {
        match fs::symlink_metadata(target) {
            Ok(metadata) => {
                anyhow::ensure!(metadata.is_file() && download.matches_file_bytes(target),
                    "refusing to replace {}", target.display());
                return Ok(true);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    let source = match open_manual_beat(staged) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    anyhow::ensure!(source.metadata()?.is_file(), "manual model is not a regular file");
    match fs::symlink_metadata(target) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
        Ok(_) => bail!("refusing to replace {}", target.display()),
    }
    anyhow::ensure!(!cancel.load(Ordering::Relaxed), "cancelled");
    let mut copy = tempfile::NamedTempFile::new_in(target.parent().context("missing model directory")?)?;
    let limit = bytes.checked_add(1).context("invalid model size")?;
    io::copy(&mut source.take(limit), &mut copy)?;
    anyhow::ensure!(download.matches_file_bytes(copy.path()), "manual model differs from the pinned bytes");
    anyhow::ensure!(!cancel.load(Ordering::Relaxed), "cancelled");
    crate::install_record::begin(&record)?;
    anyhow::ensure!(!cancel.load(Ordering::Relaxed), "cancelled");
    copy.persist_noclobber(target)?;
    Ok(true)
}

fn manual_archive_hint(download: DownloadAsset<'_>, target: &Path, error: &anyhow::Error) -> Option<ManualArchive> {
    let asset = download.asset;
    if !asset.url.starts_with("https://")
        || !matches!(failure_code(error), "network" | "proxy" | "http_status" | "rate_limited")
    {
        return None;
    }
    if let Some((path, bytes, sha256)) = manual_beat_model(download, target) {
        return Some(ManualArchive {
            url: asset.url, path, kind: Some(AssetKind::Model), bytes: Some(bytes), sha256: Some(sha256),
        });
    }
    Some(ManualArchive {
        url: asset.url,
        path: target.with_file_name(selected_archive_name(download)?),
        kind: None,
        bytes: None,
        sha256: None,
    })
}

fn check_staged_archive(download: DownloadAsset<'_>, archive: &Path) -> Result<String> {
    let pinned = download.sha256.context("this component has no pinned runtime archive")?;
    if download.expected_bytes.is_some() {
        download.check_size(fs::metadata(archive)?.len())?;
    }
    let got = crate::install_record::sha256_of(archive)?;
    let url = download.asset.url;
    anyhow::ensure!(got == pinned,
        "{} does not match the SHA-256 of the archive for this version: {url}; {got} differs from the pinned {pinned}", archive.display());
    Ok(got)
}

/// ONNX releases may be unreachable from networks that cannot connect to GitHub at all (#276): mirrors are offered
/// only for pinned files, and every source is checked against the pin.
#[cfg(test)]
fn onnx_sources(url: &str) -> Option<Vec<String>> {
    crate::pin_sha::sha256(url)?;
    Some(sources(url))
}

async fn unless_cancelled<T>(cancel: &std::sync::atomic::AtomicBool, work: impl std::future::Future<Output = Result<T>>) -> Result<T> {
    tokio::select! {
        biased;
        _ = async {
            while !cancel.load(std::sync::atomic::Ordering::Relaxed) {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        } => bail!("cancelled"),
        result = work => result,
    }
}

fn try_another_source(error: &anyhow::Error) -> bool {
    matches!(failure_code(error), "network" | "http_status" | "rate_limited" | "size_mismatch" | "catalogue_size_mismatch" | "hash_mismatch")
        || error.chain().any(|cause| cause.downcast_ref::<reqwest::Error>().is_some_and(|error| error.is_body() || error.is_decode() || error.is_request() || error.is_timeout()))
}

/// A neighbouring studio can have the same model under the same relative path, even
/// in folders (such as midi/models) excluded from the general file search.
fn take_model_from_installations(
    download: DownloadAsset<'_>, target: &Path, own_root: &Path,
    neighbors: &[studio_hub_client::neighbors::Neighbor], cancel: &AtomicBool,
) -> bool {
    let asset = download.asset;
    let Ok(relative) = target.strip_prefix(own_root) else { return false };
    if !relative.components().all(|part| matches!(part, std::path::Component::Normal(_))) {
        return false;
    }
    let relative = if download.adapter_catalogue {
        // Find the neighbour's installed adapter, not its private staging directory.
        let Some(adapter_root) = target.ancestors().find_map(|path| {
            let name = path.file_name()?.to_str()?.strip_prefix('.')?.strip_suffix(ADAPTER_DOWNLOADS_SUFFIX)?;
            Some(path.with_file_name(name))
        }) else { return false };
        let Ok(studio_relative) = adapter_root.strip_prefix(own_root) else { return false };
        studio_relative.join(asset.relative_path)
    } else {
        relative.to_owned()
    };
    for neighbor in neighbors {
        let source = neighbor.data_dir.join(&relative);
        if !source.is_file() { continue; }
        match take_download_from_neighbor(download, &source, target, cancel) {
            Ok(()) => {
                note_taken(asset.id, target, &neighbor.app);
                return true;
            }
            Err(error) => report_take_failure(target, &neighbor.app, &error),
        }
    }
    false
}

fn take_download_from_neighbor(download: DownloadAsset<'_>, source: &Path, target: &Path, cancel: &AtomicBool) -> io::Result<()> {
    if !download.adapter_catalogue {
        return studio_hub_client::neighbors::take_file(source, target, true, |staged| download.matches_staged_file(staged));
    }
    let is_cancelled = || cancel.load(Ordering::Relaxed);
    if is_cancelled() {
        return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
    }
    let destination = target.parent().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no adapter staging directory"))?;
    let staging = tempfile::tempdir_in(destination)?;
    let staged = staging.path().join("neighbor");
    if fs::hard_link(source, &staged).is_err() {
        fs::copy(source, &staged)?;
    }
    if !download.matches_staged_file(&staged) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "the neighboring adapter does not match its catalogue pin"));
    }
    if is_cancelled() {
        return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
    }
    fs::rename(staged, target)
}

/// `fetch` once nothing lies at `target`: from another program that has the file, or downloaded into `.part`.
async fn fetch_absent(
    http: &reqwest::Client,
    download: DownloadAsset<'_>,
    target: &Path,
    progress: &Arc<Mutex<Option<DownloadProgress>>>,
    cancel: Arc<std::sync::atomic::AtomicBool>,
) -> Result<()> {
    let DownloadAsset { asset, sha256, expected_bytes, adapter_catalogue, verify_model_bytes } = download;
    if asset.kind == AssetKind::Model && asset.pick.is_empty() && asset.unzip_into.is_none() && sha256.is_some() {
        if let Some(own_root) = crate::studio_data_root()
            && (!verify_model_bytes || target.starts_with(&own_root)) {
            let (asset, target) = (*asset, target.to_owned());
            let checking_cancel = cancel.clone();
            let taken = tokio::task::spawn_blocking(move || {
                let neighbors = studio_hub_client::neighbors::others(&own_root);
                take_model_from_installations(DownloadAsset { asset: &asset, sha256, expected_bytes, adapter_catalogue, verify_model_bytes },
                    &target, &own_root, &neighbors, &checking_cancel)
            }).await?;
            if taken { return Ok(()); }
        }
    }
    // How big it is and whether it can be fetched in pieces, asked of the
    // server rather than assumed - both answers come from one ranged byte.
    if adapter_catalogue && let Some((_, file)) = crate::adapters::kaggle_model_file(asset.url) {
        let download = download.check_adapter_pin()?;
        let http = kaggle_download_client(asset.url, file)?;
        return fetch_verified_source(&http, download, target, progress, cancel, asset.url).await;
    }
    if sha256.is_none() {
        let url = crate::net::model_url(asset.url);
        return fetch_from(http, download, target, progress, cancel, &url, false).await;
    }
    fetch_mirrors(http, download, target, progress, cancel, sources(asset.url)).await
}

fn allowed_kaggle_redirect(url: &reqwest::Url, file: &str) -> bool {
    if url.scheme() != "https" || url.host_str() != Some("storage.googleapis.com")
        || url.port_or_known_default() != Some(443) || !url.username().is_empty()
        || url.password().is_some() || url.fragment().is_some()
    {
        return false;
    }
    let Some(path) = url.path().strip_prefix("/kagglesdsdata/models/") else { return false };
    let mut segments = path.splitn(3, '/');
    (0..2).all(|_| segments.next().is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())))
        && segments.next() == Some(file)
}

fn kaggle_download_client(origin: &'static str, file: &'static str) -> Result<reqwest::Client> {
    use reqwest::redirect::Policy;
    use std::time::Duration;

    // Use the Studio proxy and timeouts, but not generic mirrors or redirects.
    // A single signed object URL is enough for each probe and subsequent range.
    Ok(crate::net::builder()
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(60))
        .redirect(Policy::custom(move |attempt| {
            if attempt.previous().len() == 1 && attempt.previous()[0].as_str() == origin
                && allowed_kaggle_redirect(attempt.url(), file)
            {
                attempt.follow()
            } else {
                attempt.error("Kaggle redirected outside its model file storage")
            }
        }))
        .build()?)
}

/// Where a pinned file is fetched from, in order: its address, the mirrors the component catalogue lists, and for a
/// Hugging Face file HF-Mirror, which a network that cannot reach Hugging Face often can. Every source is checked
/// against the pin, so a mirror cannot change the file.
fn sources(url: &str) -> Vec<String> {
    let mut sources = vec![crate::net::model_url(url)];
    let mirrors = crate::components::mirrors(url).into_iter().chain(Some(crate::net::mirror_url(url)));
    for mirror in mirrors {
        let mirror = crate::net::model_url(&mirror);
        if !sources.contains(&mirror) {
            sources.push(mirror);
        }
    }
    sources
}

fn picked_archive_partial(destination: &Path, asset: &Asset) -> PathBuf {
    destination.join(format!("{}.part-archive", asset.id))
}

fn partial_for_target(asset: &Asset, target: &Path) -> PathBuf {
    if !asset.pick.is_empty() {
        if let Some(destination) = target.parent() {
            return picked_archive_partial(destination, asset);
        }
    }
    target.with_extension("part")
}

fn partial_for_download(download: DownloadAsset<'_>, target: &Path) -> PathBuf {
    if download.adapter_catalogue {
        // The catalogue may contain both adapter_config.safetensors and adapter_config.json.
        let mut part = target.as_os_str().to_owned();
        part.push(".part");
        return PathBuf::from(part);
    }
    partial_for_target(download.asset, target)
}

#[derive(Debug)]
struct CatalogueSizeMismatch {
    label: &'static str,
    actual: u64,
    expected: u64,
}

impl std::fmt::Display for CatalogueSizeMismatch {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{} has {} bytes, the catalogue requires {}", self.label, self.actual, self.expected)
    }
}

impl std::error::Error for CatalogueSizeMismatch {}

#[derive(Debug)]
struct MirrorFailures(Vec<(String, anyhow::Error)>);

impl std::fmt::Display for MirrorFailures {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for (index, (source, error)) in self.0.iter().enumerate() {
            if index > 0 {
                formatter.write_str(" | ")?;
            }
            write!(formatter, "{source}: {error:#}")?;
        }
        Ok(())
    }
}

impl std::error::Error for MirrorFailures {}

async fn fetch_mirrors(
    http: &reqwest::Client,
    download: DownloadAsset<'_>,
    target: &Path,
    progress: &Arc<Mutex<Option<DownloadProgress>>>,
    cancel: Arc<std::sync::atomic::AtomicBool>,
    sources: impl AsRef<[String]>,
) -> Result<()> {
    let mut failures = Vec::new();
    for source in sources.as_ref() {
        match fetch_verified_source(http, download, target, progress, cancel.clone(), source).await {
            Ok(()) => return Ok(()),
            Err(_) if cancel.load(std::sync::atomic::Ordering::Relaxed) => bail!("cancelled"),
            Err(error) if !try_another_source(&error) => return Err(error),
            Err(error) => failures.push((source.clone(), error)),
        }
    }
    Err(MirrorFailures(failures).into())
}

async fn fetch_verified_source(
    http: &reqwest::Client,
    download: DownloadAsset<'_>,
    target: &Path,
    progress: &Arc<Mutex<Option<DownloadProgress>>>,
    cancel: Arc<std::sync::atomic::AtomicBool>,
    source: &str,
) -> Result<()> {
    let resumed = crate::chunked::on_disk(&partial_for_download(download, target)) > 0;
    match fetch_from(http, download, target, progress, cancel.clone(), source, true).await {
        Err(error) if resumed && failure_code(&error) == "hash_mismatch" && !cancel.load(std::sync::atomic::Ordering::Relaxed) => {
            fetch_from(http, download, target, progress, cancel, source, true).await
        }
        result => result,
    }
}

async fn fetch_from(
    http: &reqwest::Client,
    download: DownloadAsset<'_>,
    target: &Path,
    progress: &Arc<Mutex<Option<DownloadProgress>>>,
    cancel: Arc<std::sync::atomic::AtomicBool>,
    source: &str,
    verify_before_publish: bool,
) -> Result<()> {
    let DownloadAsset { asset, sha256, adapter_catalogue, verify_model_bytes, .. } = download;
    let probe = async {
        if verify_before_publish {
            crate::chunked::probe_with_mirror(http, source, None).await
        } else {
            crate::chunked::probe(http, source).await
        }
    };
    let (plan, url) = unless_cancelled(&cancel, probe).await?;
    if plan.total > 0 {
        download.check_size(plan.total)?;
        if !verify_before_publish {
            crate::sizes::learn(asset.url, plan.total);
        }
        // another program of timoncool's has it: taken from there, by copy too when it is on another drive
        let (to, total) = (target.to_path_buf(), plan.total);
        let asset = *asset;
        let expected_bytes = download.expected_bytes;
        let checking_cancel = cancel.clone();
        let taken = tokio::task::spawn_blocking(move || {
            if verify_model_bytes && !crate::studio_data_root().is_some_and(|root| to.starts_with(root)) {
                return None;
            }
            let (source, app) = to.file_name().and_then(|name| studio_hub_client::neighbors::find_file(name, total, to.parent().and_then(Path::file_name)))?;
            let download = DownloadAsset { asset: &asset, sha256, expected_bytes, adapter_catalogue, verify_model_bytes };
            Some((take_download_from_neighbor(download, &source, &to, &checking_cancel), app))
        })
        .await
        .ok()
        .flatten();
        match taken {
            Some((Ok(()), app)) => {
                note_taken(asset.id, target, &app);
                return Ok(());
            }
            Some((Err(error), app)) => report_take_failure(target, &app, &error),
            None => {}
        }
    }

    let part = partial_for_download(download, target);
    let written = Arc::new(std::sync::atomic::AtomicU64::new(0));
    // The panel reads one figure; the pieces write to another, from four tasks
    // at once. This copies the second into the first while they work.
    let reporter = {
        let (written, progress) = (written.clone(), progress.clone());
        tokio::spawn(async move {
            loop {
                let value = written.load(std::sync::atomic::Ordering::Relaxed);
                if let Some(active) = progress.lock().await.as_mut() {
                    active.downloaded_bytes = value;
                }
                tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            }
        })
    };
    // A broken range stops its siblings without marking the whole download as cancelled by the user.
    let attempt_stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let outcome = unless_cancelled(&cancel, crate::chunked::fetch(http, &url, &part, plan, written.clone(), attempt_stop)).await;
    reporter.abort();
    let _ = reporter.await;
    outcome?;
    if let Some(active) = progress.lock().await.as_mut() {
        active.downloaded_bytes = written.load(std::sync::atomic::Ordering::Relaxed);
    }

    let size = fs::metadata(&part)?.len();
    if plan.total > 0 && size != plan.total {
        bail!("{} has {size} bytes, the server said {}", asset.label, plan.total);
    }
    download.check_size(size)?;
    if adapter_catalogue {
        let target = target.to_owned();
        let asset = *asset;
        let expected_bytes = download.expected_bytes;
        return tokio::task::spawn_blocking(move || {
            let download = DownloadAsset { asset: &asset, sha256, expected_bytes, adapter_catalogue, verify_model_bytes };
            let state = ModelFileState::read(&part)?;
            download.check_size(state.size)?;
            if sha256.is_some() {
                crate::pin_sha::check_expected(sha256, &part)?;
            }
            anyhow::ensure!(ModelFileState::read(&part)? == state,
                "{} changed while its catalogue pin was being checked", part.display());
            anyhow::ensure!(!cancel.load(Ordering::Relaxed), "cancelled");
            fs::rename(&part, &target).with_context(|| format!("stage {}", target.display()))?;
            crate::sizes::learn(asset.url, state.size);
            Ok(())
        }).await.context("the adapter file check stopped")?;
    }
    if verify_before_publish {
        if let Some(pinned) = sha256.filter(|_| download.requires_model_check()) {
            let (original, target) = (asset.url, target.to_owned());
            return tokio::task::spawn_blocking(move || {
                let state = ModelFileState::read(&part)?;
                crate::pin_sha::check_expected(Some(pinned), &part)?;
                anyhow::ensure!(ModelFileState::read(&part)? == state,
                    "{} changed while its SHA-256 was being checked", part.display());
                crate::sizes::learn(original, size);
                let verdict = model_verdict(&target, pinned);
                let mut verdict = verdict.lock().expect("native model verdict poisoned");
                anyhow::ensure!(!cancel.load(Ordering::Relaxed), "cancelled");
                fs::rename(&part, &target).with_context(|| format!("publish {}", target.display()))?;
                *verdict = Some((state, true));
                Ok(())
            }).await.context("the model file check stopped")?;
        }
        let staged = part.clone();
        tokio::task::spawn_blocking(move || crate::pin_sha::check_expected(sha256, &staged)).await??;
        crate::sizes::learn(asset.url, size);
        if cancel.load(std::sync::atomic::Ordering::Relaxed) {
            bail!("cancelled");
        }
    }
    fs::rename(&part, target).with_context(|| format!("publish {}", target.display()))?;
    Ok(())
}

/// Says once per file why a neighbour's copy could not be taken: the setup screen asks every second.
pub(crate) fn report_take_failure(target: &Path, app: &str, error: &io::Error) {
    // a link does not cross drives; installing takes such a file by copy
    if error.kind() == io::ErrorKind::CrossesDevices {
        return;
    }
    static SAID: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());
    let mut said = SAID.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if !said.iter().any(|known| known == target) {
        said.push(target.to_path_buf());
        eprintln!("[ERROR] {} was not taken from {app}: {error}", target.display());
    }
}

/// A model taken from another program instead of being downloaded: which program, and the file's name.
#[derive(Clone, Debug, Serialize)]
pub struct Taken {
    pub app: String,
    pub file: String,
}

/// What was taken from another program in this run, by asset or component id: the panels say "taken from ...".
fn taken() -> &'static std::sync::Mutex<std::collections::BTreeMap<String, Taken>> {
    static TAKEN: std::sync::OnceLock<std::sync::Mutex<std::collections::BTreeMap<String, Taken>>> = std::sync::OnceLock::new();
    TAKEN.get_or_init(Default::default)
}

pub(crate) fn note_taken(id: &str, file: &Path, app: &str) {
    eprintln!("[OK] {id} taken from {app} instead of downloading");
    let file = file.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    taken().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(id.to_string(), Taken { app: app.to_string(), file });
}

pub(crate) fn taken_from(id: &str) -> Option<String> {
    taken().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(id).map(|taken| taken.app.clone())
}

/// Everything taken from another program in this run, for the setup screen.
pub(crate) fn taken_all() -> std::collections::BTreeMap<String, Taken> {
    taken().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
}

/// Downloads a whole archive with the resumable downloader and extracts the
/// asset's named files, reporting progress into the shared cell. What an earlier
/// pin recorded at `record` goes only once the archive is on disk and checked.
async fn download_and_extract_named(
    http: &reqwest::Client,
    download: DownloadAsset<'static>,
    target: &Path,
    destination: &Path,
    progress: &Arc<Mutex<Option<DownloadProgress>>>,
    cancel: Arc<std::sync::atomic::AtomicBool>,
    record: &Path,
    root: &Path,
) -> Result<(String, Vec<PathBuf>)> {
    let DownloadAsset { asset, sha256, .. } = download;
    fs::create_dir_all(destination).with_context(|| format!("create {}", destination.display()))?;
    let alias = release_archive_alias(download, target).filter(|path| path.is_file());
    let target = if target.is_file() { target } else { alias.as_deref().unwrap_or(target) };
    let staged = target.is_file() && sha256.is_some();
    let archive = if staged {
        target.to_path_buf()
    } else {
        let archive = destination.join(format!("{}.verified-archive", asset.id));
        fetch_absent(http, download, &archive, progress, cancel.clone()).await?;
        archive
    };
    let (archive_path, wanted, destination) = (archive.clone(), asset.pick, destination.to_path_buf());
    let (record, root) = (record.to_path_buf(), root.to_path_buf());
    let extracted = tokio::task::spawn_blocking(move || -> Result<(String, Vec<PathBuf>)> {
        let sha256 = if staged {
            check_staged_archive(download, &archive_path)?
        } else {
            check_downloaded_file(download, &archive_path)?
        };
        // Hashing a large archive can outlive the user's cancellation.
        anyhow::ensure!(!cancel.load(std::sync::atomic::Ordering::Relaxed), "cancelled");
        replace_earlier(&record, &root, &archive_path)?;
        Ok((sha256, extract_named_local(&archive_path, wanted, &destination)?))
    })
    .await
    .map_err(|error| anyhow::anyhow!("extraction task failed: {error}"))?;
    if !staged {
        fs::remove_file(&archive).ok();
    }
    extracted
}

/// Today's download of an asset is on disk and checked: its install is under way from here
/// (`install_record::begin`), and what an earlier pin put down goes - the files its record lists but `kept`, the
/// file the download itself replaced, then that record. Until this point a download cut off leaves the earlier
/// pin's files where they were.
pub(crate) fn replace_earlier(record: &Path, root: &Path, kept: &Path) -> Result<()> {
    crate::install_record::begin(record)?;
    crate::install_record::remove_earlier(record, root, kept)
}

fn check_downloaded_file(download: DownloadAsset<'_>, target: &Path) -> Result<String> {
    if let Some(pinned) = download.sha256.filter(|_| download.requires_model_check()) {
        anyhow::ensure!(download.matches_staged_file(target),
            "{} no longer matches its catalogue size or SHA-256", target.display());
        return Ok(pinned.to_owned());
    }
    if download.expected_bytes.is_some() {
        download.check_size(fs::metadata(target)?.len())?;
    }
    crate::pin_sha::check_expected(download.sha256, target)
}

/// Check the pin off the async workers, unpack archives, make programs executable and record the installation.
async fn settle_apart(download: DownloadAsset<'static>, target: PathBuf, record: PathBuf, root: PathBuf, unpack_into: Option<PathBuf>, keep_archive: bool, cancel: Arc<AtomicBool>) -> Result<()> {
    tokio::task::spawn_blocking(move || {
        let asset = download.asset;
        let sha256 = check_downloaded_file(download, &target)?;
        anyhow::ensure!(!cancel.load(std::sync::atomic::Ordering::Relaxed), "cancelled");
        if let Some(result) = unpack_into.as_ref().and_then(|folder| {
            crate::native_music_runtime::install_tree(asset.url, &target, folder, &record, &root, &cancel)
        }) {
            result?;
            if !keep_archive { fs::remove_file(&target).ok(); }
            return Ok(());
        }
        if download.verify_model_bytes {
            // A single model owns only its target, never other files named by an old receipt.
            crate::install_record::begin(&record)?;
        } else {
            replace_earlier(&record, &root, &target)?;
        }
        let files = match unpack_into {
            Some(folder) if !asset.pick.is_empty() => {
                fs::create_dir_all(&folder)?;
                extract_named_local(&target, asset.pick, &folder)?
            }
            Some(folder) if keep_archive => unpack_archive(&target, &folder)?,
            Some(folder) => extract_archive(&target, &folder)?,
            None => vec![target.clone()],
        };
        make_programs_executable(asset.marker, &files)?;
        crate::install_record::write(&record, asset.url, &sha256, &files, &root)
    })
    .await
    .map_err(|error| anyhow::anyhow!("the download's check stopped: {error}"))?
}

/// Whether the file a download of `url` lands on already holds today's pin: a model by its presence, as models
/// count; a runtime only by the pinned hash, since an earlier pin's file of the same name stays until today's has
/// arrived.
pub(crate) async fn holds_todays(model: bool, url: &str, target: &Path) -> bool {
    holds_selected(model, crate::pin_sha::sha256(url), target).await
}

async fn holds_selected(model: bool, sha256: Option<&'static str>, target: &Path) -> bool {
    if !fs::metadata(target).is_ok_and(|meta| meta.len() > 0) {
        return false;
    }
    if model {
        return true;
    }
    let Some(pinned) = sha256 else {
        return false;
    };
    let target = target.to_path_buf();
    tokio::task::spawn_blocking(move || crate::install_record::sha256_of(&target).is_ok_and(|got| got == pinned)).await.unwrap_or(false)
}

fn extract_named_local(archive: &Path, wanted: &[&str], destination: &Path) -> Result<Vec<PathBuf>> {
    let format = archive_format(archive)?;
    let mut found: Vec<&str> = Vec::new();
    let mut written: Vec<PathBuf> = Vec::new();
    if format == ArchiveFormat::Zip {
        let file = fs::File::open(archive).with_context(|| format!("open {}", archive.display()))?;
        let mut zip = zip::ZipArchive::new(file).with_context(|| format!("read {}", archive.display()))?;
        for index in 0..zip.len() {
            let mut entry = zip.by_index(index).context("read zip entry")?;
            let Some(path) = entry.enclosed_name().map(|path| path.to_string_lossy().replace('\\', "/")) else {
                continue;
            };
            let name = path.rsplit('/').next().unwrap_or(&path).to_string();
            let Some(candidate) = wanted.iter().copied().find(|candidate| {
                if candidate.contains('/') { candidate.eq_ignore_ascii_case(&path) } else { candidate.eq_ignore_ascii_case(&name) }
            }) else {
                continue;
            };
            let mode = entry.unix_mode();
            write_entry(&mut entry, &destination.join(&name), mode)?;
            written.push(destination.join(&name));
            found.push(candidate);
        }
    } else {
        // Write exact picks immediately, but defer aliases until every regular
        // file has had a chance to supply the loader's name itself.
        let mut links = std::collections::BTreeMap::<&str, String>::new();
        for entry in open_tar(archive, format)?.entries().with_context(|| format!("read {}", archive.display()))? {
            let mut entry = entry.with_context(|| format!("read {}", archive.display()))?;
            let Some(name) = regular_tar_basename(&entry)? else { continue };
            for &candidate in wanted {
                if name == candidate && !found.contains(&candidate) {
                    let target = destination.join(candidate);
                    let mode = entry.header().mode().ok();
                    write_entry(&mut entry, &target, mode)?;
                    written.push(target);
                    found.push(candidate);
                } else if (candidate.ends_with(".so") || candidate.contains(".so."))
                    && name.strip_prefix(candidate).and_then(|rest| rest.strip_prefix('.'))
                        .is_some_and(|version| version.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit())))
                    && links.get(candidate).is_none_or(|best| name < *best)
                {
                    // Break ties by filename, not by the order of tar entries.
                    links.insert(candidate, name.clone());
                }
            }
        }
        links.retain(|candidate, _| !found.contains(candidate));
        // Several loader names can share a file, possibly itself an exact pick.
        let mut needed: std::collections::HashSet<&str> = links.values().map(String::as_str)
            .filter(|name| !found.contains(name)).collect();
        if !needed.is_empty() {
            for entry in open_tar(archive, format)?.entries().with_context(|| format!("read {}", archive.display()))? {
                let mut entry = entry.with_context(|| format!("read {}", archive.display()))?;
                let Some(name) = regular_tar_basename(&entry)? else { continue };
                if !needed.remove(name.as_str()) {
                    continue;
                }
                let target = destination.join(&name);
                let mode = entry.header().mode().ok();
                write_entry(&mut entry, &target, mode)?;
                written.push(target);
                if needed.is_empty() {
                    break;
                }
            }
            anyhow::ensure!(needed.is_empty(), "{} changed during extraction", archive.display());
        }
        for (candidate, name) in links {
            link_beside(&destination.join(candidate), &name)?;
            written.push(destination.join(candidate));
            found.push(candidate);
        }
    }
    let missing: Vec<&str> = wanted.iter().copied().filter(|candidate| !found.contains(candidate)).collect();
    if !missing.is_empty() {
        bail!("{} did not contain {}", archive.display(), missing.join(", "));
    }
    Ok(written)
}

fn regular_tar_basename(entry: &tar::Entry<'_, impl io::Read>) -> Result<Option<String>> {
    if !entry.header().entry_type().is_file() {
        return Ok(None);
    }
    let path = entry.path().context("read tar entry")?.to_string_lossy().replace('\\', "/");
    let name = picked_file_name(&path);
    if Path::new(name).file_name().and_then(|file| file.to_str()) != Some(name) {
        return Ok(None);
    }
    Ok(Some(name.to_owned()))
}

/// The file a picked archive entry lands as: its base name.
pub fn picked_file_name(entry: &str) -> &str {
    entry.rsplit('/').next().unwrap_or(entry)
}

/// The programs among unpacked `files`: the ones `marker` names, without an extension, as Linux and macOS name
/// programs (a library or a data file has one).
#[cfg(any(unix, test))]
fn programs_among<'a>(marker: &str, files: &'a [PathBuf]) -> Vec<&'a PathBuf> {
    if marker.is_empty() {
        return Vec::new();
    }
    files
        .iter()
        .filter(|path| path.extension().is_none() && path.file_name().and_then(|name| name.to_str()).is_some_and(|name| {
            name.starts_with(marker) || (marker == "music-train" && name == "flash-corpus")
        }))
        .collect()
}

/// Makes the programs of a component executable: an archive packed on Windows carries no execute bit, and the
/// program would answer «Permission denied».
pub fn make_programs_executable(marker: &str, files: &[PathBuf]) -> Result<()> {
    #[cfg(unix)]
    for path in programs_among(marker, files) {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(path).with_context(|| format!("read the permissions of {}", path.display()))?.permissions().mode();
        if mode & 0o111 != 0o111 {
            fs::set_permissions(path, fs::Permissions::from_mode(mode | 0o755)).with_context(|| format!("make {} executable", path.display()))?;
        }
    }
    #[cfg(not(unix))]
    let _ = (marker, files);
    Ok(())
}

/// Unpacks a release archive, zip or tar. Entries are flattened into
/// `destination` because the releases nest their binaries one or two
/// directories deep.
pub fn extract_archive(archive: &Path, destination: &Path) -> Result<Vec<PathBuf>> {
    let files = unpack_archive(archive, destination)?;
    fs::remove_file(archive).ok();
    Ok(files)
}

/// Extract directly from a user-owned archive, which stays in its library.
pub(crate) fn unpack_archive(archive: &Path, destination: &Path) -> Result<Vec<PathBuf>> {
    // Packages ship every architecture they support; only this one belongs
    // here, and flattening the rest would overwrite it with an ARM build.
    const FOREIGN: [&str; 4] = ["arm64", "win-x86", if cfg!(windows) { "linux" } else { "win-x64" }, "osx"];
    fs::create_dir_all(destination).with_context(|| format!("create {}", destination.display()))?;
    let mut written: Vec<PathBuf> = Vec::new();
    match archive_format(archive)? {
        ArchiveFormat::Zip => {
            let file = fs::File::open(archive).with_context(|| format!("open {}", archive.display()))?;
            let mut zip = zip::ZipArchive::new(file).with_context(|| format!("read {}", archive.display()))?;
            for index in 0..zip.len() {
                let mut entry = zip.by_index(index).context("read zip entry")?;
                if entry.is_dir() {
                    continue;
                }
                let Some(path) = entry.enclosed_name() else { continue };
                let inside = path.to_string_lossy().to_ascii_lowercase();
                if FOREIGN.iter().any(|other| inside.contains(other)) {
                    continue;
                }
                let Some(name) = path.file_name().map(|name| name.to_owned()) else {
                    continue;
                };
                let mode = entry.unix_mode();
                write_entry(&mut entry, &destination.join(&name), mode)?;
                written.push(destination.join(name));
            }
        }
        format => {
            // A tar carries the libraries and programs among headers and build
            // files; the loader's short names are links to the versioned file.
            let mut links: Vec<(String, String)> = Vec::new();
            for entry in open_tar(archive, format)?.entries().with_context(|| format!("read {}", archive.display()))? {
                let mut entry = entry.with_context(|| format!("read {}", archive.display()))?;
                let path = entry.path().context("read tar entry")?.to_string_lossy().replace('\\', "/");
                // a macOS package's debug symbols carry the library's own file name
                if path.contains(".dSYM/") {
                    continue;
                }
                let name = path.rsplit('/').next().unwrap_or(&path).to_string();
                let kind = entry.header().entry_type();
                let mode = entry.header().mode().ok();
                // a program packed on Windows has lost its execute bit, so a name without an extension counts too
                let executable = mode.is_some_and(|mode| mode & 0o111 != 0) || Path::new(&name).extension().is_none();
                if kind.is_symlink() && is_shared_library(&name) {
                    let target = entry.link_name().ok().flatten().map(|target| target.to_string_lossy().replace('\\', "/")).unwrap_or_default();
                    links.push((name, target.rsplit('/').next().unwrap_or(&target).to_string()));
                } else if kind.is_file() && (is_shared_library(&name) || executable) {
                    write_entry(&mut entry, &destination.join(&name), mode)?;
                    written.push(destination.join(&name));
                }
            }
            // A link may name another link, in whatever order the archive lists them.
            while !links.is_empty() {
                let (ready, waiting): (Vec<_>, Vec<_>) = links.into_iter().partition(|(_, target)| destination.join(target).is_file());
                if ready.is_empty() {
                    bail!("{} links {} to files it does not contain", archive.display(), waiting.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>().join(", "));
                }
                for (name, target) in ready {
                    link_beside(&destination.join(&name), &target)?;
                    written.push(destination.join(&name));
                }
                links = waiting;
            }
            // a library that comes by its full version alone (BSRoformer.cpp's processor and macOS builds) gets the
            // name the loader asks for beside it
            let unpacked: Vec<String> = written.iter().filter_map(|path| path.file_name()?.to_str().map(str::to_owned)).collect();
            for name in unpacked {
                let Some(short) = soname_of(&name) else { continue };
                let link = destination.join(&short);
                if !link.exists() {
                    link_beside(&link, &name)?;
                    written.push(link);
                }
            }
        }
    }
    written.sort();
    written.dedup();
    Ok(written)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ArchiveFormat {
    Zip,
    TarGz,
    TarXz,
}

/// An archive's format by its first bytes: the file on disk is named after the
/// download, not after what it is.
fn archive_format(archive: &Path) -> Result<ArchiveFormat> {
    let mut head = [0u8; 6];
    let read = io::Read::read(&mut fs::File::open(archive).with_context(|| format!("open {}", archive.display()))?, &mut head)?;
    Ok(match &head[..read] {
        [0x1f, 0x8b, ..] => ArchiveFormat::TarGz,
        [0xfd, b'7', b'z', b'X', b'Z', 0x00] => ArchiveFormat::TarXz,
        _ => ArchiveFormat::Zip,
    })
}

fn open_tar(archive: &Path, format: ArchiveFormat) -> Result<tar::Archive<Box<dyn io::Read>>> {
    let file = io::BufReader::new(fs::File::open(archive).with_context(|| format!("open {}", archive.display()))?);
    let reader: Box<dyn io::Read> = match format {
        ArchiveFormat::TarGz => Box::new(flate2::read::GzDecoder::new(file)),
        _ => Box::new(lzma_rust2::XzReader::new(file, true)),
    };
    Ok(tar::Archive::new(reader))
}

/// `libcublas.so.12`, `libcublas.so.12.9.2.10`, `libonnxruntime.so`.
fn is_shared_library(name: &str) -> bool {
    name.ends_with(".so") || name.contains(".so.") || name.ends_with(".dylib")
}

/// The name the loader asks for of a library named by its full version: `libX.so.0.15.1` → `libX.so.0`,
/// `libX.0.15.1.dylib` → `libX.0.dylib`; None for a name without one (as Speech Studio's setup gives it).
fn soname_of(name: &str) -> Option<String> {
    let numeric = |parts: &[&str]| parts.len() >= 2 && parts.iter().all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()));
    if let Some(at) = name.find(".so.") {
        let version: Vec<&str> = name[at + 4..].split('.').collect();
        return numeric(&version).then(|| format!("{}.so.{}", &name[..at], version[0]));
    }
    let stem = name.strip_suffix(".dylib")?;
    let mut parts: Vec<&str> = stem.split('.').collect();
    let base = parts.remove(0);
    let first = parts.iter().position(|part| part.bytes().all(|b| b.is_ascii_digit()))?;
    let (named, version) = parts.split_at(first);
    numeric(version).then(|| format!("{}.{}.dylib", std::iter::once(base).chain(named.iter().copied()).collect::<Vec<_>>().join("."), version[0]))
}

/// Writes an archive entry through a partial file, keeping its permission
/// bits where the system has them: a program unpacked without them does not run.
fn write_entry(entry: &mut impl io::Read, target: &Path, mode: Option<u32>) -> Result<()> {
    // A sibling named "<target>.part" can itself be a requested archive entry.
    let mut out = tempfile::NamedTempFile::new_in(target.parent().context("missing extraction directory")?)
        .with_context(|| format!("stage {}", target.display()))?;
    io::copy(entry, &mut out).with_context(|| format!("extract {}", target.display()))?;
    let partial = out.into_temp_path();
    #[cfg(unix)]
    if let Some(mode) = mode {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&partial, fs::Permissions::from_mode(mode & 0o777)).with_context(|| format!("set permissions of {}", partial.display()))?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    if let Err(failed) = partial.persist(target) {
        let error = failed.error;
        // a file of the same name a running program holds cannot be replaced, only moved aside
        if !target.is_file() {
            return Err(error).with_context(|| format!("publish {}", target.display()));
        }
        let aside = crate::install_record::set_aside(target).with_context(|| format!("publish {}: {error}", target.display()))?;
        if let Err(error) = failed.path.persist(target) {
            // the earlier file goes back, so a failed replace leaves the program as it was
            let restored = fs::rename(&aside, target);
            return Err(error).with_context(|| match restored {
                Ok(()) => format!("publish {}", target.display()),
                Err(back) => format!("publish {} (the earlier file stays at {}: {back})", target.display(), aside.display()),
            });
        }
    }
    Ok(())
}

/// Gives the file `target` beside `link` the name `link` as well; a copy where
/// there are no symbolic links.
fn link_beside(link: &Path, target: &str) -> Result<()> {
    match fs::remove_file(link) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error).with_context(|| format!("replace {}", link.display())),
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).with_context(|| format!("link {} to {target}", link.display()))?;
    #[cfg(not(unix))]
    fs::copy(link.with_file_name(target), link).with_context(|| format!("copy {target} to {}", link.display()))?;
    Ok(())
}

pub(super) fn validate_download(asset: &Asset) -> Result<()> {
    if !cfg!(windows) && asset.is_windows_runtime() {
        bail!("{} is a Windows build and is not available on this platform yet", asset.label);
    }
    if crate::training::linux_trainer_sha256(asset).is_some() {
        anyhow::ensure!(asset.bytes > 0, "the HOT-Step training package for Linux has not been published yet ({})", asset.relative_path);
        anyhow::ensure!(DownloadAsset::select(asset).sha256.is_some(), "the HOT-Step training package for Linux has no valid SHA-256 ({})", asset.relative_path);
    }
    Ok(())
}

/// The cause of a failed download as one code for the hub's counters (CONTRACT, Counters: one cause, one row):
/// disk_space, io, hash_mismatch, size_mismatch, catalogue_size_mismatch, rate_limited, http_status, network, proxy,
/// extract or other. The detail stays in the window and the log; it names hosts and sizes and would split one cause into many rows.
pub fn failure_code(error: &anyhow::Error) -> &'static str {
    for cause in error.chain() {
        if cause.is::<CatalogueSizeMismatch>() || cause.downcast_ref::<MirrorFailures>()
            .is_some_and(|failures| failures.0.iter().any(|(_, error)| error.is::<CatalogueSizeMismatch>()))
        {
            return "catalogue_size_mismatch";
        }
        if let Some(io) = cause.downcast_ref::<io::Error>() {
            // 112 is Windows' ERROR_DISK_FULL, 28 is ENOSPC
            return if io.kind() == io::ErrorKind::StorageFull || matches!(io.raw_os_error(), Some(112) | Some(28)) { "disk_space" } else { "io" };
        }
    }
    let text = format!("{error:#}");
    if text.contains("differs from the pinned") {
        "hash_mismatch"
    } else if text.contains("bytes, the server said") {
        "size_mismatch"
    } else if text.contains(" minutes") && text.contains(" answered ") {
        "rate_limited"
    } else if text.contains("proxy") {
        "proxy"
    } else if text.contains("could not connect to") || text.contains("could not start") || text.contains("failed after") {
        "network"
    } else if text.contains(" answered ") {
        "http_status"
    } else if text.contains("did not contain") || text.contains("to files it does not contain") || text.contains("extraction") {
        "extract"
    } else {
        "other"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONNX_FIXTURE_PIN: &str = "https://github.com/timoncool/onnxruntime/releases/download/v1.31.1/onnxruntime-win-x64-1.31.1.zip";
    const CRISPER_CONFIG_PIN: &str = "https://huggingface.co/nyralabs/CrisperWhisper2.0_turbo/resolve/de0369c8a68025b7f6e86387b6eb5a3b369787c8/preprocessor_config.json";
    const CRISPER_CONFIG: &[u8] = b"{\n  \"chunk_length\": 30,\n  \"dither\": 0.0,\n  \"feature_extractor_type\": \"WhisperFeatureExtractor\",\n  \"feature_size\": 128,\n  \"hop_length\": 160,\n  \"n_fft\": 400,\n  \"n_samples\": 480000,\n  \"nb_max_frames\": 3000,\n  \"padding_side\": \"right\",\n  \"padding_value\": 0.0,\n  \"processor_class\": \"WhisperProcessor\",\n  \"return_attention_mask\": false,\n  \"sampling_rate\": 16000\n}\n";

    async fn onnx_fixture(app: axum::Router) -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (base, server)
    }

    #[tokio::test]
    async fn chunked_pinned_download_probes_each_source_in_order_once() {
        use axum::http::{StatusCode, Uri};

        const PRIMARY: &str = "https://huggingface.co/nyralabs/CrisperWhisper2.0_turbo/resolve/de0369c8a68025b7f6e86387b6eb5a3b369787c8/preprocessor_config.json";
        let entry = Asset { url: PRIMARY, ..asset() };
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let recorded = requests.clone();
        let app = axum::Router::new().fallback(move |uri: Uri| {
            recorded.lock().unwrap().push(uri.host().unwrap().to_owned());
            async { StatusCode::FORBIDDEN }
        });
        let (proxy, server) = onnx_fixture(app).await;
        let http = reqwest::Client::builder().proxy(reqwest::Proxy::all(proxy.as_str()).unwrap()).build().unwrap();
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("test.json");
        let mirror = crate::net::mirror_url(PRIMARY);

        let error = tokio::time::timeout(std::time::Duration::from_secs(12), fetch_mirrors(
            &http, DownloadAsset::select(&entry), &target, &Arc::new(Mutex::new(None)), Default::default(), [PRIMARY.to_owned(), mirror],
        )).await.unwrap().unwrap_err().to_string();
        assert!(!target.exists());
        assert!(!error.contains("mirror failed:"), "{error}");
        assert_eq!(*requests.lock().unwrap(), ["huggingface.co"; 3].into_iter().chain(["hf-mirror.com"; 3]).collect::<Vec<_>>());
        server.abort();
    }

    #[tokio::test]
    async fn onnx_switches_source_when_the_body_breaks_after_a_successful_probe() {
        use axum::{body::{Body, Bytes}, http::{HeaderMap, Response}};
        let app = axum::Router::new()
            .route("/broken", axum::routing::get(|headers: HeaderMap| async move {
                if headers.contains_key("range") {
                    return Response::new(Body::from("archive"));
                }
                let body = futures_util::stream::unfold(false, |first_sent| async move {
                    if first_sent {
                        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
                        Some((Err(io::Error::from(io::ErrorKind::ConnectionReset)), true))
                    } else {
                        Some((Ok(Bytes::from_static(b"arch")), true))
                    }
                });
                Response::builder().header("content-length", 7).body(Body::from_stream(body)).unwrap()
            }))
            .route("/copy", axum::routing::get(|| async { "archive" }));
        let (base, server) = onnx_fixture(app).await;
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("test.zip");
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
        fetch_mirrors(&http, DownloadAsset::select(&asset()), &target, &Arc::new(Mutex::new(None)), cancel.clone(),
            [format!("{base}/broken"), format!("{base}/copy"), format!("{base}/unused")]).await.unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"archive");
        assert!(!cancel.load(std::sync::atomic::Ordering::Relaxed));
        assert!(!target.with_extension("part").exists());
        server.abort();
    }

    #[tokio::test]
    async fn an_optional_model_stalled_at_zero_can_be_cancelled_and_retried() {
        use axum::{body::{Body, Bytes}, http::{HeaderMap, Response}};
        use std::sync::atomic::{AtomicBool, Ordering};
        for stall_probe in [true, false] {
            let stalled = Arc::new(tokio::sync::Notify::new());
            let app = axum::Router::new()
                .route("/stall", axum::routing::get({
                    let stalled = stalled.clone();
                    move |headers: HeaderMap| async move {
                        if stall_probe {
                            stalled.notify_one();
                            return std::future::pending().await;
                        }
                        if headers.contains_key("range") { return Response::new(Body::from("archive")); }
                        stalled.notify_one();
                        let body = futures_util::stream::pending::<std::result::Result<Bytes, io::Error>>();
                        Response::builder().header("content-length", 7).body(Body::from_stream(body)).unwrap()
                    }
                }))
                .route("/ready", axum::routing::get(|| async { "archive" }));
            let (base, server) = onnx_fixture(app).await;
            let root = tempfile::tempdir().unwrap();
            let target = root.path().join("model.bin");
            let cancel = Arc::new(AtomicBool::new(false));
            let http = reqwest::Client::builder().no_proxy().build().unwrap();
            let progress = Arc::new(Mutex::new(None));
            let model = Asset { url: "https://example.invalid/stall-retry.fixture", ..asset() };
            let download = DownloadAsset::select(&model);
            let url = format!("{base}/stall");
            let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                tokio::join!(fetch_from(&http, download, &target, &progress, cancel.clone(), &url, false), async {
                    stalled.notified().await;
                    cancel.store(true, Ordering::Relaxed);
                })
            }).await.expect("cancel should interrupt a pending HTTP operation");
            assert_eq!(result.unwrap_err().to_string(), "cancelled");
            cancel.store(false, Ordering::Relaxed);
            fetch_from(&http, download, &target, &progress, cancel, &format!("{base}/ready"), false).await.unwrap();
            assert_eq!(std::fs::read(&target).unwrap(), b"archive");
            server.abort();
        }
    }

    #[tokio::test]
    async fn onnx_cancelled_after_probe_never_starts_a_mirror() {
        use axum::{body::{Body, Bytes}, http::{HeaderMap, Response}};
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        let body_started = Arc::new(tokio::sync::Notify::new());
        let mirror_hits = Arc::new(AtomicUsize::new(0));
        let app = axum::Router::new()
            .route("/stall", axum::routing::get({
                let body_started = body_started.clone();
                move |headers: HeaderMap| async move {
                    if headers.contains_key("range") {
                        return Response::new(Body::from("archive"));
                    }
                    body_started.notify_one();
                    let body = futures_util::stream::pending::<std::result::Result<Bytes, io::Error>>();
                    Response::builder().header("content-length", 7).body(Body::from_stream(body)).unwrap()
                }
            }))
            .route("/mirror", axum::routing::get({
                let mirror_hits = mirror_hits.clone();
                move || async move {
                    mirror_hits.fetch_add(1, Ordering::Relaxed);
                    "archive"
                }
            }));
        let (base, server) = onnx_fixture(app).await;
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("test.zip");
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let progress = Arc::new(Mutex::new(None));
        let asset = asset();
        let download = fetch_mirrors(&http, DownloadAsset::select(&asset), &target, &progress, cancel.clone(),
            [format!("{base}/stall"), format!("{base}/mirror"), format!("{base}/mirror")]);
        let (outcome, ()) = tokio::time::timeout(std::time::Duration::from_secs(3), async {
            tokio::join!(download, async {
                body_started.notified().await;
                cancel.store(true, Ordering::Relaxed);
            })
        }).await.unwrap();
        assert_eq!(outcome.unwrap_err().to_string(), "cancelled");
        assert_eq!(mirror_hits.load(Ordering::Relaxed), 0);
        assert!(!target.exists());
        server.abort();
    }

    #[tokio::test]
    async fn onnx_rejects_wrong_sha_before_publishing_and_uses_only_pinned_mirrors() {
        assert!(onnx_sources(ONNX_FIXTURE_PIN).is_some());
        assert!(onnx_sources(&ONNX_FIXTURE_PIN.replace("win-x64", "unlisted")).is_none());
        let app = axum::Router::new().route("/copy", axum::routing::get(|| async { "archive" }));
        let (base, server) = onnx_fixture(app).await;
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("test.zip");
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let entry = Asset { url: ONNX_FIXTURE_PIN, ..asset() };
        let error = fetch_mirrors(&http, DownloadAsset::select(&entry), &target, &Arc::new(Mutex::new(None)),
            Arc::new(std::sync::atomic::AtomicBool::new(false)), vec![format!("{base}/copy"); 3]).await.unwrap_err();
        assert_eq!(failure_code(&error), "hash_mismatch");
        assert!(!target.exists());
        assert!(!target.with_extension("part").exists());
        server.abort();
    }

    #[tokio::test]
    async fn queued_download_keeps_the_catalogue_pin_after_the_url_is_removed() {
        use crate::pin_sha::{sha256, TEST_CATALOGUE_PIN};

        const EXPECTED: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        for body in ["def", "abc"] {
            let (base, server) = onnx_fixture(axum::Router::new()
                .route("/fixture", axum::routing::get(move || async move { body }))).await;
            let url: &'static str = Box::leak(format!("{base}/fixture").into_boxed_str());
            let model: &'static Asset = Box::leak(Box::new(Asset {
                url, relative_path: "catalogue-refresh-fixture.bin", bytes: 3, ..asset()
            }));
            let root = tempfile::tempdir().unwrap();
            let downloader = Downloader::new(root.path().to_owned())
                .with_test_http(reqwest::Client::builder().no_proxy().build().unwrap());
            let mut blocker = downloader.enqueue("blocker", Vec::new(), None);
            assert!(blocker.try_start(&downloader.cancel).unwrap());

            TEST_CATALOGUE_PIN.set(Some((url, EXPECTED)));
            assert_eq!(sha256(url), Some(EXPECTED));
            let assets = [model];
            let mut queued = std::pin::pin!(downloader.install_all("fixture", &assets));
            assert!(futures_util::poll!(&mut queued).is_pending());
            assert_eq!(downloader.queue.lock().unwrap().waiting.len(), 1);

            TEST_CATALOGUE_PIN.set(None);
            assert_eq!(sha256(url), None);
            drop(blocker);
            let result = queued.await;
            let target = downloader.path_of(model);
            if body == "abc" {
                result.unwrap();
                assert_eq!(fs::read(&target).unwrap(), b"abc");
                assert_eq!(crate::install_record::read(&downloader.record_of(model)).unwrap().sha256, EXPECTED);
            } else {
                let error = result.unwrap_err();
                assert_eq!(failure_code(&error), "hash_mismatch");
                assert!(!target.exists());
                assert!(!target.with_extension("part").exists());
            }
            server.abort();
        }
    }

    #[tokio::test]
    async fn a_healthy_mirror_repairs_corrupt_retained_archive_ranges() {
        use axum::http::{header, HeaderMap, StatusCode};
        const BODY: &[u8] = CRISPER_CONFIG;
        let app = axum::Router::new().route("/copy", axum::routing::get(|headers: HeaderMap| async move {
            let range = headers[header::RANGE].to_str().unwrap().trim_start_matches("bytes=");
            let (start, end) = range.split_once('-').unwrap();
            let start: usize = start.parse().unwrap();
            let end = end.parse::<usize>().unwrap_or(BODY.len() - 1);
            (StatusCode::PARTIAL_CONTENT, [(header::CONTENT_RANGE, format!("bytes {start}-{end}/{}", BODY.len()))], BODY[start..=end].to_vec())
        }));
        let (base, server) = onnx_fixture(app).await;
        let root = tempfile::tempdir().unwrap();
        let entry = Asset { url: CRISPER_CONFIG_PIN, pick: &["test.dll"], ..asset() };
        let target = root.path().join("test.verified-archive");
        let part = partial_for_target(&entry, &target);
        fs::write(&part, vec![0u8; BODY.len()]).unwrap();
        fs::write(crate::chunked::manifest_path(&part), crate::chunked::manifest_of(BODY.len() as u64, &[(0, 10)])).unwrap();
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        fetch_mirrors(&http, DownloadAsset::select(&entry), &target, &Arc::new(Mutex::new(None)), Default::default(), [format!("{base}/copy")]).await.unwrap();
        assert_eq!(fs::read(target).unwrap(), BODY);
        server.abort();
    }

    #[tokio::test]
    async fn downloads_native_music_skips_a_probed_catalogue_size_mismatch() {
        use std::sync::atomic::AtomicUsize;

        let wrong_requests = Arc::new(AtomicUsize::new(0));
        let recorded = wrong_requests.clone();
        let app = axum::Router::new()
            .route("/wrong", axum::routing::get(move || async move {
                recorded.fetch_add(1, Ordering::Relaxed);
                "wrong length"
            }))
            .route("/correct", axum::routing::get(|| async { CRISPER_CONFIG }));
        let (base, server) = onnx_fixture(app).await;
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("mirror-size-test.gguf");
        let entry = Asset {
            relative_path: "models/acestep-cpp/mirror-size-test.gguf",
            bytes: CRISPER_CONFIG.len() as u64,
            url: CRISPER_CONFIG_PIN,
            ..asset()
        };
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let progress = Arc::new(Mutex::new(None));
        let wrong = format!("{base}/wrong");
        fetch_mirrors(&http, DownloadAsset::select(&entry), &target, &progress, Default::default(),
            [wrong.clone(), format!("{base}/correct")]).await.unwrap();
        assert_eq!(wrong_requests.load(Ordering::Relaxed), 1, "do not fetch the wrong body after probing");
        assert_eq!(fs::read(&target).unwrap(), CRISPER_CONFIG);

        let absent = root.path().join("absent.gguf");
        let error = fetch_mirrors(&http, DownloadAsset::select(&entry), &absent, &progress, Default::default(), [wrong]).await.unwrap_err();
        assert_eq!(failure_code(&error), "catalogue_size_mismatch");
        assert!(!absent.with_extension("part").exists());
        server.abort();
    }

    const ADAPTER_FIXTURE_SHA: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    #[test]
    fn kaggle_catalogue_redirect_is_only_to_the_same_file_in_kaggle_model_storage() {
        let file = "weights/main.safetensors";
        let trusted = format!("https://storage.googleapis.com/kagglesdsdata/models/700/835/{file}?X-Goog-Signature=fixture");
        let allowed = |url: &str| allowed_kaggle_redirect(&reqwest::Url::parse(url).unwrap(), file);
        assert!(allowed(&trusted));
        for denied in [
            trusted.replace("https:", "http:"),
            trusted.replace("storage.googleapis.com", "storage.googleapis.com:8443"),
            trusted.replace("storage.googleapis.com", "storage.googleapis.com.example.org"),
            trusted.replace("storage.googleapis.com", "author@storage.googleapis.com"),
            trusted.replace("storage.googleapis.com", "127.0.0.1"),
            trusted.replace("/kagglesdsdata/models/", "/kagglesdsdata/datasets/"),
            trusted.replace("/kagglesdsdata/", "/unrelated-bucket/"),
            trusted.replace("/700/835/", "/700/not-an-id/"),
            trusted.replace("main.safetensors", "different.safetensors"),
            format!("{trusted}#fragment"),
        ] {
            assert!(!allowed(&denied), "accepted {denied}");
        }
    }

    #[tokio::test]
    async fn adapter_catalogue_download_checks_size_and_sha_before_staging() {
        let app = axum::Router::new()
            .route("/incomplete", axum::routing::get(|| async { "ab" }))
            .route("/wrong", axum::routing::get(|| async { "xyz" }))
            .route("/correct", axum::routing::get(|| async { "abc" }));
        let (base, server) = onnx_fixture(app).await;
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let entry = Asset { url: "https://example.invalid/abc-catalogue-test.safetensors",
            relative_path: "fixture/abc-catalogue-test.safetensors", bytes: 3, ..asset() };
        let legacy = DownloadAsset::adapter_catalogue(&entry, None);
        let pinned = DownloadAsset::adapter_catalogue(&entry, Some(ADAPTER_FIXTURE_SHA));
        let staged = downloader.adapter_staging_path(pinned);
        fs::create_dir_all(staged.parent().unwrap()).unwrap();
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let progress = Arc::new(Mutex::new(None));
        let cancelled = Arc::new(AtomicBool::new(false));

        let error = fetch_from(&http, legacy, &staged, &progress, cancelled.clone(), &format!("{base}/incomplete"), false).await.unwrap_err();
        assert_eq!(failure_code(&error), "catalogue_size_mismatch");
        let error = fetch_from(&http, pinned, &staged, &progress, cancelled.clone(), &format!("{base}/wrong"), true).await.unwrap_err();
        assert_eq!(failure_code(&error), "hash_mismatch");
        assert!(!staged.exists());

        fetch_from(&http, pinned, &staged, &progress, cancelled, &format!("{base}/correct"), true).await.unwrap();
        assert!(downloader.is_selected_ready(pinned));
        assert!(!downloader.is_selected_installed(pinned));
        assert_eq!(fs::read(&staged).unwrap(), b"abc");
        assert!(!downloader.path_of(&entry).exists(), "only a complete adapter is published by the library");
        server.abort();
    }

    #[test]
    fn catalogue_pins_rehash_installed_weights_and_check_neighbor_before_staging() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let entry = Asset { relative_path: "fixture/main.safetensors", bytes: 3, ..asset() };
        let download = DownloadAsset::adapter_catalogue(&entry, Some(ADAPTER_FIXTURE_SHA));
        let installed = downloader.path_of(&entry);
        fs::create_dir_all(installed.parent().unwrap()).unwrap();
        fs::write(&installed, b"abc").unwrap();
        let original = installed.metadata().unwrap().modified().unwrap();
        assert!(downloader.is_selected_installed(download));
        fs::write(&installed, b"xyz").unwrap();
        fs::File::options().write(true).open(&installed).unwrap().set_modified(original).unwrap();
        assert!(!downloader.is_selected_installed(download), "same size and timestamp are not proof of the pin");

        let neighbour = root.path().join("neighbour.safetensors");
        let staged = downloader.adapter_staging_path(download);
        fs::create_dir_all(staged.parent().unwrap()).unwrap();
        fs::write(&neighbour, b"xyz").unwrap();
        let cancel = AtomicBool::new(false);
        assert_eq!(take_download_from_neighbor(download, &neighbour, &staged, &cancel).unwrap_err().kind(), io::ErrorKind::InvalidData);
        fs::write(&neighbour, b"abc").unwrap();
        cancel.store(true, Ordering::Relaxed);
        assert_eq!(take_download_from_neighbor(download, &neighbour, &staged, &cancel).unwrap_err().kind(), io::ErrorKind::Interrupted);
        assert!(!staged.exists());
        cancel.store(false, Ordering::Relaxed);
        take_download_from_neighbor(download, &neighbour, &staged, &cancel).unwrap();
        assert_eq!(fs::read(staged).unwrap(), b"abc");
        assert_eq!(fs::read(installed).unwrap(), b"xyz");
    }

    #[test]
    fn a_catalogue_selection_preserves_or_rejects_an_established_component_pin() {
        let url = Box::leak("https://example.invalid/component-adapter.safetensors".to_string().into_boxed_str());
        crate::components::register_pin(url, crate::components::AssetPin { sha256: ADAPTER_FIXTURE_SHA, bytes: 3 });
        let entry = Asset { url, bytes: 3, ..asset() };
        let legacy = DownloadAsset::adapter_catalogue(&entry, None).check_adapter_pin().unwrap();
        assert_eq!(legacy.sha256, Some(ADAPTER_FIXTURE_SHA));
        let conflicting_hash = DownloadAsset::adapter_catalogue(&entry, Some("ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"));
        assert!(conflicting_hash.check_adapter_pin().is_err());
        let truncated = Asset { bytes: 2, ..entry };
        let error = DownloadAsset::adapter_catalogue(&truncated, None).check_adapter_pin().err().unwrap();
        assert_eq!(failure_code(&error), "catalogue_size_mismatch");
    }

    fn trainer_model_fixture() -> &'static Asset {
        Box::leak(Box::new(Asset {
            url: "https://example.invalid/trainer.gguf",
            relative_path: "models/flash-training/trainer.gguf",
            bytes: 3,
            ..asset()
        }))
    }

    async fn trainer_repair_fixture() -> (&'static Asset, Arc<AtomicBool>, tokio::task::JoinHandle<()>) {
        let serve_valid = Arc::new(AtomicBool::new(false));
        let valid = serve_valid.clone();
        let (base, server) = onnx_fixture(axum::Router::new().route("/trainer.gguf", axum::routing::get(move || {
            let valid = valid.load(Ordering::Relaxed);
            async move { if valid { "abc" } else { "bad" } }
        }))).await;
        let url = Box::leak(format!("{base}/trainer.gguf").into_boxed_str());
        let model = Box::leak(Box::new(Asset { url, ..*trainer_model_fixture() }));
        (model, serve_valid, server)
    }

    async fn repair_misdirected_head(initial: &[u8], valid_source: bool, cancel: bool) {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned())
            .with_test_http(reqwest::Client::builder().no_proxy().build().unwrap());
        let (fixture, serve_valid, server) = trainer_repair_fixture().await;
        serve_valid.store(valid_source, Ordering::Relaxed);
        let head: &'static Asset = Box::leak(Box::new(Asset {
            id: "head", relative_path: "models/flash-training/head.gguf", ..*fixture
        }));
        let mert: &'static Asset = Box::leak(Box::new(Asset {
            id: "mert", relative_path: "models/flash-training/mert.gguf", url: "https://example.invalid/mert.gguf", bytes: 4, ..*fixture
        }));
        let head_path = downloader.path_of(head);
        let mert_path = downloader.path_of(mert);
        fs::create_dir_all(head_path.parent().unwrap()).unwrap();
        fs::write(&head_path, initial).unwrap();
        fs::write(&mert_path, b"mert").unwrap();
        let mert_sha: &'static str = Box::leak(crate::install_record::sha256_of(&mert_path).unwrap().into_boxed_str());
        crate::components::register_pin(head.url, crate::components::AssetPin { sha256: ADAPTER_FIXTURE_SHA, bytes: head.bytes });
        crate::components::register_pin(mert.url, crate::components::AssetPin { sha256: mert_sha, bytes: mert.bytes });
        let head_record = downloader.record_of(head);
        let mert_record = downloader.record_of(mert);
        for (record, url, sha) in [(&mert_record, mert.url, mert_sha), (&head_record, head.url, ADAPTER_FIXTURE_SHA)] {
            crate::install_record::write(record, url, sha, std::slice::from_ref(&mert_path), root.path()).unwrap();
        }
        let old_head = fs::read(&head_record).unwrap();
        let old_mert = fs::read(&mert_record).unwrap();
        assert!(downloader.is_verified_install(mert));
        assert!(!downloader.is_selected_verified(DownloadAsset::select_verified(head)));
        let (_, install) = downloader.queue_verified_set_with_id("trainer".into(), vec![mert, head], |_, _| true).unwrap();
        if cancel {
            assert!(downloader.cancel_for("trainer").await);
        }
        let success = tokio::time::timeout(std::time::Duration::from_secs(10), install).await.expect("verified turn stalled");
        server.abort();
        let progress = downloader.active_for("trainer").await.unwrap();
        assert!(progress.done);
        assert_eq!(fs::read(mert_path).unwrap(), b"mert");
        assert_eq!(fs::read(mert_record).unwrap(), old_mert);
        assert!(downloader.is_verified_install(mert));
        assert!(!crate::install_record::under_way(&head_record));
        if cancel || !valid_source {
            assert!(!success);
            let error = progress.error.unwrap();
            assert!(if cancel { error == "cancelled" } else { error.contains("differs from the pinned") }, "{error}");
            assert_eq!(fs::read(head_path).unwrap(), initial);
            assert_eq!(fs::read(head_record).unwrap(), old_head);
        } else {
            assert!(success, "{:?}", progress.error);
            assert_eq!(fs::read(head_path).unwrap(), b"abc");
            let repaired = crate::install_record::read(&head_record).unwrap();
            assert_eq!(repaired.url, head.url);
            assert_eq!(repaired.sha256, ADAPTER_FIXTURE_SHA);
            assert!(matches!(repaired.files.as_slice(), [file] if file.path == head.relative_path && file.size == 3));
        }
        let queue = downloader.queue.lock().unwrap();
        assert!(!queue.running && queue.waiting.is_empty());
    }

    #[tokio::test]
    async fn verified_turn_repairs_head_without_removing_mert() {
        repair_misdirected_head(b"xyz", true, false).await;
        repair_misdirected_head(b"abc", true, false).await;
    }

    #[tokio::test]
    async fn verified_turn_cancel_keeps_mert_and_both_records() {
        repair_misdirected_head(b"xyz", true, true).await;
    }

    #[tokio::test]
    async fn verified_turn_failed_head_keeps_mert_and_both_records() {
        repair_misdirected_head(b"xyz", false, false).await;
    }

    #[test]
    fn verified_turn_rejects_non_model_before_enqueue() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let model: &'static Asset = Box::leak(Box::new(Asset { url: ONNX_FIXTURE_PIN, ..asset() }));
        let runtime: &'static Asset = Box::leak(Box::new(Asset {
            kind: AssetKind::Runtime, relative_path: "tools.zip", ..*model
        }));
        let package: &'static Asset = Box::leak(Box::new(Asset { unzip_into: Some("tools"), ..*runtime }));
        let archived: &'static Asset = Box::leak(Box::new(Asset { unzip_into: Some("tools"), ..*model }));
        let picked: &'static Asset = Box::leak(Box::new(Asset { pick: &["tool"], ..*model }));
        let mut originals = Vec::new();
        for asset in [model, runtime] {
            let path = downloader.path_of(asset);
            let record = downloader.record_of(asset);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, asset.relative_path).unwrap();
            crate::install_record::write(&record, asset.url, "previous", std::slice::from_ref(&path), root.path()).unwrap();
            originals.push((record.clone(), fs::read(record).unwrap()));
            originals.push((path.clone(), fs::read(path).unwrap()));
        }
        for assets in [vec![runtime], vec![package], vec![model, package], vec![archived], vec![picked]] {
            let result = downloader.queue_verified_set_with_id("trainer".into(), assets, |_, _| true);
            assert!(result.err().unwrap().to_string().contains("only single-file models"));
        }
        for (path, bytes) in originals {
            assert_eq!(fs::read(path).unwrap(), bytes);
        }
        let queue = downloader.queue.lock().unwrap();
        assert!(queue.last_request_id == 0 && queue.waiting.is_empty() && !queue.running && queue.finished.is_empty());
    }

    #[test]
    fn verified_turn_rejects_total_overflow_before_enqueue() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let huge = Box::leak(Box::new(Asset { url: ONNX_FIXTURE_PIN, bytes: u64::MAX, ..asset() }));
        let other = Box::leak(Box::new(Asset { url: ONNX_FIXTURE_PIN, relative_path: "models/other.bin", ..asset() }));
        let result = downloader.queue_verified_set_with_id("trainer".into(), vec![huge, other], |_, _| true);
        assert!(result.err().unwrap().to_string().contains("overflow"));
        let queue = downloader.queue.lock().unwrap();
        assert!(queue.waiting.is_empty() && queue.last_request_id == 0);
    }

    #[tokio::test]
    async fn verified_turn_uses_the_hash_not_an_estimated_model_size() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned())
            .with_test_http(reqwest::Client::builder().no_proxy().build().unwrap());
        let (fixture, serve_valid, server) = trainer_repair_fixture().await;
        let model: &'static Asset = Box::leak(Box::new(Asset { bytes: 99, ..*fixture }));
        serve_valid.store(true, Ordering::Relaxed);
        crate::pin_sha::TEST_CATALOGUE_PIN.set(Some((model.url, ADAPTER_FIXTURE_SHA)));
        let selected = DownloadAsset::select_verified(model);
        let (_, install) = downloader.queue_verified_set_with_id("trainer".into(), vec![model], |_, _| true).unwrap();
        let (_, recheck) = downloader.queue_verified_set_with_id("trainer".into(), vec![model], |_, _| true).unwrap();
        crate::pin_sha::TEST_CATALOGUE_PIN.set(None);
        assert_eq!(selected.expected_bytes, None);
        assert!(install.await);
        server.abort();
        let path = downloader.path_of(model);
        assert_eq!(fs::read(&path).unwrap(), b"abc");
        assert_eq!(check_downloaded_file(selected, &path).unwrap(), ADAPTER_FIXTURE_SHA);
        assert!(recheck.await);
        assert_eq!(downloader.active_for("trainer").await.unwrap().total_bytes, 0);
    }

    #[tokio::test]
    async fn verified_turn_honours_final_cancellation_with_no_pending_models() {
        static CHECKS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let model = trainer_model_fixture();
        let path = downloader.path_of(model);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"abc").unwrap();
        let record = downloader.record_of(model);
        crate::install_record::write(&record, model.url, ADAPTER_FIXTURE_SHA, std::slice::from_ref(&path), root.path()).unwrap();
        let saved = fs::read(&record).unwrap();
        crate::pin_sha::TEST_CATALOGUE_PIN.set(Some((model.url, ADAPTER_FIXTURE_SHA)));
        let (_, install) = downloader.queue_verified_set_with_id("trainer".into(), vec![model], |downloader, _| {
            if CHECKS.fetch_add(1, Ordering::Relaxed) == 1 {
                downloader.cancel();
            }
            true
        }).unwrap();
        crate::pin_sha::TEST_CATALOGUE_PIN.set(None);
        assert!(!install.await);
        assert_eq!(CHECKS.load(Ordering::Relaxed), 2);
        let progress = downloader.active_for("trainer").await.unwrap();
        assert!(progress.done);
        assert_eq!(progress.total_bytes, 0);
        assert_eq!(progress.error.as_deref(), Some("cancelled"));
        assert_eq!(fs::read(&record).unwrap(), saved);
        assert_eq!(fs::read(&path).unwrap(), b"abc");
    }

    #[tokio::test]
    async fn verified_turn_honours_cancellation_during_the_final_check() {
        static CHECKING: Notify = Notify::const_new();
        static RELEASE: Notify = Notify::const_new();
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let model = trainer_model_fixture();
        let path = downloader.path_of(model);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"abc").unwrap();
        // Without a receipt the callback runs only after the verified bytes have been recorded.
        crate::pin_sha::TEST_CATALOGUE_PIN.set(Some((model.url, ADAPTER_FIXTURE_SHA)));
        let (_, install) = downloader.queue_verified_set_with_id("trainer".into(), vec![model], |_, _| {
            CHECKING.notify_one();
            tokio::runtime::Handle::current().block_on(RELEASE.notified());
            true
        }).unwrap();
        crate::pin_sha::TEST_CATALOGUE_PIN.set(None);
        let mut worker = tokio::spawn(install);
        tokio::select! {
            _ = CHECKING.notified() => {},
            result = &mut worker => panic!("finished before the final check: {result:?}"),
        }
        let cancelled = downloader.cancel_for("trainer").await;
        RELEASE.notify_one();
        assert!(cancelled);
        assert!(!worker.await.unwrap());
        let progress = downloader.active_for("trainer").await.unwrap();
        assert!(progress.done);
        assert_eq!(progress.error.as_deref(), Some("cancelled"));
    }

    #[tokio::test]
    async fn verified_turn_keeps_an_external_restore_during_a_failed_fetch() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned())
            .with_test_http(reqwest::Client::builder().no_proxy().build().unwrap());
        let fixture = trainer_model_fixture();
        let path = downloader.path_of(fixture);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"xyz").unwrap();
        let restored = path.clone();
        let (base, server) = onnx_fixture(axum::Router::new().route("/trainer.gguf", axum::routing::get(move || {
            let restored = restored.clone();
            async move {
                fs::write(restored, b"abc").unwrap();
                axum::http::StatusCode::NOT_FOUND
            }
        }))).await;
        let url = Box::leak(format!("{base}/trainer.gguf").into_boxed_str());
        let model: &'static Asset = Box::leak(Box::new(Asset { url, ..*fixture }));
        crate::components::register_pin(model.url, crate::components::AssetPin { sha256: ADAPTER_FIXTURE_SHA, bytes: 3 });
        let (_, install) = downloader.queue_verified_set_with_id("trainer".into(), vec![model], |_, _| true).unwrap();
        assert!(!install.await);
        server.abort();
        assert_eq!(fs::read(&path).unwrap(), b"abc");
        assert_eq!(fs::read(path.with_file_name("trainer.gguf.earlier")).unwrap(), b"xyz");
        assert!(!downloader.record_of(model).exists());
    }

    #[tokio::test]
    async fn verified_turn_repairs_restored_catalogue_bytes_and_preserves_the_old_file_on_error() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned())
            .with_test_http(reqwest::Client::builder().no_proxy().build().unwrap());
        let (model, serve_valid, server) = trainer_repair_fixture().await;
        crate::components::register_pin(model.url, crate::components::AssetPin { sha256: ADAPTER_FIXTURE_SHA, bytes: 3 });
        let ordinary = DownloadAsset::select(model);
        assert_eq!(ordinary.expected_bytes, Some(3));
        let path = downloader.path_of(model);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"abc").unwrap();
        let original_time = fs::metadata(&path).unwrap().modified().unwrap();
        let record = downloader.record_of(model);
        crate::install_record::write(&record, model.url, ADAPTER_FIXTURE_SHA, std::slice::from_ref(&path), root.path()).unwrap();
        let receipt = fs::read(&record).unwrap();
        fs::write(&path, b"xyz").unwrap();
        fs::File::options().write(true).open(&path).unwrap().set_modified(original_time).unwrap();

        assert!(ordinary.matches_staged_file(&path));
        let verified = DownloadAsset::select_verified(model);
        assert!(!verified.matches_staged_file(&path));
        assert!(check_downloaded_file(verified, &path).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"xyz");

        let (_, failed) = downloader.queue_verified_set_with_id("trainer".into(), vec![model], |_, _| true).unwrap();
        assert!(!failed.await);
        let error = downloader.active_for("trainer").await.unwrap().error.unwrap();
        assert!(error.contains("differs from the pinned"), "{error}");
        assert_eq!(fs::read(&path).unwrap(), b"xyz");
        assert_eq!(fs::read(&record).unwrap(), receipt);

        serve_valid.store(true, Ordering::Relaxed);
        let (_, retry) = downloader.queue_verified_set_with_id("trainer".into(), vec![model], |_, _| true).unwrap();
        assert!(retry.await);
        assert_eq!(fs::read(&path).unwrap(), b"abc");
        assert_eq!(check_downloaded_file(verified, &path).unwrap(), ADAPTER_FIXTURE_SHA);
        assert!(downloader.is_verified_install(model));
        server.abort();
    }

    #[tokio::test]
    async fn verified_turn_rejects_an_unrecorded_model_of_the_right_length() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned())
            .with_test_http(reqwest::Client::builder().no_proxy().build().unwrap());
        let (model, _, server) = trainer_repair_fixture().await;
        let path = downloader.path_of(model);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"xyz").unwrap();
        let mut blocker = downloader.enqueue("blocker", Vec::new(), None);
        assert!(blocker.try_start(&downloader.cancel).unwrap());
        crate::pin_sha::TEST_CATALOGUE_PIN.set(Some((model.url, ADAPTER_FIXTURE_SHA)));
        assert!(downloader.is_selected_ready(DownloadAsset::select(model)));
        let (id, install) = downloader.queue_verified_set_with_id("trainer".into(), vec![model], |_, _| true).unwrap();
        crate::pin_sha::TEST_CATALOGUE_PIN.set(None);
        let mut install = std::pin::pin!(install);
        assert!(futures_util::poll!(&mut install).is_pending());
        assert!(!downloader.active_for("trainer").await.unwrap().done);
        drop(blocker);
        assert!(!install.await);
        server.abort();
        let progress = downloader.active_for("trainer").await.unwrap();
        assert!(progress.done && progress.error.unwrap().contains("differs from the pinned"));
        assert!(!downloader.record_of(model).exists());
        let queue = downloader.queue.lock().unwrap();
        assert!(queue.finished["trainer"].request_id == id);
        assert!(!queue.running && queue.waiting.is_empty());
    }

    #[tokio::test]
    async fn verified_turn_rechecks_same_size_models_even_with_restored_timestamps() {
        fn replace_model<const RESTORED: bool>(downloader: &Downloader, model: &Asset) -> bool {
            let path = downloader.path_of(model);
            let recorded = fs::metadata(downloader.record_of(model)).unwrap().modified().unwrap();
            fs::write(&path, b"xyz").unwrap();
            let file = fs::File::options().write(true).open(path).unwrap();
            let offset = std::time::Duration::from_secs(5);
            file.set_modified(if RESTORED { recorded - offset } else { recorded + offset }).unwrap();
            true
        }

        let (model, _, server) = trainer_repair_fixture().await;
        for (before_turn, restored) in [(true, false), (false, false), (true, true), (false, true)] {
            let root = tempfile::tempdir().unwrap();
            let downloader = Downloader::new(root.path().to_owned())
                .with_test_http(reqwest::Client::builder().no_proxy().build().unwrap());
            let path = downloader.path_of(model);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, b"abc").unwrap();
            crate::install_record::write(&downloader.record_of(model), model.url, ADAPTER_FIXTURE_SHA, &[path], root.path()).unwrap();
            let replace: fn(&Downloader, &Asset) -> bool = if restored { replace_model::<true> } else { replace_model::<false> };
            let ready: fn(&Downloader, &Asset) -> bool = if before_turn {
                replace(&downloader, model);
                |_, _| true
            } else {
                replace
            };
            crate::pin_sha::TEST_CATALOGUE_PIN.set(Some((model.url, ADAPTER_FIXTURE_SHA)));
            assert!(downloader.is_verified_install(model));
            let (_, install) = downloader.queue_verified_set_with_id("trainer".into(), vec![model], ready).unwrap();
            crate::pin_sha::TEST_CATALOGUE_PIN.set(None);
            assert!(!install.await, "before_turn={before_turn}, restored={restored}");
            let progress = downloader.active_for("trainer").await.unwrap();
            assert!(progress.done && progress.error.is_some());
            assert_eq!(progress.total_bytes, if before_turn { model.bytes } else { 0 });
        }
        server.abort();
    }

    #[tokio::test]
    async fn verified_turn_checks_package_readiness_before_and_after_transfer() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let model = trainer_model_fixture();
        let path = downloader.path_of(model);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"abc").unwrap();
        crate::install_record::write(&downloader.record_of(model), model.url, ADAPTER_FIXTURE_SHA, &[path], root.path()).unwrap();
        crate::pin_sha::TEST_CATALOGUE_PIN.set(Some((model.url, ADAPTER_FIXTURE_SHA)));
        let (first, rejected) = downloader.queue_verified_set_with_id("trainer".into(), vec![model], |_, _| false).unwrap();
        let (second, accepted) = downloader.queue_verified_set_with_id("trainer".into(), vec![model], |_, _| true).unwrap();
        crate::pin_sha::TEST_CATALOGUE_PIN.set(None);
        assert!(!rejected.await);
        {
            let queue = downloader.queue.lock().unwrap();
            let failed = &queue.finished["trainer"];
            assert!(failed.request_id == first && failed.progress.error.is_some());
            assert_eq!(failed.progress.total_bytes, model.bytes);
        }
        assert!(accepted.await);
        let queue = downloader.queue.lock().unwrap();
        let done = &queue.finished["trainer"];
        assert!(done.request_id == second && done.progress.done && done.progress.error.is_none());
        assert_eq!(done.progress.total_bytes, 0);
    }

    #[tokio::test]
    async fn verified_turn_rejects_empty_and_unsigned_sets_before_enqueue() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let pinned = Box::leak(Box::new(Asset { url: ONNX_FIXTURE_PIN, ..asset() }));
        assert!(downloader.queue_verified_set_with_id("trainer".into(), vec![], |_, _| true).is_err());
        let unsigned = downloader.queue_verified_set_with_id("trainer".into(), vec![pinned, trainer_model_fixture()], |_, _| true);
        assert!(unsigned.err().unwrap().to_string().contains("checksum"));
        assert_eq!(downloader.queue.lock().unwrap().last_request_id, 0);
    }

    #[tokio::test]
    async fn verified_turn_can_be_cancelled_before_polling() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let pinned = Box::leak(Box::new(Asset { url: ONNX_FIXTURE_PIN, ..asset() }));
        let (id, install) = downloader.queue_verified_set_with_id("trainer".into(), vec![pinned], |_, _| true).unwrap();
        assert!(downloader.cancel_for("trainer").await);
        assert!(!install.await);
        let queue = downloader.queue.lock().unwrap();
        assert!(queue.finished["trainer"].request_id == id);
        assert_eq!(queue.finished["trainer"].progress.error.as_deref(), Some("cancelled"));
    }

    #[test]
    fn verified_turn_only_adds_the_exact_trainer_companion() {
        let files = ["bin/music-train", "bin/flash-corpus", "flash-corpus-helper", "flash-corpus.exe", "Flash-corpus"]
            .map(PathBuf::from);
        assert_eq!(programs_among("music-train", &files), vec![&files[0], &files[1]]);
        assert_eq!(programs_among("music", &files), vec![&files[0]]);
        assert!(programs_among("music-train-extra", &files).is_empty());
        assert!(programs_among("", &files).is_empty());
    }

    #[tokio::test]
    async fn queued_adapters_keep_progress_and_the_turn_until_publication_finishes() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let entry = Box::leak(Box::new(Asset { relative_path: "fixture/finalize.safetensors", bytes: 3, ..asset() }));
        let selected = DownloadAsset::adapter_catalogue(entry, Some(ADAPTER_FIXTURE_SHA));
        let target = downloader.path_of(entry);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(&target, b"abc").unwrap();
        let (entered, finalizing) = tokio::sync::oneshot::channel();
        let (release, check) = std::sync::mpsc::channel();
        let checker = downloader.clone();
        let finalize = Box::new(move |transferred: bool, cancelled: bool| {
            assert!(transferred && !cancelled);
            entered.send(()).unwrap();
            check.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
            checker.check_cancelled()
        });
        let (_, install) = downloader.queue_selected_set("adapters".into(), vec![selected], Some(finalize));
        let first = tokio::spawn(install);
        finalizing.await.unwrap();
        let (_, next) = downloader.queue_selected_set("next".into(), vec![selected], None);
        let next = tokio::spawn(next);
        assert!(!downloader.active_for("adapters").await.unwrap().done);
        assert!(!next.is_finished());
        assert!(downloader.cancel_for("adapters").await);
        release.send(()).unwrap();
        assert_eq!(first.await.unwrap().unwrap_err().to_string(), "cancelled");
        next.await.unwrap().unwrap();
        assert_eq!(downloader.active_for("adapters").await.unwrap().error.as_deref(), Some("cancelled"));
    }

    #[test]
    fn model_file_matches_caches_verdicts_by_pin_and_file_state() {
        const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("weight.gguf");
        fs::write(&path, b"abc").unwrap();
        let original = fs::metadata(&path).unwrap().modified().unwrap();
        assert!(model_file_matches(3, Some(ABC), &path));
        assert!(!model_file_matches(3, crate::pin_sha::sha256(ONNX_FIXTURE_PIN), &path));

        fs::write(&path, b"xyz").unwrap();
        let file = fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(original).unwrap();
        assert!(model_file_matches(3, Some(ABC), &path), "same state uses its cached verdict");
        file.set_modified(original + std::time::Duration::from_secs(5)).unwrap();
        assert!(!model_file_matches(3, Some(ABC), &path), "same length with changed mtime is rehashed");
    }

    #[test]
    fn model_file_matches_uses_only_current_install_records() {
        const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        const URL: &str = "https://example.invalid/weight.gguf";
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("models/minimaxmusic-cpp/weight.gguf");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"xyz").unwrap();
        let record_path = crate::install_record::record_path(&path);
        let write_record = || {
            crate::install_record::write(&record_path, URL, ABC, std::slice::from_ref(&path), root.path()).unwrap();
        };

        write_record();
        assert!(model_file_matches(3, Some(ABC), &path), "a matching record skips hashing");
        crate::install_record::begin(&record_path).unwrap();
        assert!(!model_file_matches(3, Some(ABC), &path), "an install under way is hashed");
        write_record();
        assert!(model_file_matches(3, Some(ABC), &path));

        let mut record = crate::install_record::read(&record_path).unwrap();
        record.sha256 = "wrong".into();
        fs::write(&record_path, serde_json::to_vec(&record).unwrap()).unwrap();
        assert!(!model_file_matches(3, Some(ABC), &path), "the recorded pin must match");
        record.sha256 = ABC.into();
        record.files[0].size = 4;
        fs::write(&record_path, serde_json::to_vec(&record).unwrap()).unwrap();
        assert!(!model_file_matches(3, Some(ABC), &path), "the recorded size must match");

        write_record();
        fs::write(&path, b"bad").unwrap();
        let recorded_at = fs::metadata(&record_path).unwrap().modified().unwrap();
        let model = fs::File::options().write(true).open(&path).unwrap();
        model.set_modified(recorded_at + std::time::Duration::from_secs(5)).unwrap();
        drop(model);
        assert!(!model_file_matches(3, Some(ABC), &path), "a newer same-size file is rehashed");

        fs::remove_file(&record_path).unwrap();
        fs::write(&path, b"def").unwrap();
        assert!(!model_file_matches(3, Some(ABC), &path), "an unrecorded file is hashed");
    }

    #[tokio::test]
    async fn tool_server_rejects_stale_receipt_and_cancel_keeps_previous_install() {
        const SHA: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let root = tempfile::tempdir().unwrap();
        let dl = Downloader::new(root.path().to_owned());
        let server: &'static Asset = Box::leak(Box::new(Asset {
            id: "audiocpp-cpu", kind: AssetKind::Runtime, relative_path: "runtime/server.zip",
            url: "https://example.invalid/server.zip", bytes: 3, unzip_into: Some("cpu"),
            marker: "audiocpp_server", pick: &["audiocpp_server"], ..asset()
        }));
        let selected = DownloadAsset { sha256: Some(SHA), expected_bytes: Some(3), ..DownloadAsset::select(server) };
        let dir = dl.picked_into(server);
        fs::create_dir_all(&dir).unwrap();
        let program = dir.join(server.marker);
        fs::write(&program, b"old").unwrap();
        let record = dl.record_of(server);
        let write = |hash: &str| crate::install_record::write(&record, server.url, hash,
            std::slice::from_ref(&program), dl.root()).unwrap();
        write(SHA);
        assert!(dl.is_selected_installed(selected));
        write(&"0".repeat(64));
        assert!(!dl.is_selected_installed(selected));
        let previous = fs::read(&record).unwrap();
        let archive = dl.path_of(server);
        fs::write(&archive, b"abc").unwrap();
        let result = download_and_extract_named(&dl.http, selected, &archive, &dir,
            &Arc::new(Mutex::new(None)), Arc::new(AtomicBool::new(true)), &record, dl.root()).await;
        assert_eq!(result.unwrap_err().to_string(), "cancelled");
        assert_eq!(fs::read(&record).unwrap(), previous);
        assert_eq!(fs::read(&program).unwrap(), b"old");
        assert!(!crate::install_record::under_way(&record));
    }

    fn asset() -> Asset {
        Asset {
            id: "test-model",
            label: "Test model",
            kind: AssetKind::Model,
            url: "https://example.invalid/model.bin",
            relative_path: "models/model.bin",
            bytes: 64,
            unzip_into: None,
            marker: "",
            pick: &[],
            vram_gb: None,
            note: "",
        }
    }

    #[tokio::test]
    async fn downloads_native_music_replaces_wrong_size_and_reuses_valid_weights() {
        let replacement_requested = Arc::new(AtomicBool::new(false));
        let reuse_requested = Arc::new(AtomicBool::new(false));
        let (base, server) = onnx_fixture(axum::Router::new()
            .route("/replacement", axum::routing::get({
                let requested = replacement_requested.clone();
                move || async move {
                    requested.store(true, Ordering::Relaxed);
                    "right"
                }
            }))
            .route("/reuse", axum::routing::get({
                let requested = reuse_requested.clone();
                move || async move {
                    requested.store(true, Ordering::Relaxed);
                    "right"
                }
            }))).await;
        let replacement = Box::leak(Box::new(Asset {
            id: "replacement",
            relative_path: "models/acestep-cpp/replacement.gguf",
            url: Box::leak(format!("{base}/replacement").into_boxed_str()),
            bytes: 5,
            ..asset()
        }));
        let reuse = Box::leak(Box::new(Asset {
            id: "reuse",
            relative_path: "models/acestep-cpp/reuse.gguf",
            url: Box::leak(format!("{base}/reuse").into_boxed_str()),
            bytes: 5,
            ..asset()
        }));
        let assets: [&'static Asset; 2] = [replacement, reuse];
        let temp = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(temp.path().to_owned())
            .with_test_http(reqwest::Client::builder().no_proxy().build().unwrap());
        let wrong = downloader.path_of(replacement);
        let right = downloader.path_of(reuse);
        fs::create_dir_all(wrong.parent().unwrap()).unwrap();
        fs::write(&wrong, b"bad").unwrap();
        fs::write(&right, b"saved").unwrap();
        assert!(!downloader.is_installed(replacement));
        assert!(downloader.is_installed(reuse));
        let pinned = Asset { url: ONNX_FIXTURE_PIN, ..*reuse };
        assert!(!downloader.is_installed(&pinned), "matching size is not enough for a pinned weight");

        downloader.install_all("native_music", &assets).await.unwrap();

        assert!(assets.iter().all(|asset| downloader.is_installed(asset)));
        assert!(replacement_requested.load(Ordering::Relaxed));
        assert!(!reuse_requested.load(Ordering::Relaxed));
        assert_eq!(fs::read(wrong).unwrap(), b"right");
        assert_eq!(fs::read(right).unwrap(), b"saved");
        server.abort();
    }

    #[test]
    fn picked_archive_progress_uses_the_resumable_file_in_the_runtime_folder() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let entry = Asset { kind: AssetKind::Runtime, pick: &["onnxruntime.dll"], unzip_into: Some("cuda"), ..asset() };
        let into = downloader.picked_into(&entry);
        fs::create_dir_all(&into).unwrap();
        let partial = into.join("test-model.part-archive");
        fs::write(&partial, [0u8; 20]).unwrap();
        assert_eq!(downloader.partial_bytes(&entry), 20);
        assert_eq!(partial_for_target(&entry, &into.join("test-model.verified-archive")), partial);
    }

    #[test]
    fn a_partial_file_is_reported_but_never_counts_as_installed() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        let downloader = Downloader::new(root.clone());
        let entry = asset();
        fs::create_dir_all(downloader.path_of(&entry).parent().unwrap()).unwrap();
        fs::write(downloader.path_of(&entry).with_extension("part"), vec![0u8; 20]).unwrap();

        assert!(!downloader.is_installed(&entry));
        assert_eq!(downloader.partial_bytes(&entry), 20);

        fs::write(downloader.path_of(&entry), vec![0u8; 64]).unwrap();
        assert!(downloader.is_installed(&entry));
        fs::remove_dir_all(&root).ok();
    }

    /// A stopped ranged download leaves its part file at the whole size and the record of its pieces beside it: the
    /// pieces are what is reported, and removing the asset takes both, so the next download starts from nothing.
    #[test]
    fn a_stopped_download_is_reported_by_its_pieces_and_removed_with_their_record() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        let downloader = Downloader::new(root.clone());
        let entry = asset();
        let part = downloader.path_of(&entry).with_extension("part");
        fs::create_dir_all(part.parent().unwrap()).unwrap();
        fs::File::create(&part).unwrap().set_len(64).unwrap();
        fs::write(crate::chunked::manifest_path(&part), crate::chunked::manifest_of(64, &[(0, 40)])).unwrap();

        assert!(!downloader.is_installed(&entry));
        assert_eq!(downloader.partial_bytes(&entry), 40, "what its one piece has come to");
        downloader.remove(&entry).unwrap();
        assert!(!part.exists() && !crate::chunked::manifest_path(&part).exists());
        assert_eq!(downloader.partial_bytes(&entry), 0);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn windows_runtimes_are_recognised_and_models_never_are() {
        let runtime = Asset { kind: AssetKind::Runtime, url: "https://example.com/tool-windows-x64.zip", marker: "tool.exe", ..asset() };
        assert!(runtime.is_windows_runtime());
        let model = Asset { kind: AssetKind::Model, url: "https://example.com/windows-model.gguf", marker: "", ..asset() };
        assert!(!model.is_windows_runtime());
    }

    #[test]
    fn a_runtime_is_installed_only_when_its_own_marker_is_present() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        let downloader = Downloader::new(root.clone());
        let runtime = Asset {
            id: "test-runtime",
            kind: AssetKind::Runtime,
            relative_path: "runtime/test.zip",
            unzip_into: Some("cuda"),
            marker: "whisper-cli",
            ..asset()
        };
        fs::create_dir_all(downloader.runtime_dir("cuda")).unwrap();
        fs::write(downloader.runtime_dir("cuda").join("ggml.dll"), b"x").unwrap();
        assert!(!downloader.is_installed(&runtime));

        let program = downloader.runtime_dir("cuda").join("whisper-cli.exe");
        fs::write(&program, b"x").unwrap();
        assert!(!downloader.is_installed(&runtime), "no record and no key file in the pin: fetched again");
        crate::install_record::write(&downloader.record_of(&runtime), runtime.url, "", &[program], &root).unwrap();
        assert!(downloader.is_installed(&runtime));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn legacy_cublas_receipt_cannot_adopt_unverified_dlls_by_size() {
        for build in [crate::hardware::CudaBuild::Cuda12, crate::hardware::CudaBuild::Cuda13] {
            let asset = crate::engine_runtime::cublas_asset(build);
            let root = tempfile::tempdir().unwrap();
            let downloader = Downloader::new(root.path().to_path_buf());
            let files: Vec<_> = crate::pin_sha::runtime_libraries(asset.url)
                .iter()
                .map(|(name, _)| {
                    let path = root.path().join(name);
                    std::fs::write(&path, b"not the pinned DLL").unwrap();
                    path
                })
                .collect();
            assert_eq!(files.len(), 2);
            let record = downloader.record_of(asset);
            crate::install_record::write(&record, asset.url, "", &files, root.path()).unwrap();
            assert_eq!(crate::install_record::matches(&record, asset.url, root.path()), Some(true));
            assert!(!downloader.is_installed(asset));
        }
    }

    #[test]
    fn a_runtime_of_an_earlier_pin_is_not_installed() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        let downloader = Downloader::new(root.clone());
        let runtime = Asset { id: "test-runtime", kind: AssetKind::Runtime, url: "https://example.invalid/engine-0.1.3.dll", relative_path: "models/engine/engine.dll", bytes: 5, ..asset() };
        let file = downloader.path_of(&runtime);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, b"0.1.1-build").unwrap();
        assert!(!downloader.is_installed(&runtime), "a file of another size than the pin's is an earlier build");
        let beside = file.with_file_name("engine-helper.dll");
        fs::write(&beside, b"helper").unwrap();
        let record = downloader.record_of(&runtime);
        crate::install_record::write(&record, "https://example.invalid/engine-0.1.1.dll", "", &[file.clone(), beside.clone()], &root).unwrap();
        assert!(!downloader.is_installed(&runtime), "recorded from the earlier pin");
        // today's download has replaced the file in place: the rest of the earlier pin and its record go
        replace_earlier(&record, &root, &file).unwrap();
        assert!(file.exists() && !beside.exists() && !record.exists());
        assert!(!downloader.is_installed(&runtime), "until its record is written the install is under way");
        fs::write(&file, b"0.1.3").unwrap();
        crate::install_record::write(&record, runtime.url, "", &[file.clone()], &root).unwrap();
        assert!(downloader.is_installed(&runtime));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn beat_manual_hint_uses_only_the_selected_catalogue_pin() {
        let beat = crate::training::listen_pack().iter().find(|asset| asset.id == "beat-this").unwrap();
        let pin = crate::components::asset_pin(beat.url).unwrap();
        let selected = DownloadAsset::select(beat);
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join(beat.relative_path);
        let network = anyhow::anyhow!("could not start {}: invalid certificate", beat.url);
        assert_eq!(failure_code(&network), "network");
        let hint = manual_archive_hint(selected, &target, &network).unwrap();
        assert_eq!(serde_json::to_value(hint).unwrap(), serde_json::json!({
            "kind": "model", "url": beat.url, "bytes": pin.bytes, "sha256": pin.sha256,
            "path": root.path().join("models/audio-facts").join("manual").join("beat_this.onnx"),
        }));
        assert!(manual_archive_hint(selected, &target, &anyhow::anyhow!("cancelled")).is_none());
        for rejected in [
            DownloadAsset { sha256: None, ..selected },
            DownloadAsset { expected_bytes: None, ..selected },
            DownloadAsset { expected_bytes: Some(0), ..selected },
            DownloadAsset { adapter_catalogue: true, ..selected },
        ] {
            assert!(manual_archive_hint(rejected, &target, &network).is_none());
        }
    }

    fn manual_beat_fixture() -> &'static Asset {
        let beat: &'static Asset = Box::leak(Box::new(Asset {
            id: "beat-this", relative_path: "models/audio-facts/beat_this.onnx",
            url: "https://127.0.0.1:9/beat_this.onnx", bytes: 3, ..asset()
        }));
        crate::components::register_pin(beat.url, crate::components::AssetPin { sha256: ADAPTER_FIXTURE_SHA, bytes: 3 });
        beat
    }

    #[test]
    fn beat_cancellation_after_publication_still_writes_the_receipt() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all().max_blocking_threads(1).build().unwrap();
        runtime.block_on(async {
            let root = tempfile::tempdir().unwrap();
            let downloader = Downloader::new(root.path().to_owned());
            let beat = manual_beat_fixture();
            let target = downloader.path_of(beat);
            let staged = target.with_file_name("manual").join("beat_this.onnx");
            fs::create_dir_all(staged.parent().unwrap()).unwrap();
            fs::write(&staged, b"abc").unwrap();

            // Queue publication behind the sole blocking worker, then keep fetch_now
            // unpolled until publication has finished and cancellation is visible.
            let (release, wait) = std::sync::mpsc::channel::<()>();
            let blocker = tokio::task::spawn_blocking(move || wait.recv().unwrap());
            let cell = Arc::new(Mutex::new(None));
            let mut fetch = std::pin::pin!(downloader.fetch_now(DownloadAsset::select(beat), &cell));
            assert!(futures_util::poll!(&mut fetch).is_pending());
            release.send(()).unwrap();
            blocker.await.unwrap();
            let published = tokio::task::spawn_blocking(move || fs::read(target)).await.unwrap().unwrap();
            assert_eq!(published, b"abc");
            assert!(!downloader.record_of(beat).exists());
            downloader.cancel.store(true, Ordering::Relaxed);
            fetch.await.unwrap();
            assert!(downloader.is_selected_verified(DownloadAsset::select_verified(beat)));
            assert_eq!(fs::read(staged).unwrap(), b"abc");
        });
    }

    #[tokio::test]
    async fn beat_receipt_failure_retries_without_replacing_the_active_file() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let beat = manual_beat_fixture();
        let scope = crate::training::LISTEN_SCOPE;
        let target = downloader.path_of(beat);
        let record = downloader.record_of(beat);
        let staged = target.with_file_name("manual").join("beat_this.onnx");
        fs::create_dir_all(staged.parent().unwrap()).unwrap();
        fs::write(&staged, b"abc").unwrap();
        fs::create_dir(&record).unwrap();
        assert!(downloader.install_all(scope, &[beat]).await.is_err());
        assert_eq!(fs::read(&target).unwrap(), b"abc");
        assert!(crate::install_record::under_way(&record));
        assert!(!downloader.is_installed(beat));
        fs::remove_dir(&record).unwrap();

        let published = target.with_extension("saved");
        fs::rename(&target, &published).unwrap();
        fs::write(&target, b"xyz").unwrap();
        assert!(downloader.install_all(scope, &[beat]).await.is_err());
        assert_eq!(fs::read(&target).unwrap(), b"xyz");
        assert!(!record.exists());
        fs::remove_file(&target).unwrap();
        fs::rename(published, &target).unwrap();
        fs::rename(&staged, staged.with_extension("saved")).unwrap();
        downloader.install_all(scope, &[beat]).await.unwrap();
        assert!(!crate::install_record::under_way(&record));
        assert!(downloader.is_selected_verified(DownloadAsset::select_verified(beat)));
    }

    #[test]
    fn beat_rejects_linked_manual_directory_even_with_matching_bytes() {
        let root = tempfile::tempdir().unwrap();
        let other = root.path().join("other");
        let manual = root.path().join("manual");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("beat_this.onnx"), b"abc").unwrap();
        #[cfg(windows)]
        junction::create(&other, &manual).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&other, &manual).unwrap();
        let error = open_manual_beat(&manual.join("beat_this.onnx")).unwrap_err();
        assert_ne!(error.kind(), io::ErrorKind::NotFound);
        #[cfg(windows)]
        junction::delete(&manual).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn beat_rejects_fifo_without_a_writer() {
        use std::os::unix::ffi::OsStrExt;
        let root = tempfile::tempdir().unwrap();
        let staged = root.path().join("beat_this.onnx");
        let name = std::ffi::CString::new(staged.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        let target = root.path().join("target");
        let selected = DownloadAsset::select(manual_beat_fixture());
        let error = publish_manual_beat(selected, &staged, &target, 3, &AtomicBool::new(false)).unwrap_err();
        assert!(error.to_string().contains("not a regular file"));
        assert!(!target.exists());
    }

    #[tokio::test]
    async fn beat_manual_retry_checks_a_private_copy_and_records_only_its_target() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned())
            .with_test_http(reqwest::Client::builder().no_proxy().build().unwrap());
        let beat = manual_beat_fixture();
        let selected = DownloadAsset::select(beat);
        let target = downloader.path_of(beat);
        let staged = root.path().join("models/audio-facts").join("manual").join("beat_this.onnx");
        fs::create_dir_all(staged.parent().unwrap()).unwrap();
        let foreign = root.path().join("other.onnx");
        fs::write(&foreign, b"abc").unwrap();
        let record = downloader.record_of(beat);
        crate::install_record::write(&record, beat.url, ADAPTER_FIXTURE_SHA, std::slice::from_ref(&foreign), root.path()).unwrap();
        let previous = fs::read(&record).unwrap();
        let scope = crate::training::LISTEN_SCOPE;
        assert!(!publish_manual_beat(selected, &staged, &target, 3, &downloader.cancel).unwrap());
        fs::create_dir(&staged).unwrap();
        assert!(publish_manual_beat(selected, &staged, &target, 3, &downloader.cancel).is_err());
        assert!(!target.exists());
        fs::remove_dir(&staged).unwrap();
        for invalid in [b"ab".as_slice(), b"abcd", b"xyz"] {
            fs::write(&staged, invalid).unwrap();
            let error = downloader.install_all(scope, &[beat]).await.unwrap_err().to_string();
            assert!(error.contains(&staged.display().to_string()) && error.contains(ADAPTER_FIXTURE_SHA), "{error}");
            assert!(!target.exists());
            assert_eq!(fs::read(&staged).unwrap(), invalid);
            assert_eq!(fs::read(&record).unwrap(), previous);
            assert_eq!(fs::read(&foreign).unwrap(), b"abc");
        }
        fs::remove_file(&staged).unwrap();
        #[cfg(unix)]
        let link = std::os::unix::fs::symlink(&foreign, &staged);
        #[cfg(windows)]
        let link = std::os::windows::fs::symlink_file(&foreign, &staged);
        #[cfg(any(unix, windows))]
        match link {
            Ok(()) => {
                assert!(publish_manual_beat(selected, &staged, &target, 3, &downloader.cancel).is_err());
                assert!(!target.exists());
                assert!(staged.is_symlink());
                fs::remove_file(&staged).unwrap();
            }
            #[cfg(windows)]
            Err(error) if error.raw_os_error() == Some(1314) => {}
            Err(error) => panic!("{error}"),
        }
        fs::write(&staged, b"abc").unwrap();
        let cancelled = AtomicBool::new(true);
        assert_eq!(publish_manual_beat(selected, &staged, &target, 3, &cancelled).unwrap_err().to_string(), "cancelled");
        assert!(!target.exists());
        downloader.install_all(scope, &[beat]).await.unwrap();
        assert!(downloader.is_selected_verified(DownloadAsset::select_verified(beat)));
        assert_eq!(fs::read(&foreign).unwrap(), b"abc");
        assert_eq!(fs::read(&staged).unwrap(), b"abc");
        fs::write(&staged, b"xyz").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"abc");
        fs::write(&target, b"existing").unwrap();
        fs::write(&staged, b"abc").unwrap();
        assert!(publish_manual_beat(selected, &staged, &target, 3, &downloader.cancel).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"existing");
        assert_eq!(fs::read(&staged).unwrap(), b"abc");
    }

    #[cfg(windows)]
    #[test]
    fn only_network_failures_of_supported_zip_assets_offer_manual_install() {
        let root = tempfile::tempdir().unwrap();
        let sync = crate::lyrics_sync::LyricsSync::new(root.path());
        let transcribe = crate::lyrics_sync::asset("transcribe-engine").unwrap();
        let download = DownloadAsset::select(transcribe);
        let target = sync.downloader().path_of(transcribe);
        let certificate = anyhow::anyhow!("could not start {}: invalid certificate", transcribe.url);
        let hint = manual_archive_hint(download, &target, &certificate).unwrap();
        assert_eq!(hint.url, transcribe.url);
        assert_eq!(hint.path, root.path().join("karaoke/runtime/transcribe-windows-cuda13-x64.zip"));
        assert_eq!(serde_json::to_value(&hint).unwrap(), serde_json::json!({"path": hint.path, "url": transcribe.url}));
        assert!(manual_archive_hint(download, &target, &anyhow::anyhow!("extraction failed")).is_none());
        assert!(manual_archive_hint(DownloadAsset::select(&asset()), &target, &certificate).is_none());
    }

    /// A download that does not arrive leaves an earlier pin's file where it was, and one that arrives takes its
    /// place; a runtime whose file already holds today's pin by its hash is not fetched again.
    #[tokio::test]
    async fn an_earlier_pin_stays_until_todays_download_arrives() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        let downloader = Downloader::new(root.clone());
        let runtime = Asset { id: "test-runtime", kind: AssetKind::Runtime, url: "http://127.0.0.1:9/engine-0.1.3.dll", relative_path: "models/engine/engine.dll", bytes: 5, ..asset() };
        let file = downloader.path_of(&runtime);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, b"0.1.1-build").unwrap();
        let cell = Arc::new(Mutex::new(None));
        assert!(fetch(&downloader.http, DownloadAsset::select(&runtime), &file, &cell, downloader.cancel.clone()).await.is_err(), "nothing answers on port 9");
        assert_eq!(fs::read(&file).unwrap(), b"0.1.1-build", "the earlier file is back in its place");
        assert!(!file.with_file_name("engine.dll.earlier").exists());
        assert!(!holds_todays(false, runtime.url, &file).await, "an unpinned runtime is never taken as today's by its name");
        assert!(holds_todays(true, runtime.url, &file).await, "a model counts by its file");
        fs::remove_dir_all(&root).ok();
    }

    #[tokio::test]
    async fn a_runtime_with_selected_libraries_can_cancel_a_stalled_probe() {
        let stalled = Arc::new(tokio::sync::Notify::new());
        let app = axum::Router::new().route("/libraries.zip", axum::routing::get({
            let stalled = stalled.clone();
            move || async move { stalled.notify_one(); std::future::pending::<String>().await }
        }));
        let (base, server) = onnx_fixture(app).await;
        let pack = Box::leak(Box::new(Asset {
            url: Box::leak(format!("{base}/libraries.zip").into_boxed_str()),
            pick: &["library.dll"],
            ..asset()
        }));
        let temp = tempfile::tempdir().unwrap();
        let mut downloader = Downloader::new(temp.path().to_owned());
        downloader.http = reqwest::Client::builder().no_proxy().build().unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            downloader.install("training", pack).await.unwrap();
            stalled.notified().await;
            assert!(downloader.cancel_for("training").await);
            loop {
                let progress = downloader.active_for("training").await.unwrap();
                if progress.done {
                    assert_eq!(progress.error.as_deref(), Some("cancelled"));
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        }).await.expect("cancel should interrupt the archive probe");
        server.abort();
    }

    #[tokio::test]
    async fn a_single_karaoke_file_is_visible_and_retriable_after_a_stalled_probe() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let stalled = Arc::new(tokio::sync::Notify::new());
        let ready = Arc::new(AtomicBool::new(false));
        let app = axum::Router::new().route("/model", axum::routing::get({
            let (stalled, ready) = (stalled.clone(), ready.clone());
            move || async move {
                if !ready.load(Ordering::Relaxed) {
                    stalled.notify_one();
                    return std::future::pending().await;
                }
                "archive"
            }
        }));
        let (base, server) = onnx_fixture(app).await;
        let model = Box::leak(Box::new(Asset { url: Box::leak(format!("{base}/model").into_boxed_str()), bytes: 7, ..asset() }));
        let temp = tempfile::tempdir().unwrap();
        let mut downloader = Downloader::new(temp.path().to_owned());
        downloader.http = reqwest::Client::builder().no_proxy().build().unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            downloader.install("karaoke", model).await.unwrap();
            stalled.notified().await;
            assert_eq!(downloader.active_for("karaoke").await.unwrap().asset_id, model.id);
            assert!(!downloader.cancel_for("listen").await);
            assert!(downloader.cancel_for("karaoke").await);
            while !downloader.active_for("karaoke").await.unwrap().done { tokio::time::sleep(std::time::Duration::from_millis(10)).await; }
            ready.store(true, Ordering::Relaxed);
            downloader.install("karaoke", model).await.unwrap();
            while !downloader.active_for("karaoke").await.unwrap().done { tokio::time::sleep(std::time::Duration::from_millis(10)).await; }
            assert_eq!(std::fs::read(downloader.path_of(model)).unwrap(), b"archive");
        }).await.expect("single file did not finish after retry");
        server.abort();
    }

    #[tokio::test]
    async fn reporting_a_panel_error_keeps_the_active_transfer_cancellable() {
        let temp = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(temp.path().to_owned());
        *downloader.progress.lock().await = Some(DownloadProgress {
            asset_id: "onnxruntime".into(), scope: Some("karaoke".into()), downloaded_bytes: 17,
            total_bytes: 100, done: false, error: None, manual_archive: None,
        });
        for scope in ["listen", "karaoke"] {
            downloader.fail_attempt(scope, downloader.reserve_attempt(), "setup failed".into());
        }
        let first = downloader.active_for("karaoke").await.unwrap();
        assert!(!first.done && first.error.is_none());
        assert_eq!(first.downloaded_bytes, 17);
        assert!(downloader.active_for("listen").await.unwrap().error.is_some());
        assert!(!downloader.cancel_for("listen").await);
        assert!(downloader.cancel_for("karaoke").await);
    }

    #[tokio::test]
    async fn downloads_attempt_preserves_a_manual_archive_only_for_its_own_failure() {
        let temp = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(temp.path().to_owned());
        let request_id = downloader.reserve_attempt();
        let archive = ManualArchive {
            url: "https://example.invalid/onnxruntime.zip",
            path: temp.path().join("onnxruntime.zip"),
            kind: None,
            bytes: None,
            sha256: None,
        };
        downloader.queue.lock().expect("download queue poisoned").publish_result(request_id, DownloadProgress {
            asset_id: "onnxruntime".into(), scope: Some("listen".into()), downloaded_bytes: 17,
            total_bytes: 100, done: true, error: Some("network error".into()), manual_archive: Some(archive.clone()),
        });
        *downloader.progress.lock().await = Some(DownloadProgress {
            asset_id: "recogniser".into(), scope: Some("karaoke".into()), downloaded_bytes: 8,
            total_bytes: 200, done: false, error: None, manual_archive: None,
        });

        let error = "ONNX Runtime: certificate rejected by the server";
        downloader.fail_attempt("listen", request_id, error.into());

        let failed = downloader.active_for("listen").await.unwrap();
        assert!(failed.done);
        assert_eq!(failed.error.as_deref(), Some(error));
        let hint = failed.manual_archive.expect("the cached failure should retain its manual archive");
        assert_eq!(hint.url, archive.url);
        assert_eq!(hint.path, archive.path);
        assert_eq!(failed.asset_id, "onnxruntime");
        assert_eq!(failed.downloaded_bytes, 17);
        assert_eq!(failed.total_bytes, 100);
        let unrelated = downloader.reserve_attempt();
        downloader.fail_attempt("listen", unrelated, error.into());

        let failed = downloader.active_for("listen").await.unwrap();
        assert!(failed.done);
        assert_eq!(failed.error.as_deref(), Some(error));
        assert!(failed.manual_archive.is_none());
        assert_eq!(failed.asset_id, SET);
        assert!(!downloader.active_for("karaoke").await.unwrap().done);
    }

    #[tokio::test]
    async fn downloads_attempt_annotating_a_cancelled_request_lets_a_newer_retry_replace_it() {
        let temp = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(temp.path().to_owned());
        let runtime = Box::leak(Box::new(Asset {
            id: "onnxruntime", relative_path: "onnxruntime.bin", ..asset()
        }));
        let assets: [&'static Asset; 1] = [runtime];
        let mut karaoke = downloader.enqueue("karaoke", Vec::new(), None);
        assert!(karaoke.try_start(&downloader.cancel).unwrap());

        let first_id = downloader.reserve_attempt();
        let mut first = std::pin::pin!(downloader.install_all_for_attempt("listen", first_id, &assets, None));
        assert!(futures_util::poll!(&mut first).is_pending());
        let mut retry = std::pin::pin!(downloader.install_all("listen", &assets));
        assert!(futures_util::poll!(&mut retry).is_pending());

        assert!(downloader.cancel_for("listen").await);
        let error = first.await.unwrap_err();
        let annotated = format!("ONNX Runtime: {error:#} by the user");
        downloader.fail_attempt("listen", first_id, annotated.clone());
        assert_eq!(
            downloader.queue.lock().expect("download queue poisoned").finished["listen"].progress.error.as_deref(),
            Some(annotated.as_str()),
        );

        fs::write(downloader.path_of(runtime), b"installed").unwrap();
        drop(karaoke);
        retry.await.unwrap();

        let finished = downloader.active_for("listen").await.unwrap();
        assert!(finished.done);
        assert_eq!(finished.asset_id, runtime.id);
        assert_eq!(finished.error, None);
    }

    #[tokio::test]
    async fn flash_tools_can_be_cancelled_before_poll_and_report_a_failed_postcheck() {
        let temp = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(temp.path().to_owned());
        let tools: &'static Asset = Box::leak(Box::new(asset()));
        let (_, pending) = downloader.queue_set_with_id("training".into(), vec![tools]);
        assert!(downloader.cancel_for("training").await);
        assert!(!pending.await);

        let path = downloader.path_of(tools);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, vec![0; tools.bytes as usize]).unwrap();
        let (id, retry) = downloader.queue_set_with_id("training".into(), vec![tools]);
        assert!(retry.await);
        downloader.fail_attempt("training", id, "missing flash-corpus".into());
        let done = downloader.active_for("training").await.unwrap();
        assert!(done.done);
        assert_eq!(done.error.as_deref(), Some("missing flash-corpus"));
    }

    #[tokio::test]
    async fn downloads_attempt_after_a_successful_install_is_not_erased_by_an_older_queued_request() {
        let temp = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(temp.path().to_owned());
        let older_model = Box::leak(Box::new(Asset {
            id: "roformer-cpu", relative_path: "roformer-cpu.bin", ..asset()
        }));
        let assets: [&'static Asset; 1] = [older_model];
        let error = "BSRoformer.cpp has no cuBLAS beside it: missing library";
        downloader.fail_attempt("separation", downloader.reserve_attempt(), error.into());
        let mut training = downloader.enqueue("training", Vec::new(), None);
        assert!(training.try_start(&downloader.cancel).unwrap());
        let mut older = std::pin::pin!(downloader.install_all("separation", &assets));
        assert!(futures_util::poll!(&mut older).is_pending());

        let gpu = Box::leak(Box::new(Asset {
            id: "roformer-gpu", relative_path: "roformer-gpu.bin", ..asset()
        }));
        fs::write(downloader.path_of(gpu), b"installed").unwrap();
        let setup_id = downloader.reserve_attempt();
        downloader.install_all_for_attempt("separation", setup_id, &[gpu], None).await.unwrap();
        downloader.fail_attempt("separation", setup_id, error.into());

        fs::write(downloader.path_of(older_model), b"installed").unwrap();
        drop(training);
        older.await.unwrap();

        let finished = downloader.active_for("separation").await.unwrap();
        assert!(finished.done);
        assert_eq!(finished.error.as_deref(), Some(error));
        assert_eq!(finished.asset_id, "roformer-gpu");
    }

    #[tokio::test]
    async fn downloads_attempt_roformer_link_failure_does_not_hide_a_queued_retry() {
        let temp = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(temp.path().to_owned());
        let gpu = Box::leak(Box::new(Asset {
            id: "roformer-gpu", relative_path: "roformer-gpu.bin", ..asset()
        }));
        let assets: [&'static Asset; 1] = [gpu];
        let selected = assets.map(DownloadAsset::select);
        let first_id = downloader.reserve_attempt();
        let mut first = downloader.enqueue("separation", selected.to_vec(), Some(first_id));
        let mut progress = downloader.wait_for_turn(&mut first, None).await.unwrap();
        let total = downloader.register_set(&first.request, &selected, &mut progress).unwrap();
        drop(progress);

        let retry_id = downloader.reserve_attempt();
        let mut retry = std::pin::pin!(downloader.install_all_for_attempt("separation", retry_id, &assets, None));
        assert!(futures_util::poll!(&mut retry).is_pending());

        fs::write(downloader.path_of(gpu), b"installed").unwrap();
        downloader.finish_set(&first.request, &selected, &[], total, None, &mut None, Downloader::is_selected_installed, None).await.unwrap();
        drop(first);
        let link_error = "BSRoformer.cpp has no cuBLAS beside it: missing library";
        downloader.fail_attempt("separation", first_id, link_error.into());
        {
            let queue = downloader.queue.lock().expect("download queue poisoned");
            assert_eq!(queue.finished["separation"].progress.error.as_deref(), Some(link_error));
        }
        retry.await.unwrap();
        downloader.fail_attempt("separation", first_id, link_error.into());

        let finished = downloader.active_for("separation").await.unwrap();
        assert!(finished.done);
        assert_eq!(finished.asset_id, gpu.id);
        assert_eq!(finished.error, None);
    }

    #[tokio::test]
    async fn downloads_attempt_listening_io_context_does_not_hide_a_queued_retry() {
        let temp = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(temp.path().to_owned());
        let runtime = Box::leak(Box::new(Asset {
            id: "onnxruntime", relative_path: "tools/onnxruntime.bin", ..asset()
        }));
        let assets: [&'static Asset; 1] = [runtime];
        let path = downloader.path_of(runtime);
        let parent = path.parent().unwrap();
        fs::write(parent, b"blocks directory creation").unwrap();
        let mut karaoke = downloader.enqueue("karaoke", Vec::new(), None);
        assert!(karaoke.try_start(&downloader.cancel).unwrap());

        let first_id = downloader.reserve_attempt();
        let mut first = std::pin::pin!(downloader.install_all_for_attempt("listen", first_id, &assets, None));
        assert!(futures_util::poll!(&mut first).is_pending());
        let mut retry = std::pin::pin!(downloader.install_all("listen", &assets));
        assert!(futures_util::poll!(&mut retry).is_pending());
        drop(karaoke);

        let error = first.await.unwrap_err();
        let annotated = format!("ONNX Runtime: {error:#}");
        {
            let queue = downloader.queue.lock().expect("download queue poisoned");
            let failed = &queue.finished["listen"].progress;
            let cached = failed.error.as_deref().unwrap();
            assert!(cached.starts_with("create "));
            assert_eq!(cached, format!("{error:#}"));
            assert!(failed.manual_archive.is_none());
        }
        downloader.fail_attempt("listen", first_id, annotated.clone());
        assert_eq!(
            downloader.queue.lock().expect("download queue poisoned").finished["listen"].progress.error.as_deref(),
            Some(annotated.as_str()),
        );
        fs::remove_file(parent).unwrap();
        fs::create_dir(parent).unwrap();
        fs::write(&path, b"installed").unwrap();
        retry.await.unwrap();

        let finished = downloader.active_for("listen").await.unwrap();
        assert!(finished.done);
        assert_eq!(finished.error, None);
    }

    #[tokio::test]
    async fn downloads_listening_pack_keeps_the_full_unannotated_failure_chain() {
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned());
        let entry = Box::leak(Box::new(Asset { relative_path: "blocked/model.bin", ..asset() }));
        fs::write(root.path().join("blocked"), b"not a directory").unwrap();
        let scope = crate::training::LISTEN_SCOPE;
        let error = downloader.install_all(scope, &[entry]).await.unwrap_err();
        let report = downloader.active_for(scope).await.unwrap();
        assert!(error.chain().count() > 1);
        assert!(report.done);
        assert_eq!(report.error.unwrap(), format!("{error:#}"));
    }

    #[tokio::test]
    async fn stopping_a_queued_midi_download_replaces_the_previous_result() {
        let temp = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(temp.path().to_owned());
        downloader.fail_attempt("midi", downloader.reserve_attempt(), "previous failure".into());
        let mut finishing = downloader.enqueue("midi", Vec::new(), None);
        assert!(finishing.try_start(&downloader.cancel).unwrap());

        let model = Box::leak(Box::new(asset()));
        let assets: [&'static Asset; 1] = [model];
        let mut queued = std::pin::pin!(downloader.install_all("midi", &assets));
        assert!(futures_util::poll!(&mut queued).is_pending());
        drop(finishing);
        downloader.cancel();

        for result in [downloader.active().await, downloader.active_for("midi").await] {
            let cancelled = result.unwrap();
            assert!(cancelled.done);
            assert_eq!(cancelled.error.as_deref(), Some("cancelled"));
            assert_eq!(cancelled.asset_id, model.id);
        }
        assert_eq!(queued.await.unwrap_err().to_string(), "cancelled");
    }

    #[tokio::test]
    async fn an_older_midi_install_cannot_overwrite_a_queued_cancellation() {
        let temp = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(temp.path().to_owned());
        let older_model = Box::leak(Box::new(Asset { id: "older-model", relative_path: "older.bin", ..asset() }));
        let older_assets = [DownloadAsset::select(older_model)];
        let mut older = downloader.enqueue("midi", older_assets.to_vec(), None);
        let mut progress = downloader.wait_for_turn(&mut older, None).await.unwrap();
        let total = downloader.register_set(&older.request, &older_assets, &mut progress).unwrap();
        drop(progress);
        fs::write(downloader.path_of(older_model), b"installed").unwrap();

        let queued_model = Box::leak(Box::new(asset()));
        let queued_assets: [&'static Asset; 1] = [queued_model];
        let mut queued = std::pin::pin!(downloader.install_all("midi", &queued_assets));
        assert!(futures_util::poll!(&mut queued).is_pending());

        downloader.cancel();
        assert_eq!(queued.await.unwrap_err().to_string(), "cancelled");
        downloader.finish_set(&older.request, &older_assets, &[], total, None, &mut None, Downloader::is_selected_installed, None).await.unwrap();
        drop(older);

        for result in [downloader.active().await, downloader.active_for("midi").await] {
            let cancelled = result.unwrap();
            assert!(cancelled.done);
            assert_eq!(cancelled.asset_id, queued_model.id);
            assert_eq!(cancelled.error.as_deref(), Some("cancelled"));
        }
    }

    #[tokio::test]
    async fn stopping_midi_cancels_the_active_install_and_queued_model_downloads() {
        let temp = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(temp.path().to_owned());
        let model = Box::leak(Box::new(asset()));
        let assets: [&'static Asset; 1] = [model];
        let selected = assets.map(DownloadAsset::select);
        let mut manual_install = downloader.enqueue("midi", selected.to_vec(), None);
        let mut progress = downloader.wait_for_turn(&mut manual_install, None).await.unwrap();
        downloader.register_set(&manual_install.request, &selected, &mut progress).unwrap();
        drop(progress);

        let mut transcription_download = std::pin::pin!(downloader.install_all("midi", &assets));
        let mut another_download = std::pin::pin!(downloader.install_all("midi", &assets));
        assert!(futures_util::poll!(&mut transcription_download).is_pending());
        assert!(futures_util::poll!(&mut another_download).is_pending());

        downloader.cancel();

        assert!(downloader.cancel.load(Ordering::Relaxed));
        for queued in [transcription_download.as_mut(), another_download.as_mut()] {
            let outcome = tokio::time::timeout(std::time::Duration::from_secs(1), queued).await
                .expect("a cancelled queued download should return before the active install releases its turn");
            assert_eq!(outcome.unwrap_err().to_string(), "cancelled");
        }
        assert!(downloader.queue.lock().expect("download queue poisoned").waiting.is_empty());
        drop(manual_install);

        let mut retry = downloader.enqueue("midi", selected.to_vec(), None);
        let mut progress = downloader.wait_for_turn(&mut retry, None).await.unwrap();
        downloader.register_set(&retry.request, &selected, &mut progress).unwrap();
        assert!(!downloader.cancel.load(Ordering::Relaxed));
    }

    async fn concurrent_downloads(cancel_queued: bool) {
        let temp = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(temp.path().to_owned())
            .with_test_http(reqwest::Client::builder().no_proxy().build().unwrap());
        let started = Arc::new(Notify::new());
        let (release, first_can_finish) = tokio::sync::watch::channel(false);
        let second_requested = Arc::new(AtomicBool::new(false));
        let app = axum::Router::new()
            .route("/first", axum::routing::get({
                let started = started.clone();
                move || {
                    let mut first_can_finish = first_can_finish.clone();
                    let started = started.clone();
                    async move {
                        started.notify_one();
                        first_can_finish.wait_for(|ready| *ready).await.unwrap();
                        "first"
                    }
                }
            }))
            .route("/second", axum::routing::get({
                let first_path = temp.path().join("first.bin");
                let second_requested = second_requested.clone();
                move || {
                    let first_path = first_path.clone();
                    let second_requested = second_requested.clone();
                    async move {
                        second_requested.store(true, Ordering::Relaxed);
                        assert_eq!(fs::read(first_path).unwrap(), b"first");
                        "second"
                    }
                }
            }));
        let (base, server) = onnx_fixture(app).await;
        let first: &'static Asset = Box::leak(Box::new(Asset {
            id: "first", url: Box::leak(format!("{base}/first").into_boxed_str()),
            relative_path: "first.bin", bytes: 5, ..asset()
        }));
        let second: &'static Asset = Box::leak(Box::new(Asset {
            id: "second", url: Box::leak(format!("{base}/second").into_boxed_str()),
            relative_path: "second.bin", bytes: 6, ..asset()
        }));
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            downloader.install("first", first).await.unwrap();
            started.notified().await;
            let second_set = [second];
            let (outcome, ()) = tokio::join!(downloader.install_all("second", &second_set), async {
                let queued = downloader.active_for("second").await.unwrap();
                assert_eq!(queued.asset_id, second.id);
                assert!(!queued.done && queued.error.is_none());
                assert_eq!(queued.total_bytes, 0);
                assert!(!second_requested.load(Ordering::Relaxed));
                if cancel_queued {
                    assert!(downloader.cancel_for("second").await);
                    assert!(!downloader.cancel_for("second").await);
                    let cancelled = downloader.active_for("second").await.unwrap();
                    assert!(cancelled.done);
                    assert_eq!(cancelled.error.as_deref(), Some("cancelled"));
                    assert!(!downloader.active_for("first").await.unwrap().done);
                } else {
                    release.send(true).unwrap();
                }
            });
            if cancel_queued {
                assert_eq!(outcome.unwrap_err().to_string(), "cancelled");
                assert!(!second_requested.load(Ordering::Relaxed));
                assert!(!downloader.path_of(second).exists());
                release.send(true).unwrap();
            } else {
                outcome.unwrap();
                assert_eq!(fs::read(downloader.path_of(second)).unwrap(), b"second");
            }
            loop {
                let progress = downloader.active_for("first").await.unwrap();
                if progress.done {
                    assert!(progress.error.is_none());
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            assert_eq!(fs::read(downloader.path_of(first)).unwrap(), b"first");
        }).await.unwrap();
        server.abort();
    }

    #[tokio::test]
    async fn downloads_finish_in_fifo_order() {
        concurrent_downloads(false).await;
    }

    #[tokio::test]
    async fn downloads_can_cancel_a_queued_request_without_stopping_the_active_one() {
        concurrent_downloads(true).await;
    }

    #[tokio::test]
    async fn audio_cpp_runtime_shares_one_transfer_across_tools_and_cancels_by_scope() {
        use acpp_server::asset::Build;
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::sync::Notify;

        for stop_owner in [false, true] {
            let started = Arc::new(Notify::new());
            let release = Arc::new(Notify::new());
            let transfers = Arc::new(AtomicUsize::new(0));
            let app = axum::Router::new().route("/runtime", axum::routing::get({
                let (started, release, transfers) = (started.clone(), release.clone(), transfers.clone());
                move |headers: axum::http::HeaderMap| async move {
                    if !headers.contains_key("range") {
                        if transfers.fetch_add(1, Ordering::Relaxed) == 0 {
                            started.notify_one();
                            release.notified().await;
                        }
                    }
                    "fixture"
                }
            }));
            let (base, server) = onnx_fixture(app).await;
            let root = tempfile::tempdir().unwrap();
            let mut downloader = Downloader::new(root.path().to_owned());
            downloader.http = reqwest::Client::builder().no_proxy().build().unwrap();
            let runtime: &'static Asset = Box::leak(Box::new(Asset {
                url: Box::leak(format!("{base}/runtime").into_boxed_str()),
                bytes: 7,
                ..asset()
            }));
            let assets = [runtime];
            let installs = crate::acpp_install::RuntimeInstalls::default();
            let midi_waiting = Notify::new();
            let karaoke_waiting = Notify::new();

            let (owner, (midi, karaoke)) = tokio::time::timeout(std::time::Duration::from_secs(10), async {
                tokio::join!(
                    installs.run(Build::Cpu, "separation", |_| downloader.install_all("separation", &assets), || async {}),
                    async {
                        started.notified().await;
                        let (midi, karaoke, ()) = tokio::join!(
                            installs.run(Build::Cpu, "midi", |_| async { panic!("MIDI must share the transfer") },
                                || async { midi_waiting.notify_one(); }),
                            installs.run(Build::Cpu, "karaoke", |_| async {
                                assert!(stop_owner, "Karaoke must use a successful shared transfer");
                                downloader.install_all("karaoke", &assets).await
                            },
                                || async { karaoke_waiting.notify_one(); }),
                            async {
                                midi_waiting.notified().await;
                                karaoke_waiting.notified().await;
                                assert_eq!(installs.waiting_on("midi").as_deref(), Some("separation"));
                                assert!(installs.cancel("midi"));
                                assert!(!downloader.cancel_for("midi").await);
                                assert!(!downloader.active_for("separation").await.unwrap().done);
                                if stop_owner {
                                    assert!(installs.cancel("separation"));
                                    assert!(downloader.cancel_for("separation").await);
                                } else {
                                    release.notify_one();
                                }
                            }
                        );
                        (midi, karaoke)
                    }
                )
            }).await.expect("the owner and waiters did not settle");
            assert_eq!(midi.unwrap_err().to_string(), "cancelled");
            assert_eq!(installs.error_for("midi").as_deref(), Some("cancelled"));
            assert_eq!(installs.waiting_on("midi"), None);
            if stop_owner {
                assert_eq!(owner.unwrap_err().to_string(), "cancelled");
                assert_eq!(installs.error_for("separation").as_deref(), Some("cancelled"));
                assert_eq!(transfers.load(Ordering::Relaxed), 2, "Karaoke resumed after the owner exited");
            } else {
                owner.unwrap();
                assert_eq!(transfers.load(Ordering::Relaxed), 1);
            }
            karaoke.unwrap();
            assert_eq!(installs.error_for("karaoke"), None);
            assert_eq!(std::fs::read(downloader.path_of(runtime)).unwrap(), b"fixture");
            server.abort();
        }
    }

    #[tokio::test]
    async fn audio_cpp_owner_cancelled_between_runtime_and_cuda_never_starts_cuda_download() {
        use acpp_server::asset::Build;
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::sync::Notify;

        let hits = Arc::new(AtomicUsize::new(0));
        let app = axum::Router::new().route("/cuda", axum::routing::get({
            let hits = hits.clone();
            move || async move {
                hits.fetch_add(1, Ordering::Relaxed);
                "fixture"
            }
        }));
        let (base, server) = onnx_fixture(app).await;
        let root = tempfile::tempdir().unwrap();
        let mut downloader = Downloader::new(root.path().to_owned());
        downloader.http = reqwest::Client::builder().no_proxy().build().unwrap();
        let cuda: &'static Asset = Box::leak(Box::new(Asset {
            url: Box::leak(format!("{base}/cuda").into_boxed_str()), bytes: 7, ..asset()
        }));
        let installs = crate::acpp_install::RuntimeInstalls::default();
        let before_cuda = Notify::new();
        let continue_cuda = Notify::new();
        let (owner, ()) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            tokio::join!(
                installs.run(Build::Cuda13, "separation", |request| {
                    let (downloader, before_cuda, continue_cuda) = (&downloader, &before_cuda, &continue_cuda);
                    async move {
                        request.check_cancelled()?;
                        before_cuda.notify_one();
                        continue_cuda.notified().await;
                        downloader.install_all_with_cancel("separation", &[cuda], Some(&|| request.cancelled())).await
                    }
                }, || async {}),
                async {
                    before_cuda.notified().await;
                    assert!(installs.cancel("separation"));
                    assert!(!downloader.cancel_for("separation").await, "CUDA has yet to publish a transfer");
                    continue_cuda.notify_one();
                }
            )
        }).await.unwrap();
        assert_eq!(owner.unwrap_err().to_string(), "cancelled");
        assert_eq!(hits.load(Ordering::Relaxed), 0);
        assert!(downloader.active_for("separation").await.is_none());
        server.abort();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_wrong_manually_placed_runtime_archive_is_rejected_before_download() {
        let root = tempfile::tempdir().unwrap();
        let sync = crate::lyrics_sync::LyricsSync::new(root.path());
        let transcribe = crate::lyrics_sync::asset("transcribe-engine").unwrap();
        let target = sync.downloader().path_of(transcribe);
        let placed = target.with_file_name("transcribe-windows-cuda13-x64.zip");
        fs::create_dir_all(placed.parent().unwrap()).unwrap();
        fs::write(&placed, b"archive from another release").unwrap();
        let error = sync.downloader().install_all("karaoke", &[transcribe]).await.unwrap_err();
        assert!(format!("{error:#}").contains("does not match the SHA-256"));
        assert!(placed.is_file());
        assert!(!sync.downloader().is_installed(transcribe));

        let training = crate::training::Training::new(root.path(), "yue2");
        let caption = crate::training::listen_pack().iter().find(|asset| asset.id == "ace-caption").unwrap();
        let placed = training.downloader().path_of(caption);
        fs::create_dir_all(placed.parent().unwrap()).unwrap();
        fs::write(&placed, b"archive from another release").unwrap();
        let error = training.downloader().install_all("listen", &[caption]).await.unwrap_err();
        assert!(format!("{error:#}").contains("does not match the SHA-256"));
        assert!(placed.is_file());
        assert!(!training.downloader().is_installed(caption));
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "needs the three pinned Windows ZIPs under YUE2_MANUAL_ARCHIVES"]
    async fn the_three_published_windows_archives_install_from_disk() {
        let fixtures = PathBuf::from(std::env::var_os("YUE2_MANUAL_ARCHIVES").expect("archive fixture folder"));
        let root = tempfile::tempdir().unwrap();
        let sync = crate::lyrics_sync::LyricsSync::new(root.path());
        let training = crate::training::Training::new(root.path(), "yue2");
        let caption = crate::training::listen_pack().iter().find(|asset| asset.id == "ace-caption").unwrap();
        let trainer = crate::training::pack().iter().find(|asset| asset.id == "music-train").unwrap();
        let transcribe = crate::lyrics_sync::asset("transcribe-engine").unwrap();
        for (downloader, asset) in [(sync.downloader(), transcribe), (training.downloader(), caption), (training.downloader(), trainer)] {
            let name = asset.url.rsplit('/').next().unwrap();
            let placed = downloader.path_of(asset).with_file_name(name);
            fs::create_dir_all(placed.parent().unwrap()).unwrap();
            fs::copy(fixtures.join(name), placed).unwrap();
            assert!(!downloader.is_installed(asset));
            downloader.install_all("manual-archive", &[asset]).await.unwrap();
            assert!(downloader.is_installed(asset));
            let record = crate::install_record::read(&downloader.record_of(asset)).unwrap();
            assert_eq!(record.url, asset.url);
            assert_eq!(Some(record.sha256.as_str()), crate::pin_sha::sha256(asset.url));
        }
    }

    #[test]
    fn onnx_network_failure_shows_the_same_archive_path_the_installer_reads() {
        let asset = crate::lyrics_sync::asset("onnxruntime").unwrap();
        let download = DownloadAsset::select(asset);
        let target = Path::new("studio-data").join(asset.relative_path);
        let hint = manual_archive_hint(download, &target, &anyhow::anyhow!("could not start download: invalid certificate")).unwrap();
        assert_eq!(Some(hint.path), release_archive_alias(download, &target));
        assert_eq!(hint.url, asset.url);
        assert!(manual_archive_hint(download, &target, &anyhow::anyhow!("invalid archive")).is_none());
        if cfg!(target_os = "macos") {
            assert_eq!(onnx_sources(asset.url).unwrap(), vec![asset.url.to_owned()]);
        } else {
            let mirrors = onnx_sources(asset.url).unwrap();
            assert_eq!(mirrors.len(), 3);
            assert!(mirrors.iter().all(|url| url.ends_with(asset.url.split("/download/").nth(1).unwrap())));
        }
    }

    #[tokio::test]
    #[ignore = "requires the released and candidate archives under YUE2_ORT_ARCHIVES"]
    async fn upgrade_onnx_from_the_previous_studio_release() {
        let fixtures = PathBuf::from(std::env::var_os("YUE2_ORT_ARCHIVES").expect("archive fixture folder"));
        let root = tempfile::tempdir().unwrap();
        let sync = crate::lyrics_sync::LyricsSync::new(root.path());
        let downloader = sync.downloader();
        let current = crate::lyrics_sync::asset("onnxruntime").unwrap();
        #[cfg(windows)]
        let (previous_url, previous_bytes) = ("https://github.com/timoncool/onnxruntime/releases/download/v1.31.1/onnxruntime-win-x64-1.31.1.zip", 82_929_944);
        #[cfg(target_os = "linux")]
        let (previous_url, previous_bytes) = ("https://github.com/timoncool/onnxruntime/releases/download/v1.31.1/onnxruntime-linux-x64-1.31.1.tgz", 11_413_655);
        #[cfg(target_os = "macos")]
        let (previous_url, previous_bytes) = ("https://github.com/timoncool/onnxruntime/releases/download/v1.31.1/onnxruntime-osx-arm64-1.31.1.tgz", 36_936_435);
        let previous: &'static Asset = Box::leak(Box::new(Asset { url: previous_url, bytes: previous_bytes, ..*current }));
        let place = |asset: &Asset| {
            let name = asset.url.rsplit('/').next().unwrap();
            let path = downloader.path_of(asset).with_file_name(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::copy(fixtures.join(name), &path).unwrap();
            path
        };
        place(previous);
        downloader.install_all("upgrade", &[previous]).await.unwrap();
        assert!(downloader.is_installed(previous));
        assert_eq!(downloader.earlier(current), Some(Some(previous_url.to_string())));
        let wrong = downloader.path_of(current).with_file_name(current.url.rsplit('/').next().unwrap());
        fs::write(&wrong, b"incomplete new archive").unwrap();
        assert!(downloader.install_all("upgrade", &[current]).await.is_err());
        assert!(downloader.is_installed(previous));
        place(current);
        downloader.install_all("upgrade", &[current]).await.unwrap();
        assert!(downloader.is_installed(current));
        assert!(!downloader.is_installed(previous));
        assert!(sync.onnxruntime_library().unwrap().is_file());
        let record = crate::install_record::read(&downloader.record_of(current)).unwrap();
        assert_eq!(record.url, current.url);
        assert_eq!(Some(record.sha256.as_str()), crate::pin_sha::sha256(current.url));
        downloader.install_all("upgrade", &[current]).await.unwrap();
    }

    /// An install cut off after the archive's key file was unpacked and before
    /// its record was written: the status poll in between must not take the
    /// half-unpacked folder over as a download from before records.
    #[test]
    fn an_install_cut_off_before_its_record_is_not_installed() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        let downloader = Downloader::new(root.clone());
        let url = "https://github.com/timoncool/onnxruntime/releases/download/v1.31.1/onnxruntime-win-x64-1.31.1.zip";
        let runtime = Asset { id: "test-runtime", kind: AssetKind::Runtime, url, relative_path: "runtime/onnxruntime.zip", unzip_into: Some("onnx"), marker: "onnxruntime.dll", ..asset() };
        let (key, size) = crate::install_record::key_file(url).unwrap();
        let record = downloader.record_of(&runtime);
        replace_earlier(&record, &root, &downloader.path_of(&runtime)).unwrap();
        fs::create_dir_all(downloader.runtime_dir("onnx")).unwrap();
        let unpacked = downloader.runtime_dir("onnx").join(key);
        fs::File::create(&unpacked).unwrap().set_len(size).unwrap();
        assert!(!downloader.is_installed(&runtime), "half unpacked, counted as installed");
        assert!(!record.exists(), "half unpacked, recorded as installed");

        // the studio closed here; at the next start the folder is still not taken over
        let reopened = Downloader::new(root.clone());
        assert!(!reopened.is_installed(&runtime) && !record.exists());

        // the next install, its download on disk, marks itself again and ends with the record alone
        replace_earlier(&record, &root, &reopened.path_of(&runtime)).unwrap();
        fs::File::create(&unpacked).unwrap().set_len(size).unwrap();
        crate::install_record::write(&record, url, "abc", &[unpacked], &root).unwrap();
        assert!(reopened.is_installed(&runtime));
        let marks: Vec<_> = fs::read_dir(record.parent().unwrap()).unwrap().flatten().filter(|entry| entry.path().is_file()).map(|entry| entry.file_name()).collect();
        assert_eq!(marks, vec![record.file_name().unwrap().to_owned()], "only the record is left beside the archive");
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn capabilities_sharing_a_runtime_root_find_one_unpacked_build() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        let shared = root.join("hotstep");
        let midi = Downloader::with_runtimes(root.join("midi"), shared.clone());
        let training = Downloader::with_runtimes(root.join("training"), shared.clone());
        let tool = |id: &'static str, marker: &'static str| Asset { id, kind: AssetKind::Runtime, relative_path: "tools.zip", unzip_into: Some("hotstep-tools-1"), marker, ..asset() };
        let transcriber = tool("music-midi", "music-midi.exe");
        let trainer = tool("music-train", "music-train.exe");
        assert_eq!(midi.runtime_dir("hotstep-tools-1"), training.runtime_dir("hotstep-tools-1"));
        fs::create_dir_all(midi.runtime_dir("hotstep-tools-1")).unwrap();
        fs::create_dir_all(midi.root()).unwrap();
        fs::create_dir_all(training.root()).unwrap();
        for name in ["music-midi.exe", "music-train.exe", "ggml-cuda.dll"] {
            fs::write(shared.join("hotstep-tools-1").join(name), b"x").unwrap();
        }
        let unpacked = vec![shared.join("hotstep-tools-1").join("music-midi.exe"), shared.join("hotstep-tools-1").join("music-train.exe")];
        crate::install_record::write(&midi.record_of(&transcriber), transcriber.url, "", &unpacked, midi.root()).unwrap();
        crate::install_record::write(&training.record_of(&trainer), trainer.url, "", &unpacked, training.root()).unwrap();
        assert!(midi.is_installed(&transcriber) && training.is_installed(&trainer));
        assert_eq!(midi.path_of(&transcriber), root.join("midi").join("tools.zip"), "the archive downloads into the capability's own folder");
        fs::remove_dir_all(&root).ok();
    }


    /// A package carries one library for several platforms under the same
    /// name: a pick by path takes the entry it names, a bare name any entry.
    #[test]
    fn a_pick_by_path_takes_that_entry_and_not_its_namesakes() {
        use std::io::Write;
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(root.join("out")).unwrap();
        let archive = root.join("package.nupkg");
        let mut zip = zip::ZipWriter::new(fs::File::create(&archive).unwrap());
        for (path, body) in [("bin/x64-xbox/DirectML.dll", "xbox"), ("bin/x64-win/DirectML.dll", "win"), ("lib/readme.txt", "notes")] {
            zip.start_file(path, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(body.as_bytes()).unwrap();
        }
        zip.finish().unwrap();

        extract_named_local(&archive, &["bin/x64-win/DirectML.dll", "readme.txt"], &root.join("out")).unwrap();
        assert_eq!(fs::read_to_string(root.join("out").join("DirectML.dll")).unwrap(), "win");
        assert_eq!(fs::read_to_string(root.join("out").join("readme.txt")).unwrap(), "notes");
        assert!(extract_named_local(&archive, &["bin/arm64-win/DirectML.dll"], &root.join("out")).is_err());
        fs::remove_dir_all(&root).ok();
    }

    /// A Linux release archive as NVIDIA and Microsoft ship them: one versioned
    /// library, the loader's names as links to it, a program, and headers.
    fn linux_archive(root: &Path) -> PathBuf {
        let archive = root.join("package.part-archive");
        let encoder = flate2::write::GzEncoder::new(fs::File::create(&archive).unwrap(), flate2::Compression::fast());
        let mut tar = tar::Builder::new(encoder);
        let mut add = |path: &str, mode: u32, body: &[u8]| {
            let mut header = tar::Header::new_gnu();
            header.set_size(body.len() as u64);
            header.set_mode(mode);
            header.set_cksum();
            tar.append_data(&mut header, path, body).unwrap();
        };
        add("pkg/lib/libfoo.so.1.2.3", 0o755, b"library");
        add("pkg/man/tool.1", 0o644, b"manual");
        add("pkg/bin/tool", 0o755, b"program");
        add("pkg/include/foo.h", 0o644, b"header");
        for (link, target) in [("pkg/lib/libfoo.so", "libfoo.so.1"), ("pkg/lib/libfoo.so.1", "libfoo.so.1.2.3")] {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(tar::EntryType::Symlink);
            header.set_size(0);
            header.set_mode(0o777);
            tar.append_link(&mut header, link, target).unwrap();
        }
        tar.into_inner().unwrap().finish().unwrap();
        archive
    }

    fn soname_archive(root: &Path, files: &[(&str, &str)]) -> PathBuf {
        let archive = root.join("libraries.tar.gz");
        let encoder = flate2::write::GzEncoder::new(fs::File::create(&archive).unwrap(), flate2::Compression::fast());
        let mut tar = tar::Builder::new(encoder);
        for &(name, body) in files {
            let mut header = tar::Header::new_gnu();
            header.set_size(body.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            tar.append_data(&mut header, format!("pkg/lib/{name}"), body.as_bytes()).unwrap();
        }
        tar.into_inner().unwrap().finish().unwrap();
        archive
    }

    #[test]
    fn soname_exact_files_keep_their_bytes_in_either_pick_and_tar_order() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(&root).unwrap();
        let short = "libggml.so";
        let major = "libggml.so.0";
        let full = "libggml.so.0.29.0";
        let files = [(short, "short"), (major, "major"), (full, "full")];
        let mut reversed = files;
        reversed.reverse();
        for entries in [files, reversed] {
            let archive = soname_archive(&root, &entries);
            for wanted in [&[short, major, full][..], &[full, major, short], &[short]] {
                let out = root.join(uuid::Uuid::now_v7().to_string());
                fs::create_dir(&out).unwrap();
                let written = extract_named_local(&archive, wanted, &out).unwrap();
                assert_eq!(written.len(), wanted.len());
                for (name, body) in files {
                    let path = out.join(name);
                    if wanted.contains(&name) {
                        assert!(written.contains(&path));
                        assert_eq!(fs::read_to_string(path).unwrap(), body, "{name}");
                    } else {
                        assert!(!path.exists(), "{name}");
                    }
                }
            }
        }
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn soname_exact_short_file_survives_a_version_pick_in_either_tar_order() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(&root).unwrap();
        let files = [("libggml.so.0.29.0", "first"), ("libggml.so.0.30.0", "second"), ("libggml.so", "short")];
        let mut reversed = files;
        reversed.reverse();
        for entries in [files, reversed] {
            let archive = soname_archive(&root, &entries);
            let out = root.join(uuid::Uuid::now_v7().to_string());
            fs::create_dir(&out).unwrap();
            let written = extract_named_local(&archive, &["libggml.so", "libggml.so.0"], &out).unwrap();
            assert_eq!(written.len(), 3);
            assert_eq!(fs::read_to_string(out.join("libggml.so")).unwrap(), "short");
            assert_eq!(fs::read_to_string(out.join("libggml.so.0")).unwrap(), "first");
            assert!(written.contains(&out.join("libggml.so.0.29.0")));
            assert!(!out.join("libggml.so.0.30.0").exists());
        }
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn soname_fallback_preserves_an_exact_part_file() {
        let root = tempfile::tempdir().unwrap();
        let archive = soname_archive(root.path(), &[("libx.so.1", "library"), ("libx.so.1.part", "exact")]);
        let out = tempfile::tempdir().unwrap();
        let written = extract_named_local(&archive, &["libx.so", "libx.so.1.part"], out.path()).unwrap();
        assert_eq!(written.len(), 3);
        for (name, bytes) in [("libx.so", "library"), ("libx.so.1", "library"), ("libx.so.1.part", "exact")] {
            assert_eq!(fs::read_to_string(out.path().join(name)).unwrap(), bytes);
        }
    }

    #[test]
    fn soname_exact_full_file_can_also_supply_both_loader_names() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(&root).unwrap();
        let archive = linux_archive(&root);
        let names = ["libfoo.so", "libfoo.so.1", "libfoo.so.1.2.3"];
        for wanted in [&names[..2], &names[..]] {
            let out = root.join(format!("out-{}", wanted.len()));
            fs::create_dir(&out).unwrap();
            let written = extract_named_local(&archive, wanted, &out).unwrap();
            assert_eq!(written.len(), names.len());
            assert_eq!(fs::read_dir(&out).unwrap().count(), names.len());
            for name in names {
                let path = out.join(name);
                assert!(written.contains(&path));
                assert_eq!(fs::read_to_string(path).unwrap(), "library", "{name}");
            }
        }
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn soname_exact_missing_names_reject_non_numeric_versions_and_unrelated_files() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        let out = root.join("out");
        fs::create_dir_all(&out).unwrap();
        let archive = soname_archive(&root, &[
            ("libggml.so.0.rc1", "preview"),
            ("libggml.so.0..1", "empty segment"),
            ("libother.so.1", "unrelated"),
            ("tool.1", "manual"),
            ("libfoo.dylib.1", "not a soname"),
        ]);
        for name in ["libggml.so", "libggml.so.0", "libmissing.so", "tool", "libfoo.dylib"] {
            let error = extract_named_local(&archive, &[name], &out).unwrap_err();
            assert!(error.to_string().contains(&format!("did not contain {name}")));
        }
        assert_eq!(fs::read_dir(&out).unwrap().count(), 0);
        fs::remove_dir_all(&root).unwrap();
    }

    /// A program packed without its execute bit - a zip or a tar made on Windows - is made executable after unpacking;
    /// its libraries and data files are left as they came.
    #[test]
    fn a_program_unpacked_without_its_execute_bit_is_made_executable() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(&root).unwrap();
        let zip_archive = root.join("tool.part-archive");
        {
            let mut zip = zip::ZipWriter::new(fs::File::create(&zip_archive).unwrap());
            for name in ["audiocpp_server", "libggml.so", "README.txt"] {
                zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
                io::Write::write_all(&mut zip, name.as_bytes()).unwrap();
            }
            zip.finish().unwrap();
        }
        let tar_archive = root.join("llama.part-archive");
        {
            let encoder = flate2::write::GzEncoder::new(fs::File::create(&tar_archive).unwrap(), flate2::Compression::fast());
            let mut tar = tar::Builder::new(encoder);
            for (path, mode) in [("llama-server", 0o644), ("libllama.so", 0o644)] {
                let mut header = tar::Header::new_gnu();
                header.set_size(path.len() as u64);
                header.set_mode(mode);
                header.set_cksum();
                tar.append_data(&mut header, path, path.as_bytes()).unwrap();
            }
            tar.into_inner().unwrap().finish().unwrap();
        }
        for (archive, marker, program) in [(&zip_archive, "audiocpp_server", "audiocpp_server"), (&tar_archive, "llama-server", "llama-server")] {
            let out = root.join(format!("out-{marker}"));
            let files = extract_archive(archive, &out).unwrap();
            let programs: Vec<String> = programs_among(marker, &files).iter().map(|path| path.file_name().unwrap().to_string_lossy().into_owned()).collect();
            assert_eq!(programs, vec![program.to_string()], "{marker}");
            make_programs_executable(marker, &files).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(fs::metadata(out.join(program)).unwrap().permissions().mode() & 0o111, 0o111, "{program} is executable");
            }
        }
        assert!(programs_among("", &[root.join("anything")]).is_empty(), "an asset without a marker names no program");
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_tar_unpacks_its_libraries_and_programs_with_the_loader_names() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(&root).unwrap();
        let archive = linux_archive(&root);
        extract_archive(&archive, &root.join("out")).unwrap();
        for name in ["libfoo.so.1.2.3", "libfoo.so.1", "libfoo.so"] {
            assert_eq!(fs::read_to_string(root.join("out").join(name)).unwrap(), "library", "{name}");
        }
        assert_eq!(fs::read_to_string(root.join("out").join("tool")).unwrap(), "program");
        assert!(!root.join("out").join("foo.h").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_ne!(fs::metadata(root.join("out").join("tool")).unwrap().permissions().mode() & 0o111, 0);
        }
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_library_picked_from_a_tar_by_its_loader_name_lands_with_that_name() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(root.join("out")).unwrap();
        let archive = linux_archive(&root);
        extract_named_local(&archive, &["libfoo.so.1"], &root.join("out")).unwrap();
        assert_eq!(fs::read_to_string(root.join("out").join("libfoo.so.1")).unwrap(), "library");
        assert!(root.join("out").join("libfoo.so.1.2.3").is_file());
        assert!(!root.join("out").join("tool").exists());
        extract_named_local(&archive, &["tool"], &root.join("out")).unwrap();
        assert_eq!(fs::read_to_string(root.join("out").join("tool")).unwrap(), "program");
        assert!(!root.join("out").join("tool.1").exists());
        assert!(extract_named_local(&archive, &["libbar.so.1"], &root.join("out")).is_err());
        fs::remove_dir_all(&root).ok();
    }

    /// A library that comes by its full version gets the name the loader asks for, on Linux and on macOS alike
    /// (the same rule as Speech Studio's setup).
    #[test]
    fn a_library_by_its_full_version_gets_the_name_the_loader_asks_for() {
        assert_eq!(soname_of("libggml-base.so.0.15.1").as_deref(), Some("libggml-base.so.0"));
        assert_eq!(soname_of("libggml-base.0.15.1.dylib").as_deref(), Some("libggml-base.0.dylib"));
        assert_eq!(soname_of("libllama-common.0.7.0.dylib").as_deref(), Some("libllama-common.0.dylib"));
        for name in ["libggml.0.dylib", "libqwen.dylib", "libggml.so.0", "libfoo.so", "bs_roformer-cli", "libonnxruntime.dylib"] {
            assert_eq!(soname_of(name), None, "{name}");
        }
    }

    /// BSRoformer.cpp's processor and macOS archives as v0.1.0 ships them: the program and the ggml
    /// libraries by their full versions, no links; the program asks for libggml.so.0 / @rpath/libggml.0.dylib.
    #[test]
    fn an_archive_of_full_version_libraries_unpacks_with_the_loader_names() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(&root).unwrap();
        let archive = root.join("bsroformer.part-archive");
        let encoder = flate2::write::GzEncoder::new(fs::File::create(&archive).unwrap(), flate2::Compression::fast());
        let mut tar = tar::Builder::new(encoder);
        for (path, mode) in [("bs_roformer-cli", 0o755), ("libggml.0.15.1.dylib", 0o644), ("libggml-metal.0.15.1.dylib", 0o644), ("libggml.so.0.15.1", 0o644)] {
            let mut header = tar::Header::new_gnu();
            header.set_size(path.len() as u64);
            header.set_mode(mode);
            header.set_cksum();
            tar.append_data(&mut header, path, path.as_bytes()).unwrap();
        }
        tar.into_inner().unwrap().finish().unwrap();
        let files = extract_archive(&archive, &root.join("out")).unwrap();
        for (short, full) in [("libggml.0.dylib", "libggml.0.15.1.dylib"), ("libggml-metal.0.dylib", "libggml-metal.0.15.1.dylib"), ("libggml.so.0", "libggml.so.0.15.1")] {
            assert_eq!(fs::read_to_string(root.join("out").join(short)).unwrap(), full, "{short}");
            assert!(files.contains(&root.join("out").join(short)), "{short} is recorded with the install");
        }
        assert!(root.join("out").join("bs_roformer-cli").is_file());
        fs::remove_dir_all(&root).ok();
    }

    #[cfg(unix)]
    #[test]
    fn removing_a_picked_library_takes_the_file_its_name_links_to() {
        let root = std::env::temp_dir().join(format!("downloads-{}", uuid::Uuid::now_v7()));
        let downloader = Downloader::new(root.clone());
        let runtime = Asset { id: "test-runtime", kind: AssetKind::Runtime, unzip_into: Some("cuda"), pick: &["libfoo.so.1"], ..asset() };
        fs::create_dir_all(downloader.picked_into(&runtime)).unwrap();
        let archive = linux_archive(&root);
        let files = extract_named_local(&archive, runtime.pick, &downloader.picked_into(&runtime)).unwrap();
        // the record sits where the download would have, a folder a real download makes
        fs::create_dir_all(downloader.record_of(&runtime).parent().unwrap()).unwrap();
        crate::install_record::write(&downloader.record_of(&runtime), runtime.url, "", &files, &root).unwrap();
        assert!(downloader.is_installed(&runtime));
        assert_eq!(downloader.remove(&runtime).unwrap(), "library".len() as u64);
        assert!(!downloader.runtime_dir("cuda").join("libfoo.so.1.2.3").exists());
        assert!(!downloader.is_installed(&runtime));
        fs::remove_dir_all(&root).ok();
    }

    /// A failed download reaches the hub as one code for its cause, never the text that names a host or a size.
    #[test]
    fn a_failed_download_is_one_code_for_its_cause() {
        let code = |error: anyhow::Error| failure_code(&error);
        assert_eq!(code(anyhow::Error::new(io::Error::from_raw_os_error(112)).context("write the part")), "disk_space");
        assert_eq!(code(anyhow::Error::new(io::Error::new(io::ErrorKind::PermissionDenied, "denied"))), "io");
        assert_eq!(code(anyhow::anyhow!("model.gguf: its SHA-256 ab differs from the pinned cd; the file is removed, download it again")), "hash_mismatch");
        assert_eq!(code(anyhow::anyhow!("Model has 10 bytes, the server said 20")), "size_mismatch");
        assert_eq!(code(anyhow::anyhow!("https://h/x answered 429 Too Many Requests for 5 minutes")), "rate_limited");
        assert_eq!(code(anyhow::anyhow!("could not connect to huggingface.co (3 attempts) for https://huggingface.co/x: timed out")), "network");
        assert_eq!(code(anyhow::anyhow!("range 0-9 failed after 8 attempts: reset")), "network");
        assert_eq!(code(anyhow::anyhow!("https://h/x answered 404 Not Found")), "http_status");
        assert_eq!(code(anyhow::anyhow!("a.zip did not contain b.dll")), "extract");
        assert_eq!(code(anyhow::anyhow!("something new")), "other");
    }
}
