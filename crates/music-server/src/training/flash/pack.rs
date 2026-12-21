use super::{Target, Training};
use crate::{
    components::{self, ModelSets},
    downloads::{Asset, AssetKind, Downloader},
    hardware::CudaBuild,
    install_record, model_storage,
    training::TrainerIdentity,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, VecDeque},
    env::consts::{ARCH, EXE_SUFFIX, OS},
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant, SystemTime},
};

pub(in crate::training) const TRAINER_ID: &str = "flash-tools-v1";
const MERT: &str = "yue2-semantic-tokenizer";
const HEAD: &str = "flash-token-head-f16";
const ENCODER: &str = "flash-latent-encoder-ms2-f16";

const COMMON: &[(&str, &str)] = &[
    (MERT, "models/yue2-tok-f16.gguf"),
    (HEAD, "models/flash-training/flash-token-head-f16.gguf"),
    ("flash-training-license", "models/flash-training/LICENSE"),
    ("flash-training-notice", "models/flash-training/NOTICE"),
];
const MS2: &[(&str, &str)] = &[
    (ENCODER, "models/flash-training/flash-latent-encoder-ms2-f16.gguf"),
    ("flash-ms2-encoder-notice", "models/flash-training/flash-ms2-encoder-NOTICE"),
];

pub(super) struct Resolved {
    pub(super) trainer: PathBuf,
    pub(super) identity: TrainerIdentity,
    pub(super) mert: PathBuf,
    pub(super) head: PathBuf,
    pub(super) encoder: Option<PathBuf>,
}

pub(super) fn resolve(training: &Training, target: Target) -> Result<Resolved> {
    Catalogue::current()?.resolve(training.downloader(), target)
}

pub(super) struct Catalogue {
    sets: ModelSets,
    runtime: &'static Asset,
    generation: &'static str,
}

fn runtime_id(os: &str, arch: &str, cuda: Option<CudaBuild>, local: bool) -> Result<String> {
    ensure!(!local, "Flash recording tools cannot use YUE_TRAIN_BIN");
    ensure!(
        matches!(os, "windows" | "linux") && arch == "x86_64",
        "Unsupported Flash recording platform"
    );
    let build = cuda.context("Flash recording tools require CUDA")?;
    Ok(format!("{TRAINER_ID}-{os}-{arch}-{}", build.folder()))
}

fn pinned_sha(asset: &Asset) -> Result<&'static str> {
    let pin = components::asset_pin(asset.url)
        .with_context(|| format!("Missing Flash pin for {}", asset.id))?;
    ensure!(
        asset.url.starts_with("https://")
            && reqwest::Url::parse(asset.url).is_ok_and(|url| url.has_host())
            && pin.bytes > 0
            && pin.bytes == asset.bytes
            && pin.sha256.len() == 64
            && pin.sha256.bytes().all(|b| b.is_ascii_hexdigit()),
        "Invalid Flash pin for {}",
        asset.id
    );
    Ok(pin.sha256)
}

pub(super) fn verified(downloader: &Downloader, asset: &Asset) -> bool {
    #[cfg(test)]
    VERIFICATIONS.with(|count| count.set(count.get() + 1));
    if asset.kind == AssetKind::Runtime {
        return downloader.flash_tools_ready(asset).unwrap_or(false);
    }
    if !downloader.is_verified_install(asset) {
        return false;
    }
    let Ok(sha) = pinned_sha(asset) else { return false };
    let Some(record) = install_record::read(&downloader.record_of(asset)) else { return false };
    let path = downloader.path_of(asset);
    record.url == asset.url
        && record.sha256 == sha
        && matches!(record.files.as_slice(), [file]
            if file.path == asset.relative_path && file.size == asset.bytes)
        && fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() == asset.bytes)
        && install_record::sha256_of(&path).is_ok_and(|actual| actual == sha)
}

#[cfg(test)]
thread_local! {
    static VERIFICATIONS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[derive(PartialEq)]
struct FileStamp {
    len: u64,
    modified: SystemTime,
    #[cfg(unix)]
    unix: (u64, u64, i64, i64, u32),
    #[cfg(windows)]
    windows: (u32, u32, u32, i64, u32),
}

#[derive(Clone, Copy, PartialEq)]
enum PathKind {
    File,
    Directory,
    StorageLink,
}

fn path_kind(meta: &fs::Metadata) -> Result<PathKind> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Ok(PathKind::StorageLink);
        }
    }
    if meta.is_symlink() {
        Ok(PathKind::StorageLink)
    } else if meta.is_file() {
        Ok(PathKind::File)
    } else if meta.is_dir() {
        Ok(PathKind::Directory)
    } else {
        anyhow::bail!("Unexpected Flash file type")
    }
}

fn stamp(path: &Path, kind: PathKind) -> Result<FileStamp> {
    let meta = fs::symlink_metadata(path)?;
    ensure!(path_kind(&meta)? == kind, "Unexpected Flash path");
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    #[cfg(windows)]
    let windows = {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_BASIC_INFO,
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FileBasicInfo,
            GetFileInformationByHandle, GetFileInformationByHandleEx,
        };
        let file = fs::File::options().read(true)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).open(path)?;
        let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
        let mut basic = std::mem::MaybeUninit::<FILE_BASIC_INFO>::uninit();
        // SAFETY: both output buffers match their query types and the handle stays open.
        unsafe {
            if GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) == 0
                || GetFileInformationByHandleEx(
                    file.as_raw_handle(), FileBasicInfo, basic.as_mut_ptr().cast(),
                    std::mem::size_of::<FILE_BASIC_INFO>() as u32,
                ) == 0
            {
                return Err(std::io::Error::last_os_error().into());
            }
            let info = info.assume_init();
            let basic = basic.assume_init();
            ensure!(
                (basic.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0) == (kind == PathKind::StorageLink),
                "Flash reparse point changed"
            );
            ensure!(kind != PathKind::File || info.nNumberOfLinks == 1, "Linked Flash file");
            (info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow,
                basic.ChangeTime, basic.FileAttributes)
        }
    };
    #[cfg(unix)]
    if kind == PathKind::File {
        ensure!(meta.nlink() == 1, "Linked Flash file");
        fs::File::open(path)?;
    }
    Ok(FileStamp {
        len: meta.len(),
        modified: meta.modified()?,
        #[cfg(unix)]
        unix: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec(), meta.mode()),
        #[cfg(windows)]
        windows,
    })
}

#[derive(PartialEq)]
struct Snapshot {
    files: BTreeMap<PathBuf, FileStamp>,
    receipt: Option<FileStamp>,
    lock: Option<FileStamp>,
}

fn optional_stamp(path: &Path) -> Result<Option<FileStamp>> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(Some(stamp(path, PathKind::File)?)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

// Match the downloader's storage_root policy: only an entire managed folder can move.
fn status_storage(path: &Path, names: &[&str]) -> Result<PathBuf> {
    let Some(target) = model_storage::link_target(path) else {
        stamp(path, PathKind::Directory)?;
        return Ok(path.to_owned());
    };
    let name = names.iter().copied().find(|name| path.ends_with(name))
        .context("Unexpected Flash storage link")?;
    ensure!(target.is_absolute() && target.ends_with(name), "Unexpected Flash storage target");
    stamp(&target, PathKind::Directory)?;
    let resolved = fs::canonicalize(&target)?;
    let home = resolved.ancestors().nth(Path::new(name).components().count())
        .context("Missing Flash storage home")?;
    ensure!(
        resolved.ends_with(name) && model_storage::home_in(home) == home
            && fs::canonicalize(path)? == resolved,
        "Unexpected Flash storage home"
    );
    Ok(resolved)
}

fn status_snapshot(downloader: &Downloader, asset: &Asset) -> Result<Option<Snapshot>> {
    let root = downloader.root();
    let root_stamp = stamp(root, PathKind::Directory)?;
    let mut record = downloader.record_of(asset);
    let mut files = BTreeMap::new();
    if asset.kind == AssetKind::Model {
        files.insert(root.to_owned(), root_stamp);
        let models = root.join("models");
        let storage = status_storage(&models, &["training/models"])?;
        if storage != models {
            files.insert(models.clone(), stamp(&models, PathKind::StorageLink)?);
        }
        files.insert(storage.clone(), stamp(&storage, PathKind::Directory)?);
        record = storage.join(record.strip_prefix(&models)?);
        let mut parent = storage.clone();
        for part in record.parent().context("Missing receipt directory")?.strip_prefix(&storage)? {
            parent.push(part);
            files.insert(parent.clone(), stamp(&parent, PathKind::Directory)?);
        }
        let path = storage.join(downloader.path_of(asset).strip_prefix(&models)?);
        files.insert(path.clone(), stamp(&path, PathKind::File)?);
    }
    match fs::symlink_metadata(record.with_extension("json.installing")) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        _ => return Ok(None),
    }
    let receipt = optional_stamp(&record)?;
    if asset.kind == AssetKind::Model && receipt.is_none() {
        return Ok(None);
    }
    let mut lock = None;
    if asset.kind == AssetKind::Runtime {
        if receipt.is_none() {
            // Adoption tolerates regular write debris, but never follows or removes a foreign path.
            match fs::symlink_metadata(record.with_extension("json.tmp")) {
                Ok(meta) if path_kind(&meta)? != PathKind::File => return Ok(None),
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
        let generation = downloader.picked_into(asset);
        let runtime = status_storage(
            generation.parent().context("Missing runtime root")?, &["hotstep", "training/runtime"],
        )?;
        let generation = runtime.join(generation.file_name().context("Missing Flash generation")?);
        let lock_path = runtime.join(".flash-tools.lock");
        lock = optional_stamp(&lock_path)?;
        if let Some(info) = &lock {
            ensure!(info.len == 0, "Invalid Flash lock");
            fs::File::options().read(true).write(true).open(lock_path)?;
        }
        #[cfg(target_os = "linux")]
        let programs = [generation.join(asset.marker), generation.join("flash-corpus")];
        let mut pending = vec![generation];
        while let Some(dir) = pending.pop() {
            files.insert(dir.clone(), stamp(&dir, PathKind::Directory)?);
            for entry in fs::read_dir(dir)? {
                if files.len() + pending.len() >= 4096 {
                    return Err(std::io::Error::other("Flash status inventory too large").into());
                }
                let entry = entry?;
                if entry.file_type()?.is_dir() {
                    pending.push(entry.path());
                } else {
                    files.insert(entry.path(), stamp(&entry.path(), PathKind::File)?);
                }
            }
        }
        #[cfg(target_os = "linux")]
        for program in programs {
            use std::ffi::CString;
            use std::os::unix::ffi::OsStrExt;
            if !files.contains_key(&program) {
                return Ok(None);
            }
            let path = CString::new(program.as_os_str().as_bytes())?;
            // SAFETY: path is NUL-terminated and live throughout the effective access check.
            if unsafe { libc::faccessat(libc::AT_FDCWD, path.as_ptr(), libc::X_OK, libc::AT_EACCESS) } != 0 {
                return Ok(None);
            }
        }
    }
    Ok(Some(Snapshot { files, receipt, lock }))
}

impl Snapshot {
    fn stable_after(&self, after: &Snapshot, downloader: &Downloader, asset: &Asset, ready: bool) -> bool {
        if asset.kind != AssetKind::Runtime {
            return self == after;
        }
        // Inspection can create the lock even on failure, but only adopts a complete generation.
        if self.files != after.files || (self.lock.is_some() && self.lock != after.lock)
            || (ready && (after.lock.is_none() || after.receipt.is_none()))
        {
            return false;
        }
        if self.receipt == after.receipt {
            return true;
        }
        if !ready || self.receipt.is_some() {
            return false;
        }
        // Do not associate a concurrent foreign receipt with the verifier's successful adoption.
        let path = downloader.record_of(asset);
        let Some(saved) = install_record::read(&path) else { return false };
        let Some(contents) = components::asset_contents(asset.url) else { return false };
        let logical = downloader.picked_into(asset);
        let Some(folder) = asset.unzip_into else { return false };
        let relative = match logical.strip_prefix(downloader.root()) {
            Ok(relative) => relative.to_owned(),
            Err(_) => Path::new("../hotstep").join(folder),
        };
        // The generation directory is the common parent of every other inventory entry.
        let Some(generation) = after.files.keys().next() else { return false };
        let mut expected = BTreeMap::new();
        for &(name, _) in contents {
            let Some(member) = after.files.get(&generation.join(name)) else { return false };
            expected.insert(relative.join(name).to_string_lossy().replace('\\', "/"), member.len);
        }
        saved.url == asset.url && pinned_sha(asset).is_ok_and(|sha| saved.sha256 == sha)
            && saved.files.len() == expected.len()
            && saved.files.iter().all(|file| expected.remove(&file.path) == Some(file.size))
            && optional_stamp(&path).is_ok_and(|stamp| stamp == after.receipt)
    }
}

struct StatusEntry {
    asset: &'static Asset,
    root: PathBuf,
    files: Snapshot,
    checked: Instant,
    ready: bool,
}

fn status_ready(downloader: &Downloader, asset: &'static Asset) -> bool {
    static CACHE: Mutex<VecDeque<StatusEntry>> = Mutex::new(VecDeque::new());
    let before = status_snapshot(downloader, asset);
    // Each immutable catalogue snapshot owns distinct static assets, including their pins.
    let matches = |entry: &StatusEntry| {
        std::ptr::eq(entry.asset, asset) && entry.root == downloader.root()
    };
    {
        let mut cache = CACHE.lock().expect("Flash status cache");
        if let Some(index) = cache.iter().position(matches) {
            let entry = &cache[index];
            let ttl = Duration::from_secs(if entry.ready { 60 } else { 3 });
            if entry.checked.elapsed() < ttl && matches!(&before, Ok(Some(files)) if *files == entry.files) {
                return entry.ready;
            }
            cache.remove(index);
        }
    }
    let before = match before {
        Ok(Some(files)) => files,
        Ok(None) => return false,
        // Only uncertain I/O warrants a full runtime inspection, never a known invalid path.
        Err(error) => return asset.kind == AssetKind::Runtime
            && error.is::<std::io::Error>() && verified(downloader, asset),
    };
    let ready = verified(downloader, asset);
    if let Ok(Some(files)) = status_snapshot(downloader, asset)
        && before.stable_after(&files, downloader, asset, ready)
    {
        let mut cache = CACHE.lock().expect("Flash status cache");
        cache.retain(|entry| !matches(entry));
        if cache.len() == 64 {
            cache.pop_front();
        }
        cache.push_back(StatusEntry {
            asset, root: downloader.root().to_owned(), files, checked: Instant::now(), ready,
        });
    }
    ready
}

impl Catalogue {
    pub(super) fn current() -> Result<Self> {
        Self::current_for(std::env::var_os("YUE_TRAIN_BIN").is_some())
    }

    pub(super) fn for_adapter() -> Result<Self> {
        Self::current_for(false)
    }

    fn current_for(local: bool) -> Result<Self> {
        let id = runtime_id(OS, ARCH, crate::trainer_cuda_build(), local)?;
        Self::new(components::model_sets("hotstep")?, &id)
    }

    fn new(sets: ModelSets, id: &str) -> Result<Self> {
        let runtime = sets.asset(id)?;
        let generation = pinned_sha(runtime)?;
        let folder = format!("flash-training-{}", &generation[..12]);
        let contents = components::asset_contents(runtime.url).context("Missing Flash tool contents")?;
        let companion = format!("flash-corpus{EXE_SUFFIX}");
        ensure!(
            runtime.kind == AssetKind::Runtime
                && runtime.pick.is_empty()
                && runtime.marker == format!("music-train{EXE_SUFFIX}")
                && contents.iter().any(|&(name, _)| name == runtime.marker)
                && contents.iter().any(|&(name, _)| name == companion)
                && runtime.unzip_into == Some(folder.as_str())
                && !runtime.relative_path.is_empty()
                && !runtime.relative_path.ends_with(['.', ' '])
                && !runtime.relative_path.contains(['/', '\\', ':', '\0']),
            "Incompatible Flash recording runtime {id} in catalogue {}",
            sets.sequence()
        );
        Ok(Self { sets, runtime, generation })
    }

    fn assets(&self, target: Target) -> Result<Vec<&'static Asset>> {
        let mut assets = vec![self.runtime];
        let extra = if target == Target::Dit { MS2 } else { &[] };
        for &(id, path) in COMMON.iter().chain(extra) {
            let asset = self.sets.asset(id)?;
            pinned_sha(asset)?;
            ensure!(
                asset.kind == AssetKind::Model
                    && asset.relative_path == path
                    && asset.pick.is_empty()
                    && asset.marker.is_empty()
                    && asset.unzip_into.is_none(),
                "Incompatible Flash training resource {id}"
            );
            assets.push(asset);
        }
        Ok(assets)
    }

    pub(super) fn install_assets(
        &self,
        downloader: &Downloader,
        target: Target,
    ) -> Result<Vec<&'static Asset>> {
        let record = downloader.record_of(self.runtime);
        if record.try_exists()? {
            let installed = install_record::read(&record).context("Invalid Flash install record")?;
            ensure!(installed.sha256 == self.generation, "Flash archive path reused across generations");
        }
        let dir = downloader.picked_into(self.runtime);
        if dir.try_exists()? {
            ensure!(fs::symlink_metadata(dir)?.is_dir(), "Invalid Flash runtime directory");
        }
        self.assets(target)
    }

    pub(super) fn recordings(&self, downloader: &Downloader) -> Map<String, Value> {
        let mut recordings = Map::new();
        let mut checked = std::collections::HashMap::new();
        for (key, target) in [("lm", Target::Lm), ("dit", Target::Dit)] {
            let Ok(assets) = self.assets(target) else { continue };
            let missing = assets.into_iter()
                .filter(|asset| !*checked.entry(asset.id).or_insert_with(|| status_ready(downloader, asset)))
                .try_fold(0u64, |total, asset| total.checked_add(asset.bytes));
            if let Some(bytes) = missing {
                recordings.insert(key.into(), json!({"ready": bytes == 0, "missing_bytes": bytes}));
            }
        }
        recordings
    }

    fn identity(&self) -> TrainerIdentity {
        TrainerIdentity {
            id: TRAINER_ID.into(),
            version: "1".into(),
            generation: Some(self.generation.into()),
            optimizer_format: "flash-state-v1".into(),
            weights_revision: "ace-music-flash-v1".into(),
        }
    }

    fn trainer(&self, downloader: &Downloader) -> PathBuf {
        downloader.picked_into(self.runtime).join(self.runtime.marker)
    }

    fn require_adapter_install(&self, downloader: &Downloader) -> Result<()> {
        if let Some(local) = std::env::var_os("YUE_TRAIN_BIN") {
            ensure!(fs::canonicalize(local)? == fs::canonicalize(self.trainer(downloader))?,
                "Trainer override does not select the current Flash generation");
        }
        ensure!(downloader.record_of(self.runtime).is_file(), "Missing Flash tools receipt");
        Ok(())
    }

    pub(super) fn adapter_trainer(&self, downloader: &Downloader) -> Result<(PathBuf, TrainerIdentity)> {
        self.require_adapter_install(downloader)?;
        ensure!(status_ready(downloader, self.runtime), "Flash tools are not ready");
        Ok((self.trainer(downloader), self.identity()))
    }

    pub(super) fn verify_adapter_generation(
        &self,
        downloader: &Downloader,
        trainer: &Path,
        identity: &TrainerIdentity,
    ) -> Result<()> {
        self.require_adapter_install(downloader)?;
        self.verify_generation(downloader, trainer, identity)
    }

    pub(super) fn verify_generation(
        &self,
        downloader: &Downloader,
        trainer: &Path,
        identity: &TrainerIdentity,
    ) -> Result<()> {
        let expected = self.identity();
        ensure!(
            trainer == self.trainer(downloader)
                && identity.id == expected.id
                && identity.version == expected.version
                && identity.generation == expected.generation
                && identity.optimizer_format == expected.optimizer_format
                && identity.weights_revision == expected.weights_revision
                && verified(downloader, self.runtime),
            "Flash trainer generation changed or is no longer installed"
        );
        Ok(())
    }

    fn resolve(&self, downloader: &Downloader, target: Target) -> Result<Resolved> {
        for asset in self.assets(target)? {
            ensure!(verified(downloader, asset), "Install the verified Flash component {}", asset.id);
        }
        Ok(Resolved {
            trainer: self.trainer(downloader),
            identity: self.identity(),
            mert: downloader.path_of(self.sets.asset(MERT)?),
            head: downloader.path_of(self.sets.asset(HEAD)?),
            encoder: match target {
                Target::Lm => None,
                Target::Dit => Some(downloader.path_of(self.sets.asset(ENCODER)?)),
            },
        })
    }
}

#[cfg(all(test, target_arch = "x86_64", any(windows, target_os = "linux")))]
mod tests {
    use super::*;
    use super::super::{AdapterRuntime, RECORDING_SCOPE, corpus_program, queue_recording_assets};
    use crate::downloads::DownloadAsset;
    use crate::training::SCOPE;
    use sha2::{Digest, Sha256};
    use std::io::{Cursor, Write};

    const ID: &str = if cfg!(windows) {
        "flash-tools-v1-windows-x86_64-cuda12"
    } else {
        "flash-tools-v1-linux-x86_64-cuda12"
    };

    fn fixture() -> Result<(tempfile::TempDir, Downloader)> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("training");
        fs::create_dir(&root)?;
        let downloader = Downloader::with_runtimes(root, crate::training::tools_root(temp.path()));
        Ok((temp, downloader))
    }

    fn digest(bytes: &[u8]) -> String {
        Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    fn payload(id: &str) -> &'static [u8] {
        if id == MERT { b"m" } else { b"x" }
    }

    fn files(digit: &str) -> Value {
        let sha = digit.repeat(64);
        let folder = format!("flash-training-{}", &sha[..12]);
        let mut files = json!({});
        files[ID] = json!({
            "label": "Flash trainer", "kind": "runtime", "bytes": 10,
            "url": "https://example.invalid/flash.zip", "sha256": sha,
            "path": format!("{folder}.zip"), "unzip_into": folder,
            "marker": format!("music-train{EXE_SUFFIX}"),
            "contents": {
                (format!("music-train{EXE_SUFFIX}")): digest(b"x"),
                (format!("flash-corpus{EXE_SUFFIX}")): digest(b"x")
            }
        });
        for &(id, path) in COMMON.iter().chain(MS2) {
            files[id] = json!({
                "label": id, "kind": "model", "bytes": 1,
                "url": format!("https://example.invalid/{id}"),
                "sha256": digest(payload(id)), "path": path
            });
        }
        files
    }

    fn catalogue(files: Value) -> Result<Catalogue> {
        let sets = ModelSets::fixture("hotstep", json!({"files": files, "sets": {"hotstep": []}}));
        Catalogue::new(sets, ID)
    }

    fn receipt(downloader: &Downloader, asset: &Asset, paths: &[PathBuf]) -> Result<()> {
        install_record::write(
            &downloader.record_of(asset), asset.url, pinned_sha(asset)?, paths, downloader.root(),
        )
    }

    fn install(downloader: &Downloader, asset: &Asset) -> Result<()> {
        let paths = if asset.kind == AssetKind::Runtime {
            let trainer = downloader.picked_into(asset).join(asset.marker);
            vec![corpus_program(&trainer), trainer]
        } else {
            vec![downloader.path_of(asset)]
        };
        for path in &paths {
            fs::create_dir_all(path.parent().unwrap())?;
            fs::write(path, payload(asset.id))?;
            #[cfg(unix)]
            if asset.kind == AssetKind::Runtime {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(path, fs::Permissions::from_mode(0o755))?;
            }
        }
        receipt(downloader, asset, &paths)
    }

    #[test]
    fn status_reuses_checks_only_for_the_same_root_and_catalogue() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let (_other_temp, other) = fixture()?;
        let pack = catalogue(files("a"))?;
        for root in [&downloader, &other] {
            for asset in pack.install_assets(root, Target::Dit)? {
                install(root, asset)?;
            }
        }
        VERIFICATIONS.with(|count| count.set(0));
        let ready = pack.recordings(&downloader);
        assert_eq!(ready["dit"]["ready"], true);
        assert_eq!(VERIFICATIONS.get(), 7);
        assert_eq!(pack.recordings(&downloader), ready);
        assert_eq!(VERIFICATIONS.get(), 7);
        assert_eq!(pack.recordings(&other), ready);
        assert_eq!(VERIFICATIONS.get(), 14);
        let tools = pack.resolve(&downloader, Target::Dit)?;
        pack.verify_generation(&downloader, &tools.trainer, &tools.identity)?;
        assert_eq!(VERIFICATIONS.get(), 22);

        let next = catalogue(files("b"))?;
        assert_eq!(next.recordings(&downloader)["lm"]["missing_bytes"], 10);
        let mut changed = files("a");
        changed[ID]["contents"]["backend.dll"] = json!(digest(b"x"));
        assert_eq!(catalogue(changed)?.recordings(&downloader)["dit"]["missing_bytes"], 10);
        assert_eq!(pack.recordings(&downloader), ready);
        Ok(())
    }

    #[test]
    fn status_caches_managed_moves_but_never_verifies_foreign_model_links() -> Result<()> {
        let (temp, downloader) = fixture()?;
        let volume = tempfile::tempdir()?;
        let home = model_storage::home_in(volume.path());
        let pack = catalogue(files("a"))?;
        for asset in pack.install_assets(&downloader, Target::Dit)? {
            install(&downloader, asset)?;
        }
        let ready = pack.recordings(&downloader);
        assert_eq!(ready["dit"]["ready"], true);
        let link_directory = |target: &Path, link: &Path| -> Result<()> {
            #[cfg(windows)]
            junction::create(target, link)?;
            #[cfg(unix)]
            std::os::unix::fs::symlink(target, link)?;
            Ok(())
        };
        let checks = VERIFICATIONS.get();
        for name in ["training/models", "hotstep"] {
            let original = temp.path().join(name);
            let moved = home.join(name);
            fs::create_dir_all(moved.parent().unwrap())?;
            fs::rename(&original, &moved)?;
            link_directory(&moved, &original)?;
        }
        assert_eq!(pack.recordings(&downloader), ready);
        assert_eq!(VERIFICATIONS.get(), checks + 7);
        assert_eq!(pack.recordings(&downloader), ready);
        assert_eq!(VERIFICATIONS.get(), checks + 7);
        let moved = status_snapshot(&downloader, pack.sets.asset(HEAD)?)?.unwrap();
        let link = downloader.root().join("models");
        assert!(moved.files.contains_key(&link));
        assert!(moved.files.contains_key(&fs::canonicalize(&link)?));

        #[cfg(unix)]
        {
            let receipt = downloader.record_of(pack.sets.asset(MERT)?);
            let foreign = volume.path().join("foreign.json");
            fs::rename(&receipt, &foreign)?;
            std::os::unix::fs::symlink(&foreign, &receipt)?;
            assert!(!status_ready(&downloader, pack.sets.asset(MERT)?));
            assert_eq!(VERIFICATIONS.get(), checks + 7);
            assert_eq!(pack.recordings(&downloader)["lm"]["missing_bytes"], 1);
        }
        let before_link = VERIFICATIONS.get();
        let directory = home.join("training/models/flash-training");
        let foreign = volume.path().join("other");
        fs::rename(&directory, &foreign)?;
        link_directory(&foreign, &directory)?;
        assert!(!status_ready(&downloader, pack.sets.asset(HEAD)?));
        assert_eq!(VERIFICATIONS.get(), before_link);
        Ok(())
    }

    #[test]
    fn model_status_rejects_a_changed_tree_with_the_same_payload() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let pack = catalogue(files("a"))?;
        let head = pack.sets.asset(HEAD)?;
        install(&downloader, head)?;
        assert!(status_ready(&downloader, head));
        let checks = VERIFICATIONS.get();
        let before = status_snapshot(&downloader, head)?.unwrap();
        let root = downloader.root();
        let models = root.join("models");
        let parent = models.join("flash-training");
        let path = downloader.path_of(head);
        for directory in [root, models.as_path(), parent.as_path()] {
            assert!(before.files.contains_key(directory));
        }
        let old = root.join("previous");
        fs::rename(&models, &old)?;
        fs::create_dir(&models)?;
        fs::rename(old.join("flash-training"), &parent)?;
        let after = status_snapshot(&downloader, head)?.unwrap();
        assert!(before.files[&path] == after.files[&path]);
        assert!(before.receipt == after.receipt);
        assert!(!before.stable_after(&after, &downloader, head, true));
        assert!(status_ready(&downloader, head));
        assert!(status_ready(&downloader, head));
        assert_eq!(VERIFICATIONS.get(), checks + 1);
        Ok(())
    }

    #[test]
    fn invalid_runtime_receipt_paths_never_trigger_inventory_hashing() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let runtime = catalogue(files("a"))?.runtime;
        install(&downloader, runtime)?;
        let record = downloader.record_of(runtime);
        let other = record.with_extension("saved");
        let ready = || status_ready(&downloader, runtime);
        let rejected = || {
            let checks = VERIFICATIONS.get();
            assert!(!ready());
            assert!(!ready());
            assert_eq!(VERIFICATIONS.get(), checks);
        };
        assert!(ready());
        fs::hard_link(&record, &other)?;
        rejected();
        fs::remove_file(&other)?;
        let checks = VERIFICATIONS.get();
        assert!(ready());
        assert_eq!(VERIFICATIONS.get(), checks + 1);
        fs::rename(&record, &other)?;
        fs::create_dir(&record)?;
        rejected();
        fs::remove_dir(&record)?;
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&other, &record)?;
            rejected();
            fs::remove_file(&record)?;
        }
        #[cfg(windows)]
        {
            let target = downloader.picked_into(runtime);
            junction::create(&target, &record)?;
            rejected();
            fs::remove_dir(&record)?;
        }
        fs::rename(&other, &record)?;
        assert!(ready());
        Ok(())
    }

    #[test]
    fn runtime_adoption_retries_immediately_when_tmp_obstruction_disappears() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let runtime = catalogue(files("a"))?.runtime;
        install(&downloader, runtime)?;
        let record = downloader.record_of(runtime);
        let tmp = record.with_extension("json.tmp");
        fs::create_dir(&tmp)?;
        assert!(status_ready(&downloader, runtime));
        fs::remove_file(&record)?;
        let checks = VERIFICATIONS.get();
        assert!(!status_ready(&downloader, runtime));
        assert!(!status_ready(&downloader, runtime));
        assert_eq!(VERIFICATIONS.get(), checks);
        assert!(tmp.is_dir() && !record.exists());
        fs::remove_dir(&tmp)?;
        assert!(status_ready(&downloader, runtime));
        assert!(record.is_file());
        assert_eq!(VERIFICATIONS.get(), checks + 1);
        fs::remove_file(&record)?;
        fs::write(&tmp, b"unrelated")?;
        assert!(status_ready(&downloader, runtime));
        assert_eq!(fs::read(tmp)?, b"unrelated");
        Ok(())
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn status_requires_effective_execute_access_for_both_programs() -> Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let (_temp, downloader) = fixture()?;
        let pack = catalogue(files("a"))?;
        install(&downloader, pack.runtime)?;
        let trainer = pack.trainer(&downloader);
        for program in [corpus_program(&trainer), trainer] {
            assert!(status_ready(&downloader, pack.runtime));
            fs::set_permissions(&program, fs::Permissions::from_mode(0o644))?;
            assert!(status_snapshot(&downloader, pack.runtime)?.is_none());
            assert!(!status_ready(&downloader, pack.runtime));
            fs::set_permissions(&program, fs::Permissions::from_mode(0o755))?;
            assert!(status_ready(&downloader, pack.runtime));
        }
        Ok(())
    }

    #[test]
    fn status_reuses_runtime_adoption_and_detects_deleted_publication_lock() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let pack = catalogue(files("a"))?;
        let runtime = pack.runtime;
        install(&downloader, runtime)?;
        let record = downloader.record_of(runtime);
        fs::remove_file(&record)?;
        let lock = downloader.picked_into(runtime).parent().unwrap().join(".flash-tools.lock");
        let checks = VERIFICATIONS.get();
        assert!(status_ready(&downloader, runtime));
        assert!(record.is_file() && lock.is_file());
        assert!(status_ready(&downloader, runtime));
        assert_eq!(VERIFICATIONS.get(), checks + 1);

        fs::remove_file(&lock)?;
        assert!(status_ready(&downloader, runtime));
        assert!(lock.is_file());
        assert!(status_ready(&downloader, runtime));
        assert_eq!(VERIFICATIONS.get(), checks + 2);

        fs::remove_file(&record)?;
        let before = status_snapshot(&downloader, runtime)?.unwrap();
        assert!(verified(&downloader, runtime));
        receipt(&downloader, runtime, &[pack.trainer(&downloader)])?;
        let after = status_snapshot(&downloader, runtime)?.unwrap();
        assert!(!before.stable_after(&after, &downloader, runtime, true));
        Ok(())
    }

    #[test]
    fn status_reuses_unrecorded_partial_generation_until_repaired() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let mut table = files("a");
        table[ID]["contents"]["backend.dll"] = json!(digest(b"x"));
        let pack = catalogue(table)?;
        let runtime = pack.runtime;
        install(&downloader, runtime)?;
        let record = downloader.record_of(runtime);
        fs::remove_file(&record)?;
        let checks = VERIFICATIONS.get();
        assert!(!status_ready(&downloader, runtime));
        assert!(!record.exists());
        assert!(!status_ready(&downloader, runtime));
        assert_eq!(VERIFICATIONS.get(), checks + 1);

        fs::write(downloader.picked_into(runtime).join("backend.dll"), b"x")?;
        assert!(status_ready(&downloader, runtime));
        assert!(record.is_file());
        assert!(status_ready(&downloader, runtime));
        assert_eq!(VERIFICATIONS.get(), checks + 2);
        Ok(())
    }

    #[test]
    fn status_tracks_receipts_markers_and_generation_inventory() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let mut table = files("a");
        table[ID]["contents"]["backend.dll"] = json!(digest(b"x"));
        let pack = catalogue(table)?;
        for asset in pack.install_assets(&downloader, Target::Dit)? {
            install(&downloader, asset)?;
        }
        let trainer = pack.trainer(&downloader);
        let library = trainer.with_file_name("backend.dll");
        fs::write(&library, b"x")?;
        receipt(&downloader, pack.runtime, &[corpus_program(&trainer), trainer.clone(), library.clone()])?;
        let missing = || pack.recordings(&downloader)["dit"]["missing_bytes"].clone();
        assert_eq!(missing(), 0);
        let checks = VERIFICATIONS.get();
        assert_eq!(missing(), 0);
        assert_eq!(VERIFICATIONS.get(), checks);
        let encoder = pack.sets.asset(ENCODER)?;
        for asset in [encoder, pack.runtime] {
            let record = downloader.record_of(asset);
            let mark = record.with_extension("json.installing");
            fs::write(&mark, b"")?;
            assert_eq!(missing(), asset.bytes);
            let checks = VERIFICATIONS.get();
            assert_eq!(missing(), asset.bytes);
            assert_eq!(VERIFICATIONS.get(), checks);
            fs::remove_file(mark)?;
            assert_eq!(missing(), 0);
            let saved = fs::read(&record)?;
            fs::write(&record, b"{}")?;
            assert_eq!(missing(), asset.bytes);
            fs::write(&record, saved)?;
            assert_eq!(missing(), 0);
            fs::remove_file(&record)?;
            if asset.kind == AssetKind::Model {
                assert_eq!(missing(), 1);
                install(&downloader, asset)?;
            }
            assert_eq!(missing(), 0);
            assert!(record.is_file());
        }
        fs::remove_file(downloader.path_of(encoder))?;
        assert_eq!(missing(), 1);
        install(&downloader, encoder)?;
        assert_eq!(missing(), 0);
        let extra = trainer.with_file_name("foreign.dll");
        fs::write(&extra, b"x")?;
        assert_eq!(missing(), 10);
        fs::remove_file(extra)?;
        assert_eq!(missing(), 0);
        fs::write(&library, b"y")?;
        assert_eq!(missing(), 10);
        Ok(())
    }

    #[test]
    fn only_supported_builds_without_local_override_are_offered() -> Result<()> {
        let cuda = Some(CudaBuild::Cuda13);
        assert_eq!(runtime_id(OS, ARCH, Some(CudaBuild::Cuda12), false)?, ID);
        assert_eq!(runtime_id("windows", "x86_64", cuda, false)?, "flash-tools-v1-windows-x86_64-cuda13");
        assert_eq!(
            runtime_id("linux", "x86_64", Some(CudaBuild::Cuda12), false)?,
            "flash-tools-v1-linux-x86_64-cuda12"
        );
        assert!(runtime_id("windows", "x86_64", cuda, true).is_err());
        assert!(runtime_id("linux", "x86_64", None, false).is_err());
        assert!(runtime_id("linux", "aarch64", cuda, false).is_err());
        assert!(runtime_id("macos", "x86_64", cuda, false).is_err());
        Ok(())
    }

    #[test]
    fn targets_require_exact_resources_and_verified_installs() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let pack = catalogue(files("a"))?;
        let lm = pack.install_assets(&downloader, Target::Lm)?;
        let dit = pack.install_assets(&downloader, Target::Dit)?;
        assert_eq!(
            lm.iter().map(|asset| asset.id).collect::<Vec<_>>(),
            [ID, "yue2-semantic-tokenizer", "flash-token-head-f16",
                "flash-training-license", "flash-training-notice"]
        );
        assert_eq!(
            dit.iter().map(|asset| asset.id).collect::<Vec<_>>(),
            [ID, "yue2-semantic-tokenizer", "flash-token-head-f16",
                "flash-training-license", "flash-training-notice",
                "flash-latent-encoder-ms2-f16", "flash-ms2-encoder-notice"]
        );
        let bare = downloader.path_of(pack.sets.asset(HEAD)?);
        fs::create_dir_all(bare.parent().unwrap())?;
        fs::write(&bare, b"x")?;
        let status = pack.recordings(&downloader);
        assert_eq!(status["lm"], json!({"ready": false, "missing_bytes": 14}));
        assert_eq!(status["dit"], json!({"ready": false, "missing_bytes": 16}));
        for asset in lm {
            install(&downloader, asset)?;
        }
        let status = pack.recordings(&downloader);
        assert_eq!(status["lm"], json!({"ready": true, "missing_bytes": 0}));
        assert_eq!(status["dit"], json!({"ready": false, "missing_bytes": 2}));
        let resolved = pack.resolve(&downloader, Target::Lm)?;
        assert_eq!(resolved.head, bare);
        assert_eq!(resolved.mert, downloader.root().join("models/yue2-tok-f16.gguf"));
        assert!(resolved.encoder.is_none());
        install(&downloader, pack.sets.asset(ENCODER)?)?;
        assert!(pack.resolve(&downloader, Target::Dit).is_err());
        install(&downloader, pack.sets.asset("flash-ms2-encoder-notice")?)?;
        let dit = pack.resolve(&downloader, Target::Dit)?;
        assert_eq!(dit.encoder, Some(downloader.root().join("models/flash-training/flash-latent-encoder-ms2-f16.gguf")));
        Ok(())
    }

    #[test]
    fn foreign_head_receipt_cannot_authorize_replacing_mert() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let pack = catalogue(files("a"))?;
        for asset in pack.install_assets(&downloader, Target::Lm)? {
            install(&downloader, asset)?;
        }
        let tools = pack.resolve(&downloader, Target::Lm)?;
        let mert = pack.sets.asset(MERT)?;
        let head = pack.sets.asset(HEAD)?;
        let mert_sha = install_record::sha256_of(&tools.mert)?;
        let head_sha = install_record::sha256_of(&tools.head)?;
        let mert_receipt = fs::read(downloader.record_of(mert))?;
        receipt(&downloader, head, std::slice::from_ref(&tools.mert))?;
        let foreign = fs::read(downloader.record_of(head))?;
        assert!(downloader.is_verified_install(head));
        assert!(!verified(&downloader, head));
        assert!(pack.resolve(&downloader, Target::Lm).is_err());

        let assets = pack.install_assets(&downloader, Target::Lm)?;
        let Err(error) = downloader.queue_flash_set_with_id(crate::training::SCOPE.into(), assets, verified)
        else {
            anyhow::bail!("Foreign HEAD receipt was accepted into the Flash queue");
        };
        assert!(error.to_string().contains("foreign Flash model receipt"), "{error:#}");
        assert_eq!(install_record::sha256_of(&tools.mert)?, mert_sha);
        assert_eq!(install_record::sha256_of(&tools.head)?, head_sha);
        assert_eq!(fs::read(downloader.record_of(mert))?, mert_receipt);
        assert_eq!(fs::read(downloader.record_of(head))?, foreign);
        assert!(verified(&downloader, mert));
        assert!(!verified(&downloader, head));
        Ok(())
    }

    fn staged_pack(downloader: &Downloader) -> Result<(Catalogue, Vec<&'static Asset>)> {
        let mut table = files("a");
        let runtime = &mut table[ID];
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for name in runtime["contents"].as_object().unwrap().keys() {
            zip.start_file(name.as_str(), zip::write::SimpleFileOptions::default())?;
            zip.write_all(b"x")?;
        }
        let bytes = zip.finish()?.into_inner();
        let sha = digest(&bytes);
        let folder = format!("flash-training-{}", &sha[..12]);
        runtime["sha256"] = json!(sha);
        runtime["bytes"] = json!(bytes.len());
        runtime["path"] = json!(format!("{folder}.zip"));
        runtime["unzip_into"] = json!(folder);
        let pack = catalogue(table)?;
        let asset = pack.runtime;
        let staged = downloader.adapter_staging_path(
            DownloadAsset::adapter_catalogue(asset, Some(pinned_sha(asset)?)),
        );
        fs::create_dir_all(staged.parent().unwrap())?;
        fs::write(&staged, bytes)?;
        let assets = pack.install_assets(downloader, Target::Dit)?;
        for model in assets.iter().filter(|asset| asset.kind == AssetKind::Model) {
            let path = downloader.path_of(model);
            fs::create_dir_all(path.parent().unwrap())?;
            fs::write(path, payload(model.id))?;
        }
        assert!(!downloader.picked_into(asset).exists());
        downloader.fail_attempt(SCOPE, downloader.reserve_attempt(), "legacy failure".into());
        Ok((pack, assets))
    }

    #[tokio::test]
    async fn cancelling_recordings_removes_only_the_recording_queue() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let (pack, assets) = staged_pack(&downloader)?;
        let (_, turn) = queue_recording_assets(&downloader, assets)?;
        assert!(!downloader.cancel_for(SCOPE).await);
        assert!(!downloader.active_for(RECORDING_SCOPE).await.unwrap().done);
        assert!(downloader.cancel_for(RECORDING_SCOPE).await);
        assert!(!downloader.cancel_for(RECORDING_SCOPE).await);
        assert!(!turn.await);
        let cancelled = downloader.active_for(RECORDING_SCOPE).await.unwrap();
        assert!(cancelled.done);
        assert_eq!(cancelled.error.as_deref(), Some("cancelled"));
        assert_eq!(downloader.active_for(SCOPE).await.unwrap().error.as_deref(), Some("legacy failure"));
        assert!(!downloader.picked_into(pack.runtime).exists());
        Ok(())
    }

    #[tokio::test]
    async fn mixed_queue_publishes_staged_tools_and_checks_local_models() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let (pack, assets) = staged_pack(&downloader)?;
        let (_, turn) = queue_recording_assets(&downloader, assets)?;
        assert!(!downloader.active_for(RECORDING_SCOPE).await.unwrap().done);
        assert_eq!(downloader.active_for(SCOPE).await.unwrap().error.as_deref(), Some("legacy failure"));
        assert!(turn.await);
        let finished = downloader.active_for(RECORDING_SCOPE).await.unwrap();
        assert!(finished.done && finished.error.is_none());
        assert_eq!(downloader.active_for(SCOPE).await.unwrap().error.as_deref(), Some("legacy failure"));
        let tools = pack.resolve(&downloader, Target::Dit)?;
        pack.verify_generation(&downloader, &tools.trainer, &tools.identity)?;
        assert_eq!(fs::read(corpus_program(&tools.trainer))?, b"x");
        assert_eq!(pack.recordings(&downloader)["dit"], json!({"ready": true, "missing_bytes": 0}));

        fs::write(tools.encoder.unwrap(), b"y")?;
        assert!(downloader.is_verified_install(pack.sets.asset(ENCODER)?));
        assert!(pack.resolve(&downloader, Target::Dit).is_err());
        let status = pack.recordings(&downloader);
        assert_eq!(status["lm"], json!({"ready": true, "missing_bytes": 0}));
        assert_eq!(status["dit"], json!({"ready": false, "missing_bytes": 1}));
        fs::write(&tools.head, b"y")?;
        assert!(downloader.is_verified_install(pack.sets.asset(HEAD)?));
        assert!(pack.resolve(&downloader, Target::Lm).is_err());
        Ok(())
    }

    #[test]
    fn shared_tools_require_both_exact_receipt_entries_but_allow_libraries() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let mut table = files("a");
        table[ID]["contents"]["backend.dll"] = json!(digest(b"x"));
        let pack = catalogue(table)?;
        for asset in pack.install_assets(&downloader, Target::Dit)? {
            install(&downloader, asset)?;
        }
        let trainer = pack.trainer(&downloader);
        let companion = corpus_program(&trainer);
        let library = trainer.with_file_name("backend.dll");
        fs::write(&library, b"x")?;
        for paths in [
            vec![trainer.clone()],
            vec![companion.clone()],
            vec![trainer.clone(), library.clone()],
            vec![trainer.clone(), companion.clone(), companion.clone()],
            vec![trainer.clone(), companion.clone(), trainer.clone()],
        ] {
            receipt(&downloader, pack.runtime, &paths)?;
            assert!(downloader.is_verified_install(pack.runtime));
            assert!(!verified(&downloader, pack.runtime));
            assert!(pack.resolve(&downloader, Target::Lm).is_err());
            assert!(pack.verify_generation(&downloader, &trainer, &pack.identity()).is_err());
        }
        receipt(&downloader, pack.runtime, &[trainer, companion, library])?;
        let ready = json!({"ready": true, "missing_bytes": 0});
        let status = pack.recordings(&downloader);
        assert_eq!(status["lm"], ready);
        assert_eq!(status["dit"], ready);
        let tools = pack.resolve(&downloader, Target::Dit)?;
        pack.verify_generation(&downloader, &tools.trainer, &tools.identity)?;

        fs::write(tools.trainer.with_file_name("backend.dll"), b"y")?;
        assert!(!verified(&downloader, pack.runtime));
        assert!(pack.verify_generation(&downloader, &tools.trainer, &tools.identity).is_err());
        Ok(())
    }

    #[test]
    fn empty_or_non_executable_programs_are_not_ready_even_with_matching_receipts() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let pack = catalogue(files("a"))?;
        let trainer = pack.trainer(&downloader);
        let paths = [corpus_program(&trainer), trainer];
        for program in &paths {
            install(&downloader, pack.runtime)?;
            assert!(verified(&downloader, pack.runtime));
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(program, fs::Permissions::from_mode(0o644))?;
                assert!(!verified(&downloader, pack.runtime));
                fs::set_permissions(program, fs::Permissions::from_mode(0o755))?;
            }
            fs::write(program, b"y")?;
            assert!(downloader.is_verified_install(pack.runtime));
            assert!(!verified(&downloader, pack.runtime));
            fs::write(program, b"")?;
            receipt(&downloader, pack.runtime, &paths)?;
            assert!(downloader.is_verified_install(pack.runtime));
            assert!(!verified(&downloader, pack.runtime));
        }
        Ok(())
    }

    fn run_without_trainer_override(test: &str) -> Result<bool> {
        const CHILD: &str = "FLASH_ADAPTER_NO_OVERRIDE_TEST_CHILD";
        if std::env::var_os(CHILD).is_some() {
            assert!(std::env::var_os("YUE_TRAIN_BIN").is_none());
            return Ok(false);
        }
        let status = std::process::Command::new(std::env::current_exe()?)
            .arg(test)
            .env(CHILD, "1")
            .env_remove("YUE_TRAIN_BIN")
            .status()?;
        assert!(status.success());
        Ok(true)
    }

    #[test]
    fn flash_adapter_needs_only_verified_tools_and_matching_shared_cuda() -> Result<()> {
        if run_without_trainer_override("flash_adapter_needs_only_verified_tools_and_matching_shared_cuda")? {
            return Ok(());
        }
        let temp = tempfile::tempdir()?;
        let training = Training::new(temp.path(), "hotstep");
        let downloader = training.downloader();
        let pack = catalogue(files("a"))?;
        install(downloader, pack.runtime)?;
        let cuda = Some(CudaBuild::Cuda12);
        let select = |shared, build, missing| {
            AdapterRuntime::select(&training, shared, build, missing, catalogue(files("a")))
        };
        let runtime = select(cuda, cuda, false)?;
        assert!(runtime.signed());
        assert_eq!(runtime.trainer, pack.trainer(downloader));
        pack.adapter_trainer(downloader)?;
        let checks = VERIFICATIONS.get();
        pack.adapter_trainer(downloader)?;
        assert_eq!(VERIFICATIONS.get(), checks);
        pack.verify_adapter_generation(downloader, &runtime.trainer, &runtime.identity)?;
        assert_eq!(VERIFICATIONS.get(), checks + 1);
        let work = tempfile::tempdir()?;
        assert_eq!(runtime.executable(&training, work.path())?, corpus_program(&runtime.trainer));
        assert!(fs::read_dir(work.path())?.next().is_none());
        assert!(verified(downloader, pack.runtime));
        assert!(pack.resolve(downloader, Target::Lm).is_err());
        assert!(select(cuda, cuda, true).is_err());
        assert!(select(None, None, false).is_err());
        assert!(select(None, cuda, false).is_err());
        assert!(select(Some(CudaBuild::Cuda13), cuda, false).is_err());

        let record = downloader.record_of(pack.runtime);
        fs::remove_file(&record)?;
        assert!(pack.verify_adapter_generation(downloader, &runtime.trainer, &runtime.identity).is_err());
        assert!(!record.exists());
        assert!(pack.adapter_trainer(downloader).is_err());
        fs::write(&record, b"{}")?;
        assert!(pack.adapter_trainer(downloader).is_err());
        install(downloader, pack.runtime)?;
        fs::remove_file(corpus_program(&runtime.trainer))?;
        assert!(pack.adapter_trainer(downloader).is_err());
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn flash_adapter_accepts_explicit_local_trainer_with_companion() -> Result<()> {
        const CHILD: &str = "FLASH_ADAPTER_OVERRIDE_TEST_CHILD";
        if std::env::var_os(CHILD).is_some() {
            let temp = tempfile::tempdir()?;
            let training = Training::new(temp.path(), "hotstep");
            let cuda = Some(CudaBuild::Cuda13);
            install(training.downloader(), catalogue(files("a"))?.runtime)?;
            let runtime = AdapterRuntime::select(&training, cuda, cuda, false, catalogue(files("a")))?;
            assert_eq!(runtime.trainer, PathBuf::from(std::env::var_os("YUE_TRAIN_BIN").unwrap()));
            assert!(runtime.identity.version.starts_with("local-"));
            assert_eq!(runtime.executable(&training, temp.path())?, corpus_program(&runtime.trainer));
            return Ok(());
        }
        // Isolate the override from other tests sharing this process.
        let temp = tempfile::tempdir()?;
        let trainer = temp.path().join("local-trainer.exe");
        fs::write(&trainer, b"trainer")?;
        fs::write(corpus_program(&trainer), b"companion")?;
        let status = std::process::Command::new(std::env::current_exe()?)
            .arg("flash_adapter_accepts_explicit_local_trainer_with_companion")
            .env(CHILD, "1")
            .env("YUE_TRAIN_BIN", trainer)
            .status()?;
        assert!(status.success());
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn flash_adapter_override_cannot_downgrade_managed_tools() -> Result<()> {
        const CHILD: &str = "FLASH_ADAPTER_MANAGED_TEST_CHILD";
        if std::env::var_os(CHILD).is_some() {
            let temp = tempfile::tempdir()?;
            let training = Training::new(temp.path(), "hotstep");
            let downloader = training.downloader();
            let pack = catalogue(files("a"))?;
            install(downloader, pack.runtime)?;
            let trainer = pack.trainer(downloader);
            let alias = std::env::current_dir()?.join("alias");
            junction::create(trainer.parent().unwrap(), &alias)?;
            let select = |build| AdapterRuntime::select(
                &training, Some(build), Some(build), false, catalogue(files("a")),
            );
            let runtime = select(CudaBuild::Cuda12)?;
            assert!(runtime.signed());
            assert_eq!(runtime.executable(&training, temp.path())?, corpus_program(&trainer));
            pack.verify_adapter_generation(downloader, &runtime.trainer, &runtime.identity)?;
            assert!(training.flash_adapter_trainer().is_err());
            fs::write(corpus_program(&trainer), b"y")?;
            assert!(select(CudaBuild::Cuda13).is_err());
            install(downloader, pack.runtime)?;
            fs::remove_file(downloader.record_of(pack.runtime))?;
            assert!(select(CudaBuild::Cuda13).is_err());
            fs::remove_dir(alias)?;
            return Ok(());
        }
        let temp = tempfile::tempdir()?;
        let status = std::process::Command::new(std::env::current_exe()?)
            .arg("flash_adapter_override_cannot_downgrade_managed_tools")
            .current_dir(temp.path())
            .env(CHILD, "1")
            .env("YUE_TRAIN_BIN", temp.path().join("alias/music-train.exe"))
            .status()?;
        assert!(status.success());
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn flash_adapter_override_rejects_managed_legacy_directories() -> Result<()> {
        use crate::training::{PREVIOUS_TRAINER, selected_pack};

        const CHILD: &str = "FLASH_ADAPTER_LEGACY_OVERRIDE_TEST_CHILD";
        if let Some(root) = std::env::var_os(CHILD) {
            let training = Training::new(Path::new(&root), "hotstep");
            let trainer = PathBuf::from(std::env::var_os("YUE_TRAIN_BIN").unwrap());
            assert!(trainer.is_file() && corpus_program(&trainer).is_file());
            let Err(error) = training.flash_adapter_trainer() else {
                anyhow::bail!("Managed legacy trainer accepted as a local override");
            };
            assert!(error.to_string().contains("Remove YUE_TRAIN_BIN"), "{error:#}");
            return Ok(());
        }
        let (temp, downloader) = fixture()?;
        let alias = temp.path().join("alias");
        for asset in [&selected_pack()[0], &PREVIOUS_TRAINER] {
            let dir = downloader.picked_into(asset);
            let trainer = dir.join(asset.marker);
            fs::create_dir_all(&dir)?;
            fs::write(&trainer, b"trainer")?;
            fs::write(corpus_program(&trainer), b"companion")?;
            let record = downloader.record_of(asset);
            assert!(!record.exists());
            junction::create(&dir, &alias)?;
            for path in [trainer, alias.join(asset.marker)] {
                if path.starts_with(&alias) {
                    fs::create_dir_all(record.parent().unwrap())?;
                    fs::write(&record, b"{}")?;
                }
                let status = std::process::Command::new(std::env::current_exe()?)
                    .arg("flash_adapter_override_rejects_managed_legacy_directories")
                    .env(CHILD, temp.path())
                    .env("YUE_TRAIN_BIN", path)
                    .status()?;
                assert!(status.success());
            }
            fs::remove_dir(&alias)?;
        }
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn flash_adapter_prefers_signed_cuda12_over_verified_legacy_tools() -> Result<()> {
        use crate::training::{cuda12_backend, linux_trainer_sha256, selected_pack};

        if run_without_trainer_override("flash_adapter_prefers_signed_cuda12_over_verified_legacy_tools")? {
            return Ok(());
        }
        let temp = tempfile::tempdir()?;
        let training = Training::new(temp.path(), "hotstep");
        let downloader = training.downloader();
        let legacy = &selected_pack()[0];
        let trainer = downloader.picked_into(legacy).join(legacy.marker);
        let cuda = Some(CudaBuild::Cuda12);
        let select = || AdapterRuntime::select(&training, cuda, cuda, false, catalogue(files("a")));
        for asset in [legacy, cuda12_backend()] {
            let dir = downloader.picked_into(asset);
            let mut paths = vec![dir.join(asset.marker)];
            if asset.id == legacy.id {
                paths.push(corpus_program(&trainer));
            }
            let basic_count = paths.len();
            for &(name, _) in crate::pin_sha::runtime_libraries(asset.url) {
                let path = dir.join(name);
                if !paths.contains(&path) {
                    paths.push(path);
                }
            }
            let record = downloader.record_of(asset);
            fs::create_dir_all(record.parent().unwrap())?;
            let sha = linux_trainer_sha256(asset).unwrap();
            let (basic, additional) = paths.split_at(basic_count);
            for path in basic {
                fs::create_dir_all(path.parent().unwrap())?;
                fs::write(path, b"x")?;
            }
            if !additional.is_empty() {
                install_record::write(&record, asset.url, sha, basic, downloader.root())?;
                assert_eq!(install_record::matches(&record, asset.url, downloader.root()), Some(true));
                assert!(!downloader.is_verified_install(asset));
                assert!(select().is_err());
                fs::remove_file(&record)?;
                for path in additional {
                    fs::create_dir_all(path.parent().unwrap())?;
                    fs::write(path, b"x")?;
                }
            }
            assert!(!record.exists());
            assert!(!downloader.is_verified_install(asset));
            assert!(select().is_err());
            install_record::write(&record, asset.url, sha, &paths, downloader.root())?;
            assert!(downloader.is_verified_install(asset));
        }
        let old = select()?;
        assert!(!old.signed());
        assert_eq!(old.trainer, trainer);
        let pack = catalogue(files("a"))?;
        install(downloader, pack.runtime)?;
        let current = select()?;
        assert!(current.signed());
        assert_eq!(current.trainer, pack.trainer(downloader));
        fs::remove_file(downloader.record_of(cuda12_backend()))?;
        assert!(select()?.signed());
        Ok(())
    }

    #[test]
    fn generation_binds_both_executables_and_the_full_identity() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let first = catalogue(files("a"))?;
        let second = catalogue(files("b"))?;
        for asset in first.install_assets(&downloader, Target::Lm)? {
            install(&downloader, asset)?;
        }
        let old = first.resolve(&downloader, Target::Lm)?;
        assert_eq!(old.identity.generation, Some("a".repeat(64)));
        assert!(second.resolve(&downloader, Target::Lm).is_err());
        install(&downloader, second.runtime)?;
        let new = second.resolve(&downloader, Target::Lm)?;
        assert_ne!(old.trainer.parent(), new.trainer.parent());
        assert_eq!(new.identity.generation, Some("b".repeat(64)));
        first.verify_generation(&downloader, &old.trainer, &old.identity)?;
        second.verify_generation(&downloader, &new.trainer, &new.identity)?;
        assert!(second.verify_generation(&downloader, &old.trainer, &new.identity).is_err());
        assert!(second.verify_generation(&downloader, &new.trainer, &old.identity).is_err());
        let mut wrong = new.identity.clone();
        wrong.optimizer_format = "other".into();
        assert!(second.verify_generation(&downloader, &new.trainer, &wrong).is_err());
        let mut reused = files("b");
        reused[ID]["path"] = json!(first.runtime.relative_path);
        assert!(catalogue(reused)?.install_assets(&downloader, Target::Lm).is_err());

        let companion = corpus_program(&new.trainer);
        fs::remove_file(&companion)?;
        assert!(second.verify_generation(&downloader, &new.trainer, &new.identity).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(corpus_program(&old.trainer), &companion)?;
            assert!(second.resolve(&downloader, Target::Lm).is_err());
            fs::remove_file(&companion)?;
        }
        install(&downloader, second.runtime)?;
        assert!(verified(&downloader, second.runtime));
        fs::rename(&new.trainer, new.trainer.with_file_name(format!("{}.bak", second.runtime.marker)))?;
        assert!(second.resolve(&downloader, Target::Lm).is_err());
        assert_eq!(second.recordings(&downloader)["lm"]["missing_bytes"], 10);
        Ok(())
    }

    #[test]
    fn incomplete_notices_and_ms2_only_hide_affected_targets() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        for id in ["flash-training-license", "flash-training-notice", ENCODER, "flash-ms2-encoder-notice"] {
            let mut partial = files("a");
            partial.as_object_mut().unwrap().remove(id);
            let pack = catalogue(partial)?;
            let status = pack.recordings(&downloader);
            let lm_available = matches!(id, ENCODER | "flash-ms2-encoder-notice");
            assert_eq!(status.contains_key("lm"), lm_available);
            assert_eq!(pack.install_assets(&downloader, Target::Lm).is_ok(), lm_available);
            assert!(!status.contains_key("dit"));
            assert!(pack.install_assets(&downloader, Target::Dit).is_err());
        }
        Ok(())
    }

    #[test]
    fn rejects_incompatible_runtime_resources_and_pins() -> Result<()> {
        for (key, value) in [
            ("kind", json!("model")), ("pick", json!(["music-train"])),
            ("marker", json!("other")), ("unzip_into", json!("flash-training-bbbbbbbbbbbb")),
            ("path", json!("../tools.zip")), ("bytes", json!(0)), ("contents", json!({})),
        ] {
            let mut invalid = files("a");
            invalid[ID][key] = value;
            assert!(catalogue(invalid).is_err(), "{key}");
        }
        for (key, value) in [
            ("kind", json!("runtime")), ("pick", json!(["weights"])),
            ("unzip_into", json!("models")), ("path", json!("models/other.gguf")),
            ("bytes", json!(0)),
        ] {
            let mut invalid = files("a");
            invalid[HEAD][key] = value;
            assert!(catalogue(invalid)?.assets(Target::Lm).is_err(), "{key}");
        }
        let pack = catalogue(files("a"))?;
        let mismatch = Asset { bytes: 100, ..*pack.runtime };
        assert!(pinned_sha(&mismatch).is_err());
        Ok(())
    }
}
