//! Tags on the tracks the studio writes.
//!
//! yue-server returns bare audio: no title, no artist, no cover, no lyrics. A
//! file like that lands in a player as "instrumental-04" with a blank square,
//! which is the wrong answer for a track that has all of those things stored
//! next to it. ACE-Step Studio tagged its exports, and so does this one.
//!
//! Tags go in each format's own place, written by lofty: ID3v2.4 on an MP3,
//! Vorbis comments with a picture block on a FLAC, RIFF INFO and an id3 chunk
//! on a WAV. Tagging never fails a
//! request: if a tag cannot be written the audio is still the audio, and the
//! caller says so in the log rather than losing the track.

use std::{fs, path::Path};

use anyhow::Context;

use lofty::config::{ParseOptions, WriteOptions};
use lofty::file::{FileType, TaggedFileExt};
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::prelude::{Accessor, ItemKey, TagExt};
use lofty::probe::Probe;
use lofty::tag::Tag;

/// What a player should show for one track.
#[derive(Debug, Clone, Default)]
pub struct TrackTags {
    pub title: String,
    /// The studio's own name, so a library of these files is recognisable.
    pub album: String,
    pub artist: String,
    /// The caption, trimmed to something a genre field can hold.
    pub genre: Option<String>,
    pub lyrics: Option<String>,
    pub bpm: Option<u32>,
    /// Cover image bytes with their media type, when the track has one.
    pub cover: Option<(String, Vec<u8>)>,
    /// The person's note on the track, in the format's own comment field.
    pub comment: Option<String>,
    /// The whole style prompt the track was made from.
    pub style: Option<String>,
    /// `settings_json`: what the track was made with, enough to make it again.
    pub settings: Option<String>,
}

/// The studios' own fields, the same in every studio so one reads another's
/// tracks: a user-defined text frame (TXXX) by its description in ID3v2, a
/// field by its name in Vorbis comments, the way MusicBrainz and ReplayGain
/// keep theirs.
pub const ID3_STYLE: &str = "Music Studio Style";
pub const ID3_SETTINGS: &str = "Music Studio Settings";
pub const VORBIS_STYLE: &str = "MUSIC_STUDIO_STYLE";
pub const VORBIS_SETTINGS: &str = "MUSIC_STUDIO_SETTINGS";
/// The version of the settings document; a reader takes only the versions it knows.
pub const SETTINGS_SCHEMA: u64 = 1;

/// The settings document a track carries: which studio made it, with what.
/// Strings that are paths on this computer stay out of the file, at any depth.
pub fn settings_json(app: &str, engine_id: &str, settings: &serde_json::Value) -> Option<String> {
    let kept = without_paths(settings)?;
    if !kept.as_object().is_some_and(|fields| !fields.is_empty()) {
        return None;
    }
    Some(serde_json::json!({ "schema": SETTINGS_SCHEMA, "app": app, "engine_id": engine_id, "settings": kept }).to_string())
}

fn without_paths(value: &serde_json::Value) -> Option<serde_json::Value> {
    use serde_json::Value;
    match value {
        Value::String(text) if is_local_path(text) => None,
        Value::Object(fields) => Some(Value::Object(fields.iter().filter_map(|(key, value)| Some((key.clone(), without_paths(value)?))).collect())),
        Value::Array(items) => Some(Value::Array(items.iter().filter_map(without_paths).collect())),
        other => Some(other.clone()),
    }
}

fn is_local_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    let drive = bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'\\' | b'/');
    drive || value.starts_with('/') || value.starts_with("\\\\") || value.starts_with("file:")
}

/// What a file says about itself: the standard fields any tagger writes and the studios' own.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ReadTags {
    pub title: Option<String>,
    pub lyrics: Option<String>,
    pub comment: Option<String>,
    pub style: Option<String>,
    /// The settings document, when it is one of a version this studio reads.
    pub settings: Option<serde_json::Value>,
}

/// Reads the tags of an audio file in memory; a file without tags, or one lofty cannot read, has none.
pub fn read_tags(audio: &[u8]) -> ReadTags {
    use lofty::file::AudioFile;
    let mut found = ReadTags::default();
    let text = |value: Option<std::borrow::Cow<'_, str>>| value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let Ok(probe) = Probe::new(std::io::Cursor::new(audio)).guess_file_type() else { return found };
    let file_type = probe.file_type();
    let options = ParseOptions::new().read_properties(false);
    if let Ok(file) = probe.options(options).read() {
        if let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) {
            found.title = text(tag.title());
            found.lyrics = text(tag.get_string(lyrics_key(tag.tag_type())).map(Into::into));
            found.comment = text(tag.comment());
        }
    }
    let mut reader = std::io::Cursor::new(audio);
    let (style, settings) = match file_type {
        Some(FileType::Mpeg) => lofty::mpeg::MpegFile::read_from(&mut reader, options)
            .ok()
            .and_then(|file| file.id3v2().map(|tag| (tag.get_user_text(ID3_STYLE).map(str::to_string), tag.get_user_text(ID3_SETTINGS).map(str::to_string))))
            .unwrap_or_default(),
        Some(FileType::Wav) => lofty::iff::wav::WavFile::read_from(&mut reader, options)
            .ok()
            .and_then(|file| file.id3v2().map(|tag| (tag.get_user_text(ID3_STYLE).map(str::to_string), tag.get_user_text(ID3_SETTINGS).map(str::to_string))))
            .unwrap_or_default(),
        Some(FileType::Flac) => lofty::flac::FlacFile::read_from(&mut reader, options)
            .ok()
            .and_then(|file| file.vorbis_comments().map(|tag| (tag.get(VORBIS_STYLE).map(str::to_string), tag.get(VORBIS_SETTINGS).map(str::to_string))))
            .unwrap_or_default(),
        _ => (None, None),
    };
    found.style = style.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    found.settings = settings
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .filter(|document| document["schema"].as_u64() == Some(SETTINGS_SCHEMA) && document["settings"].is_object());
    found
}

/// The formats the studio tags: the ones its tracks are kept in.
pub fn taggable(path: &Path) -> bool {
    matches!(FileType::from_path(path), Some(FileType::Mpeg | FileType::Flac | FileType::Wav))
}

/// Whether the file's own tag names the track. A FLAC always has a comment
/// block, holding at least the encoder's name, so a block alone is not a tag.
pub fn is_tagged(path: &Path) -> anyhow::Result<bool> {
    let file = Probe::open(path)?.options(ParseOptions::new().read_properties(false)).read()?;
    Ok(file.primary_tag().is_some_and(|tag| tag.title().is_some()))
}

/// Whether the file carries the studios' style field: a track stored before the
/// studio wrote it gets it once, at start.
pub fn carries_style(path: &Path) -> anyhow::Result<bool> {
    use lofty::file::AudioFile;
    let options = ParseOptions::new().read_properties(false);
    let mut file = std::fs::File::open(path)?;
    Ok(match FileType::from_path(path) {
        Some(FileType::Mpeg) => lofty::mpeg::MpegFile::read_from(&mut file, options)?.id3v2().is_some_and(|tag| tag.get_user_text(ID3_STYLE).is_some()),
        Some(FileType::Wav) => lofty::iff::wav::WavFile::read_from(&mut file, options)?.id3v2().is_some_and(|tag| tag.get_user_text(ID3_STYLE).is_some()),
        Some(FileType::Flac) => lofty::flac::FlacFile::read_from(&mut file, options)?.vorbis_comments().is_some_and(|tag| tag.get(VORBIS_STYLE).is_some()),
        _ => true,
    })
}

/// The tempo field of a tag: ID3 keeps a whole number in TBPM, Vorbis comments a BPM.
fn bpm_key(tag_type: lofty::tag::TagType) -> ItemKey {
    if tag_type == lofty::tag::TagType::Id3v2 { ItemKey::IntegerBpm } else { ItemKey::Bpm }
}

/// The lyrics field of a tag: ID3's USLT frame, Vorbis comments' LYRICS.
fn lyrics_key(tag_type: lofty::tag::TagType) -> ItemKey {
    if tag_type == lofty::tag::TagType::Id3v2 { ItemKey::UnsyncLyrics } else { ItemKey::Lyrics }
}

// On Windows canonicalizing a name asks its open handle for a final path,
// which can become the deleted old name during replacement. Coordinate the
// name lookup and open with the operation that publishes the staged file.
static AUDIO_PUBLICATION: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());

// MixLens and FFmpeg can hold a Windows handle without FILE_SHARE_DELETE.
// Serialize analysis with cover/tag publication for this recording only.
// Weak entries disappear on the next request; no library-sized lock table.
pub(super) async fn recording_guard(id: &str) -> tokio::sync::OwnedMutexGuard<()> {
    use std::collections::HashMap;
    use std::sync::{Arc, LazyLock, Mutex, Weak};
    type Lock = tokio::sync::Mutex<()>;
    static LOCKS: LazyLock<Mutex<HashMap<String, Weak<Lock>>>> = LazyLock::new(Mutex::default);
    let lock = {
        let mut locks = LOCKS.lock().unwrap_or_else(|e| e.into_inner());
        locks.retain(|_, lock| lock.strong_count() > 0);
        locks.get(id).and_then(Weak::upgrade).unwrap_or_else(|| {
            let lock = Arc::new(Lock::new(()));
            locks.insert(id.to_owned(), Arc::downgrade(&lock));
            lock
        })
    };
    lock.lock_owned().await
}

#[tokio::test]
async fn analysis_blocks_tagging_only_for_its_recording() {
    use std::time::Duration;
    let guard = recording_guard("analysis-a").await;
    let mut pending = std::pin::pin!(recording_guard("analysis-a"));
    assert!(tokio::time::timeout(Duration::from_millis(10), &mut pending).await.is_err());
    let _other = tokio::time::timeout(Duration::from_secs(1), recording_guard("analysis-b")).await.unwrap();
    drop(guard);
    let _writer = tokio::time::timeout(Duration::from_secs(1), pending).await.unwrap();
}

pub async fn audio_open_guard() -> tokio::sync::RwLockReadGuard<'static, ()> {
    AUDIO_PUBLICATION.read().await
}

/// Publish the entire tagged file at once. Lofty rewrites files using truncation,
/// so editing the served file directly can leave an active HTTP response empty.
pub fn write_tags(path: &Path, tags: &TrackTags) -> anyhow::Result<()> {
    let file_type = FileType::from_path(path).ok_or_else(|| anyhow::anyhow!("{} is not an audio file the studio tags", path.display()))?;
    let destination = fs::canonicalize(path)?;
    let parent = destination.parent().context("audio file has no parent directory")?;
    let mut suffix = std::ffi::OsString::from(".");
    suffix.push(path.extension().context("audio file has no extension")?);
    let staged = tempfile::Builder::new().prefix(".studio-tag-").suffix(&suffix).tempfile_in(parent)?;
    fs::copy(&destination, staged.path())?;
    write_staged_tags(staged.path(), file_type, tags)?;
    let _publish = AUDIO_PUBLICATION.blocking_write();
    replace_tagged_audio(staged.path(), &destination)?;
    Ok(())
}

#[cfg(not(windows))]
fn replace_tagged_audio(staged: &Path, destination: &Path) -> std::io::Result<()> {
    fs::rename(staged, destination)
}

#[cfg(windows)]
fn replace_tagged_audio(staged: &Path, destination: &Path) -> std::io::Result<()> {
    use std::{mem::size_of, os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle}};
    use windows_sys::Win32::{
        Foundation::{ERROR_INVALID_FUNCTION, ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED},
        Storage::FileSystem::{DELETE, FILE_RENAME_INFO, FileRenameInfoEx, SetFileInformationByHandle},
    };

    // MS-FSCC 2.4.43: old handles stay valid while new opens see the replacement.
    const REPLACE_EXISTING: u32 = 0x1;
    const POSIX_SEMANTICS: u32 = 0x2;

    let file = fs::OpenOptions::new().access_mode(DELETE).open(staged)?;
    let mut name: Vec<u16> = destination.as_os_str().encode_wide().collect();
    let name_bytes = (name.len() * size_of::<u16>()) as u32;
    name.push(0);
    let size = (std::mem::offset_of!(FILE_RENAME_INFO, FileName) + name.len() * size_of::<u16>())
        .max(size_of::<FILE_RENAME_INFO>());
    let mut buffer = vec![0usize; size.div_ceil(size_of::<usize>())];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // The aligned, zeroed buffer includes the full flexible trailing UTF-16 name.
    let renamed = unsafe {
        (*info).Anonymous.Flags = REPLACE_EXISTING | POSIX_SEMANTICS;
        (*info).FileNameLength = name_bytes;
        std::ptr::copy_nonoverlapping(name.as_ptr(), std::ptr::addr_of_mut!((*info).FileName).cast(), name.len());
        SetFileInformationByHandle(file.as_raw_handle(), FileRenameInfoEx, info.cast(), size as u32)
    };
    if renamed != 0 {
        return Ok(());
    }
    let error = std::io::Error::last_os_error();
    drop(file);
    if matches!(error.raw_os_error().map(|value| value as u32), Some(ERROR_INVALID_FUNCTION | ERROR_INVALID_PARAMETER | ERROR_NOT_SUPPORTED)) {
        // An older filesystem can still do a standard replacement when the track is idle.
        return fs::rename(staged, destination);
    }
    Err(error)
}

pub(super) fn write_staged_tags(path: &Path, file_type: FileType, tags: &TrackTags) -> anyhow::Result<()> {
    let mut tag = Tag::new(file_type.primary_tag_type());
    tag.set_title(tags.title.clone());
    if !tags.album.is_empty() {
        tag.set_album(tags.album.clone());
    }
    if !tags.artist.is_empty() {
        tag.set_artist(tags.artist.clone());
    }
    if let Some(genre) = tags.genre.as_deref().filter(|value| !value.trim().is_empty()) {
        tag.set_genre(genre.to_string());
    }
    if let Some(bpm) = tags.bpm {
        tag.insert_text(bpm_key(tag.tag_type()), bpm.to_string());
    }
    if let Some(lyrics) = tags.lyrics.as_deref().filter(|value| !value.trim().is_empty()) {
        tag.insert_text(lyrics_key(tag.tag_type()), lyrics.to_string());
    }
    if let Some(comment) = tags.comment.as_deref().filter(|value| !value.trim().is_empty()) {
        tag.set_comment(comment.to_string());
    }
    if let Some((media_type, image)) = tags.cover.as_ref() {
        tag.push_picture(
            Picture::unchecked(image.clone())
                .pic_type(PictureType::CoverFront)
                .mime_type(MimeType::from_str(media_type))
                .description("Cover")
                .build(),
        );
    }
    let own = |value: &Option<String>| value.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
    let (style, settings) = (own(&tags.style), own(&tags.settings));
    match file_type {
        FileType::Flac => {
            let mut vorbis = lofty::ogg::tag::VorbisComments::from(tag);
            if let Some(style) = style {
                vorbis.insert(VORBIS_STYLE.into(), style);
            }
            if let Some(settings) = settings {
                vorbis.insert(VORBIS_SETTINGS.into(), settings);
            }
            vorbis.save_to_path(path, WriteOptions::default())?;
        }
        _ => {
            let mut id3 = lofty::id3::v2::Id3v2Tag::from(tag.clone());
            if let Some(style) = style {
                id3.insert_user_text(ID3_STYLE.into(), style);
            }
            if let Some(settings) = settings {
                id3.insert_user_text(ID3_SETTINGS.into(), settings);
            }
            id3.save_to_path(path, WriteOptions::default())?;
            if file_type == FileType::Wav {
                // RIFF INFO is what most readers of a WAV look at; the id3 chunk holds the lyrics and cover
                let mut info = tag;
                info.re_map(lofty::tag::TagType::RiffInfo);
                info.save_to_path(path, WriteOptions::default())?;
            }
        }
    }
    Ok(())
}

/// The genre field takes a phrase, and only a phrase.
///
/// A style prompt usually starts with one - "Darkwave, Synth-pop, ..." - but
/// YuE2's often open with the vocal language ("English, warm piano pop"), so
/// the descriptors are walked until one can stand as a genre. Nothing plausible
/// leaves the field empty, which every player handles and a wrong genre does not.
pub fn genre_from_caption(caption: &str) -> Option<String> {
    // a prose description names its music in its first words
    if let Some(subject) = crate::auto_title::subject(caption) {
        return Some(subject);
    }
    caption
        .split(['.', '\n', ','])
        .map(str::trim)
        .find(|phrase| plausible_genre(phrase))
        .map(str::to_string)
}

/// Whether a song has a voice; a style names it first, and it is not a genre.
const ARRANGEMENTS: &[&str] = &["instrumental", "a cappella", "acapella", "no vocals", "vocals"];

/// Vocal languages a style names; a language is not a genre.
const LANGUAGES: &[&str] = &[
    "english", "mandarin", "chinese", "cantonese", "russian", "japanese", "korean", "spanish",
    "french", "german", "portuguese", "italian", "turkish", "arabic", "hindi", "ukrainian",
];

/// Whether a phrase can stand as a genre.
fn plausible_genre(phrase: &str) -> bool {
    let lowered = phrase.to_lowercase();
    // A section name is not a genre, with or without its colon: a caption that
    // opens "Global Metadata Basic Attributes…" would otherwise file every
    // track under "Global Metadata".
    let is_label = crate::auto_title::LABELS.iter().any(|label| lowered.starts_with(label));
    // "key is D", "scale is minor", "bpm is 180" - a stated measurement, not a name.
    let is_measurement = lowered.contains(" is ");
    let is_language = LANGUAGES.iter().any(|language| lowered == *language || lowered.starts_with(&format!("{language} ")));
    !phrase.is_empty()
        && phrase.chars().count() < 40
        && !phrase.contains(':')
        && !is_label
        && !is_measurement
        && !is_language
        && !ARRANGEMENTS.contains(&lowered.as_str())
        && !phrase.chars().any(|character| character.is_ascii_digit())
}

/// The tempo, written either as `bpm is 96` the way structured captions state it,
/// or as `124 BPM` the way a person writing a one-line prompt does.
pub fn bpm_from_caption(caption: &str) -> Option<u32> {
    let lowered = caption.to_lowercase();
    let at = lowered.find("bpm")?;

    // "124 BPM": the number sits in front of the word.
    let before: String = lowered[..at]
        .chars()
        .rev()
        .skip_while(|character| character.is_whitespace())
        .take_while(char::is_ascii_digit)
        .collect();
    if let Some(bpm) = before.chars().rev().collect::<String>().parse::<u32>().ok().filter(sensible) {
        return Some(bpm);
    }

    // "bpm is 96": the number follows it, past whatever words are between.
    let after: String = lowered[at + 3..]
        .chars()
        .take_while(|character| !character.is_ascii_digit() || true)
        .skip_while(|character| !character.is_ascii_digit())
        .take_while(char::is_ascii_digit)
        .collect();
    after.parse().ok().filter(sensible)
}

/// A tempo a piece of music could actually have.
fn sensible(bpm: &u32) -> bool {
    (30..=300).contains(bpm)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(extension: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("studio-tag-{}.{extension}", uuid::Uuid::now_v7()));
        let silence = audio_post::Stereo { left: vec![0.0; 4800], right: vec![0.0; 4800], rate: 48_000 };
        match extension {
            "mp3" => std::fs::write(&path, audio_post::encode::mp3(&silence, 320).unwrap()).unwrap(),
            "flac" => std::fs::write(&path, audio_post::encode::flac(&silence).unwrap()).unwrap(),
            _ => crate::audio_pcm::write_wav_f32(&path, &silence).unwrap(),
        }
        path
    }

    /// A 1x1 PNG.
    fn png() -> Vec<u8> {
        vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0x64, 0x60, 0xf8, 0x5f, 0x0f, 0x00, 0x02, 0x87, 0x01, 0x80, 0xeb, 0x47, 0xba, 0x92, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]
    }

    #[test]
    fn a_written_tag_reads_back_from_every_kept_format() {
        for extension in ["mp3", "flac", "wav"] {
            let path = sample(extension);
            assert!(taggable(&path));
            assert!(!is_tagged(&path).unwrap());
            let tags = TrackTags {
                title: "Неон".into(),
                album: "Studio".into(),
                artist: "Local Studio".into(),
                genre: Some("Synth-pop".into()),
                lyrics: Some("Неон дрожит над мокрым городом".into()),
                bpm: Some(96),
                cover: Some(("image/png".into(), png())),
                comment: Some("Лучший дубль".into()),
                style: Some("Synth-pop, neon, 96 bpm".into()),
                settings: settings_json("yue2", "yue2", &serde_json::json!({ "seed": 4, "caption": "Synth-pop" })),
            };
            write_tags(&path, &tags).unwrap();
            assert!(carries_style(&path).unwrap(), "{extension}");
            let back = read_tags(&std::fs::read(&path).unwrap());
            assert_eq!(back.title.as_deref(), Some("Неон"), "{extension}");
            assert_eq!(back.lyrics.as_deref(), Some("Неон дрожит над мокрым городом"), "{extension}");
            assert_eq!(back.comment.as_deref(), Some("Лучший дубль"), "{extension}");
            assert_eq!(back.style.as_deref(), Some("Synth-pop, neon, 96 bpm"), "{extension}");
            let settings = back.settings.expect(extension);
            assert_eq!((settings["app"].as_str(), settings["settings"]["seed"].as_u64()), (Some("yue2"), Some(4)), "{extension}");

            assert!(is_tagged(&path).unwrap());
            let file = lofty::read_from_path(&path).unwrap();
            let read = file.primary_tag().unwrap();
            assert_eq!(read.title().as_deref(), Some("Неон"), "{extension}");
            assert_eq!(read.album().as_deref(), Some("Studio"));
            assert_eq!(read.artist().as_deref(), Some("Local Studio"));
            assert_eq!(read.genre().as_deref(), Some("Synth-pop"));
            assert_eq!(read.get_string(bpm_key(read.tag_type())), Some("96"), "{extension}");
            assert_eq!(read.get_string(lyrics_key(read.tag_type())), Some("Неон дрожит над мокрым городом"), "{extension}");
            assert_eq!(read.pictures().first().map(|picture| (picture.pic_type(), picture.mime_type().cloned())), Some((PictureType::CoverFront, Some(MimeType::Png))));
            // Symphonia streams a WAV and reads only the INFO ahead of its data
            if extension != "wav" {
                let imported = crate::audio_pcm::tags(&path);
                assert_eq!(imported.title, "Неон", "{extension}");
                assert_eq!(imported.artist, "Local Studio");
                assert_eq!(imported.lyrics, "Неон дрожит над мокрым городом");
            }
            let _ = std::fs::remove_file(path);
        }
    }

    #[test]
    fn a_listener_keeps_the_complete_original_during_tag_replacement() {
        use std::io::{Read, Seek, SeekFrom};

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("песня.wav");
        let generated = sample("wav");
        fs::copy(&generated, &path).unwrap();
        fs::remove_file(generated).unwrap();
        let original = fs::read(&path).unwrap();
        let mut listener = fs::File::open(&path).unwrap();
        listener.seek(SeekFrom::Start(12)).unwrap();
        write_tags(&path, &TrackTags { title: "New title".into(), ..TrackTags::default() }).unwrap();
        let mut tail = Vec::new();
        listener.read_to_end(&mut tail).unwrap();
        assert_eq!(tail, original[12..]);
        let current = fs::read(&path).unwrap();
        assert_eq!(read_tags(&current).title.as_deref(), Some("New title"));
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_failed_tag_write_keeps_the_original_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("invalid.wav");
        let original = b"not a RIFF file";
        fs::write(&path, original).unwrap();
        assert!(write_tags(&path, &TrackTags { title: "Title".into(), ..TrackTags::default() }).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn rewriting_replaces_rather_than_stacks() {
        for extension in ["mp3", "flac", "wav"] {
            let path = sample(extension);
            write_tags(&path, &TrackTags { title: "First".into(), cover: Some(("image/png".into(), png())), ..TrackTags::default() }).unwrap();
            write_tags(&path, &TrackTags { title: "Second".into(), cover: Some(("image/png".into(), png())), ..TrackTags::default() }).unwrap();

            let file = lofty::read_from_path(&path).unwrap();
            let read = file.primary_tag().unwrap();
            assert_eq!(read.title().as_deref(), Some("Second"), "{extension}");
            assert_eq!(read.get_strings(ItemKey::TrackTitle).count(), 1);
            assert_eq!(read.pictures().len(), 1);
            let _ = std::fs::remove_file(path);
        }
    }

    #[test]
    fn the_settings_leave_paths_out_and_an_unknown_version_is_not_read() {
        let document = settings_json("yue2", "yue2", &serde_json::json!({ "seed": 1, "reference": "C:\\Users\\me\\ref.wav", "src": "/home/me/a.wav", "model": "q8.gguf", "adapters": [{ "name": "duet", "path": "D:/loras/duet.safetensors" }] })).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&document).unwrap();
        assert_eq!(parsed["settings"], serde_json::json!({ "seed": 1, "model": "q8.gguf", "adapters": [{ "name": "duet" }] }));
        assert_eq!(settings_json("yue2", "yue2", &serde_json::Value::Null), None);

        let path = sample("mp3");
        let later = serde_json::json!({ "schema": 2, "settings": {} }).to_string();
        write_tags(&path, &TrackTags { title: "x".into(), settings: Some(later), ..TrackTags::default() }).unwrap();
        assert_eq!(read_tags(&std::fs::read(&path).unwrap()).settings, None);
        assert!(!carries_style(&path).unwrap());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn a_genre_is_a_phrase_not_a_document() {
        assert_ne!(genre_from_caption("instrumental, warm lo-fi hip hop with soft piano and vinyl crackle, 85 BPM").as_deref(), Some("instrumental"));
        assert_eq!(genre_from_caption("Darkwave, Synth-pop. Global Emotional Progression: …"), Some("Darkwave".into()));
        assert_eq!(genre_from_caption("Global Metadata: Basic Attributes: bpm is 96. key is A"), None);
        assert_eq!(genre_from_caption("Global Metadata Basic Attributes: bpm is 95"), None);
        assert_eq!(genre_from_caption("Warm lo-fi hip hop instrumental, dusty drums"), Some("Warm lo-fi hip hop instrumental".into()));
    }

    #[test]
    fn the_tempo_is_read_from_the_caption() {
        assert_eq!(bpm_from_caption("Basic Attributes: bpm is 96. key is A"), Some(96));
        assert_eq!(bpm_from_caption("[tempo: 124 BPM] progressive house"), Some(124));
        assert_eq!(bpm_from_caption("no tempo here"), None);
    }

    /// A real caption keeps its genre behind the heading and the measurements.
    #[test]
    fn the_genre_is_found_behind_the_heading_and_the_numbers() {
        let caption = concat!(
            "Global Metadata\n",
            "Basic Attributes: bpm is 180. key is D, and scale is minor. ",
            "Melodic Death Metal / Gothenburg Sound. Global Emotional Progression: cold."
        );
        assert_eq!(genre_from_caption(caption).as_deref(), Some("Melodic Death Metal / Gothenburg Sound"));
    }

    #[test]
    fn a_planned_description_gives_its_subject_as_the_genre() {
        let caption = "A classic lo-fi hip-hop instrumental built on a dusty, sampled drum break. A clean, jazzy electric guitar plays a motif.";
        assert_eq!(genre_from_caption(caption).as_deref(), Some("Classic lo-fi hip-hop instrumental"));
    }

    #[test]
    fn a_caption_of_pure_measurements_names_no_genre() {
        assert_eq!(genre_from_caption(concat!("Global Metadata\n", "Basic Attributes: bpm is 96. key is A")), None);
    }

    #[test]
    fn a_yue2_style_names_its_genre_after_the_language() {
        assert_eq!(genre_from_caption("English, warm piano pop, expressive female voice, 88 BPM").as_deref(), Some("warm piano pop"));
        assert_eq!(bpm_from_caption("English, warm piano pop, 88 BPM"), Some(88));
    }
}
