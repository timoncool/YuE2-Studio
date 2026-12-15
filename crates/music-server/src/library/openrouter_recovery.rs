//! Durable local recovery of completed OpenRouter music responses.

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

use anyhow::{Context, Result};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{GeneratedSongInput, ImportedSong, Library, Song, generated_title, is_trashed, media_error, now, sharing_conflict};

const MAGIC: &[u8; 8] = b"YUEPAID1";
const MAX_MANIFEST: usize = 4 * 1024 * 1024;
const MAX_AUDIO: u64 = 128 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct PaidSummary {
    pub job_id: String,
    pub title: String,
    pub caption: String,
    pub lyrics: String,
    pub duration_seconds: f64,
    pub playlist_id: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PaidRecoveryError {
    InvalidJobId,
    NotFound,
    Removed,
}

impl std::fmt::Display for PaidRecoveryError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::InvalidJobId => "not an OpenRouter music job id",
            Self::NotFound => "this job has no locally saved OpenRouter result",
            Self::Removed => "the song from this job was removed from the library",
        })
    }
}

impl std::error::Error for PaidRecoveryError {}

#[derive(Debug, Deserialize, PartialEq, Serialize)]
struct Manifest {
    summary: PaidSummary,
    cover_prompt: Option<String>,
    generation_settings: Value,
    audio_bytes: u64,
    audio_sha256: [u8; 32],
}

fn song_id(job_id: &str) -> Result<&str> {
    let Some(id) = job_id.strip_prefix("openrouter-").filter(|id| {
        Uuid::parse_str(id).is_ok_and(|parsed| parsed.hyphenated().to_string() == *id)
    }) else {
        return Err(PaidRecoveryError::InvalidJobId.into());
    };
    Ok(id)
}

fn package(root: &Path, job_id: &str) -> PathBuf {
    root.join(format!("{job_id}.paid"))
}

fn publication(root: &Path, job_id: &str) -> PathBuf {
    root.join(format!("{job_id}.published"))
}

fn redirects(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 { return true; }
    }
    metadata.is_symlink()
}

/// Serializes publishing, retrying and explicit discard across library handles.
fn lock_spool(root: &Path) -> Result<Option<File>> {
    match fs::symlink_metadata(root) {
        Ok(metadata) => anyhow::ensure!(metadata.is_dir() && !redirects(&metadata), "the OpenRouter recovery directory is not a regular directory"),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).context("inspect the OpenRouter recovery directory"),
    }
    let path = root.join(".lock");
    package_metadata(&path)?;
    let lock = OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .open(path).context("open the OpenRouter recovery lock")?;
    fs2::FileExt::lock_exclusive(&lock).context("lock OpenRouter recovery")?;
    Ok(Some(lock))
}

fn digest(audio: &[u8]) -> [u8; 32] {
    Sha256::digest(audio).into()
}

/// Only retain fields that describe this take. Do not serialize a provider
/// request, authentication, headers or arbitrary recipe parameters.
fn generation_settings(value: &Value) -> Value {
    let mut saved = Map::new();
    for key in ["model", "model_name"] {
        if let Some(text) = value[key].as_str() {
            saved.insert(key.into(), text.into());
        }
    }
    if let Some(options) = value.pointer("/request/openrouter").and_then(Value::as_object) {
        let options: Map<String, Value> = ["seed", "temperature", "top_p", "max_tokens"]
            .into_iter()
            .filter_map(|key| options.get(key).filter(|value| value.is_number()).map(|value| (key.into(), value.clone())))
            .collect();
        if !options.is_empty() {
            saved.insert("request".into(), json!({ "openrouter": options }));
        }
    }
    let mut settings = Value::Object(saved);
    // The form seed is separate from provider-specific sampling options.
    if let Some(seed) = value.pointer("/request/seed").filter(|v| v.is_number()) {
        settings["request"]["seed"] = seed.clone();
    }
    settings
}

fn manifest(input: &GeneratedSongInput, job_id: &str, playlist: Option<&str>) -> Result<Manifest> {
    anyhow::ensure!(input.engine_id == "openrouter" && input.source == "openrouter_generation" && input.audio_extension == "wav",
        "only an OpenRouter music WAV can be staged for recovery");
    anyhow::ensure!(input.audio.len() as u64 <= MAX_AUDIO, "the OpenRouter WAV exceeds the recovery limit");
    let duration_seconds = crate::openrouter_stream::wav_duration(&input.audio)?;
    let title = input.title.as_deref().map(str::trim).filter(|title| !title.is_empty())
        .map(str::to_owned).unwrap_or_else(|| generated_title(&input.caption));
    Ok(Manifest {
        summary: PaidSummary {
            job_id: job_id.into(),
            title,
            caption: input.caption.clone(),
            lyrics: input.lyrics.clone(),
            duration_seconds,
            playlist_id: playlist.map(str::to_owned),
        },
        cover_prompt: input.metadata["cover_prompt"].as_str().map(str::to_owned),
        generation_settings: generation_settings(&input.generation_settings),
        audio_bytes: input.audio.len() as u64,
        audio_sha256: digest(&input.audio),
    })
}

fn package_metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && !redirects(&metadata) => Ok(Some(metadata)),
        Ok(_) => anyhow::bail!("the OpenRouter recovery path is not a regular file"),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).context("inspect the OpenRouter recovery file"),
    }
}

fn read_manifest(path: &Path, job_id: &str) -> Result<(Manifest, File)> {
    let metadata = package_metadata(path)?.ok_or(PaidRecoveryError::NotFound)?;
    let mut file = File::open(path).context("open the saved OpenRouter result")?;
    let mut header = [0u8; 12];
    file.read_exact(&mut header).context("read the OpenRouter recovery header")?;
    anyhow::ensure!(&header[..8] == MAGIC, "unknown OpenRouter recovery format");
    let length = u32::from_be_bytes(header[8..].try_into().unwrap()) as usize;
    anyhow::ensure!(length <= MAX_MANIFEST, "the OpenRouter recovery manifest is too large");
    let mut encoded = vec![0; length];
    file.read_exact(&mut encoded).context("read the OpenRouter recovery manifest")?;
    let manifest: Manifest = serde_json::from_slice(&encoded).context("decode the OpenRouter recovery manifest")?;
    anyhow::ensure!(manifest.summary.job_id == job_id, "the saved OpenRouter result belongs to a different job");
    anyhow::ensure!(manifest.audio_bytes > 0 && manifest.audio_bytes <= MAX_AUDIO
        && metadata.len() == header.len() as u64 + length as u64 + manifest.audio_bytes,
        "the saved OpenRouter audio is incomplete");
    Ok((manifest, file))
}

fn read_package(path: &Path, job_id: &str) -> Result<(Manifest, Vec<u8>)> {
    let (manifest, mut file) = read_manifest(path, job_id)?;
    let mut audio = vec![0; manifest.audio_bytes as usize];
    file.read_exact(&mut audio).context("read the saved OpenRouter audio")?;
    anyhow::ensure!(digest(&audio) == manifest.audio_sha256, "the saved OpenRouter audio failed its integrity check");
    Ok((manifest, audio))
}

/// An incomplete temporary file is never a recoverable result. Create it
/// beside the destination so the no-clobber publication cannot cross volumes.
fn publish_new(path: &Path, write: impl FnOnce(&mut File) -> io::Result<()>) -> Result<()> {
    publish_new_recorded(path, write, |_| Ok(()))
}

fn publish_new_recorded(
    path: &Path, write: impl FnOnce(&mut File) -> io::Result<()>,
    before_publish: impl FnOnce(&File) -> Result<()>,
) -> Result<()> {
    let folder = path.parent().context("OpenRouter file has no parent")?;
    let mut temporary = tempfile::Builder::new().prefix(".openrouter-").suffix(".part").tempfile_in(folder)
        .context("create temporary OpenRouter result")?;
    write(temporary.as_file_mut()).map_err(|error| anyhow::anyhow!("{}", media_error("write", &error)))?;
    temporary.as_file().sync_all().map_err(|error| anyhow::anyhow!("{}", media_error("sync", &error)))?;
    before_publish(temporary.as_file())?;

    // The original publisher already retries a short Windows sharing lock;
    // here the destination is stable across retries, so never replace it.
    let mut delays = [20, 40, 80, 160, 320].into_iter();
    loop {
        match temporary.persist_noclobber(path) {
            Ok(_) => break,
            Err(failed) => {
                let delay = delays.next().filter(|_| sharing_conflict(&failed.error));
                let Some(delay) = delay else {
                    return Err(anyhow::anyhow!("{}", media_error("rename", &failed.error)));
                };
                temporary = failed.file;
                std::thread::sleep(std::time::Duration::from_millis(delay));
            }
        }
    }
    #[cfg(unix)]
    File::open(folder)?.sync_all().context("sync the OpenRouter result directory")?;
    Ok(())
}

fn receipt(connection: &Connection, job_id: &str) -> Result<Option<String>> {
    connection.query_row("SELECT song_id FROM openrouter_paid_results WHERE job_id=?1", [job_id], |row| row.get(0))
        .optional().context("read the OpenRouter recovery receipt")
}

fn cleanup_after_commit(path: &Path) {
    if !package_metadata(path).is_ok_and(|metadata| metadata.is_some()) {
        return;
    }
    if let Err(error) = fs::remove_file(path)
        && error.kind() != io::ErrorKind::NotFound
    {
        // The receipt prevents a failed cleanup from re-importing this take.
        eprintln!("[ERROR] could not remove a committed OpenRouter recovery package: {}", error.kind());
    }
}

/// A small durable witness for a WAV created by this recovery attempt.
/// A byte-identical preexisting file is not evidence of ownership.
#[derive(Deserialize, Eq, PartialEq, Serialize)]
struct FileIdentity {
    volume: u64,
    object: u64,
    created_seconds: u64,
    created_nanos: u32,
}

#[cfg(unix)]
fn filesystem_id(_: &File, metadata: &fs::Metadata) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    Some((metadata.dev(), metadata.ino()))
}

#[cfg(windows)]
fn filesystem_id(file: &File, _: &fs::Metadata) -> Option<(u64, u64)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle};
    let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
    // SAFETY: The handle stays open and the output is read only on success.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return None;
    }
    let info = unsafe { info.assume_init() };
    Some((info.dwVolumeSerialNumber.into(), (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow)))
}

#[cfg(not(any(unix, windows)))]
fn filesystem_id(_: &File, _: &fs::Metadata) -> Option<(u64, u64)> { None }

fn file_identity(file: &File) -> Option<FileIdentity> {
    let metadata = file.metadata().ok()?;
    let (volume, object) = filesystem_id(file, &metadata)?;
    let created = metadata.created().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
    // Some file systems cannot supply a usable identity or birth time.
    (object != 0).then_some(FileIdentity { volume, object, created_seconds: created.as_secs(), created_nanos: created.subsec_nanos() })
}

fn record_publication(root: &Path, job_id: &str, file: &File) -> Result<()> {
    let path = publication(root, job_id);
    if let Some(identity) = file_identity(file) {
        package_metadata(&path)?;
        let mut marker = tempfile::NamedTempFile::new_in(root)?;
        serde_json::to_writer(marker.as_file_mut(), &identity)?;
        marker.as_file().sync_all()?;
        marker.persist(path).context("record ownership of the OpenRouter WAV")?;
        #[cfg(unix)]
        File::open(root)?.sync_all().context("sync the OpenRouter publication marker")?;
    }
    Ok(())
}

fn saved_identity(path: &Path) -> Option<FileIdentity> {
    let metadata = package_metadata(path).ok()??;
    if metadata.len() > 1024 { return None; }
    serde_json::from_reader(File::open(path).ok()?.take(1024)).ok()
}

fn matches_audio(file: impl Read, manifest: &Manifest) -> io::Result<bool> {
    let mut file = file.take(manifest.audio_bytes + 1);
    let mut sha256 = Sha256::new();
    let mut length = 0;
    let mut buffer = [0; 16 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 { break; }
        length += read as u64;
        sha256.update(&buffer[..read]);
    }
    let digest: [u8; 32] = sha256.finalize().into();
    Ok(length == manifest.audio_bytes && digest == manifest.audio_sha256)
}

fn proved_orphan(package: &Path, job_id: &str, target: &Path, identity: &FileIdentity) -> bool {
    let Some(directory) = target.parent() else { return false };
    if !fs::symlink_metadata(directory).is_ok_and(|metadata| metadata.is_dir() && !redirects(&metadata)) {
        return false;
    }
    let Ok((manifest, audio)) = read_manifest(package, job_id) else { return false };
    if !matches_audio(audio, &manifest).unwrap_or(false) {
        return false;
    }
    if !package_metadata(target).is_ok_and(|metadata| metadata.is_some_and(|metadata| metadata.len() == manifest.audio_bytes)) {
        return false;
    }
    let Ok(mut file) = File::open(target) else { return false };
    file_identity(&file).as_ref() == Some(identity) && matches_audio(&mut file, &manifest).unwrap_or(false)
}

fn song_references_media(library: &Library, song: &Song, path: &Path, name: &str) -> bool {
    let matches = |stored: &str| {
        let Some(filename) = Path::new(stored).file_name() else { return false };
        filename.eq_ignore_ascii_case(name)
            || library.media_dir.join(filename).canonicalize().is_ok_and(|resolved| resolved == path)
    };
    let stored_audio = |stored| matches(stored) || library.resolve_media(stored).as_deref() == Some(path);
    if song.audio_path.as_deref().is_some_and(stored_audio)
        || song.metadata.get("original_audio_path").and_then(Value::as_str).is_some_and(stored_audio)
    {
        return true;
    }
    fn has_reference(value: &Value, matches: &impl Fn(&str) -> bool) -> bool {
        match value {
            Value::String(text) => matches(text),
            Value::Array(items) => items.iter().any(|item| has_reference(item, matches)),
            Value::Object(fields) => fields.values().any(|item| has_reference(item, matches)),
            _ => false,
        }
    }
    // Includes inactive versions, original audio and cover metadata. The
    // caller supplies all rows, including songs in the recycle bin.
    has_reference(&song.metadata, &matches)
}

fn canonical_unowned_media(library: &Library, connection: &Connection, target: &Path, name: &str) -> Result<bool> {
    let target = match target.canonicalize() {
        Ok(path) => path,
        Err(error) if error.kind() == io::ErrorKind::NotFound => library.media_dir.canonicalize()?.join(name),
        Err(error) => return Err(error).context("resolve the OpenRouter WAV"),
    };
    Ok(!Library::read_songs(connection)?.iter().any(|song| song_references_media(library, song, &target, name)))
}

/// A not-yet-published file cannot have a resolved alias. Check references
/// by filename without decoding unrelated song rows or touching their files.
fn unowned_new_media_name(connection: &Connection, name: &str) -> Result<bool> {
    // A JSON string may escape part of the ASCII basename with \u. Retain
    // those rows as candidates even if the raw text has no direct match.
    let mut statement = connection.prepare(
        "SELECT audio_path FROM songs WHERE instr(lower(audio_path), ?1) > 0
         UNION ALL
         SELECT field.atom FROM songs, json_tree(
             CASE WHEN (instr(lower(songs.metadata_json), ?1) > 0
                        OR instr(songs.metadata_json, char(92) || 'u') > 0)
                       AND json_valid(songs.metadata_json)
                  THEN songs.metadata_json ELSE 'null' END
         ) AS field
         WHERE field.type = 'text' AND instr(lower(field.atom), ?1) > 0",
    )?;
    let candidates = statement.query_map([name.to_ascii_lowercase()], |row| row.get::<_, String>(0))?;
    for candidate in candidates {
        if Path::new(&candidate?).file_name().is_some_and(|filename| filename.eq_ignore_ascii_case(name)) {
            return Ok(false);
        }
    }
    Ok(true)
}

fn openrouter_song(manifest: Manifest, id: String, path: &Path) -> Song {
    let now = now();
    let summary = manifest.summary;
    Song {
        id,
        title: summary.title,
        audio_path: Some(path.display().to_string()),
        caption: summary.caption,
        lyrics: summary.lyrics,
        metadata: json!({ "job_id": summary.job_id, "duration_seconds": summary.duration_seconds, "cover_prompt": manifest.cover_prompt }),
        generation_settings: manifest.generation_settings,
        engine_id: "openrouter".into(),
        profile_id: None,
        replay_request: None,
        audio_codes: None,
        source: "openrouter_generation".into(),
        created_at: now.clone(),
        updated_at: now,
    }
}

impl Library {
    /// Stage a complete response without needing to write the library database.
    pub(crate) fn stage_paid(&self, root: &Path, job_id: &str, input: &GeneratedSongInput, playlist: Option<&str>) -> Result<()> {
        song_id(job_id)?;
        let expected = manifest(input, job_id, playlist)?;
        let encoded = serde_json::to_vec(&expected).context("encode the OpenRouter recovery manifest")?;
        anyhow::ensure!(encoded.len() <= MAX_MANIFEST, "the OpenRouter recovery manifest is too large");
        fs::create_dir_all(root).context("create the OpenRouter recovery directory")?;
        let _lock = lock_spool(root)?.context("the OpenRouter recovery directory disappeared")?;
        let path = package(root, job_id);
        if package_metadata(&path)?.is_some() {
            let (existing, _) = read_package(&path, job_id)?;
            anyhow::ensure!(existing == expected, "this OpenRouter job already has a different saved result");
            return Ok(());
        }
        publish_new(&path, |file| {
            file.write_all(MAGIC)?;
            file.write_all(&(encoded.len() as u32).to_be_bytes())?;
            file.write_all(&encoded)?;
            file.write_all(&input.audio)
        }).context("stage the paid OpenRouter response")
    }

    pub(crate) fn pending_paid(&self, root: &Path) -> Result<Vec<PaidSummary>> {
        let Some(_lock) = lock_spool(root)? else { return Ok(Vec::new()) };
        let connection = self.connection.lock().unwrap();
        let mut summaries = Vec::new();
        for entry in fs::read_dir(root).context("list saved OpenRouter results")? {
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            let Some(job) = path.file_stem().and_then(|stem| stem.to_str()).filter(|job| song_id(job).is_ok()) else { continue };
            if path.extension().is_none_or(|extension| extension != "paid") {
                continue;
            }
            if receipt(&connection, job)?.is_some() {
                cleanup_after_commit(&package(root, job));
                continue;
            }
            match read_manifest(&path, job) {
                Ok((manifest, _)) => summaries.push(manifest.summary),
                Err(error) => eprintln!("[ERROR] unreadable OpenRouter recovery package {job}: {error}"),
            }
        }
        summaries.sort_by(|first, second| second.job_id.cmp(&first.job_id));
        Ok(summaries)
    }

    pub(crate) fn paid_audio(&self, root: &Path, job_id: &str) -> Result<Vec<u8>> {
        song_id(job_id)?;
        let Some(_lock) = lock_spool(root)? else { return Err(PaidRecoveryError::NotFound.into()) };
        if receipt(&self.connection.lock().unwrap(), job_id)?.is_some() {
            return Err(PaidRecoveryError::NotFound.into());
        }
        let (_, audio) = read_package(&package(root, job_id), job_id)?;
        Ok(audio)
    }

    /// The receipt outlives the row. Discarding a pending spool never deletes,
    /// edits or resurrects a library song.
    pub(crate) fn discard_paid(&self, root: &Path, job_id: &str) -> Result<bool> {
        let expected_id = song_id(job_id)?;
        let Some(_lock) = lock_spool(root)? else { return Ok(false) };
        let mut connection = self.connection.lock().unwrap();
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if receipt(&transaction, job_id)?.is_some() {
            return Ok(false);
        }
        let path = package(root, job_id);
        if package_metadata(&path)?.is_none() {
            return Ok(false);
        }
        let marker = publication(root, job_id);
        if let Some(identity) = saved_identity(&marker) {
            let name = format!("{expected_id}.wav");
            let target = self.media_dir.join(&name);
            if Self::read_song(&transaction, expected_id)?.is_none()
                && proved_orphan(&path, job_id, &target, &identity)
                && canonical_unowned_media(self, &transaction, &target, &name)?
            {
                // Recheck after inspecting the database and immediately before
                // touching the name. The spool and write transaction still
                // exclude other library operations that could claim it.
                if package_metadata(&target).is_ok_and(|metadata| metadata.is_some())
                    && File::open(&target).ok().and_then(|file| file_identity(&file)).as_ref() == Some(&identity)
                {
                    fs::remove_file(&target).context("remove the uncommitted OpenRouter WAV")?;
                }
            }
        }
        fs::remove_file(path).context("discard the saved OpenRouter result")?;
        cleanup_after_commit(&marker);
        Ok(true)
    }

    /// Publish local bytes only. A stable media filename and a receipt in the
    /// song's transaction cover crashes on either side of the SQLite commit.
    /// The boolean is true only for the transaction that inserted the song.
    pub(crate) fn recover_paid(&self, root: &Path, job_id: &str) -> Result<(ImportedSong, bool)> {
        let expected_id = song_id(job_id)?;
        let _lock = lock_spool(root)?;
        let path = package(root, job_id);
        let mut connection = self.connection.lock().unwrap();
        if let Some(id) = receipt(&connection, job_id)? {
            let song = Self::read_song(&connection, &id)?;
            drop(connection);
            cleanup_after_commit(&publication(root, job_id));
            cleanup_after_commit(&path);
            let song = song.filter(|song| !is_trashed(song)).ok_or(PaidRecoveryError::Removed)?;
            let audio = self.media_path_for_song(&song).context("the previously imported OpenRouter WAV is not available")?;
            let audio_filename = audio.file_name().and_then(|name| name.to_str()).context("the OpenRouter media filename is not readable")?.to_owned();
            return Ok((ImportedSong { song, audio_filename }, false));
        }

        let (manifest, audio) = read_package(&path, job_id)?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        anyhow::ensure!(Self::read_song(&transaction, expected_id)?.is_none(), "the OpenRouter song id is already in use");
        fs::create_dir_all(&self.media_dir).context("create the OpenRouter library media directory")?;
        let audio_filename = format!("{expected_id}.wav");
        let target = self.media_dir.join(&audio_filename);
        let existing = package_metadata(&target)?;
        let unowned = if existing.is_some() {
            canonical_unowned_media(self, &transaction, &target, &audio_filename)?
        } else {
            unowned_new_media_name(&transaction, &audio_filename)?
        };
        anyhow::ensure!(unowned, "the recovery media filename is already used by another library song");
        if let Some(existing) = existing {
            // A crash can leave the final WAV before its SQLite commit. Only
            // reuse the exact result; never overwrite an unexpected file.
            anyhow::ensure!(existing.len() == manifest.audio_bytes
                && matches_audio(File::open(&target).context("read the already published OpenRouter WAV")?, &manifest)?,
                "the recovery media filename holds a different WAV");
        } else {
            publish_new_recorded(&target, |file| file.write_all(&audio), |file| record_publication(root, job_id, file))
                .context("publish the OpenRouter library WAV")?;
        }

        let playlist = manifest.summary.playlist_id.clone();
        let song = openrouter_song(manifest, expected_id.into(), &target);
        Self::write_song(&transaction, &song).context("store the recovered OpenRouter song")?;
        transaction.execute("INSERT INTO openrouter_paid_results(job_id,song_id) VALUES(?1,?2)", params![job_id, song.id])
            .context("save the OpenRouter recovery receipt")?;
        if let Some(playlist) = playlist {
            let added = transaction.execute(
                "INSERT INTO playlist_songs(playlist_id,song_id,position)
                 SELECT id,?2,COALESCE((SELECT MAX(position)+1 FROM playlist_songs WHERE playlist_id=?1),0)
                 FROM playlists WHERE id=?1",
                params![playlist, song.id],
            ).context("add the recovered OpenRouter song to its playlist")?;
            if added > 0 {
                transaction.execute("UPDATE playlists SET updated_at=?2 WHERE id=?1", params![playlist, now()])?;
            }
        }
        transaction.commit().context("commit the recovered OpenRouter song")?;
        drop(connection);
        cleanup_after_commit(&publication(root, job_id));
        cleanup_after_commit(&path);
        crate::mcp::announce("library");
        Ok((ImportedSong { song, audio_filename }, true))
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::PlaylistInput;

    struct Fixture {
        directory: tempfile::TempDir,
        job: String,
    }

    impl Fixture {
        fn new() -> Self {
            Self { directory: tempfile::tempdir().unwrap(), job: format!("openrouter-{}", Uuid::now_v7()) }
        }

        fn open(&self) -> Library {
            Library::open_at(self.directory.path().join("studio.sqlite"), self.directory.path().join("media")).unwrap()
        }

        fn root(&self) -> PathBuf {
            self.directory.path().join("paid")
        }

        fn package(&self) -> PathBuf {
            package(&self.root(), &self.job)
        }
    }

    fn take() -> GeneratedSongInput {
        let mut wav = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(&mut wav, hound::WavSpec {
            channels: 1, sample_rate: 8_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int,
        }).unwrap();
        writer.write_sample(10_i16).unwrap();
        writer.write_sample(-10_i16).unwrap();
        writer.finalize().unwrap();
        GeneratedSongInput {
            title: Some("  Песня  ".into()),
            metadata: json!({ "cover_prompt": "city lights", "unrelated": "do not store" }),
            caption: "lo-fi".into(),
            lyrics: "some lyrics".into(),
            generation_settings: json!({
                "model": "fixture/music",
                "model_name": "Fixture",
                "api_key": "fake-secret",
                "request": { "seed": 42, "openrouter": { "seed": 77, "temperature": 0.5, "extra": "fake-secret" },
                             "parameters": { "authorization": "fake-secret" } }
            }),
            replay_request: Some(json!({ "authorization": "fake-secret" })),
            audio_codes: None,
            engine_id: "openrouter".into(),
            profile_id: None,
            source: "openrouter_generation".into(),
            audio_extension: "wav",
            audio: wav.into_inner(),
        }
    }

    #[test]
    fn truncated_wavs_and_interrupted_packages_are_not_recoverable() {
        let fixture = Fixture::new();
        let library = fixture.open();
        let root = fixture.root();
        let take = take();
        let mut short = take.clone();
        short.audio.pop();
        assert!(library.stage_paid(&root, &fixture.job, &short, None).is_err());
        assert!(!fixture.package().exists());

        library.stage_paid(&root, &fixture.job, &take, None).unwrap();
        let file = OpenOptions::new().write(true).open(fixture.package()).unwrap();
        file.set_len(file.metadata().unwrap().len() - 1).unwrap();
        drop(file);
        fs::write(root.join(format!("{}.paid.part", fixture.job)), &take.audio).unwrap();
        assert!(library.pending_paid(&root).unwrap().is_empty());
        assert!(library.paid_audio(&root, &fixture.job).is_err());
        assert!(library.recover_paid(&root, &fixture.job).is_err());
        assert!(library.list_songs().unwrap().is_empty());
        assert!(library.stage_paid(&root, "../another-job", &take, None).unwrap_err().is::<PaidRecoveryError>());
    }

    #[test]
    fn staging_is_immutable_and_keeps_only_local_import_provenance() {
        let fixture = Fixture::new();
        let library = fixture.open();
        let root = fixture.root();
        let take = take();
        library.stage_paid(&root, &fixture.job, &take, None).unwrap();
        library.stage_paid(&root, &fixture.job, &take, None).unwrap();

        let mut changed = take.clone();
        *changed.audio.last_mut().unwrap() ^= 1;
        assert!(library.stage_paid(&root, &fixture.job, &changed, None).is_err());
        assert_eq!(library.paid_audio(&root, &fixture.job).unwrap(), take.audio);
        let (saved, _) = read_manifest(&fixture.package(), &fixture.job).unwrap();
        assert_eq!(saved.summary.title, "Песня");
        assert_eq!(saved.summary.duration_seconds, 2.0 / 8_000.0);
        assert_eq!(saved.cover_prompt.as_deref(), Some("city lights"));
        assert_eq!(saved.generation_settings, json!({
            "model": "fixture/music", "model_name": "Fixture", "request": { "seed": 42, "openrouter": { "seed": 77, "temperature": 0.5 } },
        }));
        let mut packet = fs::read(fixture.package()).unwrap();
        assert!(!packet.windows(b"fake-secret".len()).any(|bytes| bytes == b"fake-secret"));
        *packet.last_mut().unwrap() ^= 1;
        fs::write(fixture.package(), packet).unwrap();
        assert!(library.paid_audio(&root, &fixture.job).unwrap_err().to_string().contains("integrity"));
        assert!(library.recover_paid(&root, &fixture.job).is_err());
        assert!(library.list_songs().unwrap().is_empty());
    }

    #[test]
    fn no_clobber_rename_keeps_the_existing_file_and_pending_response() {
        let fixture = Fixture::new();
        let library = fixture.open();
        let root = fixture.root();
        let take = take();
        let target = library.media_dir.join(format!("{}.wav", song_id(&fixture.job).unwrap()));
        library.stage_paid(&root, &fixture.job, &take, None).unwrap();
        fs::create_dir_all(&library.media_dir).unwrap();
        fs::write(&target, b"another file").unwrap();
        assert!(publish_new(&target, |file| file.write_all(&take.audio)).unwrap_err().to_string().contains("rename"));
        assert!(library.recover_paid(&root, &fixture.job).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"another file");
        assert!(library.list_songs().unwrap().is_empty());
        assert_eq!(library.paid_audio(&root, &fixture.job).unwrap(), take.audio);

        fs::remove_file(&target).unwrap();
        assert_eq!(library.recover_paid(&root, &fixture.job).unwrap().0.song.id, song_id(&fixture.job).unwrap());
        assert_eq!(fs::read(target).unwrap(), take.audio);
    }

    #[test]
    fn sqlite_write_failure_leaves_a_locally_recoverable_wav_across_restart() {
        let fixture = Fixture::new();
        let library = fixture.open();
        let root = fixture.root();
        let take = take();
        library.connection.lock().unwrap().execute_batch(
            "CREATE TRIGGER refuse_song BEFORE INSERT ON songs BEGIN SELECT RAISE(ABORT, 'fixture refused write'); END;"
        ).unwrap();
        library.stage_paid(&root, &fixture.job, &take, None).unwrap();
        assert!(library.recover_paid(&root, &fixture.job).unwrap_err().to_string().contains("store the recovered"));
        assert_eq!(library.pending_paid(&root).unwrap().len(), 1);
        assert!(library.list_songs().unwrap().is_empty());
        let published = library.media_dir.join(format!("{}.wav", song_id(&fixture.job).unwrap()));
        assert_eq!(fs::read(&published).unwrap(), take.audio);
        drop(library);

        let reopened = fixture.open();
        reopened.connection.lock().unwrap().execute_batch("DROP TRIGGER refuse_song;").unwrap();
        let (recovered, inserted) = reopened.recover_paid(&root, &fixture.job).unwrap();
        assert!(inserted);
        assert_eq!(fs::read(reopened.media_path_for_song(&recovered.song).unwrap()).unwrap(), take.audio);
        assert_eq!(reopened.list_songs().unwrap().len(), 1);
        assert!(!fixture.package().exists());
    }

    #[test]
    fn simultaneous_retries_and_a_leftover_package_return_the_same_unmodified_song() {
        let fixture = Fixture::new();
        let library = fixture.open();
        let root = fixture.root();
        let take = take();
        let playlist = library.create_playlist(PlaylistInput { name: "Songs".into(), description: None, song_ids: Vec::new() }).unwrap();
        library.stage_paid(&root, &fixture.job, &take, Some(&playlist.id)).unwrap();
        let leftover = fs::read(fixture.package()).unwrap();
        let other = fixture.open();
        let barrier = std::sync::Barrier::new(2);
        let ((first, first_inserted), (second, second_inserted)) = std::thread::scope(|thread| {
            let first = thread.spawn(|| {
                barrier.wait();
                library.recover_paid(&root, &fixture.job).unwrap()
            });
            barrier.wait();
            let second = other.recover_paid(&root, &fixture.job).unwrap();
            (first.join().unwrap(), second)
        });
        assert_ne!(first_inserted, second_inserted, "only the transaction that inserted may run post-import hooks");
        assert_eq!(first.song.id, second.song.id);
        assert_eq!(library.get_playlist(&playlist.id).unwrap().unwrap().song_ids, [first.song.id.clone()]);
        library.rename_song(&first.song.id, "My edit").unwrap().unwrap();
        fs::write(fixture.package(), &leftover).unwrap(); // crash after COMMIT, before removing the package
        drop(library);
        drop(other);

        let reopened = fixture.open();
        assert!(reopened.pending_paid(&root).unwrap().is_empty());
        assert!(!reopened.discard_paid(&root, &fixture.job).unwrap());
        let (retry, inserted) = reopened.recover_paid(&root, &fixture.job).unwrap();
        assert!(!inserted);
        assert_eq!(retry.song.id, first.song.id);
        assert_eq!(retry.song.title, "My edit");
        assert_eq!(reopened.list_songs().unwrap().len(), 1);
        assert!(!fixture.package().exists());

        reopened.set_song_trashed(&retry.song.id, true, None).unwrap();
        reopened.purge_trashed_song(&retry.song.id, |_, _| Ok(())).unwrap();
        fs::write(fixture.package(), leftover).unwrap();
        let error = reopened.recover_paid(&root, &fixture.job).unwrap_err();
        assert_eq!(error.downcast_ref::<PaidRecoveryError>(), Some(&PaidRecoveryError::Removed));
        assert!(reopened.get_song(&retry.song.id).unwrap().is_none());
    }

    #[test]
    fn discard_only_drops_a_pending_result() {
        let fixture = Fixture::new();
        let library = fixture.open();
        let root = fixture.root();
        let take = take();
        library.stage_paid(&root, &fixture.job, &take, None).unwrap();
        assert!(library.discard_paid(&root, &fixture.job).unwrap());
        assert!(!library.discard_paid(&root, &fixture.job).unwrap());
        assert!(library.recover_paid(&root, &fixture.job).unwrap_err().is::<PaidRecoveryError>());
        assert!(library.list_songs().unwrap().is_empty());
    }

    #[test]
    fn listing_cleans_committed_packages_even_after_the_song_is_deleted() {
        let fixture = Fixture::new();
        let library = fixture.open();
        let root = fixture.root();
        let neighbor = format!("openrouter-{}", Uuid::now_v7());
        let take = take();
        library.stage_paid(&root, &neighbor, &take, None).unwrap();
        library.stage_paid(&root, &fixture.job, &take, None).unwrap();
        let saved = fs::read(fixture.package()).unwrap();
        let song = library.recover_paid(&root, &fixture.job).unwrap().0.song;
        let wav = library.media_path_for_song(&song).unwrap();
        fs::write(fixture.package(), &saved).unwrap();
        for _ in 0..2 {
            assert_eq!(library.pending_paid(&root).unwrap().iter().map(|job| job.job_id.as_str()).collect::<Vec<_>>(), [neighbor.as_str()]);
            assert!(!fixture.package().exists());
            assert_eq!(fs::read(&wav).unwrap(), take.audio);
        }
        library.set_song_trashed(&song.id, true, None).unwrap();
        library.purge_trashed_song(&song.id, |_, _| Ok(())).unwrap();
        fs::write(fixture.package(), saved).unwrap();
        assert_eq!(library.pending_paid(&root).unwrap()[0].job_id, neighbor);
        assert!(!fixture.package().exists());
        assert!(library.get_song(&song.id).unwrap().is_none());
        assert!(!library.discard_paid(&root, &fixture.job).unwrap());
    }

    #[test]
    fn discard_removes_only_its_own_rolled_back_wav() {
        for replacement in [None, Some(false), Some(true)] {
            let fixture = Fixture::new();
            let library = fixture.open();
            let root = fixture.root();
            let take = take();
            let target = library.media_dir.join(format!("{}.wav", song_id(&fixture.job).unwrap()));
            library.stage_paid(&root, &fixture.job, &take, None).unwrap();
            library.connection.lock().unwrap().execute_batch(
                "CREATE TRIGGER refuse_song BEFORE INSERT ON songs BEGIN SELECT RAISE(ABORT, 'fixture refused write'); END;"
            ).unwrap();
            assert!(library.recover_paid(&root, &fixture.job).unwrap_err().to_string().contains("store the recovered"));
            let marker = publication(&root, &fixture.job);
            let proved = saved_identity(&marker).is_some();
            let mut expected = take.audio;
            if let Some(identical) = replacement {
                // Keep the old inode alive, so the replacement cannot reuse it.
                fs::rename(&target, library.media_dir.join("unrelated-backup.wav")).unwrap();
                if !identical { *expected.last_mut().unwrap() ^= 1; }
                fs::write(&target, &expected).unwrap();
            }
            assert!(library.discard_paid(&root, &fixture.job).unwrap());
            assert!(!library.discard_paid(&root, &fixture.job).unwrap());
            assert!(!marker.exists());
            if replacement.is_some() || !proved {
                assert_eq!(fs::read(&target).unwrap(), expected);
            } else {
                assert!(!target.exists());
            }
        }
    }

    #[test]
    fn a_fresh_target_skips_unrelated_rows_without_deserializing_songs() {
        let fixture = Fixture::new();
        let library = fixture.open();
        let root = fixture.root();
        let take = take();
        library.stage_paid(&root, &fixture.job, &take, None).unwrap();
        let name = format!("{}.wav", song_id(&fixture.job).unwrap());
        {
            let connection = library.connection.lock().unwrap();
            for index in 0..48 {
                let unrelated = library.media_dir.join(format!("unrelated-{index}.wav"));
                let owner = openrouter_song(manifest(&take, &fixture.job, None).unwrap(), Uuid::now_v7().to_string(), &unrelated);
                Library::write_song(&connection, &owner).unwrap();
            }
            // The full-song reader would reject an unrelated BLOB title.
            connection.execute("UPDATE songs SET title=X'01'", []).unwrap();
            assert!(Library::read_songs(&connection).is_err());
        }
        assert!(!library.media_dir.join(&name).exists());
        let (imported, inserted) = library.recover_paid(&root, &fixture.job).unwrap();
        assert!(inserted);
        assert_eq!(imported.audio_filename, name);
        assert_eq!(fs::read(library.media_dir.join(name)).unwrap(), take.audio);
    }

    #[test]
    fn an_absent_wav_can_be_owned_through_audio_path_or_escaped_metadata() {
        let fixture = Fixture::new();
        let library = fixture.open();
        let root = fixture.root();
        let take = take();
        library.stage_paid(&root, &fixture.job, &take, None).unwrap();
        let name = format!("{}.wav", song_id(&fixture.job).unwrap());
        let target = library.media_dir.join(&name);
        let owner = openrouter_song(manifest(&take, &fixture.job, None).unwrap(), Uuid::now_v7().to_string(),
            &library.media_dir.join(name.to_ascii_uppercase()));
        Library::write_song(&library.connection.lock().unwrap(), &owner).unwrap();
        assert!(library.recover_paid(&root, &fixture.job).unwrap_err().to_string().contains("another library song"));
        assert!(!target.exists());

        // Check decoded metadata atoms even if the entire filename is escaped
        // and never appears in the SQLite column's raw string.
        let escaped = name.chars().map(|c| format!("\\u{:04x}", c as u32)).collect::<String>();
        let metadata = format!(r#"{{"audio_versions":[{{"file":"old/{escaped}"}}]}}"#);
        library.connection.lock().unwrap().execute(
            "UPDATE songs SET audio_path=NULL, metadata_json=?1 WHERE id=?2",
            params![metadata, owner.id],
        ).unwrap();
        assert!(library.recover_paid(&root, &fixture.job).unwrap_err().to_string().contains("another library song"));
        assert!(!target.exists());
        assert_eq!(library.paid_audio(&root, &fixture.job).unwrap(), take.audio);
    }

    #[cfg(unix)]
    #[test]
    fn an_existing_wav_cannot_be_claimed_through_another_songs_alias() {
        let fixture = Fixture::new();
        let library = fixture.open();
        let root = fixture.root();
        let take = take();
        library.stage_paid(&root, &fixture.job, &take, None).unwrap();
        fs::create_dir_all(&library.media_dir).unwrap();
        let name = format!("{}.wav", song_id(&fixture.job).unwrap());
        let target = library.media_dir.join(&name);
        fs::write(&target, &take.audio).unwrap();
        let alias = library.media_dir.join("alias.wav");
        std::os::unix::fs::symlink(&target, &alias).unwrap();
        let owner = openrouter_song(manifest(&take, &fixture.job, None).unwrap(), Uuid::now_v7().to_string(), &alias);
        Library::write_song(&library.connection.lock().unwrap(), &owner).unwrap();
        assert!(library.recover_paid(&root, &fixture.job).unwrap_err().to_string().contains("another library song"));
        assert_eq!(fs::read(&target).unwrap(), take.audio);
        assert_eq!(library.paid_audio(&root, &fixture.job).unwrap(), take.audio);
    }

    #[test]
    fn a_trashed_version_claims_the_wav_even_under_another_song_id() {
        let fixture = Fixture::new();
        let library = fixture.open();
        let root = fixture.root();
        let take = take();
        library.stage_paid(&root, &fixture.job, &take, None).unwrap();
        library.connection.lock().unwrap().execute_batch(
            "CREATE TRIGGER refuse_song BEFORE INSERT ON songs BEGIN SELECT RAISE(ABORT, 'fixture refused write'); END;"
        ).unwrap();
        assert!(library.recover_paid(&root, &fixture.job).is_err());
        let name = format!("{}.wav", song_id(&fixture.job).unwrap());
        let target = library.media_dir.join(&name);
        let mut owner = openrouter_song(manifest(&take, &fixture.job, None).unwrap(), Uuid::now_v7().to_string(), &target);
        owner.audio_path = None;
        owner.metadata = json!({ "deleted_at": "100", "audio_versions": [{ "id": "alternate", "file": name }] });
        {
            let connection = library.connection.lock().unwrap();
            connection.execute_batch("DROP TRIGGER refuse_song;").unwrap();
            Library::write_song(&connection, &owner).unwrap();
        }
        assert!(library.recover_paid(&root, &fixture.job).unwrap_err().to_string().contains("another library song"));
        assert!(library.discard_paid(&root, &fixture.job).unwrap());
        assert_eq!(fs::read(target).unwrap(), take.audio);
        assert_eq!(library.trashed_songs().unwrap()[0].id, owner.id);
    }

    #[test]
    fn racing_recovery_and_discard_leave_one_consistent_result_after_reopening() {
        let fixture = Fixture::new();
        let library = fixture.open();
        let other = fixture.open();
        let root = fixture.root();
        let take = take();
        let neighbor = format!("openrouter-{}", Uuid::now_v7());
        library.stage_paid(&root, &fixture.job, &take, None).unwrap();
        library.stage_paid(&root, &neighbor, &take, None).unwrap();
        let barrier = std::sync::Barrier::new(2);
        let (recovered, discarded) = std::thread::scope(|threads| {
            let recover = threads.spawn(|| {
                barrier.wait();
                library.recover_paid(&root, &fixture.job)
            });
            barrier.wait();
            let discarded = other.discard_paid(&root, &fixture.job).unwrap();
            (recover.join().unwrap(), discarded)
        });
        let target = library.media_dir.join(format!("{}.wav", song_id(&fixture.job).unwrap()));
        drop(library);
        drop(other);
        let reopened = fixture.open();
        assert_eq!(reopened.pending_paid(&root).unwrap()[0].job_id, neighbor);
        assert_eq!(reopened.paid_audio(&root, &neighbor).unwrap(), take.audio);
        let committed = receipt(&reopened.connection.lock().unwrap(), &fixture.job).unwrap();
        if discarded {
            assert_eq!(recovered.unwrap_err().downcast_ref::<PaidRecoveryError>(), Some(&PaidRecoveryError::NotFound));
            assert!(committed.is_none());
            assert!(!target.exists());
            assert!(reopened.list_songs().unwrap().is_empty());
        } else {
            let (imported, inserted) = recovered.unwrap();
            assert!(inserted);
            let song = imported.song;
            assert_eq!(committed.as_deref(), Some(song.id.as_str()));
            assert_eq!(fs::read(target).unwrap(), take.audio);
            assert_eq!(reopened.list_songs().unwrap().len(), 1);
        }
        assert!(!fixture.package().exists());
    }
}
