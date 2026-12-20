use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use anyhow::{Context, Result};
use axum::extract::{Path as UrlPath, Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::{Json, response::Response};
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::NamedTempFile;
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

use crate::{
    ApiError, AppState, api_error,
    library::{Library, Song},
};

pub(super) mod imports;
pub(super) mod transfer;

static ARCHIVES: OnceLock<Mutex<HashMap<String, Arc<NamedTempFile>>>> = OnceLock::new();

fn archives() -> &'static Mutex<HashMap<String, Arc<NamedTempFile>>> {
    ARCHIVES.get_or_init(Default::default)
}

#[derive(Deserialize)]
pub struct Selection {
    song_ids: Vec<String>,
}

pub async fn start(
    State(state): State<AppState>,
    Json(selection): Json<Selection>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if selection.song_ids.is_empty() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Choose at least one song to export.".into(),
        ));
    }
    let mut seen = HashSet::new();
    let songs = selection
        .song_ids
        .into_iter()
        .filter(move |id| seen.insert(id.clone()));
    let archive = tokio::task::spawn_blocking(move || build(&state.library, songs))
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .map_err(|error| api_error(StatusCode::UNPROCESSABLE_ENTITY, format!("{error:#}")))?;
    let id = uuid::Uuid::now_v7().to_string();
    archives()
        .lock()
        .expect("track ZIPs")
        .insert(id.clone(), Arc::new(archive));
    let expires = id.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(60 * 60)).await;
        archives().lock().expect("track ZIPs").remove(&expires);
    });
    Ok(Json(
        json!({"url": format!("/v1/exports/tracks/{id}/file"), "file_name": "tracks.zip"}),
    ))
}

pub async fn download(
    UrlPath(id): UrlPath<String>,
    request: Request,
) -> Result<Response, (StatusCode, Json<ApiError>)> {
    let archive = archives()
        .lock()
        .expect("track ZIPs")
        .get(&id)
        .cloned()
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Track export has expired.".into()))?;
    let mut response = crate::serve_audio_file(archive.path(), request).await;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/zip"),
    );
    response.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_static("attachment; filename=\"tracks.zip\""),
    );
    Ok(response)
}

fn build(library: &Library, ids: impl IntoIterator<Item = String>) -> Result<NamedTempFile> {
    let mut archive = NamedTempFile::new()?;
    {
        let mut zip = ZipWriter::new(BufWriter::new(archive.as_file_mut()));
        for (index, id) in ids.into_iter().enumerate() {
            let song = library
                .get_song(&id)
                .with_context(|| format!("Read song {id}"))?
                .with_context(|| format!("Song {id} is no longer in the library"))?;
            add_song(&mut zip, library, &song, index + 1)
                .with_context(|| format!("Could not export \"{}\" ({id})", song.title))?;
        }
        zip.finish()?.flush()?;
    }
    Ok(archive)
}

fn add_song(
    zip: &mut ZipWriter<BufWriter<&mut File>>,
    library: &Library,
    song: &Song,
    index: usize,
) -> Result<()> {
    let title: String = song
        .title
        .trim()
        .chars()
        .take(60)
        .map(|ch| {
            if ch.is_control() || "\\/:*?\"<>|".contains(ch) {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let title = title.trim_end_matches([' ', '.']);
    let folder = format!(
        "{index:03} - {}",
        if title.is_empty() { "Untitled" } else { title }
    );
    let original = library
        .media_path_for_song(song)
        .context("original audio is missing or cannot be read")?;
    let ext = original
        .extension()
        .and_then(|ext| ext.to_str())
        .filter(|ext| !ext.is_empty() && ext.chars().all(|ch| ch.is_ascii_alphanumeric()));
    let audio = ext.map_or_else(|| "audio".into(), |ext| format!("audio.{ext}"));
    add_file(zip, &folder, &audio, &original).context("read original audio")?;

    let mut midi_names = Vec::new();
    let sidecar = format!("{}.mid", song.id);
    if let Some(path) = library
        .media_file(&sidecar)
        .and_then(|_| library.resolve_media(&sidecar))
    {
        add_file(zip, &folder, "transcription.mid", &path).context("read saved MIDI")?;
        midi_names.push("transcription.mid");
    }
    if let Some(score) =
        crate::song_midi::song_score(&song.generation_settings, song.replay_request.as_ref())
    {
        add_text(zip, &folder, "score.abc", score.as_bytes())?;
        if let Ok(midi) = crate::song_midi::part_midi(&score, "score") {
            add_text(zip, &folder, "score.mid", &midi)?;
            midi_names.push("score.mid");
        }
    }

    let settings = serde_json::to_string_pretty(&json!({
        "song_id": song.id, "title": song.title, "engine": song.engine_id, "profile": song.profile_id,
        "generation_settings": song.generation_settings, "midi": midi_names,
    }))?;
    let notes = format!(
        "{}\n\nPrompt\n{}\n\nLyrics\n{}\n\nSettings\n{settings}\n",
        song.title, song.caption, song.lyrics
    );
    add_text(zip, &folder, "settings.txt", notes.as_bytes())?;
    let manifest = serde_json::to_vec(&json!({
        "format": transfer::FORMAT,
        "song_id": song.id,
        "title": song.title,
        "caption": song.caption,
        "lyrics": song.lyrics,
        "audio": audio,
    }))?;
    add_text(zip, &folder, "song.json", &manifest)
}

fn add_file(
    zip: &mut ZipWriter<BufWriter<&mut File>>,
    folder: &str,
    name: &str,
    path: &Path,
) -> Result<()> {
    let mut file = File::open(path)?;
    zip.start_file(
        format!("{folder}/{name}"),
        SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .large_file(true),
    )?;
    io::copy(&mut file, zip)?;
    Ok(())
}

fn add_text(
    zip: &mut ZipWriter<BufWriter<&mut File>>,
    folder: &str,
    name: &str,
    bytes: &[u8],
) -> Result<()> {
    zip.start_file(
        format!("{folder}/{name}"),
        SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
    )?;
    zip.write_all(bytes)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Read, Seek, SeekFrom};

    const SONG: &[u8] = br#"{"format":"ums-song-v1","song_id":"1","title":"","caption":"","lyrics":"","audio":"audio.wav"}"#;

    fn package(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for &(name, data) in entries {
            let method = if name.ends_with(".json") {
                CompressionMethod::Deflated
            } else {
                CompressionMethod::Stored
            };
            zip.start_file(name, SimpleFileOptions::default().compression_method(method))
                .unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn reject(data: &[u8]) {
        assert!(transfer::inspect(Cursor::new(data)).is_err());
        assert!(transfer::read(Cursor::new(data), 0).is_err());
    }

    #[test]
    fn requires_one_exact_pair_per_folder() {
        let song = ("a/song.json", SONG);
        let audio = ("a/audio.wav", b"wave".as_slice());
        reject(&package(&[]));
        reject(&package(&[audio, ("a/settings.txt", b"Prompt\nold")]));
        reject(&package(&[song]));
        reject(&package(&[song, ("a/audio.wav", b"")]));
        reject(&package(&[song, ("b/audio.wav", b"wave")]));
        reject(&package(&[song, audio, ("b/song.json", SONG), ("b/audio.wav", b"x")]));
        for name in [
            "a/audio.mp3", "b/settings.txt", "b/audio.wav", "../score.mid",
            "/score.mid", "a/b/score.mid", "a\\b/score.mid", "C:/score.mid", "a/../score.mid",
        ] {
            reject(&package(&[song, audio, (name, b"x")]));
        }
        for name in ["audio.", "audio", "audio.123456789", "audio.w-v", "../audio.wav"] {
            let mut manifest: Value = serde_json::from_slice(SONG).unwrap();
            manifest["audio"] = json!(name);
            reject(&package(&[
                ("a/song.json", &serde_json::to_vec(&manifest).unwrap()),
                (&format!("a/{name}"), b"x"),
            ]));
        }
        for (field, value) in [
            ("format", "ums-song-v2"), ("song_id", ""), ("audio", "b/audio.wav"),
            ("audio", "audio.mp3"), ("command", "unexpected"),
        ] {
            let mut manifest: Value = serde_json::from_slice(SONG).unwrap();
            manifest[field] = json!(value);
            reject(&package(&[audio, ("a/song.json", &serde_json::to_vec(&manifest).unwrap())]));
        }
    }

    #[test]
    fn rejects_duplicate_central_names_even_if_zip_indexes_only_one() {
        let mut data = package(&[
            ("a/song.json", SONG), ("a/audio.wav", b"x"), ("a/audio.mp3", b"y"),
        ]);
        for offset in 0..=data.len() - 11 {
            if &data[offset..offset + 11] == b"a/audio.mp3" {
                data[offset..offset + 11].copy_from_slice(b"a/audio.wav");
            }
        }
        reject(&data);
    }

    #[test]
    fn rejects_duplicate_original_names_hidden_by_unicode_paths() {
        let mut second: Value = serde_json::from_slice(SONG).unwrap();
        second["song_id"] = json!("2");
        let mut data = package(&[
            ("a/song.json", SONG),
            ("a/audio.wav", b"x"),
            ("A/song.json", &serde_json::to_vec(&second).unwrap()),
            ("A/audio.wav", b"y"),
        ]);
        let zip = zip::ZipArchive::new(Cursor::new(&data)).unwrap();
        let start = zip.central_directory_start() as usize;
        let mut entries = Vec::new();
        for index in [3, 2] {
            let file = zip.by_index_data(index).unwrap();
            entries.push((
                file.header_start() as usize,
                file.central_header_start() as usize,
                file.name_raw().to_vec(),
            ));
        }
        // Insert in reverse order so the earlier header offsets stay valid.
        for (local, central, override_name) in entries {
            data[local + 7] &= !0x08;
            data[central + 9] &= !0x08;
            data[local + 30] = b'a';
            data[central + 46] = b'a';
            let extra = central + 46 + override_name.len();
            let mut crc = flate2::Crc::new();
            crc.update(&data[central + 46..extra]);
            let mut field = 0x7075u16.to_le_bytes().to_vec();
            field.extend_from_slice(&(5 + override_name.len() as u16).to_le_bytes());
            field.push(1);
            field.extend_from_slice(&crc.sum().to_le_bytes());
            field.extend_from_slice(&override_name);
            data[central + 30..central + 32].copy_from_slice(&(field.len() as u16).to_le_bytes());
            data.splice(extra..extra, field);
        }
        let footer = data.len() - 22;
        data[footer + 12..footer + 16].copy_from_slice(&((footer - start) as u32).to_le_bytes());
        let zip = zip::ZipArchive::new(Cursor::new(&data)).unwrap();
        assert_eq!(zip.len(), 4);
        assert_eq!(zip.by_index_data(3).unwrap().name_raw(), b"A/audio.wav");
        reject(&data);
    }

    struct Counted<'a> {
        cursor: Cursor<&'a [u8]>,
        bytes: usize,
    }

    impl Read for Counted<'_> {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            let count = self.cursor.read(buffer)?;
            self.bytes += count;
            Ok(count)
        }
    }

    impl Seek for Counted<'_> {
        fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
            self.cursor.seek(position)
        }
    }

    fn reject_before_payload(data: &[u8], expected: &str) {
        for inspect in [true, false] {
            let mut reader = Counted { cursor: Cursor::new(data), bytes: 0 };
            let error = if inspect {
                transfer::inspect(&mut reader).unwrap_err()
            } else {
                transfer::read(&mut reader, 0).unwrap_err()
            };
            assert_eq!(error.to_string(), expected);
            assert!(reader.bytes < 256 * 1024, "read {} bytes", reader.bytes);
        }
    }

    #[test]
    fn bounds_directory_before_allocating_names_or_skipping_fields() {
        let mut data = package(&[("a/song.json", SONG), ("a/audio.wav", b"x")]);
        let footer = data.len() - 22;
        let central = zip::ZipArchive::new(Cursor::new(&data))
            .unwrap()
            .central_directory_start() as usize;
        for field in [28, 30, 32] {
            let mut altered = data.clone();
            altered[central + field..central + field + 2].copy_from_slice(&u16::MAX.to_le_bytes());
            reject_before_payload(&altered, "ZIP entry exceeds directory bounds");
        }
        data[footer + 12..footer + 16].copy_from_slice(&(16 * 1024 * 1024 + 1u32).to_le_bytes());
        reject_before_payload(&data, "ZIP directory too large");
    }

    #[test]
    fn ignores_zip64_signatures_in_stored_audio() {
        let mut audio = vec![0; 1024 * 1024 + 4096];
        let at = audio.len() - 512;
        audio[at..at + 4].copy_from_slice(b"PK\x06\x07");
        audio[at + 20..at + 24].copy_from_slice(b"PK\x05\x06");
        audio[at + 32..at + 36].copy_from_slice(&u32::MAX.to_le_bytes());
        let mut data = package(&[("a/song.json", SONG), ("a/audio.wav", &audio)]);
        let footer = data.len() - 22;
        data[footer + 20..].copy_from_slice(&3u16.to_le_bytes());
        data.extend_from_slice(b"ums");
        let mut reader = Counted { cursor: Cursor::new(&data), bytes: 0 };
        let items = transfer::inspect(&mut reader).unwrap();
        assert_eq!(items[0].bytes, audio.len() as u64);
        assert!(reader.bytes < 256 * 1024, "read {} bytes", reader.bytes);
        assert_eq!(transfer::read(Cursor::new(&data), 0).unwrap().1, audio);
    }

    #[test]
    fn bounds_zip64_extensible_sector_before_parsing() {
        for length in [16, 1024 * 1024 + 1] {
            let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
            let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            zip.set_raw_zip64_extensible_data_sector(vec![0; length].into_boxed_slice());
            zip.start_file("a/song.json", stored).unwrap();
            zip.write_all(SONG).unwrap();
            zip.start_file("a/audio.wav", stored).unwrap();
            zip.write_all(b"x").unwrap();
            let data = zip.finish().unwrap().into_inner();
            if length == 16 {
                assert_eq!(transfer::inspect(Cursor::new(&data)).unwrap().len(), 1);
                assert_eq!(transfer::read(Cursor::new(&data), 0).unwrap().1, b"x");
            } else {
                reject_before_payload(&data, "ZIP64 extensible metadata too large");
            }
        }
    }

    #[test]
    fn rejects_unreported_duplicate_at_end_of_directory() {
        let mut data = package(&[("a/song.json", SONG), ("a/audio.wav", b"x")]);
        let zip = zip::ZipArchive::new(Cursor::new(&data)).unwrap();
        let start = zip.central_directory_start() as usize;
        let last = zip.by_index_data(1).unwrap().central_header_start() as usize;
        let footer = data.len() - 22;
        let duplicate = data[last..footer].to_vec();
        let size = (footer - start + duplicate.len()) as u32;
        data[footer + 12..footer + 16].copy_from_slice(&size.to_le_bytes());
        data.splice(footer..footer, duplicate);
        assert_eq!(zip::ZipArchive::new(Cursor::new(&data)).unwrap().len(), 2);
        reject(&data);
    }

    #[test]
    fn rejects_oversized_stored_audio_before_reading_it() {
        let mut data = package(&[("a/audio.wav", b"x"), ("a/song.json", SONG)]);
        let central = zip::ZipArchive::new(Cursor::new(&data))
            .unwrap()
            .central_directory_start() as usize;
        let size = (512 * 1024 * 1024 + 1u32).to_le_bytes();
        // Both compressed and original sizes must agree for Stored entries.
        for offset in [18, 22, central + 20, central + 24] {
            data[offset..offset + 4].copy_from_slice(&size);
        }
        for error in [
            transfer::inspect(Cursor::new(&data)).unwrap_err(),
            transfer::read(Cursor::new(&data), 0).unwrap_err(),
        ] {
            assert_eq!(error.to_string(), "Invalid audio storage or size");
        }
    }

    #[test]
    fn bounds_compressed_manifest_input_individually_and_in_total() {
        for (count, compressed) in [(1, 2 * 1024 * 1024u32), (17, 1024 * 1024u32)] {
            let names: Vec<_> = (0..count).map(|i| format!("{i}/song.json")).collect();
            let entries: Vec<_> = names.iter().map(|name| (name.as_str(), SONG)).collect();
            let mut data = package(&entries);
            let zip = zip::ZipArchive::new(Cursor::new(&data)).unwrap();
            let mut offsets = Vec::new();
            for index in 0..zip.len() {
                let file = zip.by_index_data(index).unwrap();
                offsets.push(file.header_start() as usize + 18);
                offsets.push(file.central_header_start() as usize + 20);
            }
            for offset in offsets {
                data[offset..offset + 4].copy_from_slice(&compressed.to_le_bytes());
            }
            reject_before_payload(&data, "Compressed song metadata too large");
        }
    }

    #[test]
    fn rejects_underreported_deflated_manifest() {
        let mut padded = SONG.to_vec();
        padded.push(b' ');
        let mut data = package(&[("a/song.json", &padded), ("a/audio.wav", b"x")]);
        let central = zip::ZipArchive::new(Cursor::new(&data))
            .unwrap()
            .central_directory_start() as usize;
        // Even the declared prefix is valid JSON; the extra byte must be noticed.
        for offset in [22, central + 24] {
            data[offset..offset + 4].copy_from_slice(&(SONG.len() as u32).to_le_bytes());
        }
        reject(&data);
    }

    #[test]
    fn only_read_checks_selected_audio_crc() {
        let mut data = package(&[("a/audio.wav", b"wave"), ("a/song.json", SONG)]);
        let offset = data.windows(4).position(|bytes| bytes == b"wave").unwrap();
        data[offset] ^= 1;
        let items = transfer::inspect(Cursor::new(&data)).unwrap();
        assert_eq!(items[0].caption, "");
        assert_eq!(items[0].lyrics, "");
        assert!(transfer::read(Cursor::new(&data), 0).is_err());
    }

    #[test]
    fn rejects_excess_tracks_files_and_total_metadata() {
        for (count, padding, sidecars) in [
            (17, 1024 * 1024usize, false),
            (1025, 0, false),
            (1025, 0, true),
        ] {
            let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
            let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            let deflated = stored.compression_method(CompressionMethod::Deflated);
            for index in 0..count {
                let mut manifest: Value = serde_json::from_slice(SONG).unwrap();
                manifest["song_id"] = json!(index.to_string());
                let mut data = serde_json::to_vec(&manifest).unwrap();
                data.resize(padding.max(data.len()), b' ');
                zip.start_file(format!("{index}/song.json"), deflated).unwrap();
                zip.write_all(&data).unwrap();
                zip.start_file(format!("{index}/audio.wav"), stored).unwrap();
                zip.write_all(b"x").unwrap();
                if sidecars {
                    for name in ["settings.txt", "score.abc", "score.mid", "transcription.mid"] {
                        zip.start_file(format!("{index}/{name}"), stored).unwrap();
                    }
                }
            }
            reject(&zip.finish().unwrap().into_inner());
        }
    }

    #[test]
    fn rejects_links_compressed_audio_and_large_metadata() {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zip.start_file("a/song.json", stored).unwrap();
        zip.write_all(SONG).unwrap();
        zip.add_symlink("a/audio.wav", "target", stored).unwrap();
        reject(&zip.finish().unwrap().into_inner());

        // The test writer deflates .json entries, including this audio basename.
        let mut manifest: Value = serde_json::from_slice(SONG).unwrap();
        manifest["audio"] = json!("audio.json");
        reject(&package(&[
            ("a/song.json", &serde_json::to_vec(&manifest).unwrap()),
            ("a/audio.json", b"x"),
        ]));

        let mut padded = SONG.to_vec();
        padded.resize(1024 * 1024 + 1, b' ');
        reject(&package(&[("a/song.json", &padded), ("a/audio.wav", b"x")]));
    }


    #[test]
    fn same_title_keeps_each_original_and_available_sidecar() {
        let root = tempfile::tempdir().unwrap();
        let media = root.path().join("media");
        std::fs::create_dir(&media).unwrap();
        let library = Library::open_at(root.path().join("library.sqlite"), media.clone()).unwrap();
        let sheet = "X:1\nT:Song\nM:4/4\nL:1/4\nK:C\nC D E F|]";
        let caption = "quiet folk\n\nPrompt\nПесня\n\nSettings\n{}";
        let lyrics = "the words\n\nLyrics\nПрипев";
        let make_song = |file: &str, score: Value| {
            library.create_song(serde_json::from_value(json!({
            "title": "../Same Name", "audio_path": file, "caption": caption, "lyrics": lyrics,
            "engine_id": "minimaxmusic-cpp",
            "generation_settings": {"abc": score, "seed": 12345},
        })).unwrap()).unwrap()
        };
        let one = make_song("one.flac", json!(sheet));
        let two = make_song("two.mp3", Value::Null);
        std::fs::write(media.join("one.flac"), b"first original").unwrap();
        std::fs::write(media.join("two.mp3"), b"second original").unwrap();
        std::fs::write(media.join(format!("{}.mid", one.id)), b"saved midi").unwrap();

        let archive = build(&library, [one.id.clone(), two.id.clone()]).unwrap();
        let items = transfer::inspect(archive.reopen().unwrap()).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].index, 0);
        assert_eq!(items[0].song_id, one.id);
        assert_eq!(items[0].title, "../Same Name");
        assert_eq!(items[0].caption, caption);
        assert_eq!(items[0].lyrics, lyrics);
        assert_eq!(items[0].extension, "flac");
        assert_eq!(items[0].bytes, b"first original".len() as u64);
        let (item, audio) = transfer::read(archive.reopen().unwrap(), 1).unwrap();
        assert_eq!(item.index, 1);
        assert_eq!(item.song_id, two.id);
        assert_eq!(item.extension, "mp3");
        assert_eq!(audio, b"second original");
        assert!(transfer::read(archive.reopen().unwrap(), 2).is_err());
        let mut zip = zip::ZipArchive::new(File::open(archive.path()).unwrap()).unwrap();
        let mut bytes = |name: &str| {
            let mut contents = Vec::new();
            zip.by_name(name)
                .unwrap()
                .read_to_end(&mut contents)
                .unwrap();
            contents
        };
        assert_eq!(bytes("001 - .._Same Name/audio.flac"), b"first original");
        assert_eq!(bytes("002 - .._Same Name/audio.mp3"), b"second original");
        assert_eq!(bytes("001 - .._Same Name/transcription.mid"), b"saved midi");
        assert!(
            String::from_utf8(bytes("001 - .._Same Name/score.abc"))
                .unwrap()
                .split_whitespace()
                .collect::<String>()
                .contains("CDEF")
        );
        let notes = String::from_utf8(bytes("001 - .._Same Name/settings.txt")).unwrap();
        for text in ["quiet folk", "the words", "12345", &one.id] {
            assert!(notes.contains(text));
        }
        assert_eq!(
            std::fs::read(media.join("one.flac")).unwrap(),
            b"first original"
        );

        std::fs::remove_file(media.join("two.mp3")).unwrap();
        let error = build(&library, [one.id, two.id.clone()]).unwrap_err();
        let error = format!("{error:#}");
        assert!(
            error.contains(&two.title)
                && error.contains(&two.id)
                && error.contains("original audio")
        );
    }
}
