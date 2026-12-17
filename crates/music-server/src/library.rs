use std::{env, fs, path::{Path, PathBuf}, sync::{Arc, Mutex}};

use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

mod openrouter_recovery;
pub(crate) use openrouter_recovery::{PaidRecoveryError, PaidSummary};

#[derive(Clone)]
pub struct Library { connection: Arc<Mutex<Connection>>, media_dir: PathBuf }
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Song { pub id:String, pub title:String, pub audio_path:Option<String>, pub caption:String, pub lyrics:String, pub metadata:serde_json::Value, pub generation_settings:serde_json::Value, pub engine_id:String, pub profile_id:Option<String>, pub replay_request:Option<serde_json::Value>, pub audio_codes:Option<serde_json::Value>, pub source:String, pub created_at:String, pub updated_at:String }

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct SongReaction {
    pub liked: bool,
    pub liked_at: Option<String>,
    pub rating: Option<u8>,
    pub revision: Option<String>,
}

#[derive(Debug)]
pub(super) struct ReactionConflict(pub SongReaction);

impl std::fmt::Display for ReactionConflict {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Song reaction changed")
    }
}

impl std::error::Error for ReactionConflict {}

#[derive(Debug)]
pub(super) struct SongLyricsConflict;

impl std::fmt::Display for SongLyricsConflict {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Song lyrics changed")
    }
}

impl std::error::Error for SongLyricsConflict {}

#[derive(Debug)]
pub(super) struct InvalidReactionTimestamp;

impl std::fmt::Display for InvalidReactionTimestamp {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("liked_at must be Unix epoch seconds, RFC3339, a YYYY-MM-DD date, or the timestamp removed by Unlike")
    }
}

impl std::error::Error for InvalidReactionTimestamp {}

const UNDO_LIKED_AT: &str = "reaction_undo_liked_at";

#[derive(Debug, Clone, Deserialize)]
pub struct SongInput { pub title:String, pub audio_path:Option<String>, #[serde(default)] pub caption:String, #[serde(default)] pub lyrics:String, #[serde(default)] pub metadata:serde_json::Value, #[serde(default)] pub generation_settings:serde_json::Value, pub engine_id:String, pub profile_id:Option<String>, pub replay_request:Option<serde_json::Value>, pub audio_codes:Option<serde_json::Value>, #[serde(default="manual_source")] pub source:String }
#[derive(Debug, Clone)]
pub struct GeneratedSongInput { pub title:Option<String>, pub metadata:serde_json::Value, pub caption:String, pub lyrics:String, pub generation_settings:serde_json::Value, pub replay_request:Option<serde_json::Value>, pub audio_codes:Option<serde_json::Value>, pub engine_id:String, pub profile_id:Option<String>, pub source:String, pub audio_extension:&'static str, pub audio:Vec<u8> }
#[derive(Debug, Clone)]
pub struct AudioImportInput { pub title:String, pub caption:String, pub lyrics:String, pub metadata:serde_json::Value, pub generation_settings:serde_json::Value, pub engine_id:String, pub profile_id:Option<String>, pub source:String, pub audio_extension:String, pub audio:Vec<u8> }
#[derive(Debug, Clone, Serialize)]
pub struct ImportedSong { pub song: Song, pub audio_filename: String }
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Playlist {
 pub id:String,
 pub name:String,
 pub description:Option<String>,
 pub song_ids:Vec<String>,
 #[serde(default, skip_serializing_if = "Option::is_none")]
 pub preferred_song_id:Option<String>,
 pub created_at:String,
 pub updated_at:String,
}

pub struct PreferredTake {
 pub song: Song,
 pub changed: bool,
}

pub enum PreferredTakeSelection {
 Selected(PreferredTake),
 PlaylistNotFound,
 NotPlayableMember,
}
/// A line of the studio's journal: a change an agent made - what was done, to what
/// kind of thing and its name, put into words by the window in its language - or a
/// message the studio showed, with its tone.
/// How many of the latest journal lines are kept, and read.
pub const JOURNAL_KEPT:i64=500;
#[derive(Debug, Clone, Serialize, Deserialize)] pub struct JournalEntry { #[serde(default)] pub id:i64, #[serde(default)] pub at:String, pub source:String, #[serde(default)] pub tone:String, #[serde(default)] pub verb:String, #[serde(default)] pub kind:String, #[serde(default)] pub target:String, #[serde(default)] pub text:String }
/// Albums share playlist storage but use either the original album marker
/// or the new collection envelope with cover artwork.
pub(crate) fn is_album_description(value:Option<&str>)->bool{
 let Some(raw)=value else{return false};
 if raw.starts_with("[YuE2-Studio:album:v1]\n"){return true;}
 raw.strip_prefix("[YuE2-Studio:collection:v2]\n")
  .and_then(|json|serde_json::from_str::<serde_json::Value>(json).ok())
  .and_then(|document|document.get("kind").and_then(serde_json::Value::as_str).map(|kind|kind=="album"))
  .unwrap_or(false)
}
#[derive(Debug, Clone, Deserialize)] pub struct PlaylistInput { pub name:String, pub description:Option<String>, #[serde(default)] pub song_ids:Vec<String> }
fn manual_source()->String{"manual".into()}

/// Playable length measured from the audio itself.
///
/// The engine's replay request is sparse вЂ” a 60-second track omits the
/// `duration` field because 60 is the default вЂ” so the only dependable source
/// for a library row is the rendered file. WAV is read from its header; an MP3
/// the studio rendered at a declared constant bitrate from that bitrate; any
/// other file, an imported MP3 among them, from its own frames and headers.
pub fn audio_duration_seconds(audio:&[u8],extension:&str,declared_bitrate_kbps:Option<u32>)->Option<f64>{
 match (extension,declared_bitrate_kbps){
  ("wav",_)=>{
   if audio.len()<44||&audio[0..4]!=b"RIFF"||&audio[8..12]!=b"WAVE"{return None}
   let fmt=audio.windows(4).position(|w|w==b"fmt ")?;
   let channels=u16::from_le_bytes(audio.get(fmt+10..fmt+12)?.try_into().ok()?) as f64;
   let rate=u32::from_le_bytes(audio.get(fmt+12..fmt+16)?.try_into().ok()?) as f64;
   let bits=u16::from_le_bytes(audio.get(fmt+22..fmt+24)?.try_into().ok()?) as f64;
   let data=audio.windows(4).position(|w|w==b"data")?;
   let payload=u32::from_le_bytes(audio.get(data+4..data+8)?.try_into().ok()?) as f64;
   let bytes_per_second=rate*channels*(bits/8.0);
   (bytes_per_second>0.0).then(||payload/bytes_per_second)
  }
  ("mp3",Some(kbps))=>{
   let bitrate=kbps as f64*1000.0;
   (bitrate>0.0).then(||(audio.len() as f64*8.0)/bitrate)
  }
  _=>{
   use lofty::file::AudioFile;
   let file=lofty::probe::Probe::new(std::io::Cursor::new(audio)).guess_file_type().ok()?.read().ok()?;
   let seconds=file.properties().duration().as_secs_f64();
   (seconds>0.0).then_some(seconds)
  }
 }
}

/// A caption is a full style prompt, not a song name. Without an explicit
/// title the library shows a readable fragment instead of the whole prompt.
/// A caption written for this model is a labelled document, so its first line
/// is a section heading - "Global Metadata" - which makes a useless title. Skip
/// the headings and take the first line that actually describes the music.
const CAPTION_HEADINGS:[&str;5]=["global metadata","vocal details","arrangement","basic attributes","instrument lifecycle description"];
/// "bpm is 118" and "key is F# minor" describe the music but read terribly as a
/// name, so the title skips past them to the first descriptive phrase.
const CAPTION_ATTRIBUTES:[&str;5]=["bpm is","key is","scale is","tempo is","time signature"];
fn generated_title(caption:&str)->String{
 let first=caption.split(['\n','.',';']).map(str::trim)
  .find(|part|{
   let lowered=part.to_ascii_lowercase();
   !part.is_empty()
    && !CAPTION_HEADINGS.iter().any(|heading|lowered.starts_with(heading))
    && !CAPTION_ATTRIBUTES.iter().any(|attribute|lowered.contains(attribute))
  })
  .unwrap_or("Untitled track");
 let mut title=String::new();
 for word in first.split_whitespace(){
  if !title.is_empty() && title.chars().count()+1+word.chars().count()>48 {break}
  if !title.is_empty(){title.push(' ')}
  title.push_str(word);
 }
 if title.is_empty(){"Untitled track".into()}else{title}
}

/// What an image actually is, read off its first bytes.
///
/// Every picture format announces itself: a claim in a header or a filename is
/// a claim, this is the fact.
pub fn sniff_image_type(image:&[u8])->Option<&'static str>{
 if image.starts_with(&[0xFF,0xD8,0xFF]){return Some("image/jpeg")}
 if image.starts_with(&[0x89,b'P',b'N',b'G',0x0D,0x0A,0x1A,0x0A]){return Some("image/png")}
 if image.len()>=12&&&image[..4]==b"RIFF"&&&image[8..12]==b"WEBP"{return Some("image/webp")}
 None
}

#[cfg(test)]
mod image_type_tests {
    #[test]
    fn every_format_is_recognised_by_its_own_bytes() {
        assert_eq!(super::sniff_image_type(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("image/jpeg"));
        assert_eq!(super::sniff_image_type(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]), Some("image/png"));
        let mut webp = b"RIFF0000WEBP".to_vec();
        webp.extend_from_slice(b"VP8 ");
        assert_eq!(super::sniff_image_type(&webp), Some("image/webp"));
        assert_eq!(super::sniff_image_type(b"not a picture"), None);
    }
}

fn media_error(stage: &str, error: &std::io::Error) -> String {
    use std::io::ErrorKind;
    let reason = match error.kind() {
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded => "disk full",
        _ if sharing_conflict(error) => "file in use",
        ErrorKind::PermissionDenied => "access denied",
        _ => "I/O error",
    };
    format!("publish generated media: {stage}: {reason}")
}

fn sharing_conflict(error: &std::io::Error) -> bool {
    // ERROR_SHARING_VIOLATION and ERROR_LOCK_VIOLATION are Windows-specific.
    cfg!(windows) && matches!(error.raw_os_error(), Some(32 | 33))
}

fn finish_media_file(temporary: &Path, path: &Path) -> std::io::Result<()> {
    // An indexer can still hold the just-closed .part without FILE_SHARE_DELETE.
    // Only retry the rename: never resubmit the song or rewrite its contents.
    for delay in [20, 40, 80, 160, 320] {
        match fs::rename(temporary, path) {
            Err(e) if sharing_conflict(&e) => std::thread::sleep(std::time::Duration::from_millis(delay)),
            result => return result,
        }
    }
    fs::rename(temporary, path)
}

fn publish_generated_media(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    let temporary = path.with_file_name(format!("{}.part", path.file_name().unwrap().to_string_lossy()));
    let mut file = fs::OpenOptions::new().create_new(true).write(true).open(&temporary)
        .map_err(|e| { let message = media_error("create", &e); anyhow::Error::new(e).context(message) })?;
    let written = file.write_all(bytes).map_err(|e| ("write", e))
        .and_then(|()| file.sync_all().map_err(|e| ("sync", e)));
    drop(file);
    let published = written.and_then(|()| finish_media_file(&temporary, path).map_err(|e| ("rename", e)));
    if let Err((stage, error)) = published {
        let _ = fs::remove_file(&temporary);
        let message = media_error(stage, &error);
        return Err(anyhow::Error::new(error).context(message));
    }
    Ok(())
}

#[cfg(test)]
mod publication_tests {
    use super::*;

    #[test]
    fn publication_reports_stage_and_keeps_an_existing_part_intact() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("песня.wav");
        let part = dir.path().join("песня.wav.part");
        fs::write(&part, b"existing").unwrap();
        let error = publish_generated_media(&path, b"new").unwrap_err();
        assert!(error.to_string().contains("media: create:"));
        assert_eq!(fs::read(&part).unwrap(), b"existing");
        assert!(!path.exists());
        fs::remove_file(&part).unwrap();
        fs::create_dir(&path).unwrap();
        let error = publish_generated_media(&path, b"new").unwrap_err();
        assert!(error.to_string().contains("media: rename:"));
        assert!(!part.exists());
        assert!(path.is_dir());
        assert_eq!(media_error("sync", &std::io::ErrorKind::StorageFull.into()), "publish generated media: sync: disk full");
    }

    #[cfg(windows)]
    #[test]
    fn temporary_windows_share_lock_only_retries_the_completed_file() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("песня.wav");
        let part = dir.path().join("песня.wav.part");
        fs::write(&part, b"complete").unwrap();
        let lock = fs::OpenOptions::new().read(true).share_mode(1).open(&part).unwrap();
        assert!(sharing_conflict(&fs::rename(&part, &path).unwrap_err()));
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(50));
            drop(lock);
        });
        finish_media_file(&part, &path).unwrap();
        release.join().unwrap();
        assert_eq!(fs::read(path).unwrap(), b"complete");
        assert!(!part.exists());
    }
}

impl Library {
 /// The library lives in the same place as models and settings. Resolving it
    /// separately used to put the database under `<cwd>/data` whenever the
    /// service was started outside the desktop shell, so the same install
    /// showed two different libraries depending on how it was launched.
    pub fn open_default()->Result<Self>{let root=crate::studio_data_root().unwrap_or_else(||env::current_dir().unwrap_or_else(|_|PathBuf::from(".")).join("data"));let music=crate::music_storage::activate(&root)?;let database=music.join("library.sqlite");Self::open_at(database.clone(),music.join("media")).with_context(||format!("open the song library {}",database.display()))}
 pub fn open_at(db_path:PathBuf,media_dir:PathBuf)->Result<Self>{if let Some(p)=db_path.parent(){fs::create_dir_all(p)?};let c=Connection::open(db_path)?;c.execute_batch("PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS songs(id TEXT PRIMARY KEY,title TEXT NOT NULL,audio_path TEXT,caption TEXT NOT NULL,lyrics TEXT NOT NULL,metadata_json TEXT NOT NULL,generation_settings_json TEXT NOT NULL,engine_id TEXT NOT NULL,profile_id TEXT,replay_request_json TEXT,audio_codes_json TEXT,source TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS playlists(id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS playlist_songs(playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,position INTEGER NOT NULL,PRIMARY KEY(playlist_id,song_id)); CREATE TABLE IF NOT EXISTS music_jobs(id TEXT PRIMARY KEY,submitted_at INTEGER NOT NULL,engine_id TEXT NOT NULL,title TEXT,style TEXT NOT NULL,lyrics TEXT NOT NULL,duration_seconds REAL NOT NULL,playlist_id TEXT,generation_settings_json TEXT NOT NULL,request_json TEXT NOT NULL,status TEXT NOT NULL,message TEXT NOT NULL DEFAULT '',attempt INTEGER NOT NULL DEFAULT 0,resumed_as TEXT); CREATE TABLE IF NOT EXISTS journal(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT NOT NULL,source TEXT NOT NULL,tone TEXT NOT NULL DEFAULT '',verb TEXT NOT NULL DEFAULT '',kind TEXT NOT NULL DEFAULT '',target TEXT NOT NULL DEFAULT '',text TEXT NOT NULL DEFAULT '');")?;
  c.execute_batch("CREATE TABLE IF NOT EXISTS score_results(id TEXT PRIMARY KEY, result_json TEXT NOT NULL);")?;
  // This receipt outlives the song: retrying a paid job after deletion must not recreate it.
  c.execute_batch("CREATE TABLE IF NOT EXISTS openrouter_paid_results(job_id TEXT PRIMARY KEY, song_id TEXT NOT NULL UNIQUE);")?;
  // Earlier builds binned independent versions together with their original.
  // The source marker distinguishes that cascade from an explicit deletion.
  c.execute("UPDATE songs SET metadata_json=json_remove(metadata_json,'$.deleted_at','$.deleted_with')
             WHERE instr(metadata_json,'\"deleted_with\"')>0 AND json_valid(metadata_json)
             AND json_type(metadata_json,'$.deleted_at')='text'
             AND json_type(metadata_json,'$.deleted_with')='text'
             AND json_extract(metadata_json,'$.deleted_with')=json_extract(metadata_json,'$.derived.from')
             AND json_type(metadata_json,'$.derived.tool')='text'
             AND json_extract(metadata_json,'$.derived.tool') <> ''", [])?;
  c.execute_batch("CREATE TABLE IF NOT EXISTS album_order(playlist_id TEXT PRIMARY KEY REFERENCES playlists(id) ON DELETE CASCADE, position INTEGER NOT NULL);")?;
  c.execute_batch("CREATE TABLE IF NOT EXISTS checkpoint_listening_jobs(
    playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    client_ref TEXT NOT NULL, job_id TEXT NOT NULL,
    PRIMARY KEY(playlist_id,client_ref));")?;
  c.execute_batch("CREATE TABLE IF NOT EXISTS playlist_preferred_takes(
    playlist_id TEXT PRIMARY KEY, song_id TEXT NOT NULL,
    FOREIGN KEY(playlist_id,song_id) REFERENCES playlist_songs(playlist_id,song_id) ON DELETE CASCADE
  );")?;
  c.execute_batch("CREATE TABLE IF NOT EXISTS legacy_ids(source TEXT NOT NULL,kind TEXT NOT NULL,old_id TEXT NOT NULL,new_id TEXT NOT NULL UNIQUE,imported INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(source,kind,old_id));
    CREATE TABLE IF NOT EXISTS legacy_import_content(song_id TEXT PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,pending TEXT NOT NULL)")?;
  Ok(Self{connection:Arc::new(Mutex::new(c)),media_dir})}
 pub(super) fn legacy_song_mappings(&self, source: &str) -> Result<std::collections::HashMap<String,(String,bool)>> {
    let connection = self.connection.lock().unwrap();
    let mut stmt = connection.prepare("SELECT old_id,new_id,imported FROM legacy_ids WHERE source=? AND kind='song'")?;
    let rows = stmt.query_map([source], |row| Ok((row.get(0)?, (row.get(1)?,row.get(2)?))))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
 }
 pub(super) fn resolve_legacy_song_reference(&self, owner: &str, old_reference: &str) -> Result<Option<String>> {
    let connection = self.connection.lock().unwrap();
    Ok(connection.query_row(
        "SELECT reference.new_id FROM legacy_ids origin JOIN legacy_ids reference ON reference.source=origin.source
         WHERE origin.kind='song' AND origin.new_id=?1 AND reference.kind='song' AND reference.old_id=?2 AND reference.imported=1",
        params![owner, old_reference], |row| row.get(0),
    ).optional()?)
 }
 /// Every song but those in the bin.
 pub fn list_songs(&self)->Result<Vec<Song>>{Ok(self.all_songs()?.into_iter().filter(|song|!is_trashed(song)).collect())}
 /// The songs in the bin, the latest deleted first.
 pub fn trashed_songs(&self)->Result<Vec<Song>>{
  let mut songs:Vec<Song>=self.all_songs()?.into_iter().filter(is_trashed).collect();
  songs.sort_by(|a,b|trashed_at(b).cmp(&trashed_at(a)));
  Ok(songs)
 }
 /// Puts a song in the bin with the songs made from it (`with` names the song
 /// whose deletion took them), or takes it out; the bin keeps it from every list.
 pub fn set_song_trashed(&self, id: &str, trashed: bool, with: Option<&str>) -> Result<Option<Song>> {
    self.edit_song(id, |song| {
        let metadata = song_metadata_object(song);
        if trashed {
            metadata.insert("deleted_at".into(), Value::String(now()));
            if let Some(with) = with {
                metadata.insert("deleted_with".into(), Value::String(with.to_owned()));
            }
        } else {
            metadata.remove("deleted_at");
            metadata.remove("deleted_with");
        }
        Ok(())
    })
 }
 fn all_songs(&self)->Result<Vec<Song>>{Self::read_songs(&self.connection.lock().unwrap())}
 pub(crate) fn purge_trashed_song(&self, id: &str, recycle_files: impl FnOnce(&[Song], &[Song]) -> Result<()>) -> Result<()> {
    let mut connection = self.connection.lock().unwrap();
    let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let (songs, keep): (Vec<_>, Vec<_>) = Self::read_songs(&tx)?.into_iter().partition(|song| {
        is_trashed(song) && song.id == id
    });
    if !songs.iter().any(|song| song.id == id) {
        anyhow::ensure!(!keep.iter().any(|song| song.id == id), "only a song in the bin can be deleted for good");
        return Ok(());
    }
    recycle_files(&songs, &keep)?;
    for song in songs {
        tx.execute("DELETE FROM songs WHERE id=?", [&song.id])?;
    }
    tx.commit()?;
    drop(connection);
    crate::mcp::announce("library");
    Ok(())
 }
 pub(super) fn legacy_transaction<T>(&self, action: impl FnOnce(&rusqlite::Transaction<'_>) -> Result<T>) -> Result<T> {
    let mut connection = self.connection.lock().unwrap();
    let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let value = action(&tx)?;
    tx.commit()?;
    Ok(value)
 }
 pub(super) fn read_songs(c: &Connection)->Result<Vec<Song>>{let mut s=c.prepare("SELECT id,title,audio_path,caption,lyrics,metadata_json,generation_settings_json,engine_id,profile_id,replay_request_json,audio_codes_json,source,created_at,updated_at FROM songs ORDER BY created_at DESC, id DESC")?;Ok(s.query_map([],row_song)?.collect::<rusqlite::Result<_>>()?)}
 pub fn get_song(&self,id:&str)->Result<Option<Song>>{Self::read_song(&self.connection.lock().unwrap(),id)}
 pub(super) fn read_song(c:&Connection,id:&str)->Result<Option<Song>>{Ok(c.query_row("SELECT id,title,audio_path,caption,lyrics,metadata_json,generation_settings_json,engine_id,profile_id,replay_request_json,audio_codes_json,source,created_at,updated_at FROM songs WHERE id=?",[id],row_song).optional()?)}
 pub fn create_song(&self,input:SongInput)->Result<Song>{let now=now();let song=Song{id:uuid::Uuid::now_v7().to_string(),title:input.title,audio_path:input.audio_path,caption:input.caption,lyrics:input.lyrics,metadata:input.metadata,generation_settings:input.generation_settings,engine_id:input.engine_id,profile_id:input.profile_id,replay_request:input.replay_request,audio_codes:input.audio_codes,source:input.source,created_at:now.clone(),updated_at:now};self.save_song(&song)?;Ok(song)}
 pub fn import_generated_song(&self, input: GeneratedSongInput) -> Result<ImportedSong> {
    self.import_generated_song_with_latent(input, None)
 }

 pub(crate) fn import_generated_song_with_latent(
    &self,
    input: GeneratedSongInput,
    latent: Option<&[u8]>,
 ) -> Result<ImportedSong> {
    anyhow::ensure!(!input.audio.is_empty(), "cannot import an empty audio result");
    fs::create_dir_all(&self.media_dir)
        .with_context(|| format!("create media directory {}", self.media_dir.display()))?;
    let id = uuid::Uuid::now_v7().to_string();
    let filename = format!("{id}.{}", input.audio_extension);
    let target = self.media_dir.join(&filename);
    let sidecar = self.media_dir.join(format!("{id}.latent"));
    publish_generated_media(&target, &input.audio)?;
    let result = (|| {
        if let Some(latent) = latent {
            publish_generated_media(&sidecar, latent)?;
        }
        let now = now();
        let title = input.title.map(|value| value.trim().to_owned()).filter(|value| !value.is_empty())
            .unwrap_or_else(|| generated_title(&input.caption));
        let song = Song {
            id, title, audio_path: Some(target.display().to_string()), caption: input.caption,
            lyrics: input.lyrics, metadata: input.metadata, generation_settings: input.generation_settings,
            engine_id: input.engine_id, profile_id: input.profile_id, replay_request: input.replay_request,
            audio_codes: input.audio_codes, source: input.source, created_at: now.clone(), updated_at: now,
        };
        self.save_song(&song).context("store generated song record")?;
        Ok(ImportedSong { song, audio_filename: filename })
    })();
    if result.is_err() {
        let _ = fs::remove_file(&target);
        if latent.is_some() {
            let _ = fs::remove_file(&sidecar);
        }
    }
    result
 }
 pub fn import_audio_song(&self,input:AudioImportInput)->Result<ImportedSong>{
  if input.audio.is_empty(){anyhow::bail!("cannot import an empty audio file")}
  let extension=input.audio_extension.trim().to_ascii_lowercase();
  if !crate::audio_pcm::plays_in_window(&extension, &input.audio){anyhow::bail!("only audio the player plays is kept as it is (MP3, FLAC, Ogg, AAC, plain WAV); {extension} has to be converted first")}
  fs::create_dir_all(&self.media_dir).with_context(||format!("create media directory {}",self.media_dir.display()))?;
  let id=uuid::Uuid::now_v7().to_string(); let filename=format!("{id}.{extension}"); let target=self.media_dir.join(&filename); let temporary=self.media_dir.join(format!("{filename}.part"));
  {let mut file=fs::OpenOptions::new().create_new(true).write(true).open(&temporary)?;use std::io::Write;file.write_all(&input.audio)?;file.sync_all()?;}
  fs::rename(&temporary,&target).with_context(||format!("publish imported audio {}",target.display()))?;
  let now=now(); let song=Song{id,title:input.title,audio_path:Some(target.display().to_string()),caption:input.caption,lyrics:input.lyrics,metadata:input.metadata,generation_settings:input.generation_settings,engine_id:input.engine_id,profile_id:input.profile_id,replay_request:None,audio_codes:None,source:input.source,created_at:now.clone(),updated_at:now};
  if let Err(error)=self.save_song(&song){let _=fs::remove_file(&target);return Err(error.context("store imported song record"));}
  Ok(ImportedSong{song,audio_filename:filename})
 }

 /// Every imported MP3 is measured from its own headers and frames; only a stored length that
 /// disagrees with that by half a second or more is rewritten.
 pub fn remeasure_imported_mp3s(&self)->Result<usize>{
  let rows:Vec<(String,String)>={
   let connection=self.connection.lock().unwrap();
   let mut statement=connection.prepare("SELECT id,audio_path FROM songs WHERE source='audio_import' AND lower(audio_path) LIKE '%.mp3'")?;
   let rows=statement.query_map([],|row|Ok((row.get(0)?,row.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
   rows
  };
  let mut fixed=0;
  for (id,path) in rows{
   use lofty::file::AudioFile;
   // a missing or unreadable file has no length to measure
   let Some(file)=lofty::probe::Probe::open(&path).ok().and_then(|probe|probe.guess_file_type().ok()).and_then(|probe|probe.read().ok()) else {continue};
   let seconds=file.properties().duration().as_secs_f64();
   if seconds<=0.0{continue}
   let mut connection = self.connection.lock().unwrap();
   let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
   let metadata: Option<String> = tx.query_row(
       "SELECT metadata_json FROM songs WHERE id=? AND audio_path=? AND source='audio_import'",
       params![id, path], |row| row.get(0),
   ).optional()?;
   let Some(metadata) = metadata else { continue };
   let mut value: Value = serde_json::from_str(&metadata).with_context(|| format!("metadata of song {id}"))?;
   if value.get("duration_seconds").and_then(Value::as_f64).is_some_and(|stored| (stored - seconds).abs() < 0.5) {
       continue;
   }
   value["duration_seconds"] = Value::from(seconds);
   tx.execute("UPDATE songs SET metadata_json=? WHERE id=?", params![value.to_string(), id])?;
   tx.commit()?;
   fixed += 1;
  }
  Ok(fixed)
 }
 /// Stores a cover image next to the track audio and records its filename in
 /// the song metadata. Covers are a Studio-side concept: the engine never sees
 /// them, so they are stored as plain media rather than in the request record.
 pub fn store_song_cover(&self,id:&str,image:&[u8],media_type:&str)->Result<Song>{self.store_cover(id,image,media_type,None,None)}
 /// A cover chosen for the track that came from somewhere: the page it is
 /// recorded with says where and under what terms.
 pub fn store_chosen_cover(&self,id:&str,image:&[u8],media_type:&str,source:Option<&str>)->Result<Song>{self.store_cover(id,image,media_type,None,source)}
 /// A placeholder written into a track as its cover, recorded with the look it
 /// was drawn with: a change of look draws it again, a real cover replaces it.
 pub fn store_placeholder_cover(&self,id:&str,image:&[u8],media_type:&str,look:&str,source:Option<&str>)->Result<Song>{self.store_cover(id,image,media_type,Some(look),source)}
 fn store_cover(&self,id:&str,image:&[u8],media_type:&str,placeholder:Option<&str>,source:Option<&str>)->Result<Song>{
  if image.is_empty(){anyhow::bail!("cannot store an empty cover image")}
  // The declared type is a claim, the magic numbers are the fact. A model that
  // answered with a JPEG had it stored as `image/png`, and the tag inside the
  // mp3 said PNG over JPEG bytes - players that trust the tag showed nothing.
  let media_type=sniff_image_type(image).unwrap_or(media_type);
  let extension=match media_type.trim().to_ascii_lowercase().as_str(){
   "image/png"=>"png","image/jpeg"|"image/jpg"=>"jpg","image/webp"=>"webp",
   other=>anyhow::bail!("unsupported cover media type '{other}'; use PNG, JPEG or WebP"),
  };
  fs::create_dir_all(&self.media_dir)?;
  // No row can see a partly written image. Each edit owns its new file until the database commits.
  let mut image_file = tempfile::Builder::new().prefix("cover-").suffix(&format!(".{extension}")).tempfile_in(&self.media_dir)?;
  std::io::Write::write_all(&mut image_file, image)?;
  image_file.as_file().sync_all()?;
  let (_, target) = image_file.keep()?;
  let filename = target.file_name().and_then(|name| name.to_str()).context("read new cover filename")?;
  let stored = self.edit_cover(id, |fields| {
      fields.insert("cover_filename".into(), filename.into());
      fields.insert("cover_media_type".into(), format!("image/{}", if extension == "jpg" { "jpeg" } else { extension }).into());
      if let Some(look) = placeholder { fields.insert("cover_placeholder".into(), look.into()); }
      else { fields.remove("cover_placeholder"); }
      if let Some(page) = source { fields.insert("cover_source".into(), page.into()); }
      else { fields.remove("cover_source"); }
      true
  });
  let song = match stored {
      Ok(Some(song)) => song,
      result => {
          let _ = fs::remove_file(target);
          return Err(result.err().unwrap_or_else(|| anyhow::anyhow!("cover was not stored")));
      }
  };
  // a stem wears its song's cover: a new one reaches the stems separated from it
  let separated=|other:&Song|other.metadata.pointer("/derived/tool").and_then(|v|v.as_str())==Some("stems")&&other.metadata.pointer("/derived/from").and_then(|v|v.as_str())==Some(id);
  for stem in self.list_songs()?.into_iter().filter(separated){
   if let Err(error)=self.store_cover(&stem.id,image,media_type,placeholder,source){eprintln!("[ERROR] the cover of {id} did not reach its stem {}: {error:#}",stem.id)}
  }
  Ok(song)
 }
 /// Takes a placeholder back out of a track. A cover of its own stays.
 pub fn remove_placeholder_cover(&self,id:&str)->Result<Option<Song>>{
  self.edit_cover(id, |fields| {
      if !fields.contains_key("cover_placeholder") { return false; }
      for key in ["cover_filename", "cover_media_type", "cover_placeholder", "cover_source"] { fields.remove(key); }
      true
  })
 }
 fn edit_cover(&self, id: &str, edit: impl FnOnce(&mut serde_json::Map<String, serde_json::Value>) -> bool) -> Result<Option<Song>> {
    let mut connection = self.connection.lock().unwrap();
    let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let mut song = Self::read_song(&tx, id)?.context("song not found")?;
    let previous = song.metadata.get("cover_filename").and_then(|v| v.as_str()).map(str::to_owned);
    if !song.metadata.is_object() { song.metadata = serde_json::json!({}); }
    if !edit(song.metadata.as_object_mut().unwrap()) { return Ok(None); }
    song.updated_at = now();
    tx.execute("UPDATE songs SET metadata_json=?, updated_at=? WHERE id=?", params![song.metadata.to_string(), song.updated_at, id])?;
    let mut unused = None;
    if let Some(previous) = previous {
        let shared: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM songs WHERE CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json,'$.cover_filename') END = ? COLLATE NOCASE)", [&previous], |row| row.get(0))?;
        if !shared { unused = self.media_file(&previous); }
    }
    tx.commit()?;
    if let Some(path) = unused {
        if let Err(error) = fs::remove_file(&path) { eprintln!("[WARN] could not remove previous cover {}: {error}", path.display()); }
    }
    drop(connection);
    crate::mcp::announce("library");
    Ok(Some(song))
 }
 pub fn cover_path_for_song(&self,song:&Song)->Option<(PathBuf,String)>{
  let filename=song.metadata.get("cover_filename")?.as_str()?;
  let media_type=song.metadata.get("cover_media_type").and_then(|v|v.as_str()).unwrap_or("image/png").to_owned();
  let path=self.media_file(filename)?;
  // Covers stored before the type was read off the bytes carry the wrong one
  // in their record. The file itself still says what it is.
  let media_type=Self::read_head(&path).and_then(|head|sniff_image_type(&head)).map(str::to_owned).unwrap_or(media_type);
  Some((path,media_type))
 }
 fn read_head(path:&std::path::Path)->Option<Vec<u8>>{
  use std::io::Read;
  let mut file=fs::File::open(path).ok()?;
  let mut head=[0u8;16];
  let read=file.read(&mut head).ok()?;
  Some(head[..read].to_vec())
 }
 /// Where media for this library lives. Stems are written here so they
 /// sit beside the track they came from.
 pub fn media_dir(&self)->&Path{&self.media_dir}
 pub fn media_file(&self,filename:&str)->Option<PathBuf>{if filename.is_empty()||filename.contains(['/', '\\'])||Path::new(filename).file_name().and_then(|x|x.to_str())!=Some(filename){return None}let path=self.media_dir.join(filename);path.is_file().then_some(path)}
 /// Where a stored audio path is now. Paths are stored whole, so a library whose
 /// folder moved - a portable copied elsewhere, a drive back under another
 /// letter - finds its files by name in its own media folder; nothing outside
 /// that folder is ever served.
 pub fn resolve_media(&self,stored:&str)->Option<PathBuf>{
  let root=self.media_dir.canonicalize().ok()?;
  let stored=PathBuf::from(stored);
  if let Ok(path)=stored.canonicalize(){if path.starts_with(&root){return Some(path)}}
  let by_name=self.media_dir.join(stored.file_name()?).canonicalize().ok()?;
  by_name.starts_with(&root).then_some(by_name)
 }
 pub fn media_path_for_song(&self,song:&Song)->Option<PathBuf>{self.resolve_media(song.audio_path.as_ref()?)}

 pub fn media_path_for_version(&self, song: &Song, version: &str) -> Option<PathBuf> {
  if version != "original" {
   let file = self.media_file(Self::audio_version_file(song, version)?)?;
   return self.resolve_media(file.to_str()?);
  }
  match song.metadata.get("original_audio_path").and_then(serde_json::Value::as_str) {
   Some(original) => self.resolve_media(original),
   // An unprocessed song stores its original only in audio_path.
   None if song.metadata.get("active_version").and_then(serde_json::Value::as_str)
    .is_none_or(|active| active == "original") => self.media_path_for_song(song),
   None => None,
  }
 }

 fn audio_version_file<'a>(song: &'a Song, version: &str) -> Option<&'a str> {
  song.metadata.get("audio_versions")?.as_array()?.iter()
   .find(|take| take.get("id").and_then(serde_json::Value::as_str) == Some(version))?
   .get("file")?.as_str()
 }
 /// Another library row, including one in the bin, may play this same file.
 /// Portable libraries also resolve obsolete stored paths by their filename.
 pub fn audio_has_other_owner(&self, song_id: &str, path: &Path) -> Result<bool> {
  let Some(name) = path.file_name().and_then(|value| value.to_str()) else { return Ok(true) };
  let connection = self.connection.lock().unwrap();
  let mut statement = connection.prepare(
   "SELECT DISTINCT audio_path FROM songs WHERE id <> ?1 AND
    substr(audio_path, -length(?2)) = ?2 COLLATE NOCASE"
  )?;
  let paths = statement.query_map(params![song_id, name], |row| row.get::<_, String>(0))?;
  for stored in paths {
   if self.resolve_media(&stored?).as_deref() == Some(path) { return Ok(true) }
  }
  Ok(false)
 }
 /// Stores karaoke timings with the track. They live in the metadata rather
 /// than a column of their own so an existing library needs no migration, and
 /// a track without them is simply a track nobody has timed yet.
 pub fn set_song_lrc(&self, id: &str, lrc: &str) -> Result<Option<Song>> {
    self.edit_song(id, |song| {
        let metadata = song_metadata_object(song);
        if lrc.trim().is_empty() {
            metadata.remove("lrc");
        } else {
            metadata.insert("lrc".into(), Value::String(lrc.to_owned()));
        }
        song.updated_at = now();
        Ok(())
    })
 }

 pub fn set_song_liked(&self, id: &str, liked: bool) -> Result<Option<Song>> {
    self.set_song_liked_at(id, liked, None)
 }

 pub fn set_song_liked_at(&self, id: &str, liked: bool, liked_at: Option<&str>) -> Result<Option<Song>> {
    Ok(self.set_song_liked_with_previous(id, liked, liked_at, false)?.map(|(song, _)| song))
 }

 pub(super) fn set_song_liked_with_previous(
    &self, id: &str, liked: bool, liked_at: Option<&str>, undoable_unlike: bool,
 ) -> Result<Option<(Song, SongReaction)>> {
    if let Some(liked_at) = liked_at {
        liked_at.parse::<u64>().context("liked_at must be Unix epoch seconds")?;
    }
    self.edit_song_reaction(id, None, undoable_unlike, |metadata| {
        if liked {
            mark_song_liked(metadata, liked_at);
        } else {
            metadata.remove("liked");
            metadata.remove("liked_at");
            metadata.remove("rating");
        }
        Ok(())
    })
 }

 pub fn set_song_rating(&self, id: &str, rating: Option<u8>) -> Result<Option<Song>> {
    self.set_song_rating_if_current(id, rating, None)
 }

 pub(super) fn set_song_rating_if_current(
    &self, id: &str, rating: Option<u8>, expected: Option<&SongReaction>,
 ) -> Result<Option<Song>> {
    anyhow::ensure!(rating.is_none_or(|level| (1..=5).contains(&level)), "rating must be from 1 to 5");
    let updated = self.edit_song_reaction(id, expected, false, |metadata| {
        if rating.is_some() {
            mark_song_liked(metadata, None);
        }
        write_song_rating(metadata, rating);
        Ok(())
    })?;
    Ok(updated.map(|(song, _)| song))
 }

 pub(super) fn restore_song_reaction(
    &self, id: &str, expected: &SongReaction, liked_at: Option<String>, rating: Option<u8>,
 ) -> Result<Option<Song>> {
    anyhow::ensure!(rating.is_none_or(|level| (1..=5).contains(&level)), "rating must be from 1 to 5");
    let updated = self.edit_song_reaction(id, Some(expected), false, |metadata| {
        if liked_at.as_deref().is_some_and(|stamp| {
            !valid_restore_timestamp(stamp)
                && metadata.get(UNDO_LIKED_AT).and_then(Value::as_str) != Some(stamp)
        }) {
            return Err(InvalidReactionTimestamp.into());
        }
        metadata.insert("liked".into(), Value::Bool(true));
        if let Some(liked_at) = liked_at {
            metadata.insert("liked_at".into(), Value::String(liked_at));
        } else {
            metadata.remove("liked_at");
        }
        write_song_rating(metadata, rating);
        Ok(())
    })?;
    Ok(updated.map(|(song, _)| song))
 }

 fn edit_song_reaction(
    &self, id: &str, expected: Option<&SongReaction>, undoable_unlike: bool,
    edit: impl FnOnce(&mut Map<String, Value>) -> Result<()>,
 ) -> Result<Option<(Song, SongReaction)>> {
    let mut connection = self.connection.lock().unwrap();
    let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let Some(mut song) = Self::read_song(&tx, id)? else { return Ok(None) };
    if (expected.is_some() || undoable_unlike) && is_trashed(&song) {
        return Ok(None);
    }
    let empty = Map::new();
    let stored = song.metadata.as_object().unwrap_or(&empty);
    let previous = SongReaction {
        liked: stored.get("liked").and_then(Value::as_bool) == Some(true),
        liked_at: stored.get("liked_at").and_then(Value::as_str).map(str::to_owned),
        rating: stored.get("rating").and_then(Value::as_f64)
            .filter(|level| level.fract() == 0.0 && (1.0..=5.0).contains(level))
            .map(|level| level as u8),
        revision: stored.get("reaction_revision").and_then(Value::as_str).map(str::to_owned),
    };
    if expected.is_some_and(|expected| expected != &previous) {
        return Err(ReactionConflict(previous).into());
    }
    let mut metadata = stored.clone();
    edit(&mut metadata)?;
    let changed = &metadata != stored;
    if changed {
        // A nonstandard timestamp can only be restored from the unlike that produced this revision.
        metadata.remove(UNDO_LIKED_AT);
        if undoable_unlike && previous.liked {
            if let Some(stamp) = previous.liked_at.as_ref().filter(|stamp| !valid_restore_timestamp(stamp)) {
                metadata.insert(UNDO_LIKED_AT.into(), Value::String(stamp.clone()));
            }
        }
        metadata.insert("reaction_revision".into(), Value::String(uuid::Uuid::now_v7().to_string()));
        // The audio address uses updated_at, so a reaction must not change it.
        tx.execute("UPDATE songs SET metadata_json=? WHERE id=?", params![serde_json::to_string(&metadata)?, id])?;
    }
    song.metadata = Value::Object(metadata);
    tx.commit()?;
    drop(connection);
    if changed {
        crate::mcp::announce("library");
    }
    Ok(Some((song, previous)))
 }
 /// The person's own note on a song, kept with it; an empty one is taken away.
 pub fn set_song_note(&self, id: &str, note: &str) -> Result<Option<Song>> {
    self.edit_song(id, |song| {
        let metadata = song_metadata_object(song);
        let note = note.trim();
        if note.is_empty() {
            metadata.remove("note");
        } else {
            metadata.insert("note".into(), Value::String(note.to_owned()));
        }
        Ok(())
    })
 }
 /// Replaces the words of a song and nothing else, in one transaction, so an edit of another field made at the same time is not lost.
 pub fn set_song_lyrics(&self, id: &str, lyrics: &str, expected: Option<&str>) -> Result<Option<(Song, bool)>> {
    let mut changed = false;
    let updated = self.edit_song(id, |song| {
        if expected.is_some_and(|expected| expected != song.lyrics) {
            return Err(SongLyricsConflict.into());
        }
        changed = song.lyrics != lyrics;
        song.lyrics = lyrics.to_owned();
        song.updated_at = now();
        Ok(())
    })?;
    Ok(updated.map(|song| (song, changed)))
 }
 /// The liked songs, the latest like first.
 pub fn liked_songs(&self)->Result<Vec<Song>>{
  let liked_at=|song:&Song|song.metadata.get("liked_at").and_then(serde_json::Value::as_str).and_then(|at|at.parse::<u64>().ok()).unwrap_or(0);
  let mut songs:Vec<Song>=self.list_songs()?.into_iter().filter(|song|song.metadata.get("liked").and_then(serde_json::Value::as_bool).unwrap_or(false)).collect();
  songs.sort_by(|a,b|liked_at(b).cmp(&liked_at(a)));
  Ok(songs)
 }
 /// Adds a processed version of a track, stored in the media folder, and makes
 /// it the one that plays. The original's file is remembered on the first
 /// version, so a track can always go back to what it was generated as. Kept in
 /// the metadata, like the karaoke timings, so no migration is needed.
 pub fn select_song_version(&self, id: &str, version: &str) -> Result<Option<Song>> {
    self.edit_song_prepared(
        id,
        |snapshot| self.resolve_song_version(snapshot, version),
        |snapshot, song, audio| Self::apply_song_version(snapshot, song, version, audio),
    )
 }

 fn song_version_source<'a>(song: &'a Song, version: &str) -> Option<&'a str> {
    if version == "original" {
        song.metadata.get("original_audio_path").and_then(Value::as_str)
    } else {
        Self::audio_version_file(song, version)
    }
 }

 fn resolve_song_version(&self, song: &Song, version: &str) -> Result<PathBuf> {
    let source = Self::song_version_source(song, version);
    if version == "original" {
        self.resolve_media(source.context("this track has no other version")?)
            .context("the original's file is missing")
    } else {
        self.media_file(source.context("no such version")?)
            .context("the version's file is missing")
    }
 }

 fn apply_song_version(snapshot: &Song, song: &mut Song, version: &str, audio: PathBuf) -> Result<()> {
    anyhow::ensure!(
        Self::song_version_source(song, version) == Self::song_version_source(snapshot, version),
        "the track's audio version changed while finding its file",
    );
    song_metadata_object(song).insert("active_version".into(), Value::String(version.to_owned()));
    song.audio_path = Some(audio.to_string_lossy().into_owned());
    song.updated_at = now();
    Ok(())
 }
 /// Forgets a version; when it was playing, the original plays again.
 /// Returns the file to remove.
 pub fn remove_song_version(&self, id: &str, version: &str) -> Result<Option<(Song, Option<PathBuf>)>> {
    let mut file = None;
    let song = self.edit_song_prepared(
        id,
        |snapshot| {
            let active = snapshot.metadata.get("active_version").and_then(Value::as_str) == Some(version);
            let original = active.then(|| self.resolve_song_version(snapshot, "original"));
            let file = Self::audio_version_file(snapshot, version).and_then(|name| self.media_file(name));
            Ok((original, file))
        },
        |snapshot, song, (original, prepared_file)| {
            anyhow::ensure!(
                Self::audio_version_file(song, version) == Self::audio_version_file(snapshot, version),
                "the track's audio version changed while finding its file",
            );
            if song.metadata.get("active_version").and_then(Value::as_str) == Some(version) {
                let original = original.context("the track's audio version changed while finding its file")??;
                Self::apply_song_version(snapshot, song, "original", original)?;
            }
            if let Some(list) = song.metadata.get_mut("audio_versions").and_then(Value::as_array_mut) {
                if let Some(index) = list.iter().position(|entry| entry.get("id").and_then(Value::as_str) == Some(version)) {
                    list.remove(index);
                }
            }
            file = prepared_file;
            song.updated_at = now();
            Ok(())
        },
    )?;
    Ok(song.map(|song| (song, file)))
 }
 pub fn rename_song(&self, id: &str, title: &str) -> Result<Option<Song>> {
     let connection = self.connection.lock().unwrap();
     Ok(connection.query_row(
         "UPDATE songs SET title=?1, updated_at=?2 WHERE id=?3 RETURNING
          id,title,audio_path,caption,lyrics,metadata_json,generation_settings_json,engine_id,
          profile_id,replay_request_json,audio_codes_json,source,created_at,updated_at",
         params![title, now(), id], row_song,
     ).optional()?)
 }
 pub fn update_song(&self, id: &str, input: SongInput) -> Result<Option<Song>> {
    self.edit_song(id, |song| {
        song.title = input.title;
        if input.audio_path.is_some() {
            song.audio_path = input.audio_path;
        }
        song.caption = input.caption;
        song.lyrics = input.lyrics;
        song.metadata = merged_metadata(&song.metadata, input.metadata);
        song.generation_settings = input.generation_settings;
        song.engine_id = input.engine_id;
        song.profile_id = input.profile_id;
        if input.replay_request.is_some() {
            song.replay_request = input.replay_request;
        }
        if input.audio_codes.is_some() {
            song.audio_codes = input.audio_codes;
        }
        song.source = input.source;
        song.updated_at = now();
        Ok(())
    })
 }

 fn edit_song_prepared<T>(
    &self,
    id: &str,
    prepare: impl FnOnce(&Song) -> Result<T>,
    edit: impl FnOnce(&Song, &mut Song, T) -> Result<()>,
 ) -> Result<Option<Song>> {
    let Some(snapshot) = self.get_song(id)? else { return Ok(None) };
    let prepared = prepare(&snapshot)?;
    self.edit_song(id, |song| edit(&snapshot, song, prepared))
 }

 fn edit_song(&self, id: &str, edit: impl FnOnce(&mut Song) -> Result<()>) -> Result<Option<Song>> {
    let mut connection = self.connection.lock().unwrap();
    let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let Some(mut song) = Self::read_song(&tx, id)? else { return Ok(None) };
    edit(&mut song)?;
    Self::write_song(&tx, &song)?;
    tx.commit()?;
    drop(connection);
    crate::mcp::announce("library");
    Ok(Some(song))
 }
 pub(crate) fn delete_replaced_songs(&self, replaced: &[Song], remove_files: impl FnOnce(&[Song], &[Song]) -> Result<()>) -> Result<()> {
    let ids: std::collections::HashSet<_> = replaced.iter().map(|song| song.id.as_str()).collect();
    let mut connection = self.connection.lock().unwrap();
    let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let (songs, keep): (Vec<_>, Vec<_>) = Self::read_songs(&tx)?.into_iter().partition(|song| ids.contains(song.id.as_str()) && !is_trashed(song));
    for song in &songs {
        tx.execute("DELETE FROM songs WHERE id=?", [&song.id])?;
    }
    remove_files(&songs, &keep)?;
    tx.commit()?;
    drop(connection);
    crate::mcp::announce("library");
    Ok(())
 }
 fn save_song(&self, song: &Song) -> Result<()> {
    Self::write_song(&self.connection.lock().unwrap(), song)?;
    crate::mcp::announce("library");
    Ok(())
 }

 fn write_song(connection: &Connection, song: &Song) -> Result<()> {
    connection.execute(
        "INSERT INTO songs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,audio_path=excluded.audio_path,caption=excluded.caption,lyrics=excluded.lyrics,metadata_json=excluded.metadata_json,generation_settings_json=excluded.generation_settings_json,engine_id=excluded.engine_id,profile_id=excluded.profile_id,replay_request_json=excluded.replay_request_json,audio_codes_json=excluded.audio_codes_json,source=excluded.source,updated_at=excluded.updated_at",
        params![song.id, song.title, song.audio_path, song.caption, song.lyrics, song.metadata.to_string(), song.generation_settings.to_string(), song.engine_id, song.profile_id, song.replay_request.as_ref().map(|value| value.to_string()), song.audio_codes.as_ref().map(|value| value.to_string()), song.source, song.created_at, song.updated_at],
    )?;
    Ok(())
 }
 pub fn list_playlists(&self)->Result<Vec<Playlist>>{
  let c=self.connection.lock().unwrap();
  Self::read_playlists(&c)
 }
 pub(crate) fn read_playlists(c: &Connection) -> Result<Vec<Playlist>> {
  let ranked: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='album_order')", [], |row| row.get(0))?;
  let has_preferences: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='playlist_preferred_takes')", [], |row| row.get(0))?;
  let choice = if has_preferences {
   "(SELECT t.song_id FROM playlist_preferred_takes t WHERE t.playlist_id=p.id)"
  } else {
   "NULL"
  };
  let order = if ranked {
   "LEFT JOIN album_order o ON o.playlist_id=p.id ORDER BY o.position IS NULL, o.position, p.created_at DESC, p.id DESC"
  } else {
   "ORDER BY p.created_at DESC,p.id DESC"
  };
  let mut stmt = c.prepare(&format!("SELECT p.id,p.name,p.description,p.created_at,p.updated_at,{choice} FROM playlists p {order}"))?;
  Ok(stmt.query_map([], |row| playlist(c, row))?.collect::<rusqlite::Result<_>>()?)
 }
 /// Reorders the complete album set atomically. The library and Add to Album
 /// share the same returned order, including after a portable-app restart.
 pub fn reorder_albums(&self, ids:&[String])->Result<Vec<Playlist>>{
  use std::collections::HashSet;
  let mut c=self.connection.lock().unwrap();
  let tx=c.transaction()?;
  let existing:Vec<(String,Option<String>)>={
   let mut stmt=tx.prepare("SELECT id,description FROM playlists")?;
   let rows=stmt.query_map([],|row|Ok((row.get(0)?,row.get(1)?)))?;
   rows.collect::<rusqlite::Result<_>>()?
  };
  let albums:HashSet<String>=existing.into_iter()
   .filter(|(_,description)|is_album_description(description.as_deref()))
   .map(|(id,_)|id).collect();
  let proposed:HashSet<String>=ids.iter().cloned().collect();
  anyhow::ensure!(ids.len()==proposed.len() && proposed==albums,
   "Albums changed while sorting. Refresh the library and try again.");
  tx.execute("DELETE FROM album_order",[])?;
  for (position,id) in ids.iter().enumerate(){
   tx.execute("INSERT INTO album_order(playlist_id,position) VALUES(?1,?2)",params![id,position as i64])?;
  }
  tx.commit()?;
  drop(c);
  crate::mcp::announce("library");
  self.list_playlists()
 }
 pub fn get_playlist(&self,id:&str)->Result<Option<Playlist>>{let c=self.connection.lock().unwrap();c.query_row("SELECT p.id,p.name,p.description,p.created_at,p.updated_at,t.song_id FROM playlists p LEFT JOIN playlist_preferred_takes t ON t.playlist_id=p.id WHERE p.id=?",[id],|r|playlist(&c,r)).optional().map_err(Into::into)}
 pub fn create_playlist(&self,input:PlaylistInput)->Result<Playlist>{let now=now();let mut p=Playlist{id:uuid::Uuid::now_v7().to_string(),name:input.name,description:input.description,song_ids:input.song_ids,preferred_song_id:None,created_at:now.clone(),updated_at:now};self.save_playlist(&mut p)?;Ok(p)}
 pub fn update_playlist(&self,id:&str,input:PlaylistInput)->Result<Option<Playlist>>{let Some(mut playlist)=self.get_playlist(id)? else{return Ok(None)};playlist.name=input.name;playlist.description=input.description;playlist.song_ids=input.song_ids;playlist.updated_at=now();self.save_playlist(&mut playlist)?;Ok(Some(playlist))}
 pub fn delete_playlist(&self,id:&str)->Result<bool>{let gone=self.connection.lock().unwrap().execute("DELETE FROM playlists WHERE id=?",[id])?>0;if gone{crate::mcp::announce("library")}Ok(gone)}
 fn save_playlist(&self,p:&mut Playlist)->Result<()> {
  let mut c=self.connection.lock().unwrap();
  let tx=c.transaction()?;
  tx.execute("INSERT INTO playlists VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,updated_at=excluded.updated_at",params![p.id,p.name,p.description,p.created_at,p.updated_at])?;
  let preferred: Option<String> = tx.query_row("SELECT song_id FROM playlist_preferred_takes WHERE playlist_id=?", [&p.id], |row| row.get(0)).optional()?;
  tx.execute("DELETE FROM playlist_songs WHERE playlist_id=?",[&p.id])?;
  for(pos,id)in p.song_ids.iter().enumerate(){
   tx.execute("INSERT INTO playlist_songs VALUES(?,?,?)",params![p.id,id,pos as i64])?;
  }
  p.preferred_song_id = preferred.filter(|id|p.song_ids.contains(id));
  if let Some(id)=p.preferred_song_id.as_ref(){
   tx.execute("INSERT INTO playlist_preferred_takes VALUES(?,?)",params![p.id,id])?;
  }
  tx.commit()?;
  drop(c);
  crate::mcp::announce("library");
  Ok(())
 }

 pub fn select_preferred_take(&self, playlist_id:&str, song_id:&str)->Result<PreferredTakeSelection>{
  let mut c=self.connection.lock().unwrap();
  let tx=c.transaction()?;
  let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM playlists WHERE id=?)",[playlist_id],|row|row.get(0))?;
  if !exists {return Ok(PreferredTakeSelection::PlaylistNotFound);}
  let member:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM playlist_songs WHERE playlist_id=? AND song_id=?)",params![playlist_id,song_id],|row|row.get(0))?;
  let song=if member {Self::read_song(&tx,song_id)?} else {None};
  let Some(song)=song.filter(|song|song.audio_path.as_ref().is_some_and(|path|!path.is_empty()) && !is_trashed(song)) else{
   return Ok(PreferredTakeSelection::NotPlayableMember);
  };
  let changed=tx.execute(
   "INSERT INTO playlist_preferred_takes(playlist_id,song_id) VALUES(?1,?2)
    ON CONFLICT(playlist_id) DO UPDATE SET song_id=excluded.song_id WHERE song_id<>excluded.song_id",
   params![playlist_id,song_id],
  )? > 0;
  tx.commit()?;
  drop(c);
  if changed {crate::mcp::announce("library");}
  Ok(PreferredTakeSelection::Selected(PreferredTake{song,changed}))
 }

 /// Writes a line into the journal, keeping the latest ones: an older line
 /// goes as a new one comes.
 pub fn note_journal(&self,entry:&JournalEntry)->Result<JournalEntry>{
  let at=now();
  let id={
   let c=self.connection.lock().unwrap();
   c.execute("INSERT INTO journal(at,source,tone,verb,kind,target,text) VALUES(?,?,?,?,?,?,?)",params![at,entry.source,entry.tone,entry.verb,entry.kind,entry.target,entry.text])?;
   let id=c.last_insert_rowid();
   c.execute("DELETE FROM journal WHERE id<=?",[id-JOURNAL_KEPT])?;
   id
  };
  crate::mcp::announce("journal");
  Ok(JournalEntry{id,at,..entry.clone()})
 }
 /// The journal's latest lines, the newest first.
 pub fn journal(&self,limit:i64)->Result<Vec<JournalEntry>>{
  let c=self.connection.lock().unwrap();
  let mut statement=c.prepare("SELECT id,at,source,tone,verb,kind,target,text FROM journal ORDER BY id DESC LIMIT ?")?;
  Ok(statement.query_map([limit],|r|Ok(JournalEntry{id:r.get(0)?,at:r.get(1)?,source:r.get(2)?,tone:r.get(3)?,verb:r.get(4)?,kind:r.get(5)?,target:r.get(6)?,text:r.get(7)?}))?.collect::<rusqlite::Result<_>>()?)
 }
 pub fn clear_journal(&self)->Result<()>{
  self.connection.lock().unwrap().execute("DELETE FROM journal",[])?;
  crate::mcp::announce("journal");
  Ok(())
 }
 pub fn remove_journal_entry(&self,id:i64)->Result<bool>{
  let gone=self.connection.lock().unwrap().execute("DELETE FROM journal WHERE id=?",[id])?>0;
  if gone{crate::mcp::announce("journal")}
  Ok(gone)
 }
}
fn song_metadata_object(song: &mut Song) -> &mut Map<String, Value> {
    if !song.metadata.is_object() {
        song.metadata = Value::Object(Map::new());
    }
    song.metadata.as_object_mut().unwrap()
}

fn mark_song_liked(metadata: &mut Map<String, Value>, liked_at: Option<&str>) {
    if metadata.get("liked").and_then(Value::as_bool) != Some(true) {
        metadata.insert("liked".into(), Value::Bool(true));
        metadata.insert("liked_at".into(), Value::String(liked_at.map_or_else(now, str::to_owned)));
    }
}

fn valid_restore_timestamp(stamp: &str) -> bool {
    stamp.parse::<u64>().is_ok()
        || chrono::DateTime::parse_from_rfc3339(stamp).is_ok()
        || chrono::NaiveDate::parse_from_str(stamp, "%Y-%m-%d").is_ok()
}

fn write_song_rating(metadata: &mut Map<String, Value>, rating: Option<u8>) {
    if let Some(level) = rating {
        metadata.insert("rating".into(), Value::from(level));
    } else {
        metadata.remove("rating");
    }
}

/// An edit's metadata over the stored one: what the studio keeps there itself
/// (processed versions, the original audio, karaoke, the cover) is not the
/// client's to drop by leaving it out, an edit with no metadata leaves it as it
/// is, and fields with their own routes cannot be restored from a stale edit.
fn merged_metadata(stored:&serde_json::Value,edit:serde_json::Value)->serde_json::Value{
 const OWN_ROUTE:[&str;6]=["liked","liked_at","rating","reaction_revision",UNDO_LIKED_AT,"note"];
 let mut edit=match edit{serde_json::Value::Object(edit)=>edit,_=>serde_json::Map::new()};
 let nothing=serde_json::Map::new();
 let stored=stored.as_object().unwrap_or(&nothing);
 for key in OWN_ROUTE{
  match stored.get(key){Some(value)=>{edit.insert(key.into(),value.clone());}None=>{edit.remove(key);}}
 }
 for(key,value)in stored{edit.entry(key.clone()).or_insert_with(||value.clone());}
 serde_json::Value::Object(edit)
}
fn row_song(r: &rusqlite::Row) -> rusqlite::Result<Song> {
    let engine_id: String = r.get(7)?;
    let mut profile_id: Option<String> = r.get(8)?;
    let replay_request = r.get::<_, Option<String>>(9)?.map(json);
    if profile_id.is_none() && engine_id == crate::native_minimax::ENGINE_ID {
        profile_id = replay_request.as_ref()
            .and_then(|request| crate::native_minimax::saved_profile(None, request).ok())
            .map(str::to_owned);
    }
    let metadata = json(r.get(5)?);
    let mut generation_settings = json(r.get(6)?);
    // Earlier imports remapped the derivation but left the request's original ID.
    if generation_settings["family"] == "mulacover"
        && generation_settings.get("cover_of").is_some()
        && metadata["derived"]["tool"] == "cover"
    {
        generation_settings["cover_of"] = metadata["derived"]["from"].clone();
    }
    Ok(Song {
        id: r.get(0)?, title: r.get(1)?, audio_path: r.get(2)?, caption: r.get(3)?,
        lyrics: r.get(4)?, metadata, generation_settings,
        engine_id, profile_id, replay_request, audio_codes: r.get::<_, Option<String>>(10)?.map(json),
        source: r.get(11)?, created_at: r.get(12)?, updated_at: r.get(13)?,
    })
}
fn json(s:String)->serde_json::Value{serde_json::from_str(&s).unwrap_or(serde_json::Value::Null)}pub(super) fn playlist(c:&Connection,r:&rusqlite::Row)->rusqlite::Result<Playlist>{let id:String=r.get(0)?;let mut q=c.prepare("SELECT song_id FROM playlist_songs WHERE playlist_id=? ORDER BY position")?;let song_ids=q.query_map([&id],|x|x.get(0))?.collect::<rusqlite::Result<_>>()?;Ok(Playlist{id,name:r.get(1)?,description:r.get(2)?,song_ids,preferred_song_id:r.get(5)?,created_at:r.get(3)?,updated_at:r.get(4)?})}fn now()->String{std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs().to_string()}

/// Whether a song is in the studio's bin.
pub fn is_trashed(song:&Song)->bool{song.metadata.get("deleted_at").is_some()}
/// When a song went to the bin, in seconds since 1970; 0 when it is not there.
pub fn trashed_at(song:&Song)->u64{song.metadata.get("deleted_at").and_then(serde_json::Value::as_str).and_then(|at|at.parse().ok()).unwrap_or(0)}
/// The song whose deletion took this one to the bin with it.
pub fn trashed_with(song:&Song)->Option<&str>{song.metadata.get("deleted_with").and_then(serde_json::Value::as_str)}
#[cfg(test)]mod tests{use super::*;#[test]
fn albums_can_be_reordered_across_restarts_without_changing_tracklists() {
 let root=std::env::temp_dir().join(format!("yue2-album-order-{}",uuid::Uuid::now_v7().simple()));
 let path=root.join("library.sqlite");
 let media=root.join("media");
 let db=Library::open_at(path.clone(),media.clone()).unwrap();
 let make=|name:&str,description:Option<String>|db.create_playlist(PlaylistInput {
  name:name.into(),description,song_ids:vec![]
 }).unwrap();
 let a=make("Rain",Some("[YuE2-Studio:album:v1]\n".into()));
 let b=make("Swing",Some(format!("[YuE2-Studio:collection:v2]\n{}",serde_json::json!({
  "kind":"album","description":"","coverUrl":"data:image/png;base64,YWJj"
 }))));
 let c=make("Lo-fi",Some("[YuE2-Studio:album:v1]\n".into()));
 let ordinary=make("My playlist",None);
 assert!(is_album_description(a.description.as_deref()));
 assert!(is_album_description(b.description.as_deref()));
 assert!(!is_album_description(ordinary.description.as_deref()));
 let ids=vec![a.id.clone(),c.id.clone(),b.id.clone()];
 let listed=db.reorder_albums(&ids).unwrap();
 let albums:Vec<String>=listed.iter().filter(|p|is_album_description(p.description.as_deref()))
  .map(|p|p.id.clone()).collect();
 assert_eq!(albums,ids);
 assert_eq!(listed.iter().filter(|p|p.id==ordinary.id).count(),1);
 assert!(db.reorder_albums(&[a.id.clone(),c.id.clone()]).is_err(),"partial reorder must not erase an album's place");
 assert!(db.reorder_albums(&[a.id.clone(),a.id.clone(),b.id.clone()]).is_err(),"duplicate ids must not change the order");
 assert!(db.reorder_albums(&[ordinary.id.clone(),c.id.clone(),b.id.clone()]).is_err(),"playlist must not enter album order");
 db.update_playlist(&c.id,PlaylistInput{name:"Lo-fi chill".into(),description:c.description.clone(),song_ids:vec![]}).unwrap();
 drop(db);
 let opened=Library::open_at(path,media).unwrap();
 let after:Vec<String>=opened.list_playlists().unwrap().into_iter()
  .filter(|p|is_album_description(p.description.as_deref()))
  .map(|p|p.id).collect();
 assert_eq!(after,ids,"both library cards and album picker should get this persisted order");
 opened.delete_playlist(&c.id).unwrap();
 assert_eq!(opened.list_playlists().unwrap().into_iter().filter(|p|is_album_description(p.description.as_deref())).count(),2);
 drop(opened);
 let _=fs::remove_dir_all(root);
}

#[test]fn a_structured_caption_does_not_become_a_title_of_headings(){
  let caption="Global Metadata
Basic Attributes: bpm is 118. key is F# minor, and scale is minor. Darkwave, Synth-pop. Global Emotional Progression: haunting.";
  assert_eq!(generated_title(caption),"Darkwave, Synth-pop");
  assert_eq!(generated_title("Bright uplifting synth-pop, punchy drums"),"Bright uplifting synth-pop, punchy drums");
 }

#[test]
fn reopening_old_library_recovers_versions_auto_trashed_with_the_original() {
    let root=std::env::temp_dir().join(format!("yue2-legacy-cascade-recovery-{}",uuid::Uuid::now_v7().simple()));
    let path=root.join("library.sqlite");
    let media=root.join("media");
    let db=Library::open_at(path.clone(),media.clone()).unwrap();
    let make=|title:&str,metadata:serde_json::Value| {
        db.create_song(SongInput {
            title:title.into(),audio_path:None,caption:String::new(),lyrics:String::new(),
            metadata,generation_settings:serde_json::Value::Null,engine_id:"manual".into(),
            profile_id:None,replay_request:None,audio_codes:None,source:"manual".into()
        }).unwrap().id
    };
    let source=make("Cut short",serde_json::json!({}));
    let replay=make("Extended mix",serde_json::json!({"derived":{"from":source,"tool":"replay"}}));
    let cover=make("New cover",serde_json::json!({"derived":{"from":source,"tool":"cover"}}));
    let stems=make("Vocals",serde_json::json!({"derived":{"from":source,"tool":"stems"}}));
    let intentionally_deleted=make("A different unwanted song",serde_json::json!({}));
    db.set_song_trashed(&source,true,None).unwrap();
    for id in [&replay,&cover,&stems] {
        db.set_song_trashed(id,true,Some(&source)).unwrap();
    }
    db.set_song_trashed(&intentionally_deleted,true,None).unwrap();
    drop(db);

    // Opening an existing portable library with the fix restores only songs
    // accidentally binned by the previous cascading-delete behaviour.
    let upgraded=Library::open_at(path,media).unwrap();
    let active:std::collections::HashSet<String>=upgraded.list_songs().unwrap().into_iter().map(|song|song.id).collect();
    for id in [&replay,&cover,&stems] {
        assert!(active.contains(id),"independent track {id} should be restored");
        let record=upgraded.get_song(id).unwrap().unwrap();
        assert_eq!(record.metadata.pointer("/derived/from").and_then(serde_json::Value::as_str),Some(source.as_str()),"provenance is preserved");
        assert!(record.metadata.get("deleted_with").is_none());
    }
    let remaining_bin:std::collections::HashSet<String>=upgraded.trashed_songs().unwrap().into_iter().map(|song|song.id).collect();
    assert_eq!(remaining_bin,std::collections::HashSet::from([source,intentionally_deleted]),"only actual deletions remain in the bin");
    drop(upgraded);
    let _=fs::remove_dir_all(root);
}

#[test]
fn tags_respect_shared_audio_after_a_portable_move_and_while_in_trash() {
    let root = tempfile::tempdir().unwrap();
    let media = root.path().join("media");
    std::fs::create_dir_all(media.join("alternate")).unwrap();
    let recording = media.join("same.wav");
    std::fs::write(&recording, b"shared").unwrap();
    let library = Library::open_at(root.path().join("library.sqlite"), media.clone()).unwrap();
    let make = |path: PathBuf| {
        library.create_song(serde_json::from_value(serde_json::json!({
            "title": "Take", "engine_id": "manual", "audio_path": path
        })).unwrap()).unwrap()
    };
    let first = make(recording.clone());
    let path = library.media_path_for_song(&first).unwrap();
    std::fs::write(media.join("alternate/same.wav"), b"independent").unwrap();
    make(media.join("alternate/same.wav"));
    assert!(!library.audio_has_other_owner(&first.id, &path).unwrap());
    let moved = make(root.path().join("old-install/same.wav"));
    library.set_song_trashed(&moved.id, true, None).unwrap();
    assert!(library.audio_has_other_owner(&first.id, &path).unwrap());
}

#[test]
fn reopening_restores_only_independent_versions_auto_trashed_with_their_source() {
    let root = env::temp_dir().join(format!("yue2-legacy-bin-{}", uuid::Uuid::now_v7()));
    let open = || Library::open_at(root.join("library.sqlite"), root.join("media")).unwrap();
    let library = open();
    let make = |tool: &str, deleted_with: Option<&str>| {
        let song = library.create_song(SongInput {
            title: tool.into(), audio_path: None, caption: String::new(), lyrics: String::new(),
            metadata: serde_json::json!({"derived":{"from":"source","tool":tool}}),
            generation_settings: serde_json::Value::Null, engine_id: "manual".into(),
            profile_id: None, replay_request: None, audio_codes: None, source: "manual".into(),
        }).unwrap();
        library.set_song_trashed(&song.id, true, deleted_with).unwrap();
        song.id
    };
    let cover = make("cover", Some("source"));
    let replay = make("replay", Some("source"));
    let stem = make("stems", Some("source"));
    let manual = make("cover", None);
    let mismatch = make("processing", Some("other"));
    drop(library);
    for _ in 0..2 {
        let reopened = open();
        for id in [&cover, &replay, &stem] {
            let version = reopened.get_song(id).unwrap().unwrap();
            assert!(!is_trashed(&version));
            assert_eq!(trashed_with(&version), None);
            assert_eq!(version.metadata["derived"]["from"], "source");
        }
        for id in [&manual, &mismatch] {
            assert!(is_trashed(&reopened.get_song(id).unwrap().unwrap()));
        }
    }
    fs::remove_dir_all(root).unwrap();
}
#[test]fn imports_audio_and_full_provenance_atomically(){let root=std::env::temp_dir().join(format!("yue2-library-test-{}",uuid::Uuid::now_v7()));let db=Library::open_at(root.join("library.sqlite"),root.join("media")).unwrap();let result=db.import_generated_song(GeneratedSongInput{title:None,metadata:serde_json::Value::Null,caption:"c".into(),lyrics:"l".into(),generation_settings:serde_json::json!({"seed":1}),replay_request:Some(serde_json::json!({"audio_codes":"1,2,3,4,5,6,7,8","seed":1})),audio_codes:Some(serde_json::json!("1,2,3,4,5,6,7,8")),engine_id:"mm".into(),profile_id:Some("recommended-light".into()),source:"local_generation".into(),audio_extension:"mp3",audio:b"ID3".to_vec()}).unwrap();assert_eq!(db.get_song(&result.song.id).unwrap().unwrap().audio_codes,Some(serde_json::json!("1,2,3,4,5,6,7,8")));assert_eq!(fs::read(db.media_file(&result.audio_filename).unwrap()).unwrap(),b"ID3");drop(db);fs::remove_dir_all(&root).unwrap();}
#[test]fn playlist_can_be_read_updated_and_deleted(){let root=std::env::temp_dir().join(format!("yue2-playlist-test-{}",uuid::Uuid::now_v7()));let db=Library::open_at(root.join("library.sqlite"),root.join("media")).unwrap();let song_a=db.create_song(SongInput{title:"A".into(),audio_path:None,caption:String::new(),lyrics:String::new(),metadata:serde_json::Value::Null,generation_settings:serde_json::Value::Null,engine_id:"manual".into(),profile_id:None,replay_request:None,audio_codes:None,source:"manual".into()}).unwrap().id;let song_b=db.create_song(SongInput{title:"B".into(),audio_path:None,caption:String::new(),lyrics:String::new(),metadata:serde_json::Value::Null,generation_settings:serde_json::Value::Null,engine_id:"manual".into(),profile_id:None,replay_request:None,audio_codes:None,source:"manual".into()}).unwrap().id;let created=db.create_playlist(PlaylistInput{name:"Drafts".into(),description:None,song_ids:vec![song_a]}).unwrap();let updated=db.update_playlist(&created.id,PlaylistInput{name:"Finished".into(),description:Some("native".into()),song_ids:vec![song_b.clone()]}).unwrap().unwrap();assert_eq!(updated.name,"Finished");assert_eq!(db.get_playlist(&created.id).unwrap().unwrap().song_ids,vec![song_b]);assert!(db.delete_playlist(&created.id).unwrap());assert!(db.get_playlist(&created.id).unwrap().is_none());drop(db);fs::remove_dir_all(&root).unwrap();}
#[test]fn measures_wav_duration_from_the_header_and_mp3_from_its_bitrate(){
 // 1 second of 44.1 kHz stereo 16-bit PCM.
 let mut wav=Vec::new();
 wav.extend_from_slice(b"RIFF"); wav.extend_from_slice(&0u32.to_le_bytes()); wav.extend_from_slice(b"WAVE");
 wav.extend_from_slice(b"fmt "); wav.extend_from_slice(&16u32.to_le_bytes());
 wav.extend_from_slice(&1u16.to_le_bytes()); wav.extend_from_slice(&2u16.to_le_bytes());
 wav.extend_from_slice(&44100u32.to_le_bytes()); wav.extend_from_slice(&176400u32.to_le_bytes());
 wav.extend_from_slice(&4u16.to_le_bytes()); wav.extend_from_slice(&16u16.to_le_bytes());
 wav.extend_from_slice(b"data"); wav.extend_from_slice(&176400u32.to_le_bytes());
 wav.resize(wav.len()+176400,0);
 assert!((audio_duration_seconds(&wav,"wav",None).unwrap()-1.0).abs()<0.001);
 // 128 kbps MP3: 16 kB is one second.
 assert!((audio_duration_seconds(&vec![0u8;16000],"mp3",Some(128)).unwrap()-1.0).abs()<0.01);
 assert!(audio_duration_seconds(b"not audio","wav",None).is_none());
}

#[test]fn an_imported_mp3_is_measured_from_its_frames_not_an_assumed_bitrate(){
 // 77 frames of MPEG-1 Layer III, 320 kbps, 44.1 kHz: 1044 bytes and 1152 samples each.
 let mut mp3=Vec::new();
 for _ in 0..77{ mp3.extend_from_slice(&[0xFF,0xFB,0xE0,0x00]); mp3.resize(mp3.len()+1040,0); }
 let seconds=audio_duration_seconds(&mp3,"mp3",None).unwrap();
 assert!((seconds-77.0*1044.0*8.0/320_000.0).abs()<0.05,"{seconds}");
}
#[test]fn a_generated_song_gets_a_readable_title_instead_of_the_whole_caption(){
 assert_eq!(generated_title("cinematic synthwave instrumental, 1980s analog synthesizers, warm bassline, soaring lead melody, polished production"),"cinematic synthwave instrumental, 1980s analog");
 assert_eq!(generated_title("Night drive. Wide synths"),"Night drive");
 assert_eq!(generated_title("   "),"Untitled track");
}}
#[cfg(test)]
mod edit_tests {
    use super::*;

    #[test]
    fn a_rename_keeps_the_processed_versions_and_the_original() {
        let stored = serde_json::json!({ "tags": ["a"], "audio_versions": [{ "id": "v1", "file": "v1.wav" }], "original_audio_path": "song.mp3", "active_version": "v1" });
        let merged = merged_metadata(&stored, serde_json::json!({ "tags": ["b"], "bpm": 120 }));
        assert_eq!(merged["tags"], serde_json::json!(["b"]));
        assert_eq!(merged["bpm"], 120);
        assert_eq!(merged["active_version"], "v1");
        assert_eq!(merged["audio_versions"][0]["file"], "v1.wav");
        assert_eq!(merged["original_audio_path"], "song.mp3");
    }

    #[test]
    fn an_edit_neither_changes_nor_makes_a_like_or_rating() {
        let liked = serde_json::json!({ "liked": true, "liked_at": "100", "rating": 4 });
        let merged = merged_metadata(&liked, serde_json::json!({ "liked": false, "rating": 2, "tags": ["x"] }));
        assert_eq!(merged["liked"], true, "an older copy of the metadata does not take the like back");
        assert_eq!(merged["liked_at"], "100");
        assert_eq!(merged["rating"], 4);
        let merged = merged_metadata(&serde_json::json!({ "tags": [] }), liked);
        assert!(merged.get("liked").is_none() && merged.get("liked_at").is_none(), "only the like route sets it");
        assert!(merged.get("rating").is_none(), "a stale edit does not restore a removed rating");
        let merged = merged_metadata(&serde_json::Value::Null, serde_json::json!({ "liked": true }));
        assert!(merged.get("liked").is_none(), "nor on a song with no metadata yet");
        let merged = merged_metadata(&serde_json::json!({ "liked": true, "liked_at": "100", "karaoke": { "file": "k.json" } }), serde_json::Value::Null);
        assert_eq!(merged["liked"], true, "an edit with no metadata leaves it as it is");
        assert_eq!(merged["karaoke"]["file"], "k.json");
    }

    #[test]
    fn library_update_uses_the_stored_rating_instead_of_the_clients_copy() {
        let root = tempfile::tempdir().unwrap();
        let db = Library::open_at(root.path().join("library.sqlite"), root.path().join("media")).unwrap();
        let original = serde_json::json!({ "title": "Track", "engine_id": "manual" });
        let song = db.create_song(serde_json::from_value(original.clone()).unwrap()).unwrap();
        db.set_song_rating(&song.id, Some(2)).unwrap();
        let mut stale_edit = original;
        stale_edit["title"] = serde_json::json!("Renamed track");
        stale_edit["metadata"] = db.get_song(&song.id).unwrap().unwrap().metadata;
        let latest = db.set_song_rating(&song.id, Some(4)).unwrap().unwrap();

        db.update_song(&song.id, serde_json::from_value(stale_edit.clone()).unwrap()).unwrap();
        let edited = db.get_song(&song.id).unwrap().unwrap();
        assert_eq!(edited.title, "Renamed track");
        assert_eq!(edited.metadata, latest.metadata);

        db.set_song_rating(&song.id, None).unwrap();
        db.update_song(&song.id, serde_json::from_value(stale_edit).unwrap()).unwrap();
        let edited = db.get_song(&song.id).unwrap().unwrap();
        assert!(edited.metadata.get("rating").is_none());
        assert_eq!(edited.metadata["liked"], true);
        assert_eq!(edited.metadata["liked_at"], latest.metadata["liked_at"]);
    }

    fn commit_edit_on_library_write(db: &Library, path: &Path, edit: impl FnOnce(&Connection)) {
        thread_local! {
            static PENDING_EDIT: std::cell::RefCell<Option<Connection>> = const { std::cell::RefCell::new(None) };
        }

        let mut connection = db.connection.lock().unwrap();
        connection.pragma_update(None, "journal_mode", "WAL").unwrap();
        // Commit the other writer exactly when the edit first needs the write lock.
        connection.busy_handler(Some(|_| PENDING_EDIT.with(|pending| {
            pending.borrow_mut().take().is_some_and(|connection| connection.execute_batch("COMMIT").is_ok())
        }))).unwrap();
        drop(connection);

        let connection = Connection::open(path).unwrap();
        connection.execute_batch("BEGIN IMMEDIATE").unwrap();
        edit(&connection);
        PENDING_EDIT.with(|pending| assert!(pending.replace(Some(connection)).is_none()));
    }

    #[test]
    fn library_note_and_karaoke_keep_a_rating_committed_by_another_writer() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("library.sqlite");
        let db = Library::open_at(path.clone(), root.path().join("media")).unwrap();
        let song = db.create_song(serde_json::from_value(serde_json::json!({
            "title": "Track", "engine_id": "manual", "metadata": { "liked": true, "liked_at": "100" }
        })).unwrap()).unwrap();

        let commit_rating_on_write = |rating: u8| {
            commit_edit_on_library_write(&db, &path, |connection| {
                connection.execute(
                    "UPDATE songs SET metadata_json=json_set(metadata_json,'$.rating',?) WHERE id=?",
                    params![rating, song.id],
                ).unwrap();
            });
        };

        commit_rating_on_write(4);
        let edited = db.set_song_note(&song.id, "A note").unwrap().unwrap();
        assert_eq!(edited.metadata["rating"], 4);
        assert_eq!(edited.metadata["note"], "A note");

        commit_rating_on_write(5);
        db.set_song_lrc(&song.id, "[00:01.00] One").unwrap();
        let stored = db.get_song(&song.id).unwrap().unwrap();
        assert_eq!(stored.metadata["rating"], 5);
        assert_eq!(stored.metadata["liked_at"], "100");
        assert_eq!(stored.metadata["note"], "A note");
        assert_eq!(stored.metadata["lrc"], "[00:01.00] One");
    }

    #[test]
    fn library_lyrics_edit_keeps_a_title_and_a_note_committed_by_another_writer() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("library.sqlite");
        let db = Library::open_at(path.clone(), root.path().join("media")).unwrap();
        let song = db.create_song(serde_json::from_value(serde_json::json!({
            "title": "Track", "engine_id": "manual", "caption": "style", "lyrics": "old words", "metadata": { "note": "mine" }
        })).unwrap()).unwrap();

        commit_edit_on_library_write(&db, &path, |connection| {
            connection.execute("UPDATE songs SET title='Renamed' WHERE id=?", params![song.id]).unwrap();
        });
        let (edited, _) = db.set_song_lyrics(&song.id, "new words", None).unwrap().unwrap();
        assert_eq!(edited.lyrics, "new words");
        let stored = db.get_song(&song.id).unwrap().unwrap();
        assert_eq!((stored.title.as_str(), stored.caption.as_str(), stored.lyrics.as_str()), ("Renamed", "style", "new words"));
        assert_eq!(stored.metadata["note"], "mine");
        assert!(db.set_song_lyrics("missing", "words", None).unwrap().is_none());
        assert_eq!(db.set_song_lyrics(&song.id, "", None).unwrap().unwrap().0.lyrics, "");
    }

    #[test]
    fn the_words_route_stores_the_words_alone_and_refuses_a_missing_song_with_its_code() {
        use axum::Json;
        let root = tempfile::tempdir().unwrap();
        let db = Library::open_at(root.path().join("library.sqlite"), root.path().join("media")).unwrap();
        let song = db.create_song(serde_json::from_value(serde_json::json!({
            "title": "Harbour", "engine_id": "test", "caption": "style", "lyrics": "old", "metadata": { "note": "mine" },
        })).unwrap()).unwrap();

        let (stored, changed) = crate::store_song_lyrics(&db, &song.id, "new words", None).unwrap();
        assert!(changed);
        assert_eq!((stored.title.as_str(), stored.caption.as_str(), stored.lyrics.as_str()), ("Harbour", "style", "new words"));
        assert_eq!(stored.metadata["note"], "mine");
        assert!(!crate::store_song_lyrics(&db, &song.id, "new words", None).unwrap().1, "the same words are not a change");

        let (status, Json(error)) = crate::store_song_lyrics(&db, "missing", "words", None).unwrap_err();
        assert_eq!(status, axum::http::StatusCode::NOT_FOUND);
        assert_eq!(error.code, Some("song_not_found"));
    }

    #[test]
    fn the_words_route_checks_expected_lyrics_after_taking_the_write_lock() {
        use axum::{Json, http::StatusCode};
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("library.sqlite");
        let db = Library::open_at(path.clone(), root.path().join("media")).unwrap();
        let song = db.create_song(serde_json::from_value(serde_json::json!({
            "title": "Harbour", "engine_id": "test", "lyrics": "  "
        })).unwrap()).unwrap();

        commit_edit_on_library_write(&db, &path, |connection| {
            connection.execute("UPDATE songs SET lyrics=? WHERE id=?", params!["Handwritten", song.id]).unwrap();
        });
        let (status, Json(error)) = crate::store_song_lyrics(&db, &song.id, "Recognised", Some(&song.lyrics)).unwrap_err();
        assert_eq!((status, error.code), (StatusCode::CONFLICT, Some("song_lyrics_changed")));
        assert_eq!(db.get_song(&song.id).unwrap().unwrap().lyrics, "Handwritten");

        let (stored, changed) = crate::store_song_lyrics(&db, &song.id, "Edited", Some("Handwritten")).unwrap();
        assert!(changed);
        assert_eq!(stored.lyrics, "Edited");
    }

    #[test]
    fn library_removing_a_take_preserves_a_concurrent_version_selection() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("library.sqlite");
        let media = root.path().join("media");
        fs::create_dir(&media).unwrap();
        let original = media.join("original.wav");
        let first = media.join("first.wav");
        let second = media.join("second.wav");
        for file in [&original, &first, &second] {
            fs::write(file, []).unwrap();
        }
        let db = Library::open_at(path.clone(), media).unwrap();
        let song = db.create_song(serde_json::from_value(serde_json::json!({
            "title": "Track", "engine_id": "manual", "audio_path": first, "metadata": {
                "original_audio_path": original,
                "active_version": "first",
                "audio_versions": [{ "id": "first", "file": "first.wav" }, { "id": "second", "file": "second.wav" }]
            }
        })).unwrap()).unwrap();

        commit_edit_on_library_write(&db, &path, |connection| {
            connection.execute(
                "UPDATE songs SET metadata_json=json_set(metadata_json,'$.active_version','second'), audio_path=? WHERE id=?",
                params![second.to_str().unwrap(), song.id],
            ).unwrap();
        });

        let (removed, file) = db.remove_song_version(&song.id, "first").unwrap().unwrap();
        assert_eq!(file, Some(first));
        assert_eq!(removed.metadata["active_version"], "second");
        assert_eq!(removed.metadata["audio_versions"], serde_json::json!([{ "id": "second", "file": "second.wav" }]));
        assert_eq!(removed.audio_path.as_deref().map(Path::new), Some(second.as_path()));
    }

    #[test]
    fn library_version_resolution_runs_unlocked_and_rejects_a_changed_source() {
        let root = tempfile::tempdir().unwrap();
        let media = root.path().join("media");
        fs::create_dir(&media).unwrap();
        for file in ["original.wav", "take.wav", "replacement.wav"] {
            fs::write(media.join(file), []).unwrap();
        }
        let db = Library::open_at(root.path().join("library.sqlite"), media.clone()).unwrap();
        let song = db.create_song(serde_json::from_value(serde_json::json!({
            "title": "Track", "engine_id": "manual", "metadata": {
                "original_audio_path": root.path().join("old-media/original.wav"),
                "audio_versions": [{ "id": "take", "file": "take.wav" }]
            }
        })).unwrap()).unwrap();

        let selected = db.edit_song_prepared(&song.id, |snapshot| {
            assert!(db.connection.try_lock().is_ok());
            db.set_song_rating(&song.id, Some(4))?;
            db.resolve_song_version(snapshot, "take")
        }, |snapshot, song, audio| Library::apply_song_version(snapshot, song, "take", audio)).unwrap().unwrap();
        assert_eq!(selected.metadata["rating"], 4);
        assert_eq!(selected.metadata["active_version"], "take");

        let error = db.edit_song_prepared(&song.id, |snapshot| {
            let audio = db.resolve_song_version(snapshot, "take")?;
            db.edit_song(&song.id, |song| {
                song.metadata["audio_versions"][0]["file"] = Value::from("replacement.wav");
                Ok(())
            })?;
            Ok(audio)
        }, |snapshot, song, audio| Library::apply_song_version(snapshot, song, "take", audio)).unwrap_err();
        assert_eq!(error.to_string(), "the track's audio version changed while finding its file");
        let latest = db.select_song_version(&song.id, "take").unwrap().unwrap();
        assert_eq!(latest.audio_path.as_deref().map(Path::new), Some(media.join("replacement.wav").as_path()));

        let (restored, removed_file) = db.remove_song_version(&song.id, "take").unwrap().unwrap();
        assert_eq!(removed_file, Some(media.join("replacement.wav")));
        assert_eq!(restored.metadata["audio_versions"], serde_json::json!([]));
        assert_eq!(restored.metadata["active_version"], "original");
        assert_eq!(restored.metadata["rating"], 4);
        assert_eq!(restored.audio_path.as_deref().map(Path::new), Some(media.join("original.wav").canonicalize().unwrap().as_path()));
    }

    #[test]
    fn library_restores_a_missing_minimax_profile_only_for_matching_weights() {
        let root = tempfile::tempdir().unwrap();
        let db = Library::open_at(root.path().join("library.sqlite"), root.path().join("media")).unwrap();
        let mut replay = serde_json::json!({
            "lm_model":"MiniMax-Music3-language_model-Q8_0.gguf",
            "depth_model":"MiniMax-Music3-rvq_depth_decoder-Q8_0.gguf",
            "cond_model":"MiniMax-Music3-condition_encoder-F32.gguf",
            "dit_model":"MiniMax-Music3-transformer-Q8_0.gguf",
            "vae_model":"MiniMax-Music3-vocoder-F32.gguf"
        });
        for expected in [Some("quality-q8"), None] {
            let take = db.create_song(serde_json::from_value(serde_json::json!({
                "title":"Legacy take", "engine_id":"minimaxmusic-cpp", "replay_request":replay
            })).unwrap()).unwrap();
            let stored = db.get_song(&take.id).unwrap().unwrap();
            assert_eq!(stored.profile_id.as_deref(), expected);
            replay["dit_model"] = serde_json::json!("custom.gguf");
        }
    }

    #[test]
    fn replacing_a_shared_cover_keeps_the_other_tracks_artwork_even_in_the_bin() {
        let root = tempfile::tempdir().unwrap();
        let db = Library::open_at(root.path().join("library.sqlite"), root.path().join("media")).unwrap();
        let create = |metadata| db.create_song(serde_json::from_value(serde_json::json!({
            "title":"Take", "metadata":metadata, "engine_id":"manual", "source":"external_import"
        })).unwrap()).unwrap();
        let first = create(serde_json::json!({}));
        let first = db.store_placeholder_cover(&first.id, b"first", "image/png", "wave", Some("credit")).unwrap();
        let shared = db.cover_path_for_song(&first).unwrap().0;
        let other = create(first.metadata.clone());
        db.set_song_trashed(&other.id, true, None).unwrap();
        let edited = db.store_song_cover(&first.id, b"second", "image/png").unwrap();
        let new_file = db.cover_path_for_song(&edited).unwrap().0;
        assert_ne!(shared, new_file);
        assert_eq!(fs::read(&shared).unwrap(), b"first");
        assert_eq!(fs::read(&new_file).unwrap(), b"second");
        db.remove_placeholder_cover(&other.id).unwrap().unwrap();
        assert!(!shared.exists());
        assert!(db.remove_placeholder_cover(&first.id).unwrap().is_none());
        assert_eq!(fs::read(new_file).unwrap(), b"second");
    }

    #[test]
    fn renaming_an_import_keeps_the_source_and_exact_generation_parameters() {
        let root = tempfile::tempdir().unwrap();
        let db = Library::open_at(root.path().join("library.sqlite"), root.path().join("media")).unwrap();
        let settings = serde_json::json!({"seed": 9007199254740993_i64, "lm_seed": i64::MAX});
        let song = db.create_song(SongInput {
            title: "Old".into(), audio_path: Some("take.wav".into()), caption: "Original style".into(),
            lyrics: "Original words".into(), metadata: serde_json::json!({"tags":["live"]}),
            generation_settings: settings.clone(), engine_id: "ace-step".into(), profile_id: Some("q8".into()),
            replay_request: Some(settings.clone()), audio_codes: Some(serde_json::json!([4,5])), source: "import".into(),
        }).unwrap();
        let renamed = db.rename_song(&song.id, "New").unwrap().unwrap();
        assert_eq!(renamed.title, "New");
        let stored = db.get_song(&song.id).unwrap().unwrap();
        assert_eq!(stored.source, song.source);
        assert_eq!(stored.generation_settings, settings);
        assert_eq!(stored.replay_request, song.replay_request);
        assert_eq!(stored.audio_codes, song.audio_codes);
        assert_eq!(stored.profile_id, song.profile_id);
        assert_eq!(stored.engine_id, song.engine_id);
        assert_eq!(stored.metadata, song.metadata);
        assert!(db.rename_song("missing", "New").unwrap().is_none());
    }

    #[test]
    fn a_like_is_kept_with_the_song_and_the_latest_comes_first() {
        let root = std::env::temp_dir().join(format!("library-liked-{}", uuid::Uuid::now_v7().simple()));
        let db = Library::open_at(root.join("library.sqlite"), root.join("media")).unwrap();
        let song = |title: &str| db.create_song(SongInput { title: title.into(), audio_path: None, caption: String::new(), lyrics: String::new(), metadata: serde_json::json!({ "tags": ["t"] }), generation_settings: serde_json::Value::Null, engine_id: "manual".into(), profile_id: None, replay_request: None, audio_codes: None, source: "manual".into() }).unwrap().id;
        let (first, second) = (song("first"), song("second"));
        assert!(db.liked_songs().unwrap().is_empty());
        db.set_song_liked(&first, true).unwrap();
        // the stamp is in seconds: the second like lands a second later
        let mut older = db.get_song(&first).unwrap().unwrap();
        older.metadata["liked_at"] = serde_json::json!("1");
        db.save_song(&older).unwrap();
        db.set_song_liked(&second, true).unwrap();
        let liked: Vec<String> = db.liked_songs().unwrap().into_iter().map(|song| song.id).collect();
        assert_eq!(liked, vec![second.clone(), first.clone()], "the latest like first");
        let stamp = db.get_song(&second).unwrap().unwrap().metadata["liked_at"].clone();
        db.set_song_liked(&second, true).unwrap();
        assert_eq!(db.get_song(&second).unwrap().unwrap().metadata["liked_at"], stamp, "liking again keeps the moment of the first like");
        db.set_song_liked(&second, false).unwrap();
        let taken_back = db.get_song(&second).unwrap().unwrap();
        assert!(taken_back.metadata.get("liked").is_none() && taken_back.metadata.get("liked_at").is_none());
        assert_eq!(taken_back.metadata["tags"][0], "t", "the rest of the metadata stays");
        assert!(db.set_song_liked("gone", true).unwrap().is_none());
        drop(db);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn rating_likes_the_song_without_editing_it_and_can_be_removed_separately() {
        let root = tempfile::tempdir().unwrap();
        let db = Library::open_at(root.path().join("library.sqlite"), root.path().join("media")).unwrap();
        let mut song = db.create_song(serde_json::from_value(serde_json::json!({
            "title": "track", "engine_id": "manual", "metadata": { "tags": ["t"] }
        })).unwrap()).unwrap();
        song.updated_at = "2".into();
        db.save_song(&song).unwrap();
        let id = &song.id;

        let rated = db.set_song_rating(id, Some(3)).unwrap().unwrap();
        assert_eq!(rated.metadata["rating"], 3);
        assert_eq!(rated.metadata["liked"], true);
        assert!(rated.metadata["liked_at"].as_str().unwrap().parse::<u64>().unwrap() > 0);
        assert_eq!(db.liked_songs().unwrap()[0].id, *id);

        let changed = db.set_song_rating(id, Some(5)).unwrap().unwrap();
        assert_eq!(changed.metadata["rating"], 5);
        assert_eq!(changed.metadata["liked_at"], rated.metadata["liked_at"]);
        db.set_song_rating(id, None).unwrap();
        let cleared = db.get_song(id).unwrap().unwrap();
        assert!(cleared.metadata.get("rating").is_none());
        assert_eq!(cleared.metadata["liked"], true);
        assert_eq!(cleared.metadata["liked_at"], rated.metadata["liked_at"]);

        db.set_song_rating(id, Some(1)).unwrap();
        db.set_song_liked(id, false).unwrap();
        let unliked = db.get_song(id).unwrap().unwrap();
        let mut metadata = unliked.metadata.clone();
        let revision = metadata.as_object_mut().unwrap().remove("reaction_revision").unwrap();
        assert!(revision.is_string());
        assert_eq!(metadata, song.metadata);
        assert_eq!(unliked.updated_at, song.updated_at);

        for invalid in ["2026-12-01T00:00:00Z", "-1", "18446744073709551616"] {
            let error = db.set_song_liked_at(id, true, Some(invalid)).unwrap_err();
            assert_eq!(error.to_string(), "liked_at must be Unix epoch seconds");
        }
        assert_eq!(db.get_song(id).unwrap().unwrap().metadata, unliked.metadata);
        let restored = db.set_song_liked_at(id, true, Some("100")).unwrap().unwrap();
        assert_eq!(restored.metadata["liked"], true);
        assert_eq!(restored.metadata["liked_at"], "100");
        assert!(restored.metadata.get("rating").is_none());
        let rerated = db.set_song_rating(id, Some(2)).unwrap().unwrap();
        assert_eq!(rerated.metadata["liked_at"], "100");
        assert_eq!(rerated.updated_at, song.updated_at);
        assert!(db.set_song_rating(id, Some(0)).is_err());
        assert!(db.set_song_rating(id, Some(6)).is_err());
        assert!(db.set_song_rating("gone", Some(1)).unwrap().is_none());
    }

    #[test]
    fn a_song_in_the_bin_leaves_every_list_and_comes_back_whole() {
        let root = std::env::temp_dir().join(format!("library-bin-{}", uuid::Uuid::now_v7().simple()));
        let db = Library::open_at(root.join("library.sqlite"), root.join("media")).unwrap();
        let song = |title: &str| db.create_song(SongInput { title: title.into(), audio_path: None, caption: String::new(), lyrics: String::new(), metadata: serde_json::json!({ "lrc": "[00:01.00] la" }), generation_settings: serde_json::Value::Null, engine_id: "manual".into(), profile_id: None, replay_request: None, audio_codes: None, source: "manual".into() }).unwrap().id;
        let (kept, binned, stem) = (song("kept"), song("binned"), song("binned В· vocals"));
        db.set_song_liked(&binned, true).unwrap();
        db.set_song_trashed(&binned, true, None).unwrap();
        db.set_song_trashed(&stem, true, Some(&binned)).unwrap();
        let listed: Vec<String> = db.list_songs().unwrap().into_iter().map(|song| song.id).collect();
        assert_eq!(listed, vec![kept.clone()]);
        assert!(db.liked_songs().unwrap().is_empty(), "a liked song in the bin is not among the liked");
        let trashed = db.trashed_songs().unwrap();
        assert_eq!(trashed.len(), 2);
        assert!(trashed.iter().any(|song| trashed_with(song) == Some(binned.as_str())));
        db.set_song_trashed(&binned, false, None).unwrap();
        db.set_song_trashed(&stem, false, None).unwrap();
        let back = db.get_song(&binned).unwrap().unwrap();
        assert!(!is_trashed(&back) && back.metadata.get("deleted_with").is_none());
        assert_eq!(back.metadata["lrc"], "[00:01.00] la", "its karaoke comes back with it");
        assert_eq!(back.metadata["liked"], true);
        assert_eq!(db.list_songs().unwrap().len(), 3);
        drop(db);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_stem_wears_the_cover_its_song_gets() {
        let root = std::env::temp_dir().join(format!("library-stem-cover-{}", uuid::Uuid::now_v7().simple()));
        let db = Library::open_at(root.join("library.sqlite"), root.join("media")).unwrap();
        let song = |title: &str, metadata: serde_json::Value| db.create_song(SongInput { title: title.into(), audio_path: None, caption: String::new(), lyrics: String::new(), metadata, generation_settings: serde_json::Value::Null, engine_id: "manual".into(), profile_id: None, replay_request: None, audio_codes: None, source: "manual".into() }).unwrap().id;
        let night = song("Night", serde_json::json!({}));
        let vocals = song("Night В· vocals", serde_json::json!({ "derived": { "from": night, "from_title": "Night", "tool": "stems", "settings": { "stem": "vocals" } } }));
        let cover = song("Night В· cover", serde_json::json!({ "derived": { "from": night, "from_title": "Night", "tool": "cover" } }));
        let png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3];
        db.store_song_cover(&night, &png, "image/png").unwrap();
        let stem = db.get_song(&vocals).unwrap().unwrap();
        let (path, media_type) = db.cover_path_for_song(&stem).expect("the stem has the song's cover");
        assert_eq!(fs::read(path).unwrap(), png);
        assert_eq!(media_type, "image/png");
        assert!(db.get_song(&cover).unwrap().unwrap().metadata.get("cover_filename").is_none(), "a cover version is a song of its own");
        drop(db);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn the_journal_keeps_its_latest_lines() {
        let root = std::env::temp_dir().join(format!("library-journal-{}", uuid::Uuid::now_v7().simple()));
        let db = Library::open_at(root.join("library.sqlite"), root.join("media")).unwrap();
        let line = |n: usize| JournalEntry { id: 0, at: String::new(), source: "agent".into(), tone: String::new(), verb: "created".into(), kind: "song".into(), target: format!("song {n}"), text: String::new() };
        for n in 0..502 {
            db.note_journal(&line(n)).unwrap();
        }
        let kept = db.journal(1000).unwrap();
        assert_eq!(kept.len(), 500, "the oldest lines go as new ones come");
        assert_eq!(kept[0].target, "song 501", "the newest first");
        assert!(!kept[0].at.is_empty(), "each line keeps its moment");
        assert!(db.remove_journal_entry(kept[0].id).unwrap());
        assert_eq!(db.journal(1).unwrap()[0].target, "song 500");
        db.clear_journal().unwrap();
        assert!(db.journal(10).unwrap().is_empty());
        drop(db);
        let _ = fs::remove_dir_all(root);
    }
}

#[cfg(test)]
mod media_tests {
    use super::*;

    #[test]
    #[cfg(windows)]
    fn a_library_whose_folder_moved_still_finds_its_songs() {
        let root = std::env::temp_dir().join(format!("library-moved-{}", uuid::Uuid::now_v7().simple()));
        let db = Library::open_at(root.join("library.sqlite"), root.join("media")).unwrap();
        fs::create_dir_all(root.join("media")).unwrap();
        fs::write(root.join("media").join("song.mp3"), b"ID3").unwrap();
        // stored while the portable folder sat on another drive
        let found = db.resolve_media(r"Z:\old place\data\media\song.mp3").unwrap();
        assert_eq!(found, root.join("media").join("song.mp3").canonicalize().unwrap());
        assert!(db.resolve_media(r"Z:\old place\data\media\gone.mp3").is_none());
        fs::write(root.join("outside.mp3"), b"ID3").unwrap();
        assert!(db.resolve_media(&root.join("outside.mp3").to_string_lossy()).is_none());
        let _ = fs::remove_dir_all(root);
    }
}


/// A song's generation as it was asked for, kept from the moment the engine
/// takes it. A job that is still `queued` or `running` when the studio opens
/// was cut off by it closing.
#[derive(Debug, Clone)]
pub struct StoredJob {
    pub id: String,
    pub submitted_at: u64,
    pub engine_id: String,
    pub title: Option<String>,
    pub style: String,
    pub lyrics: String,
    pub duration_seconds: f64,
    pub playlist_id: Option<String>,
    pub generation_settings: serde_json::Value,
    /// The request as it was sent, to make the song again.
    pub request: serde_json::Value,
    pub status: String,
    pub message: String,
    /// How many times it has been started again after being cut off.
    pub attempt: u32,
    /// The job that took its place when it was started again.
    pub resumed_as: Option<String>,
}

impl Library {
    pub(crate) fn save_score_result(&self, score: &crate::ScoreJob, limit: usize) -> Result<()> {
        let mut connection = self.connection.lock().unwrap();
        let transaction = connection.transaction()?;
        transaction.execute(
            "INSERT OR REPLACE INTO score_results(id, result_json) VALUES(?1, ?2)",
            params![score.id, serde_json::to_string(score)?],
        )?;
        transaction.execute(
            "DELETE FROM score_results WHERE rowid IN
             (SELECT rowid FROM score_results ORDER BY rowid DESC LIMIT -1 OFFSET ?1)",
            [i64::try_from(limit)?],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub(crate) fn score_result(&self, id: &str) -> Result<Option<crate::ScoreJob>> {
        let payload: Option<String> = self.connection.lock().unwrap().query_row(
            "SELECT result_json FROM score_results WHERE id = ?1", [id], |row| row.get(0),
        ).optional()?;
        payload.map(|json| serde_json::from_str(&json)).transpose().map_err(Into::into)
    }

    pub fn save_music_job(&self, job: &StoredJob) -> Result<()> {
        let mut guard = self.connection.lock().unwrap();
        let connection = guard.transaction()?;
        connection.execute(
            "INSERT OR REPLACE INTO music_jobs(id,submitted_at,engine_id,title,style,lyrics,duration_seconds,playlist_id,generation_settings_json,request_json,status,message,attempt,resumed_as) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
            params![job.id, job.submitted_at as i64, job.engine_id, job.title, job.style, job.lyrics, job.duration_seconds, job.playlist_id, job.generation_settings.to_string(), job.request.to_string(), job.status, job.message, job.attempt, job.resumed_as],
        )?;
        if let Some(playlist) = job.playlist_id.as_deref().filter(|id| crate::checkpoint_listening::is_playlist(id))
            && let Some(reference) = job.request["client_ref"].as_str().filter(|value| value.starts_with(playlist))
        {
            connection.execute(
                "INSERT INTO checkpoint_listening_jobs VALUES(?1,?2,?3)
                 ON CONFLICT(playlist_id,client_ref) DO UPDATE SET job_id=excluded.job_id",
                params![playlist,reference,job.id],
            )?;
        }
        connection.commit()?;
        Ok(())
    }

    pub(super) fn ensure_checkpoint_playlist(&self, id: &str, name: &str) -> Result<()> {
        let time = now();
        let inserted = self.connection.lock().unwrap().execute(
            "INSERT OR IGNORE INTO playlists(id,name,description,created_at,updated_at) VALUES(?1,?2,NULL,?3,?3)",
            params![id, name, time],
        )?;
        if inserted > 0 { crate::mcp::announce("library"); }
        Ok(())
    }

    /// The stable client reference identifies the same comparison after a service restart or a renamed take.
    pub(super) fn checkpoint_listening_job(&self, playlist: &str, client_ref: &str) -> Result<Option<String>> {
        self.connection.lock().unwrap().query_row(
            "SELECT c.job_id FROM checkpoint_listening_jobs c
             WHERE c.playlist_id=?1 AND c.client_ref=?2 AND EXISTS (
               SELECT 1 FROM playlist_songs ps JOIN songs s ON s.id=ps.song_id
               WHERE ps.playlist_id=c.playlist_id AND json_extract(s.metadata_json,'$.job_id')=c.job_id)
             UNION ALL SELECT j.id FROM music_jobs j WHERE j.playlist_id=?1
               AND json_extract(j.request_json,'$.client_ref')=?2
               AND j.status IN ('queued','running') LIMIT 1",
            params![playlist, client_ref], |row| row.get(0),
        ).optional().map_err(Into::into)
    }


    pub fn set_music_job_status(&self, id: &str, status: &str, message: &str) -> Result<()> {
        self.connection.lock().unwrap().execute("UPDATE music_jobs SET status=?1,message=?2 WHERE id=?3", params![status, message, id])?;
        Ok(())
    }

    pub fn forget_music_job(&self, id: &str) -> Result<()> {
        self.connection.lock().unwrap().execute("DELETE FROM music_jobs WHERE id=?1", params![id])?;
        Ok(())
    }

    /// Records that a cut-off job was started again as another.
    pub fn cancel_cut_off_music_job(&self, id: &str, resumed_as: Option<&str>, message: &str) -> Result<()> {
        self.connection.lock().unwrap().execute("UPDATE music_jobs SET status='cancelled',resumed_as=?1,message=?2 WHERE id=?3", params![resumed_as, message, id])?;
        Ok(())
    }

    /// Jobs the studio's last run did not see to the end, oldest first.
    pub fn unfinished_music_jobs(&self) -> Result<Vec<StoredJob>> {
        let connection = self.connection.lock().unwrap();
        let mut statement = connection.prepare("SELECT id,submitted_at,engine_id,title,style,lyrics,duration_seconds,playlist_id,generation_settings_json,request_json,status,message,attempt,resumed_as FROM music_jobs WHERE status IN ('queued','running') ORDER BY submitted_at, id")?;
        let jobs = statement.query_map([], stored_job_row)?;
        Ok(jobs.collect::<rusqlite::Result<_>>()?)
    }

    /// One kept job by its id, with the request it was sent with.
    pub fn music_job(&self, id: &str) -> Result<Option<StoredJob>> {
        let connection = self.connection.lock().unwrap();
        Ok(connection
            .query_row("SELECT id,submitted_at,engine_id,title,style,lyrics,duration_seconds,playlist_id,generation_settings_json,request_json,status,message,attempt,resumed_as FROM music_jobs WHERE id=?1", params![id], stored_job_row)
            .optional()?)
    }

    /// The newest jobs that ended without a result, failed or stopped.
    pub fn ended_music_jobs(&self, limit: usize) -> Result<Vec<StoredJob>> {
        let connection = self.connection.lock().unwrap();
        let mut statement = connection.prepare("SELECT id,submitted_at,engine_id,title,style,lyrics,duration_seconds,playlist_id,generation_settings_json,request_json,status,message,attempt,resumed_as FROM music_jobs WHERE status IN ('failed','cancelled') ORDER BY submitted_at DESC, id LIMIT ?1")?;
        let jobs = statement.query_map([limit as i64], stored_job_row)?;
        Ok(jobs.collect::<rusqlite::Result<_>>()?)
    }


    /// How many songs a job has put into the library, those in the trash among them: a job handed its tracks over
    /// one by one, and each carries the job's id.
    pub fn songs_of_music_job(&self, id: &str) -> Result<usize> {
        Ok(self.all_songs()?.iter().filter(|song| song.metadata.get("job_id").and_then(serde_json::Value::as_str) == Some(id)).count())
    }
}

fn stored_job_row(row: &rusqlite::Row) -> rusqlite::Result<StoredJob> {
    Ok(StoredJob {
        id: row.get(0)?,
        submitted_at: row.get::<_, i64>(1)? as u64,
        engine_id: row.get(2)?,
        title: row.get(3)?,
        style: row.get(4)?,
        lyrics: row.get(5)?,
        duration_seconds: row.get(6)?,
        playlist_id: row.get(7)?,
        generation_settings: json(row.get::<_, String>(8)?),
        request: json(row.get::<_, String>(9)?),
        status: row.get(10)?,
        message: row.get(11)?,
        attempt: row.get(12)?,
        resumed_as: row.get(13)?,
    })
}

#[cfg(test)]
mod stored_job_tests {
    use super::*;

    #[test]
    fn checkpoint_comparison_reuses_live_jobs_and_retries_failed_takes() {
        let folder = tempfile::tempdir().unwrap();
        let open = || Library::open_at(folder.path().join("library.sqlite"), folder.path().join("media")).unwrap();
        let library = open();
        library.ensure_checkpoint_playlist("group", "First name").unwrap();
        library.ensure_checkpoint_playlist("group", "Second name").unwrap();
        assert_eq!(library.get_playlist("group").unwrap().unwrap().name, "First name");
        let mut job = stored("job", "queued", 10);
        job.playlist_id = Some("group".into());
        job.request = serde_json::json!({"client_ref":"checkpoint/step-1"});
        library.save_music_job(&job).unwrap();
        drop(library);
        let library = open();
        assert_eq!(library.checkpoint_listening_job("group","checkpoint/step-1").unwrap().as_deref(),Some("job"));
        assert!(library.checkpoint_listening_job("group","checkpoint/step-2").unwrap().is_none());
        library.set_music_job_status("job","failed","device disconnected").unwrap();
        assert!(library.checkpoint_listening_job("group","checkpoint/step-1").unwrap().is_none());
    }

    #[test]
    fn checkpoint_audio_remains_reusable_after_the_finished_job_is_evicted() {
        for playlist in ["checkpoint-listen-v1-run1", "checkpoint-listen-v2-hash"] {
            checkpoint_audio_remains_reusable(playlist);
        }
    }

    fn checkpoint_audio_remains_reusable(playlist: &str) {
        let dir = tempfile::tempdir().unwrap();
        let library = Library::open_at(dir.path().join("db"), dir.path().join("media")).unwrap();
        let reference = format!("{playlist}/Base");
        library.ensure_checkpoint_playlist(playlist, "Audition").unwrap();
        let mut job = stored("job", "queued", 10);
        job.playlist_id = Some(playlist.into());
        job.request = serde_json::json!({"client_ref":reference});
        library.save_music_job(&job).unwrap();
        let song = library.create_song(serde_json::from_value(serde_json::json!({
            "title":"Base", "engine_id":"yue2-cpp", "metadata":{"job_id":"job"}
        })).unwrap()).unwrap();
        library.update_playlist(playlist, PlaylistInput {
            name:"Audition".into(),description:None,song_ids:vec![song.id],
        }).unwrap();
        library.forget_music_job("job").unwrap();
        assert_eq!(library.checkpoint_listening_job(playlist,&reference).unwrap().as_deref(), Some("job"));
    }

    fn stored(id: &str, status: &str, at: u64) -> StoredJob {
        StoredJob {
            id: id.into(),
            submitted_at: at,
            engine_id: "yue2-cpp".into(),
            title: Some("t".into()),
            style: "s".into(),
            lyrics: "l".into(),
            duration_seconds: 20.0,
            playlist_id: None,
            generation_settings: serde_json::json!({ "cot": "off" }),
            request: serde_json::json!({ "style": "s" }),
            status: status.into(),
            message: String::new(),
            attempt: 0,
            resumed_as: None,
        }
    }

    #[test]
    fn a_job_the_studio_closed_on_is_found_once_and_oldest_first() {
        let folder = tempfile::tempdir().unwrap();
        let library = Library::open_at(folder.path().join("library.sqlite"), folder.path().join("media")).unwrap();
        library.save_music_job(&stored("newer", "running", 20)).unwrap();
        library.save_music_job(&stored("older", "queued", 10)).unwrap();
        library.save_music_job(&stored("finished", "queued", 5)).unwrap();
        library.set_music_job_status("finished", "completed", "").unwrap();

        let reopened = Library::open_at(folder.path().join("library.sqlite"), folder.path().join("media")).unwrap();
        let ids: Vec<String> = reopened.unfinished_music_jobs().unwrap().into_iter().map(|job| job.id).collect();
        assert_eq!(ids, ["older", "newer"]);
        assert_eq!(reopened.unfinished_music_jobs().unwrap()[0].request, serde_json::json!({ "style": "s" }));

        reopened.set_music_job_status("newer", "cancelled", "The engine cancelled this job.").unwrap();
        let ended = Library::open_at(folder.path().join("library.sqlite"), folder.path().join("media")).unwrap().ended_music_jobs(10).unwrap();
        assert_eq!(ended.len(), 1);
        assert_eq!((ended[0].id.as_str(), ended[0].message.as_str()), ("newer", "The engine cancelled this job."));
        reopened.set_music_job_status("newer", "running", "").unwrap();
        reopened.cancel_cut_off_music_job("older", Some("again"), "started again").unwrap();
        let ids: Vec<String> = reopened.unfinished_music_jobs().unwrap().into_iter().map(|job| job.id).collect();
        assert_eq!(ids, ["newer"]);
    }


    #[test]
    fn the_songs_a_job_put_into_the_library_are_counted_with_those_in_the_trash() {
        let folder = tempfile::tempdir().unwrap();
        let library = Library::open_at(folder.path().join("library.sqlite"), folder.path().join("media")).unwrap();
        let song = |title: &str, job: &str| {
            let input: SongInput = serde_json::from_value(serde_json::json!({ "title": title, "engine_id": "yue2-cpp", "metadata": { "job_id": job } })).unwrap();
            library.create_song(input).unwrap()
        };
        song("first (1)", "batch");
        let second = song("first (2)", "batch");
        song("another", "other");
        library.set_song_trashed(&second.id, true, None).unwrap();
        assert_eq!(library.songs_of_music_job("batch").unwrap(), 2);
        assert_eq!(library.songs_of_music_job("other").unwrap(), 1);
        assert_eq!(library.songs_of_music_job("nobody").unwrap(), 0);
    }
}
