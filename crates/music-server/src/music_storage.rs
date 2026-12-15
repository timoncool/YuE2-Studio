//! Optional location of the music library (SQLite catalogue + audio/cover media).
//! Changing it is staged while the service is running; the copy takes place
//! before SQLite opens on the next launch, never while music is being written.
//! The old directory remains authoritative until all bytes and the preference
//! have been committed. Models/training data are deliberately unaffected.
use crate::{ApiError, api_error};
use anyhow::{Context, Result, bail};
use axum::{Json, http::StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Component, Path, PathBuf},
    sync::{Mutex, MutexGuard, atomic::{AtomicUsize, Ordering}},
};

const SETTINGS: &str = "music-location.json";
const MIGRATION_JOURNAL: &str = ".yue2-music-migration.json";
const CATALOGUE_WITNESS: &str = "catalogue-witness";
const SQLITE_SIDECARS: [&str; 3] = ["library.sqlite-wal", "library.sqlite-shm", "library.sqlite-journal"];
static CHOICE_LOCK: Mutex<()> = Mutex::new(());
static ACTIVE_MIGRATIONS: AtomicUsize = AtomicUsize::new(0);

pub fn migration_active() -> bool {
    ACTIVE_MIGRATIONS.load(Ordering::Acquire) != 0
}

struct MigrationActivity<'a>(&'a AtomicUsize);

impl<'a> MigrationActivity<'a> {
    fn start(counter: &'a AtomicUsize) -> Self {
        counter.fetch_add(1, Ordering::AcqRel);
        Self(counter)
    }
}

impl Drop for MigrationActivity<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn lock_choice() -> Result<MutexGuard<'static, ()>> {
    CHOICE_LOCK.lock().map_err(|_| anyhow::anyhow!("the music location lock is poisoned"))
}

#[derive(Default, Clone, Serialize, Deserialize)]
struct Choice {
    #[serde(default)]
    directory: Option<PathBuf>,
    #[serde(default)]
    pending_directory: Option<PathBuf>,
    #[serde(default)]
    pending_reset: bool,
    #[serde(default)]
    error: Option<String>,
}

fn settings_file(root: &Path) -> PathBuf {
    root.join(SETTINGS)
}

fn read_choice(root: &Path) -> Result<Choice> {
    let file = settings_file(root);
    if !file.exists() {
        return Ok(Choice::default());
    }
    serde_json::from_slice(&fs::read(&file).with_context(|| format!("read {}", file.display()))?)
        .with_context(|| format!("decode {}", file.display()))
}

fn write_choice(root: &Path, choice: &Choice) -> Result<()> {
    fs::create_dir_all(root)?;
    let mut temp = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer_pretty(&mut temp, choice)?;
    temp.flush()?;
    temp.as_file().sync_all()?;
    temp.persist(settings_file(root)).context("save music location")?;
    Ok(())
}

fn chosen(root: &Path, directory: Option<&PathBuf>) -> PathBuf {
    directory.cloned().unwrap_or_else(|| root.to_path_buf())
}

fn has_pending(choice: &Choice) -> bool {
    choice.pending_reset || choice.pending_directory.is_some()
}

fn redirects(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 { return true; }
    }
    metadata.is_symlink()
}

fn plain_metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    match path.symlink_metadata() {
        Ok(metadata) if !redirects(&metadata) => Ok(Some(metadata)),
        Ok(_) => bail!("music contains a symbolic link or reparse point: {}", path.display()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("inspect {}", path.display())),
    }
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize, Deserialize)]
struct Fingerprint {
    bytes: u64,
    sha256: [u8; 32],
}

fn fingerprint(path: &Path) -> Result<Fingerprint> {
    anyhow::ensure!(plain_metadata(path)?.is_some_and(|metadata| metadata.is_file()),
        "music path is not an ordinary file: {}", path.display());
    let mut file = BufReader::new(fs::File::open(path)?);
    let mut sha256 = Sha256::new();
    let mut bytes = 0;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 { break; }
        sha256.update(&buffer[..read]);
        bytes += read as u64;
    }
    Ok(Fingerprint { bytes, sha256: sha256.finalize().into() })
}

#[derive(Debug, Eq, PartialEq, Serialize, Deserialize)]
struct Inventory {
    catalogue: Fingerprint,
    directories: Vec<PathBuf>,
    files: BTreeMap<PathBuf, Fingerprint>,
}

fn inventory(source: &Path) -> Result<Inventory> {
    fn collect(root: &Path, relative: &Path, manifest: &mut Inventory) -> Result<()> {
        let path = root.join(relative);
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            let next = relative.join(entry.file_name());
            let metadata = plain_metadata(&entry.path())?.context("media entry disappeared")?;
            if metadata.is_dir() {
                manifest.directories.push(next.clone());
                collect(root, &next, manifest)?;
            } else if metadata.is_file() {
                manifest.files.insert(next, fingerprint(&entry.path())?);
            } else {
                bail!("not an ordinary media entry: {}", entry.path().display());
            }
        }
        Ok(())
    }

    let mut manifest = Inventory {
        catalogue: fingerprint(&source.join("library.sqlite"))?,
        directories: vec![PathBuf::new()],
        files: BTreeMap::new(),
    };
    let media = source.join("media");
    if plain_metadata(&media)?.is_some() {
        collect(&media, Path::new(""), &mut manifest)?;
    }
    manifest.directories.sort();
    Ok(manifest)
}

/// Paths created by this copy, in creation order. Nothing in the destination
/// becomes the live library until the preference is saved.
#[derive(Default)]
struct CopiedLibrary {
    files: Vec<(PathBuf, PathBuf, Option<same_file::Handle>)>,
}

impl CopiedLibrary {
    fn publish_file(&mut self, staged: tempfile::NamedTempFile, source: &Path, target: &Path) -> Result<()> {
        let file = staged.persist_noclobber(target).with_context(|| format!("create {}", target.display()))?;
        self.files.push((source.to_path_buf(), target.to_path_buf(), same_file::Handle::from_file(file).ok()));
        Ok(())
    }

    fn link_catalogue(&mut self, witness: &Path, source: &Path, target: &Path) -> Result<()> {
        let identity = same_file::Handle::from_path(witness)?;
        fs::hard_link(witness, target).with_context(|| format!("create {}", target.display()))?;
        self.files.push((source.to_path_buf(), target.to_path_buf(), Some(identity)));
        Ok(())
    }

    fn rollback(&self, target_root: &Path) {
        let safe_path = |path: &Path| {
            path.starts_with(target_root)
                && path.ancestors().take_while(|parent| parent.starts_with(target_root)).all(|parent| {
                    parent.symlink_metadata().is_ok_and(|entry| !redirects(&entry))
                })
        };
        for (source, path, identity) in self.files.iter().rev() {
            if path == &target_root.join("library.sqlite")
                && SQLITE_SIDECARS.iter().any(|name| target_root.join(name).symlink_metadata().is_ok())
            {
                // Another connection may have written only to its WAL.
                // The unchanged main file does not prove it is ours to undo.
                continue;
            }
            // Leave files a different application has changed. Symlinks are
            // not followed, and directories are removed only when empty.
            if safe_path(path)
                && identity.as_ref().is_some_and(|original| same_file::Handle::from_path(path).is_ok_and(|current| current == *original))
                && files_match(source, path).unwrap_or(false)
            {
                let _ = fs::remove_file(path);
            }
        }
    }
}

fn files_match(source: &Path, copy: &Path) -> io::Result<bool> {
    let source_meta = source.symlink_metadata()?;
    let copy_meta = copy.symlink_metadata()?;
    if !source_meta.is_file() || !copy_meta.is_file() || source_meta.len() != copy_meta.len() {
        return Ok(false);
    }
    let mut source = BufReader::new(fs::File::open(source)?);
    let mut copy = BufReader::new(fs::File::open(copy)?);
    loop {
        let source_bytes = source.fill_buf()?;
        let copy_bytes = copy.fill_buf()?;
        let length = source_bytes.len().min(copy_bytes.len());
        if length == 0 {
            return Ok(source_bytes.is_empty() && copy_bytes.is_empty());
        }
        if source_bytes[..length] != copy_bytes[..length] {
            return Ok(false);
        }
        source.consume(length);
        copy.consume(length);
    }
}

fn stage_file(source: &Path, directory: &Path) -> Result<tempfile::NamedTempFile> {
    let mut staged = tempfile::NamedTempFile::new_in(directory)?;
    let mut input = fs::File::open(source)?;
    let copied = io::copy(&mut input, &mut staged).with_context(|| format!("copy {}", source.display()))?;
    if copied != input.metadata()?.len() {
        bail!("the copied file is incomplete: {}", source.display());
    }
    staged.as_file().sync_all()?;
    Ok(staged)
}

#[derive(Serialize, Deserialize)]
struct MigrationJournal {
    version: u8,
    operation: uuid::Uuid,
    settings_root: PathBuf,
    source: PathBuf,
    target: PathBuf,
    workspace: PathBuf,
    snapshot: Inventory,
}

impl MigrationJournal {
    fn matches(&self, root: &Path, source: &Path, target: &Path) -> bool {
        self.version == 1 && self.settings_root == root && self.source == source && self.target == target
            && self.workspace.components().count() == 1
            && self.workspace.to_str().is_some_and(|name| name.starts_with(&format!(".yue2-music-stage-{}-", self.operation)))
    }

    fn marker(&self) -> String {
        format!(".yue2-music-owner-{}", self.operation)
    }
}

fn read_journal(target: &Path) -> Result<Option<MigrationJournal>> {
    let path = target.join(MIGRATION_JOURNAL);
    let Some(metadata) = plain_metadata(&path)? else { return Ok(None) };
    anyhow::ensure!(metadata.is_file(), "the music migration journal is not a file");
    serde_json::from_reader(BufReader::new(fs::File::open(path)?))
        .map(Some).context("read the previous music migration")
}

fn sync_directory(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    fs::File::open(path)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn write_marker(path: &Path, name: &str) -> Result<()> {
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(path.join(name))?;
    file.write_all(name.as_bytes())?;
    file.sync_all()?;
    sync_directory(path)?;
    Ok(())
}

fn is_marked(path: &Path, name: &str) -> Result<bool> {
    if !plain_metadata(path)?.is_some_and(|metadata| metadata.is_dir()) {
        return Ok(false);
    }
    let marker = path.join(name);
    if !plain_metadata(&marker)?.is_some_and(|metadata| metadata.is_file() && metadata.len() == name.len() as u64) {
        return Ok(false);
    }
    Ok(fs::read(marker)? == name.as_bytes())
}

fn verify_media_parents(root: &Path, parent: &Path, marker: Option<&str>) -> Result<()> {
    anyhow::ensure!(parent.starts_with(root), "media file escaped its directory");
    let parents: Vec<_> = parent.ancestors().take_while(|path| path.starts_with(root)).collect();
    for path in parents.into_iter().rev() {
        let valid = match marker {
            Some(marker) => is_marked(path, marker)?,
            None => plain_metadata(path)?.is_some_and(|metadata| metadata.is_dir()),
        };
        anyhow::ensure!(valid, "a migration media directory has changed: {}", path.display());
    }
    Ok(())
}

fn create_journal(root: &Path, source: &Path, target: &Path, snapshot: Inventory) -> Result<MigrationJournal> {
    anyhow::ensure!(plain_metadata(&target.join("library.sqlite"))?.is_none() && plain_metadata(&target.join("media"))?.is_none(),
        "destination already has a music catalogue or media directory and no matching migration journal");
    let operation = uuid::Uuid::now_v7();
    let workspace = tempfile::Builder::new().prefix(&format!(".yue2-music-stage-{operation}-")).tempdir_in(target)?;
    let journal = MigrationJournal {
        version: 1, operation, settings_root: root.to_path_buf(), source: source.to_path_buf(), target: target.to_path_buf(),
        workspace: workspace.path().file_name().context("the migration workspace has no name")?.into(),
        snapshot,
    };
    let marker = journal.marker();
    write_marker(workspace.path(), &marker)?;
    for relative in &journal.snapshot.directories {
        let path = workspace.path().join("media").join(relative);
        fs::create_dir(&path)?;
        write_marker(&path, &marker)?;
        sync_directory(path.parent().context("a media directory has no parent")?)?;
    }
    let mut staged = tempfile::NamedTempFile::new_in(target)?;
    serde_json::to_writer(&mut staged, &journal)?;
    staged.as_file().sync_all()?;
    staged.persist_noclobber(target.join(MIGRATION_JOURNAL)).context("publish the music migration journal")?;
    let _ = workspace.keep();
    sync_directory(target)?;
    Ok(journal)
}

/// Reserve the media directory with its ownership markers in one rename. In
/// particular, an empty directory created by someone else is not ours.
#[cfg(target_os = "linux")]
fn publish_directory(from: &Path, to: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let from = CString::new(from.as_os_str().as_bytes()).map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
    let to = CString::new(to.as_os_str().as_bytes()).map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
    // SAFETY: Both C strings remain valid for the duration of the call.
    if unsafe { libc::syscall(libc::SYS_renameat2, libc::AT_FDCWD, from.as_ptr(), libc::AT_FDCWD, to.as_ptr(), libc::RENAME_NOREPLACE) } == 0 {
        Ok(())
    } else { Err(io::Error::last_os_error()) }
}

#[cfg(target_os = "macos")]
fn publish_directory(from: &Path, to: &Path) -> io::Result<()> {
    use std::{ffi::{CString, c_char, c_int, c_uint}, os::unix::ffi::OsStrExt};
    unsafe extern "C" { fn renamex_np(from: *const c_char, to: *const c_char, flags: c_uint) -> c_int; }
    const RENAME_EXCL: c_uint = 0x0000_0004;
    let from = CString::new(from.as_os_str().as_bytes()).map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
    let to = CString::new(to.as_os_str().as_bytes()).map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
    // SAFETY: Both C strings remain valid for the duration of the call.
    if unsafe { renamex_np(from.as_ptr(), to.as_ptr(), RENAME_EXCL) } == 0 {
        Ok(())
    } else { Err(io::Error::last_os_error()) }
}

#[cfg(windows)]
fn publish_directory(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MOVEFILE_WRITE_THROUGH, MoveFileExW};
    let wide = |path: &Path| path.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
    let (from, to) = (wide(from), wide(to));
    // SAFETY: Both wide strings are null-terminated. No replace flag is set.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        Err(io::Error::last_os_error())
    } else { Ok(()) }
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn publish_directory(_: &Path, _: &Path) -> io::Result<()> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "cannot publish a music directory without replacing it on this platform"))
}

fn verified_media(root: &Path, journal: &MigrationJournal) -> Result<Vec<PathBuf>> {
    fn visit(
        root: &Path, relative: &Path, journal: &MigrationJournal, marker: &str,
        directories: &mut BTreeSet<PathBuf>, files: &mut BTreeSet<PathBuf>,
    ) -> Result<()> {
        let directory = root.join(relative);
        anyhow::ensure!(is_marked(&directory, marker)?, "the migration media directory was replaced: {}", directory.display());
        directories.insert(relative.to_path_buf());
        for entry in fs::read_dir(&directory)? {
            let entry = entry?;
            if entry.file_name() == marker { continue; }
            let next = relative.join(entry.file_name());
            let actual = plain_metadata(&entry.path())?.context("destination media changed during migration")?;
            if actual.is_dir() {
                anyhow::ensure!(journal.snapshot.directories.binary_search(&next).is_ok(),
                    "unexpected destination directory: {}", entry.path().display());
                visit(root, &next, journal, marker, directories, files)?;
            } else {
                let expected = journal.snapshot.files.get(&next).context("unexpected file in destination media")?;
                anyhow::ensure!(fingerprint(&entry.path())? == *expected,
                    "a previously copied media file changed: {}", entry.path().display());
                files.insert(next);
            }
        }
        Ok(())
    }

    let mut directories = BTreeSet::new();
    let mut files = BTreeSet::new();
    visit(root, Path::new(""), journal, &journal.marker(), &mut directories, &mut files)?;
    anyhow::ensure!(directories.len() == journal.snapshot.directories.len(), "a migration media directory is missing");
    Ok(journal.snapshot.files.keys().filter(|next| !files.contains(*next)).cloned().collect())
}

fn clean_markers(root: &Path, directories: &[PathBuf], marker: &str, remove_empty: bool) {
    // Validate ancestry before touching a marker, even on a post-commit
    // recovery where the journal's source inventory is no longer available.
    if !plain_metadata(root).is_ok_and(|metadata| metadata.is_some_and(|entry| entry.is_dir())) {
        return;
    }
    for relative in directories.iter().rev() {
        if !relative.components().all(|part| matches!(part, Component::Normal(_))) { continue; }
        let path = root.join(relative);
        let parents: Vec<_> = path.ancestors().take_while(|parent| parent.starts_with(root)).collect();
        if !parents.into_iter().rev().all(|entry| plain_metadata(entry).is_ok_and(|metadata| metadata.is_some_and(|entry| entry.is_dir()))) {
            continue;
        }
        if is_marked(&path, marker).unwrap_or(false) {
            let _ = fs::remove_file(path.join(marker));
            if remove_empty { let _ = fs::remove_dir(path); }
        }
    }
}

fn finish_journal(target: &Path, journal: &MigrationJournal, keep_media: bool) {
    if !read_journal(target).is_ok_and(|current| current.is_some_and(|current| current.operation == journal.operation)) {
        return;
    }
    let marker = journal.marker();
    if keep_media {
        clean_markers(&target.join("media"), &journal.snapshot.directories, &marker, false);
    }
    let workspace = target.join(&journal.workspace);
    if is_marked(&workspace, &marker).unwrap_or(false) {
        clean_markers(&workspace.join("media"), &journal.snapshot.directories, &marker, true);
        let witness = workspace.join(CATALOGUE_WITNESS);
        if fingerprint(&witness).is_ok_and(|actual| actual == journal.snapshot.catalogue) {
            let _ = fs::remove_file(witness);
        }
        let _ = fs::remove_file(workspace.join(&marker));
        // Never recursively delete abandoned temporary files or unknown data.
        let _ = fs::remove_dir(workspace);
    }
    let _ = fs::remove_file(target.join(MIGRATION_JOURNAL));
}

fn validate_directory(root: &Path, requested: &Path, current: &Path) -> Result<PathBuf> {
    if !requested.is_absolute() {
        bail!("choose a full folder path");
    }
    plain_metadata(requested)?;
    let requested =
        fs::canonicalize(requested).with_context(|| format!("the folder {} does not exist", requested.display()))?;
    if !requested.is_dir() {
        bail!("music location must be a folder");
    }
    let root = fs::canonicalize(root)?;
    let current = fs::canonicalize(current).unwrap_or_else(|_| current.to_path_buf());
    if requested.starts_with(&root) || root.starts_with(&requested) {
        bail!("choose a dedicated music folder outside the studio data directory");
    }
    if requested != current && (requested.starts_with(&current) || current.starts_with(&requested)) {
        bail!("the new folder cannot overlap the existing music library");
    }
    let probe = requested.join(format!(".yue2-write-probe-{}", uuid::Uuid::now_v7()));
    fs::write(&probe, b"write test").with_context(|| format!("cannot write into {}", requested.display()))?;
    let _ = fs::remove_file(probe);
    Ok(requested)
}

/// Copy a closed library into the chosen directory. Never touch the original
/// unless every file was copied, promoted and the choice was durably recorded.
fn migrate(source: &Path, target: &Path, root: &Path, choice: &mut Choice, next: Option<PathBuf>) -> Result<()> {
    migrate_with(source, target, root, choice, next, write_choice)
}

fn migrate_with(
    source: &Path, target: &Path, root: &Path, choice: &mut Choice, next: Option<PathBuf>,
    save: impl FnOnce(&Path, &Choice) -> Result<()>,
) -> Result<()> {
    let replacement = Choice { directory: next, ..Choice::default() };
    if source == target {
        save(root, &replacement)?;
        *choice = replacement;
        return Ok(());
    }
    let _activity = MigrationActivity::start(&ACTIVE_MIGRATIONS);
    plain_metadata(source)?;
    plain_metadata(target)?;
    let sqlite = source.join("library.sqlite");
    plain_metadata(&sqlite)?;
    if !sqlite.is_file() {
        // A fresh installation has no catalogue to move yet.
        if source != root {
            bail!("the existing music catalogue is missing: {}", source.display());
        }
        rusqlite::Connection::open(&sqlite)?.execute_batch("VACUUM")?;
    }
    for name in ["media", "library.sqlite"].into_iter().chain(SQLITE_SIDECARS) {
        plain_metadata(&source.join(name))?;
    }
    fs::create_dir_all(target)?;
    let absolute = fs::canonicalize(target)?;
    let existing = fs::canonicalize(source)?;
    if absolute.starts_with(&existing) || existing.starts_with(&absolute) {
        bail!("the new library directory overlaps the existing one");
    }
    let target = absolute.as_path();
    let settings_root = fs::canonicalize(root)?;
    let guard = rusqlite::Connection::open_with_flags(&sqlite, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    guard.busy_timeout(std::time::Duration::ZERO)?;
    // In exclusive locking mode the lock survives COMMIT, so checkpointing
    // runs outside a transaction without allowing a writer to slip in.
    guard.execute_batch("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;")
        .context("lock the music catalogue; close other studio instances and restart")?;
    let busy: i64 = guard.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))?;
    if busy != 0 {
        bail!("the music catalogue is busy; close other studio instances and restart");
    }
    for name in SQLITE_SIDECARS {
        anyhow::ensure!(plain_metadata(&target.join(name))?.is_none(), "destination has an occupied SQLite sidecar: {name}");
    }
    let snapshot = inventory(source)?;
    let journal = match read_journal(target)? {
        Some(journal) => {
            anyhow::ensure!(journal.matches(&settings_root, &existing, target) && journal.snapshot == snapshot,
                "the previous music migration does not match this source and destination");
            journal
        }
        None => create_journal(&settings_root, &existing, target, snapshot)?,
    };
    let marker = journal.marker();
    let workspace = target.join(&journal.workspace);
    anyhow::ensure!(is_marked(&workspace, &marker)?, "the music migration workspace was replaced");
    let destination_db = target.join("library.sqlite");
    let witness = workspace.join(CATALOGUE_WITNESS);
    let destination_media = target.join("media");
    let staged_media = workspace.join("media");
    let mut new_media = false;
    let mut copied = CopiedLibrary::default();
    let published = (|| -> Result<()> {
        let db_exists = plain_metadata(&destination_db)?.is_some();
        let witnessed = plain_metadata(&witness)?.is_some();
        if witnessed {
            anyhow::ensure!(fingerprint(&witness)? == journal.snapshot.catalogue, "the migration catalogue witness has changed");
        }
        if db_exists {
            anyhow::ensure!(witnessed && same_file::is_same_file(&witness, &destination_db)?
                && fingerprint(&destination_db)? == journal.snapshot.catalogue,
                "the previous catalogue copy has changed or its ownership cannot be verified");
        }
        let media_exists = plain_metadata(&destination_media)?.is_some();
        let missing = if media_exists {
            anyhow::ensure!(plain_metadata(&staged_media)?.is_none(), "destination media is occupied by another directory");
            verified_media(&destination_media, &journal)?
        } else {
            verified_media(&staged_media, &journal)?
        };
        let required = journal.snapshot.catalogue.bytes + missing.iter().map(|path| journal.snapshot.files[path].bytes).sum::<u64>();
        let free = fs2::available_space(target)?;
        anyhow::ensure!(free >= required, "not enough room for the music library ({required} bytes needed, {free} free)");

        // Validate a private file, so SQLite cannot create sidecars in the
        // destination while we are still preparing to switch preferences.
        let stage = tempfile::tempdir_in(&workspace)?;
        let catalogue = stage_file(&sqlite, stage.path())?;
        anyhow::ensure!(fingerprint(catalogue.path())? == journal.snapshot.catalogue, "the source catalogue changed during migration");
        {
            let staged = rusqlite::Connection::open_with_flags(
                catalogue.path(),
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )?;
            let integrity: String = staged.query_row("PRAGMA quick_check", [], |row| row.get(0))?;
            if integrity != "ok" {
                bail!("copied music catalogue failed integrity check: {integrity}");
            }
        }
        if !db_exists {
            if witnessed {
                copied.link_catalogue(&witness, &sqlite, &destination_db)?;
            } else if fs::hard_link(catalogue.path(), &witness).is_ok() {
                sync_directory(&workspace)?;
                copied.link_catalogue(&witness, &sqlite, &destination_db)?;
            } else {
                // A fresh migration still works on volumes without hard
                // links, but a later retry must not claim a foreign catalogue.
                anyhow::ensure!(plain_metadata(&witness)?.is_none(), "the migration catalogue witness was replaced");
                copied.publish_file(catalogue, &sqlite, &destination_db)?;
            }
            sync_directory(target)?;
        }
        if !media_exists {
            publish_directory(&staged_media, &destination_media).context("reserve the destination music media directory")?;
            new_media = true;
            sync_directory(target)?;
        }
        for relative in missing {
            let source_media = source.join("media");
            let from = source_media.join(&relative);
            let into = destination_media.join(&relative);
            verify_media_parents(&source_media, from.parent().context("source media has no parent")?, None)?;
            let parent = into.parent().context("destination media has no parent")?;
            verify_media_parents(&destination_media, parent, Some(&marker))?;
            let staged = stage_file(&from, stage.path())?;
            anyhow::ensure!(fingerprint(staged.path())? == journal.snapshot.files[&relative],
                "source media changed during migration: {}", from.display());
            copied.publish_file(staged, &from, &into)?;
            sync_directory(parent)?;
        }
        anyhow::ensure!(inventory(source)? == journal.snapshot, "the original library changed during migration");
        anyhow::ensure!(verified_media(&destination_media, &journal)?.is_empty(), "the destination media copy is incomplete");
        for name in SQLITE_SIDECARS {
            anyhow::ensure!(plain_metadata(&target.join(name))?.is_none(), "destination has an occupied SQLite sidecar: {name}");
        }
        anyhow::ensure!(fingerprint(&destination_db)? == journal.snapshot.catalogue, "the destination catalogue changed during migration");
        save(root, &replacement)
    })();
    if let Err(error) = published {
        copied.rollback(target);
        if new_media {
            // Do not erase the ownership proof of a partial tree containing
            // files we couldn't undo, especially anything added by another app.
            if verified_media(&destination_media, &journal).is_ok_and(|missing| missing.len() == journal.snapshot.files.len()) {
                clean_markers(&destination_media, &journal.snapshot.directories, &marker, true);
            }
        }
        if plain_metadata(&destination_db).is_ok_and(|entry| entry.is_none())
            && plain_metadata(&destination_media).is_ok_and(|entry| entry.is_none())
        {
            finish_journal(target, &journal, false);
        }
        return Err(error);
    }
    *choice = replacement;
    if let Err(error) = sync_directory(root) {
        // The preference was replaced, so rolling back would remove live
        // data. Keep the source and journal if its durability is uncertain.
        eprintln!("[music location] could not sync the selected library preference: {error}");
        return Ok(());
    }
    finish_journal(target, &journal, true);

    drop(guard);
    // Keep the last library recoverable, including late or unrecognised files.
    // Move within the source volume, never recursively delete the user's media.
    let backup = source.join(format!(".yue2-music-backup-{}", uuid::Uuid::now_v7()));
    if sqlite.exists() || source.join("media").exists() {
        if let Err(error) = fs::create_dir(&backup) {
            eprintln!(
                "[music location] original library remains at {}: {error}",
                source.display()
            );
            return Ok(());
        }
        for name in ["library.sqlite", "library.sqlite-wal", "library.sqlite-shm", "media"] {
            let path = source.join(name);
            if path.exists() {
                if let Err(error) = fs::rename(&path, backup.join(name)) {
                    eprintln!("[music location] original remains at {}: {error}", path.display());
                }
            }
        }
    }
    Ok(())
}

/// Called *before* the library is opened and while no songs can be written.
pub fn activate(root: &Path) -> Result<PathBuf> {
    let _lock = lock_choice()?;
    fs::create_dir_all(root)?;
    let mut choice = read_choice(root)?;
    let old = chosen(root, choice.directory.as_ref());
    if has_pending(&choice) {
        let next = if choice.pending_reset {
            None
        } else {
            choice.pending_directory.clone()
        };
        let target = chosen(root, next.as_ref());
        if let Err(error) = migrate(&old, &target, root, &mut choice, next) {
            let reason = format!("{error:#}");
            eprintln!("[music location] move cancelled, original library kept: {reason}");
            choice = read_choice(root)?;
            choice.error = Some(reason);
            write_choice(root, &choice)?;
        }
    } else if let Ok(target) = fs::canonicalize(&old) {
        // Save can have committed just before the worker was terminated. In
        // that case the selected library is already authoritative: only
        // finish retiring the operation's markers, never copy over it.
        if let Ok(Some(journal)) = read_journal(&target) {
            let settings_root = fs::canonicalize(root)?;
            if journal.source != target && journal.matches(&settings_root, &journal.source, &target) {
                finish_journal(&target, &journal, true);
            }
        }
    }
    let directory = chosen(root, choice.directory.as_ref());
    if choice.directory.is_some() && !directory.join("library.sqlite").is_file() {
        bail!("the chosen music catalogue is unavailable: {}", directory.display());
    }
    Ok(directory)
}

fn error(status: StatusCode, problem: impl ToString) -> (StatusCode, Json<ApiError>) {
    api_error(status, problem.to_string())
}

fn data_root() -> Result<PathBuf, (StatusCode, Json<ApiError>)> {
    crate::studio_data_root().ok_or_else(|| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "studio data directory is unavailable",
        )
    })
}

pub async fn status() -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let root = data_root()?;
    let choice = read_choice(&root).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(Json(choice_status(&root, &choice)))
}

fn choice_status(root: &Path, choice: &Choice) -> Value {
    let selected = chosen(root, choice.directory.as_ref());
    let pending = if has_pending(choice) {
        Some(chosen(
            root,
            if choice.pending_reset {
                None
            } else {
                choice.pending_directory.as_ref()
            },
        ))
    } else {
        None
    };
    json!({
        "directory": selected.display().to_string(),
        "default_directory": root.display().to_string(),
        "is_default": choice.directory.is_none(),
        "pending_directory": pending.map(|p| p.display().to_string()),
        "restart_required": has_pending(choice),
        "error": choice.error,
    })
}

/// Windows native folder picker, matching the models' existing folder chooser.
pub async fn pick() -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let picked =
        tokio::task::spawn_blocking(|| rfd::FileDialog::new().set_title("Music library location").pick_folder())
            .await
            .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let Some(path) = picked else {
        return Ok(Json(json!({ "picked": false })));
    };
    let root = data_root()?;
    let choice = read_choice(&root).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let current = chosen(&root, choice.directory.as_ref());
    let validated = validate_directory(&root, &path, &current).map_err(|e| error(StatusCode::BAD_REQUEST, e))?;
    Ok(Json(
        json!({ "picked": true, "directory": validated.display().to_string() }),
    ))
}

#[derive(Deserialize)]
pub struct Change {
    pub directory: Option<String>,
}

/// Only stages a change. On restart the service copies the closed database and
/// files; no mid-playback move, no silent switch to a blank music library.
pub async fn change(Json(input): Json<Change>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let root = data_root()?;
    let choice = stage_change(&root, input.directory.as_deref())?;
    Ok(Json(choice_status(&root, &choice)))
}

fn stage_change(root: &Path, directory: Option<&str>) -> Result<Choice, (StatusCode, Json<ApiError>)> {
    let _lock = lock_choice().map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    fs::create_dir_all(root).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let mut choice = read_choice(root).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let current = chosen(root, choice.directory.as_ref());
    let next = match directory
        .map(str::trim)
        .filter(|path| !path.is_empty())
    {
        Some(path) => {
            Some(validate_directory(root, Path::new(path), &current).map_err(|e| error(StatusCode::BAD_REQUEST, e))?)
        }
        None => None,
    };
    let target = chosen(root, next.as_ref());
    if target != current {
        let resumable = (|| -> Result<bool> {
            let Some(journal) = read_journal(&target)? else { return Ok(false) };
            Ok(journal.matches(&fs::canonicalize(root)?, &fs::canonicalize(&current)?, &fs::canonicalize(&target)?))
        })().map_err(|problem| error(StatusCode::CONFLICT, problem))?;
        let occupied = |name| {
            plain_metadata(&target.join(name)).map(|entry| entry.is_some())
                .map_err(|problem| error(StatusCode::CONFLICT, problem))
        };
        if (occupied("library.sqlite")? || occupied("media")?) && !resumable {
            return Err(error(StatusCode::CONFLICT, "destination already has a music catalogue or media directory"));
        }
    }
    choice.pending_directory = next.clone();
    choice.pending_reset = next.is_none() && target != current;
    if target == current {
        choice.pending_directory = None;
        choice.pending_reset = false;
    }
    choice.error = None;
    write_choice(root, &choice).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(choice)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tmp() -> PathBuf {
        std::env::temp_dir().join(format!("music-location-test-{}", uuid::Uuid::now_v7()))
    }
    fn sample(root: &Path) {
        fs::create_dir_all(root.join("media")).unwrap();
        let conn = rusqlite::Connection::open(root.join("library.sqlite")).unwrap();
        conn.execute_batch("CREATE TABLE playlists(id TEXT PRIMARY KEY, name TEXT); INSERT INTO playlists VALUES('album-1','Rainy Days');").unwrap();
        fs::write(root.join("media/song.wav"), b"recorded music").unwrap();
    }

    #[test]
    fn migration_activity_is_scoped_and_released_on_error() {
        let counter = AtomicUsize::new(0);
        let result = (|| -> Result<()> {
            let _first = MigrationActivity::start(&counter);
            {
                let _second = MigrationActivity::start(&counter);
                assert_eq!(counter.load(Ordering::Acquire), 2);
            }
            assert_eq!(counter.load(Ordering::Acquire), 1);
            bail!("fixture migration failed");
        })();
        assert!(result.is_err());
        assert_eq!(counter.load(Ordering::Acquire), 0);
    }

    fn interrupted_copy(root: &Path, destination: &Path) -> MigrationJournal {
        sample(root);
        fs::create_dir(root.join("media/album")).unwrap();
        fs::write(root.join("media/album/second.wav"), b"second take").unwrap();
        write_choice(root, &Choice {
            pending_directory: Some(destination.to_path_buf()), ..Choice::default()
        }).unwrap();
        let origin = fs::canonicalize(root).unwrap();
        let target = fs::canonicalize(destination).unwrap();
        let journal = create_journal(&origin, &origin, &target, inventory(root).unwrap()).unwrap();
        let workspace = target.join(&journal.workspace);
        // Emulate interruption after the two published paths, without RAII
        // rollback: the journal and real destination bytes are all that remain.
        let witness = workspace.join(CATALOGUE_WITNESS);
        fs::copy(root.join("library.sqlite"), &witness).unwrap();
        fs::hard_link(witness, target.join("library.sqlite")).unwrap();
        publish_directory(&workspace.join("media"), &target.join("media")).unwrap();
        fs::copy(root.join("media/song.wav"), target.join("media/song.wav")).unwrap();
        journal
    }

    #[test]
    fn interrupted_migration_reuses_verified_files_and_copies_the_missing_media() {
        let root = tempfile::tempdir().unwrap();
        let destination = tempfile::tempdir().unwrap();
        let journal = interrupted_copy(root.path(), destination.path());
        let pending = stage_change(root.path(), destination.path().to_str()).unwrap_or_else(|_| panic!("the journal should allow the destination"));
        assert_eq!(pending.pending_directory.as_deref(), Some(journal.target.as_path()));
        assert_eq!(activate(root.path()).unwrap(), journal.target);
        assert_eq!(fs::read(destination.path().join("media/song.wav")).unwrap(), b"recorded music");
        assert_eq!(fs::read(destination.path().join("media/album/second.wav")).unwrap(), b"second take");
        let db = rusqlite::Connection::open(destination.path().join("library.sqlite")).unwrap();
        assert_eq!(db.query_row("SELECT name FROM playlists", [], |row| row.get::<_, String>(0)).unwrap(), "Rainy Days");
        assert!(!destination.path().join(MIGRATION_JOURNAL).exists());
        assert!(!destination.path().join("media").join(journal.marker()).exists());
        let backup = fs::read_dir(root.path()).unwrap().flatten().find(|entry| {
            entry.file_name().to_string_lossy().starts_with(".yue2-music-backup-")
        }).unwrap().path();
        assert_eq!(fs::read(backup.join("media/album/second.wav")).unwrap(), b"second take");
        assert!(backup.join("library.sqlite").is_file());
    }

    #[test]
    fn interrupted_migration_refuses_changed_media_replaced_folders_foreign_db_and_missing_journal() {
        for conflict in ["media", "folder", "catalogue", "identical catalogue", "journal"] {
            let root = tempfile::tempdir().unwrap();
            let destination = tempfile::tempdir().unwrap();
            let target = destination.path();
            interrupted_copy(root.path(), target);
            let copied = target.join("media/song.wav");
            match conflict {
                "media" => fs::write(&copied, b"different media").unwrap(),
                "folder" => {
                    fs::rename(target.join("media"), target.join("previous-media")).unwrap();
                    fs::create_dir(target.join("media")).unwrap();
                    // Even byte-identical media without the ownership marker
                    // do not prove that this is the directory we published.
                    fs::write(&copied, b"recorded music").unwrap();
                }
                "catalogue" => rusqlite::Connection::open(target.join("library.sqlite")).unwrap()
                    .execute_batch("UPDATE playlists SET name='Foreign album';").unwrap(),
                "identical catalogue" => {
                    fs::rename(target.join("library.sqlite"), target.join("previous-catalogue.sqlite")).unwrap();
                    fs::copy(root.path().join("library.sqlite"), target.join("library.sqlite")).unwrap();
                }
                "journal" => fs::rename(target.join(MIGRATION_JOURNAL), target.join("unrecognized-journal")).unwrap(),
                _ => unreachable!(),
            }
            let old_bytes = fs::read(&copied).unwrap();
            let old_db = fs::read(target.join("library.sqlite")).unwrap();
            assert_eq!(activate(root.path()).unwrap(), root.path(), "{conflict}");
            assert!(read_choice(root.path()).unwrap().error.is_some(), "{conflict}");
            assert_eq!(fs::read(&copied).unwrap(), old_bytes);
            assert_eq!(fs::read(target.join("library.sqlite")).unwrap(), old_db);
            assert!(!target.join("media/album/second.wav").exists());
            assert_eq!(fs::read(root.path().join("media/album/second.wav")).unwrap(), b"second take");
            assert!(root.path().join("library.sqlite").is_file());
        }
    }

    #[test]
    fn activation_cleans_a_stale_journal_after_the_preference_was_saved() {
        let root = tempfile::tempdir().unwrap();
        let destination = tempfile::tempdir().unwrap();
        let journal = interrupted_copy(root.path(), destination.path());
        let second_file = destination.path().join("media/album/second.wav");
        fs::copy(root.path().join("media/album/second.wav"), &second_file).unwrap();
        write_choice(root.path(), &Choice {
            directory: Some(destination.path().to_path_buf()), ..Choice::default()
        }).unwrap();
        // A live library may now contain newer bytes; cleanup must not try to
        // re-copy its old source or roll the preference back.
        fs::write(&second_file, b"new live contents").unwrap();
        assert_eq!(activate(root.path()).unwrap(), destination.path());
        assert_eq!(fs::read(second_file).unwrap(), b"new live contents");
        assert!(!destination.path().join(MIGRATION_JOURNAL).exists());
        assert!(!destination.path().join("media/album").join(journal.marker()).exists());
        assert!(root.path().join("library.sqlite").is_file());
    }

    #[test]
    fn checkpoints_a_committed_wal_and_excludes_a_late_writer_until_publish() {
        let live = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        sample(live.path());
        let writer = rusqlite::Connection::open(live.path().join("library.sqlite")).unwrap();
        writer.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
            INSERT INTO playlists VALUES('last-wal', 'Committed in WAL');").unwrap();
        let wal = live.path().join("library.sqlite-wal");
        assert!(wal.metadata().unwrap().len() > 32);
        // Materialize the committed on-disk fixture without a last-close
        // auto-checkpoint. The source below has no connections yet.
        for (from, name) in [(live.path().join("library.sqlite"), "library.sqlite"), (wal, "library.sqlite-wal")] {
            fs::copy(from, root.path().join(name)).unwrap();
        }
        let mut choice = Choice { pending_directory: Some(target.path().to_path_buf()), ..Choice::default() };
        write_choice(root.path(), &choice).unwrap();
        migrate_with(root.path(), target.path(), root.path(), &mut choice, Some(target.path().to_path_buf()), |root, next| {
            let late = rusqlite::Connection::open(root.join("library.sqlite"))?;
            late.busy_timeout(std::time::Duration::ZERO)?;
            let refused = late.execute("INSERT INTO playlists VALUES('late', 'Not acknowledged')", []).unwrap_err();
            assert!(matches!(refused.sqlite_error_code(), Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)));
            write_choice(root, next)
        }).unwrap();
        let db = rusqlite::Connection::open(target.path().join("library.sqlite")).unwrap();
        let ids = db.prepare("SELECT id FROM playlists ORDER BY id").unwrap()
            .query_map([], |row| row.get::<_, String>(0)).unwrap()
            .collect::<rusqlite::Result<Vec<_>>>().unwrap();
        assert_eq!(ids, ["album-1", "last-wal"]);
    }

    #[test]
    fn a_busy_writer_leaves_the_original_choice_and_can_retry() {
        let root = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        sample(root.path());
        let mut choice = Choice { pending_directory: Some(target.path().to_path_buf()), ..Choice::default() };
        write_choice(root.path(), &choice).unwrap();
        let writer = rusqlite::Connection::open(root.path().join("library.sqlite")).unwrap();
        writer.execute_batch("PRAGMA journal_mode=WAL; BEGIN IMMEDIATE;
            INSERT INTO playlists VALUES('concurrent', 'Still writing');").unwrap();
        assert!(migrate(root.path(), target.path(), root.path(), &mut choice, Some(target.path().to_path_buf())).is_err());
        assert!(choice.directory.is_none());
        assert!(read_choice(root.path()).unwrap().directory.is_none());
        assert!(fs::read_dir(target.path()).unwrap().next().is_none());
        writer.execute_batch("COMMIT").unwrap();
        drop(writer);
        assert_eq!(activate(root.path()).unwrap(), target.path());
        let db = rusqlite::Connection::open(target.path().join("library.sqlite")).unwrap();
        let count: i64 = db.query_row("SELECT count(*) FROM playlists WHERE id = 'concurrent'", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn concurrent_changes_publish_one_whole_choice_and_no_temporary_preference() {
        let root = tempfile::tempdir().unwrap();
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let first_path = first.path();
        let second_path = second.path();
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|workers| {
            let run = |target: &Path| {
                barrier.wait();
                stage_change(root.path(), target.to_str()).unwrap_or_else(|_| panic!("stage {}", target.display()))
            };
            let a = workers.spawn(move || run(first_path));
            let b = workers.spawn(move || run(second_path));
            assert_eq!(a.join().unwrap().pending_directory.as_deref(), Some(fs::canonicalize(first.path()).unwrap().as_path()));
            assert_eq!(b.join().unwrap().pending_directory.as_deref(), Some(fs::canonicalize(second.path()).unwrap().as_path()));
        });
        let saved = read_choice(root.path()).unwrap();
        assert!(saved.directory.is_none() && !saved.pending_reset && saved.error.is_none());
        assert!([fs::canonicalize(first.path()).unwrap(), fs::canonicalize(second.path()).unwrap()]
            .contains(&saved.pending_directory.unwrap()));
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[test]
    fn unwritable_settings_destination_does_not_leak_a_temporary_file() {
        let root = tempfile::tempdir().unwrap();
        let blocked = settings_file(root.path());
        fs::create_dir(&blocked).unwrap();
        fs::write(blocked.join("keep"), b"not ours").unwrap();
        assert!(write_choice(root.path(), &Choice::default()).is_err());
        assert_eq!(fs::read(blocked.join("keep")).unwrap(), b"not ours");
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_failed_preference_save_keeps_the_old_choice_and_allows_a_clean_retry() {
        let root = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let blocked = tempfile::tempdir().unwrap();
        let blocked_settings = settings_file(blocked.path());
        fs::create_dir(&blocked_settings).unwrap();
        sample(root.path());
        let mut choice = Choice { pending_directory: Some(target.path().to_path_buf()), ..Choice::default() };
        write_choice(root.path(), &choice).unwrap();
        let previous = fs::read(settings_file(root.path())).unwrap();

        let next = Some(target.path().to_path_buf());
        assert!(migrate_with(root.path(), target.path(), root.path(), &mut choice, next.clone(), |_, updated| {
            assert!(migration_active());
            assert!(target.path().join("library.sqlite").is_file());
            assert!(target.path().join("media/song.wav").is_file());
            write_choice(blocked.path(), updated)
        }).is_err());
        assert!(choice.directory.is_none());
        assert_eq!(choice.pending_directory, next);
        assert_eq!(fs::read(settings_file(root.path())).unwrap(), previous);
        assert_eq!(fs::read(root.path().join("media/song.wav")).unwrap(), b"recorded music");
        assert!(root.path().join("library.sqlite").is_file());
        assert!(fs::read_dir(target.path()).unwrap().next().is_none());

        assert_eq!(activate(root.path()).unwrap(), target.path());
        assert_eq!(fs::read(target.path().join("media/song.wav")).unwrap(), b"recorded music");
    }

    #[test]
    fn rollback_leaves_a_late_file_and_removes_only_known_copies() {
        let root = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        sample(root.path());
        let mut choice = Choice::default();
        assert!(migrate_with(root.path(), target.path(), root.path(), &mut choice, Some(target.path().to_path_buf()), |_, _| {
            fs::write(target.path().join("media/foreign.wav"), b"not copied by this migration")?;
            bail!("save failed")
        }).is_err());
        assert_eq!(fs::read(target.path().join("media/foreign.wav")).unwrap(), b"not copied by this migration");
        assert!(!target.path().join("media/song.wav").exists());
        assert!(!target.path().join("library.sqlite").exists());
        assert!(root.path().join("library.sqlite").is_file());
        assert!(root.path().join("media/song.wav").is_file());
        assert!(choice.directory.is_none());
    }
    #[test]
    fn migrates_catalogue_album_records_and_media_on_restart() {
        let root = tmp();
        let dst = tmp();
        sample(&root);
        fs::create_dir_all(&dst).unwrap();
        let choice = Choice {
            pending_directory: Some(dst.clone()),
            ..Choice::default()
        };
        write_choice(&root, &choice).unwrap();
        assert_eq!(activate(&root).unwrap(), dst);
        let db = rusqlite::Connection::open(dst.join("library.sqlite")).unwrap();
        let album: String = db
            .query_row("SELECT name FROM playlists WHERE id='album-1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(album, "Rainy Days");
        assert_eq!(fs::read(dst.join("media/song.wav")).unwrap(), b"recorded music");
        assert!(!root.join("library.sqlite").exists());
        let backup = fs::read_dir(&root)
            .unwrap()
            .flatten()
            .find(|e| e.file_name().to_string_lossy().starts_with(".yue2-music-backup-"))
            .unwrap()
            .path();
        assert!(backup.join("library.sqlite").exists());
        assert_eq!(fs::read(backup.join("media/song.wav")).unwrap(), b"recorded music");
        drop(db);
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(dst);
    }
    #[test]
    fn never_overwrites_an_existing_target_or_discards_the_original() {
        let root = tmp();
        let dst = tmp();
        sample(&root);
        fs::create_dir_all(dst.join("media")).unwrap();
        fs::write(dst.join("media/other.wav"), b"someone else's music").unwrap();
        write_choice(
            &root,
            &Choice {
                pending_directory: Some(dst.clone()),
                ..Choice::default()
            },
        )
        .unwrap();
        assert_eq!(activate(&root).unwrap(), root);
        assert!(root.join("library.sqlite").exists());
        assert!(read_choice(&root).unwrap().error.is_some());
        assert_eq!(fs::read(dst.join("media/other.wav")).unwrap(), b"someone else's music");
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(dst);
    }
    #[test]
    fn reset_to_default_copies_existing_music_home() {
        let root = tmp();
        let dst = tmp();
        fs::create_dir_all(&root).unwrap();
        sample(&dst);
        write_choice(
            &root,
            &Choice {
                directory: Some(dst.clone()),
                pending_reset: true,
                ..Choice::default()
            },
        )
        .unwrap();
        assert_eq!(activate(&root).unwrap(), root);
        assert_eq!(fs::read(root.join("media/song.wav")).unwrap(), b"recorded music");
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(dst);
    }
}
