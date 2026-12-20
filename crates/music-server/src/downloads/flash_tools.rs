//! Only the Flash tools from one signed catalogue snapshot. A record identifies
//! the generation we may repair; it never attests to the bytes of a member.
use super::{
    ArchiveFormat, Asset, AssetKind, DownloadAsset, Downloader, archive_format, make_programs_executable,
};
use crate::{install_record, native_runtime_archive};
use anyhow::{Context, Result, ensure};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

static PUBLICATION: Mutex<()> = Mutex::new(());

struct Flash<'a> {
    downloader: &'a Downloader,
    asset: &'a Asset,
    sha: &'a str,
    corpus: &'static str,
    destination: PathBuf,
    record: PathBuf,
    prefix: String,
    hashes: BTreeMap<&'a str, &'a str>,
    directories: BTreeSet<&'a str>,
}

struct State<'a> {
    exists: bool,
    recorded: bool,
    installing: bool,
    missing: Vec<&'a str>,
}

fn valid_sha(sha: &str) -> bool {
    sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit())
}

fn safe_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default().to_ascii_uppercase();
    name.len() <= 128
        && name.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && !name.ends_with('.')
        && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        && !matches!(stem.as_bytes(), [b'C', b'O', b'M', b'1'..=b'9'] | [b'L', b'P', b'T', b'1'..=b'9'])
}

fn metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            ensure!(!meta.is_symlink(), "unexpected link: {}", path.display());
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
                ensure!(meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0, "reparse point: {}", path.display());
            }
            Ok(Some(meta))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("inspect {}", path.display())),
    }
}

fn directory(path: &Path) -> Result<bool> {
    let Some(meta) = metadata(path)? else { return Ok(false) };
    ensure!(meta.is_dir(), "not a directory: {}", path.display());
    Ok(true)
}

// Capture identity before a move, without keeping an open child handle across
// a Windows directory rename. Rollback must not remove a restored replacement.
#[derive(PartialEq)]
struct Identity(u64, u64);

fn identity(path: &Path, meta: &fs::Metadata) -> Result<Identity> {
    ensure!(meta.is_dir() || meta.is_file(), "unexpected file type: {}", path.display());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(meta.is_dir() || meta.nlink() == 1, "linked Flash file: {}", path.display());
        Ok(Identity(meta.dev(), meta.ino()))
    }
    #[cfg(windows)]
    {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, GetFileInformationByHandle,
        };
        let handle = fs::File::options().read(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path)?;
        let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
        // SAFETY: handle is live and info is writable for the duration of the call.
        if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), info.as_mut_ptr()) } == 0 {
            return Err(io::Error::last_os_error().into());
        }
        // SAFETY: GetFileInformationByHandle succeeded and initialized all fields.
        let info = unsafe { info.assume_init() };
        ensure!(meta.is_dir() || info.nNumberOfLinks == 1, "linked Flash file: {}", path.display());
        let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
        Ok(Identity(info.dwVolumeSerialNumber.into(), index))
    }
}

impl<'a> Flash<'a> {
    fn new(d: &'a Downloader, download: DownloadAsset<'a>, contents: &[(&'a str, &'a str)]) -> Result<Self> {
        let asset = download.asset;
        let sha = download.sha256.context("missing Flash archive SHA-256")?;
        let corpus = match asset.marker {
            "music-train" => "flash-corpus",
            "music-train.exe" => "flash-corpus.exe",
            _ => anyhow::bail!("invalid Flash trainer"),
        };
        ensure!(
            asset.kind == AssetKind::Runtime && asset.pick.is_empty()
                && asset.id.strip_prefix("flash-tools-v1-").is_some_and(|suffix| !suffix.is_empty())
                && !asset.url.is_empty() && safe_name(asset.relative_path)
                && asset.bytes > 0 && valid_sha(sha),
            "invalid Flash archive pin"
        );
        download.check_size(asset.bytes)?;
        let generation = format!("flash-training-{}", &sha[..12]);
        ensure!(asset.unzip_into == Some(generation.as_str()), "wrong Flash generation");

        let mut hashes = BTreeMap::new();
        let mut directories = BTreeSet::new();
        let mut folded = BTreeSet::new();
        for &(name, hash) in contents {
            ensure!(name.split('/').all(safe_name) && valid_sha(hash), "invalid Flash member: {name}");
            ensure!(folded.insert(name.to_ascii_lowercase()), "duplicate Flash member: {name}");
            hashes.insert(name, hash);
            for (slash, _) in name.match_indices('/') {
                let parent = &name[..slash];
                if directories.insert(parent) {
                    ensure!(folded.insert(parent.to_ascii_lowercase()), "ambiguous Flash directory: {parent}");
                }
            }
        }
        ensure!(hashes.contains_key(asset.marker) && hashes.contains_key(corpus), "incomplete Flash tool pin");

        let destination = d.picked_into(asset);
        let root = d.root();
        let prefix = if let Ok(relative) = destination.strip_prefix(root) {
            ensure!(relative.components().all(|part| matches!(part, Component::Normal(_))), "unsafe Flash destination");
            relative.to_str().context("invalid Flash destination")?.replace('\\', "/")
        } else {
            let shared = root.parent().context("missing Flash root")?.join("hotstep");
            ensure!(
                matches!(root.file_name().and_then(|name| name.to_str()), Some("training" | "midi"))
                    && destination == shared.join(&generation),
                "Flash destination outside component"
            );
            format!("../hotstep/{generation}")
        };
        Ok(Self {
            downloader: d, asset, sha, corpus, destination, record: d.record_of(asset),
            prefix: format!("{prefix}/"), hashes, directories,
        })
    }

    fn check_roots(&self) -> Result<()> {
        let root = self.downloader.root();
        directory(root)?;
        let parent = &self.downloader.runtime_root;
        if let Ok(relative) = parent.strip_prefix(root) {
            let mut path = root.to_owned();
            for part in relative.components() {
                path.push(part);
                directory(&path)?;
            }
        } else {
            directory(parent)?;
        }
        Ok(())
    }

    fn check_receipt(&self, present: &BTreeMap<String, u64>) -> Result<bool> {
        let Some(meta) = metadata(&self.record)? else { return Ok(false) };
        ensure!(meta.is_file(), "invalid Flash receipt");
        identity(&self.record, &meta)?;
        let saved: install_record::InstallRecord = serde_json::from_reader(fs::File::open(&self.record)?)?;
        ensure!(saved.url == self.asset.url && saved.sha256 == self.sha, "foreign Flash receipt");
        let mut names = BTreeSet::new();
        for file in &saved.files {
            let name = file.path.strip_prefix(&self.prefix).context("foreign Flash receipt path")?;
            ensure!(
                self.hashes.contains_key(name) && names.insert(name),
                "unexpected Flash receipt member: {name}"
            );
            if let Some(&size) = present.get(name) {
                ensure!(size == file.size, "wrong Flash receipt size: {name}");
            }
        }
        ensure!(names.len() == self.hashes.len(), "incomplete Flash receipt");
        Ok(true)
    }

    fn inventory(&self, dir: &Path) -> Result<BTreeMap<String, u64>> {
        let mut present = BTreeMap::new();
        let mut pending = vec![dir.to_path_buf()];
        while let Some(parent) = pending.pop() {
            for entry in fs::read_dir(parent)? {
                self.downloader.check_cancelled()?;
                let path = entry?.path();
                let relative = path.strip_prefix(dir)?.to_str().context("invalid Flash member name")?;
                let name = relative.replace(std::path::MAIN_SEPARATOR, "/");
                let meta = metadata(&path)?.context("Flash member disappeared")?;
                if meta.is_dir() {
                    ensure!(self.directories.contains(name.as_str()), "foreign Flash directory: {name}");
                    pending.push(path);
                    continue;
                }
                let hash = self.hashes.get(name.as_str()).with_context(|| format!("foreign Flash member: {name}"))?;
                identity(&path, &meta)?;
                if name == self.asset.marker || name == self.corpus {
                    ensure!(meta.len() > 0, "empty Flash program: {name}");
                    #[cfg(unix)]
                    if self.asset.marker == "music-train" {
                        use std::os::unix::fs::PermissionsExt;
                        ensure!(meta.permissions().mode() & 0o100 != 0, "not executable: {name}");
                    }
                }
                ensure!(install_record::sha256_of(&path)?.eq_ignore_ascii_case(hash), "Flash SHA-256 mismatch: {name}");
                present.insert(name, meta.len());
            }
        }
        Ok(present)
    }

    fn inspect(&self) -> Result<State<'a>> {
        self.check_roots()?;
        let exists = directory(&self.destination)?;
        let present = if exists {
            self.inventory(&self.destination)?
        } else {
            BTreeMap::new()
        };
        let recorded = self.check_receipt(&present)?;
        let mark = self.record.with_extension("json.installing");
        let installing = if let Some(meta) = metadata(&mark)? {
            ensure!(meta.is_file() && meta.len() == 0, "invalid Flash install marker");
            identity(&mark, &meta)?;
            true
        } else {
            false
        };
        let missing: Vec<_> = self.hashes.keys().copied().filter(|name| !present.contains_key(*name)).collect();
        if exists && !recorded && !missing.is_empty() {
            ensure!(fs::read_dir(&self.destination)?.next().is_none(), "unrecorded partial Flash generation");
        }
        Ok(State { exists, recorded, installing, missing })
    }

    fn write_receipt(&self, recorded: bool) -> Result<()> {
        let root = self.downloader.root();
        fs::create_dir_all(root)?;
        let files: Vec<_> = self.hashes.keys().map(|name| self.destination.join(name)).collect();
        // install_record::write opens this fixed name for truncation.
        let partial = self.record.with_extension("json.tmp");
        self.downloader.check_cancelled()?;
        let temp = same_file::Handle::from_file(fs::File::create_new(&partial)?)?;
        if let Err(error) = install_record::write(&self.record, self.asset.url, self.sha, &files, root) {
            for path in [&partial, &self.record] {
                if path == &self.record && recorded {
                    break;
                }
                if metadata(path)?.is_some() && same_file::Handle::from_path(path)? == temp {
                    fs::remove_file(path)?;
                    break;
                }
            }
            return Err(error);
        }
        Ok(())
    }
}

pub(super) fn ready(d: &Downloader, download: DownloadAsset<'_>, contents: &[(&str, &str)]) -> Result<bool> {
    let flash = Flash::new(d, download, contents)?;
    let _guard = PUBLICATION.lock().map_err(|_| anyhow::anyhow!("Flash publication lock poisoned"))?;
    let state = flash.inspect()?;
    if state.installing || !state.missing.is_empty() {
        return Ok(false);
    }
    if !state.recorded {
        d.check_cancelled()?;
        flash.write_receipt(false)?;
    }
    Ok(true)
}

fn remove_owned(path: &Path, expected: &Identity) -> Result<()> {
    if let Some(meta) = metadata(path)? && identity(path, &meta)? == *expected {
        if meta.is_dir() {
            fs::remove_dir(path)?;
        } else {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

fn move_new(stage: &Path, destination: &Path) -> Result<()> {
    #[cfg(target_os = "linux")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let from = CString::new(stage.as_os_str().as_bytes())?;
        let to = CString::new(destination.as_os_str().as_bytes())?;
        // SAFETY: both paths are live NUL-terminated strings; neither fd is used.
        let result = unsafe {
            libc::renameat2(libc::AT_FDCWD, from.as_ptr(), libc::AT_FDCWD, to.as_ptr(), libc::RENAME_NOREPLACE)
        };
        if result != 0 {
            return Err(io::Error::last_os_error().into());
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::MoveFileW;
        let from: Vec<_> = stage.as_os_str().encode_wide().chain([0]).collect();
        let to: Vec<_> = destination.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: both paths are live NUL-terminated strings. MoveFileW never replaces a destination.
        if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } == 0 {
            return Err(io::Error::last_os_error().into());
        }
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        ensure!(metadata(destination)?.is_none(), "Flash destination already exists");
        fs::rename(stage, destination)?;
    }
    Ok(())
}

impl Flash<'_> {
    fn stage(&self, archive: &Path, stage: &Path) -> Result<()> {
        let meta = metadata(archive)?.context("missing Flash archive")?;
        ensure!(meta.is_file() && meta.len() == self.asset.bytes, "wrong Flash archive size");
        ensure!(install_record::sha256_of(archive)?.eq_ignore_ascii_case(self.sha), "wrong Flash archive SHA-256");
        self.downloader.check_cancelled()?;
        if archive_format(archive)? == ArchiveFormat::Zip {
            // The ZIP index itself can collapse repeated raw member names.
            let zip = zip::ZipArchive::new(fs::File::open(archive)?)?;
            ensure!(!zip.has_duplicate_names(), "duplicate Flash ZIP member");
        }
        let files = native_runtime_archive::unpack(archive, stage)?;
        self.downloader.check_cancelled()?;
        make_programs_executable(self.asset.marker, &files)?;
        ensure!(self.inventory(stage)?.len() == self.hashes.len(), "incomplete Flash archive");
        Ok(())
    }

    fn install(&self, stage: &Path, state: &State<'_>, added: &mut Vec<(PathBuf, Identity)>) -> Result<()> {
        let d = self.downloader;
        if !state.exists {
            let root_id = identity(stage, &fs::symlink_metadata(stage)?)?;
            let mut moved = vec![(self.destination.clone(), root_id)];
            for name in self.directories.iter().chain(self.hashes.keys()) {
                let source = stage.join(name);
                let meta = metadata(&source)?.context("missing staged Flash path")?;
                moved.push((self.destination.join(name), identity(&source, &meta)?));
            }
            d.check_cancelled()?;
            move_new(stage, &self.destination)?;
            *added = moved;
        } else {
            for name in &self.directories {
                let path = self.destination.join(name);
                if !directory(&path)? {
                    d.check_cancelled()?;
                    fs::create_dir(&path)?;
                    let id = identity(&path, &fs::symlink_metadata(&path)?)?;
                    added.push((path, id));
                }
            }
            for name in &state.missing {
                let source = stage.join(name);
                let path = self.destination.join(name);
                let id = identity(&source, &fs::symlink_metadata(&source)?)?;
                d.check_cancelled()?;
                move_new(&source, &path)?;
                added.push((path, id));
            }
        }
        let verified = self.inspect()?;
        ensure!(verified.missing.is_empty(), "incomplete Flash publication");
        d.check_cancelled()?;
        self.write_receipt(verified.recorded)
    }

    fn commit(&self, stage: &Path) -> Result<()> {
        let _guard = PUBLICATION.lock().map_err(|_| anyhow::anyhow!("Flash publication lock poisoned"))?;
        let state = self.inspect()?;
        self.downloader.check_cancelled()?;
        if state.missing.is_empty() {
            if !state.recorded || state.installing {
                self.write_receipt(state.recorded)?;
            }
            return Ok(());
        }
        let mut added = Vec::new();
        if let Err(error) = self.install(stage, &state, &mut added) {
            let mut failures = Vec::new();
            for (path, id) in added.iter().rev() {
                if let Err(reason) = remove_owned(path, id) {
                    failures.push(format!("{}: {reason:#}", path.display()));
                }
            }
            if !failures.is_empty() {
                return Err(error.context(format!("Flash rollback failed: {}", failures.join("; "))));
            }
            return Err(error);
        }
        Ok(())
    }
}

pub(super) fn publish(
    d: &Downloader,
    download: DownloadAsset<'_>,
    contents: &[(&str, &str)],
    archive: &Path,
) -> Result<()> {
    let flash = Flash::new(d, download, contents)?;
    d.check_cancelled()?;
    flash.check_roots()?;
    let parent = flash.destination.parent().context("missing Flash runtime directory")?;
    fs::create_dir_all(parent)?;
    let private = tempfile::tempdir_in(parent)?;
    let stage = private.path().join("payload");
    flash.stage(archive, &stage)?;
    flash.commit(&stage)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::sync::atomic::Ordering;

    struct Fixture {
        root: tempfile::TempDir,
        d: Downloader,
        asset: Asset,
        sha: &'static str,
        contents: Vec<(&'static str, String)>,
        archive: PathBuf,
        dir: PathBuf,
        record: PathBuf,
    }

    impl Fixture {
        fn new(windows: bool) -> Result<Self> {
            let root = tempfile::tempdir()?;
            let d = Downloader::with_runtimes(root.path().join("training"), root.path().join("hotstep"));
            let archive = root.path().join("manual.zip");
            let mut writer = zip::ZipWriter::new(fs::File::create(&archive)?);
            let (marker, companion) = if windows {
                ("music-train.exe", "flash-corpus.exe")
            } else {
                ("music-train", "flash-corpus")
            };
            let mut contents = Vec::new();
            for name in [marker, companion, "ggml.dll"] {
                writer.start_file(name, zip::write::SimpleFileOptions::default().unix_permissions(0o644))?;
                writer.write_all(name.as_bytes())?;
                let file = root.path().join(name);
                fs::write(&file, name)?;
                contents.push((name, install_record::sha256_of(&file)?));
            }
            writer.finish()?;
            let sha: &'static str = install_record::sha256_of(&archive)?.leak();
            let asset = Asset {
                id: "flash-tools-v1-test",
                label: "Flash",
                kind: AssetKind::Runtime,
                url: "https://example.invalid/flash.zip",
                relative_path: "flash.zip",
                bytes: fs::metadata(&archive)?.len(),
                unzip_into: Some(format!("flash-training-{}", &sha[..12]).leak()),
                marker,
                pick: &[],
                vram_gb: None,
                note: "",
            };
            let dir = d.picked_into(&asset);
            let record = d.record_of(&asset);
            Ok(Self { root, d, asset, sha, contents, archive, dir, record })
        }

        fn download(&self) -> DownloadAsset<'_> {
            DownloadAsset::pinned(&self.asset, self.sha)
        }

        fn pins(&self) -> Vec<(&str, &str)> {
            self.contents.iter().map(|(name, hash)| (*name, hash.as_str())).collect()
        }

        fn ready(&self) -> Result<bool> {
            ready(&self.d, self.download(), &self.pins())
        }

        fn publish(&self) -> Result<()> {
            publish(&self.d, self.download(), &self.pins(), &self.archive)
        }
    }

    #[test]
    fn install_repair_and_check_without_archive() -> Result<()> {
        let f = Fixture::new(true)?;
        assert!(!f.ready()?);
        f.publish()?;
        assert!(f.ready()?);
        assert_eq!(install_record::matches(&f.record, f.asset.url, f.d.root()), Some(true));
        let trainer = same_file::Handle::from_path(f.dir.join(f.asset.marker))?;
        let corpus = f.dir.join("flash-corpus.exe");
        fs::remove_file(&corpus)?;
        assert!(!f.ready()?);
        f.publish()?;
        assert_eq!(fs::read(&corpus)?, b"flash-corpus.exe");
        assert_eq!(trainer, same_file::Handle::from_path(f.dir.join(f.asset.marker))?);
        assert_eq!(install_record::sha256_of(&f.archive)?, f.sha);
        fs::remove_file(&f.archive)?;
        assert!(f.ready()?);
        fs::remove_file(&f.record)?;
        assert!(f.ready()?);
        assert_eq!(install_record::matches(&f.record, f.asset.url, f.d.root()), Some(true));
        Ok(())
    }

    #[test]
    fn old_digest_foreign_path_and_install_marker_are_not_ready() -> Result<()> {
        let f = Fixture::new(true)?;
        f.publish()?;
        let saved = fs::read(&f.record)?;
        for field in ["sha", "url", "path"] {
            let mut record: install_record::InstallRecord = serde_json::from_slice(&saved)?;
            match field {
                "sha" => record.sha256 = "0".repeat(64),
                "url" => record.url.push_str("/other"),
                _ => record.files[0].path = "../hotstep/other/flash-corpus.exe".into(),
            }
            let foreign = serde_json::to_vec(&record)?;
            fs::write(&f.record, &foreign)?;
            assert!(f.ready().is_err());
            assert!(f.publish().is_err());
            assert_eq!(fs::read(&f.record)?, foreign);
        }
        fs::write(&f.record, saved)?;
        install_record::begin(&f.record)?;
        assert!(!f.ready()?);
        f.publish()?;
        assert!(f.ready()?);
        Ok(())
    }

    #[test]
    fn equal_size_tamper_is_not_authorized_by_local_metadata() -> Result<()> {
        let f = Fixture::new(true)?;
        f.publish()?;
        let dll = f.dir.join("ggml.dll");
        fs::write(&dll, b"fake.dll")?;
        fs::write(f.record.with_extension("verified"), install_record::sha256_of(&dll)?)?;
        assert_eq!(install_record::matches(&f.record, f.asset.url, f.d.root()), Some(true));
        assert!(f.ready().is_err());
        assert!(f.publish().is_err());
        assert_eq!(fs::read(&dll)?, b"fake.dll");
        fs::write(&dll, b"ggml.dll")?;
        let extra = f.dir.join(".verified");
        fs::write(&extra, f.sha)?;
        assert!(f.ready().is_err());
        assert!(f.publish().is_err());
        assert_eq!(fs::read_to_string(extra)?, f.sha);
        Ok(())
    }

    #[test]
    fn unrecorded_partial_generation_is_not_ours_but_empty_is_allowed() -> Result<()> {
        let f = Fixture::new(true)?;
        fs::create_dir_all(&f.dir)?;
        let dll = f.dir.join("ggml.dll");
        fs::write(&dll, b"ggml.dll")?;
        assert!(f.ready().is_err());
        assert!(f.publish().is_err());
        assert_eq!(fs::read(&dll)?, b"ggml.dll");
        assert!(!f.record.exists() && !f.dir.join(f.asset.marker).exists());
        fs::remove_file(&dll)?;
        f.publish()?;
        assert!(f.ready()?);
        fs::remove_file(&dll)?;
        fs::hard_link(f.root.path().join("ggml.dll"), &dll)?;
        assert!(f.ready().is_err());
        assert!(f.publish().is_err());
        assert!(same_file::is_same_file(f.root.path().join("ggml.dll"), &dll)?);
        Ok(())
    }

    #[test]
    fn failed_record_rolls_back_only_our_changes_and_allows_retry() -> Result<()> {
        let f = Fixture::new(false)?;
        let blocked = f.record.with_extension("json.tmp");
        fs::create_dir_all(&blocked)?;
        assert!(f.publish().is_err());
        assert!(!f.dir.exists() && !f.record.exists());
        fs::remove_dir(&blocked)?;
        f.publish()?;
        let saved = fs::read(&f.record)?;
        let corpus = f.dir.join("flash-corpus");
        fs::remove_file(&corpus)?;
        fs::create_dir(&blocked)?;
        assert!(f.publish().is_err());
        assert_eq!(fs::read(&f.record)?, saved);
        assert_eq!(fs::read(f.dir.join("music-train"))?, b"music-train");
        assert!(!corpus.exists());
        fs::remove_dir(&blocked)?;
        f.publish()?;
        assert!(f.ready()?);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for name in ["music-train", "flash-corpus"] {
                let program = f.dir.join(name);
                let permissions = fs::metadata(&program)?.permissions();
                assert_eq!(permissions.mode() & 0o111, 0o111);
                fs::set_permissions(&program, fs::Permissions::from_mode(0o644))?;
                assert!(f.ready().is_err());
                fs::set_permissions(program, permissions)?;
            }
        }
        Ok(())
    }

    #[test]
    fn cancellation_and_concurrent_recovery_before_commit() -> Result<()> {
        let f = Fixture::new(true)?;
        let private = tempfile::tempdir_in(f.root.path())?;
        let stage = private.path().join("payload");
        let flash = Flash::new(&f.d, f.download(), &f.pins())?;
        flash.stage(&f.archive, &stage)?;
        f.d.cancel();
        assert!(flash.commit(&stage).is_err());
        assert!(!f.dir.exists() && !f.record.exists());
        f.d.cancel.store(false, Ordering::Relaxed);
        let other = Downloader::with_runtimes(f.d.root().to_owned(), f.root.path().join("hotstep"));
        publish(&other, f.download(), &f.pins(), &f.archive)?;
        let restored = same_file::Handle::from_path(f.dir.join("flash-corpus.exe"))?;
        flash.commit(&stage)?;
        assert_eq!(restored, same_file::Handle::from_path(f.dir.join("flash-corpus.exe"))?);
        assert!(f.ready()?);
        assert_eq!(install_record::sha256_of(&f.archive)?, f.sha);
        Ok(())
    }

    #[test]
    fn signed_archive_and_unambiguous_member_pins_are_both_required() -> Result<()> {
        let mut f = Fixture::new(true)?;
        for name in ["../escape", "/absolute", "ggml.dll:stream", "GGML.DLL", "ggml.dll", "NUL.txt"] {
            let mut pins = f.pins();
            pins.push((name, f.sha));
            assert!(ready(&f.d, f.download(), &pins).is_err(), "{name}");
        }
        let original = fs::read(&f.archive)?;
        let mut corrupt = original.clone();
        corrupt[0] ^= 1;
        fs::write(&f.archive, &corrupt)?;
        assert!(f.publish().is_err());
        assert_eq!(fs::read(&f.archive)?, corrupt);
        fs::write(&f.archive, &original)?;
        f.asset.bytes += 1;
        assert!(f.publish().is_err());
        f.asset.bytes -= 1;
        f.contents[2].1 = "0".repeat(64);
        assert!(f.publish().is_err());
        f.contents.pop();
        assert!(f.publish().is_err());
        assert!(!f.record.exists() && !f.dir.exists());
        assert_eq!(fs::read(&f.archive)?, original);
        Ok(())
    }
}
