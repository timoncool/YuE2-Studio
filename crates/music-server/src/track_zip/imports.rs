use std::collections::HashSet;
use std::io::Write;

use anyhow::{Result, ensure};
use axum::extract::{Multipart, State, multipart::MultipartRejection};
use axum::{Json, http::StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use symphonia::core::formats::TrackType;
use tempfile::NamedTempFile;
use tokio::task::spawn_blocking;

use super::transfer;
use crate::{ApiError, AppState, api_error, audio_pcm, install_record, library};

type ApiResult<T> = Result<T, (StatusCode, Json<ApiError>)>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    sha256: String,
    indices: Vec<usize>,
}

fn invalid(message: &str) -> (StatusCode, Json<ApiError>) {
    api_error(StatusCode::BAD_REQUEST, message.into())
}

fn internal(_: impl std::fmt::Display) -> (StatusCode, Json<ApiError>) {
    api_error(StatusCode::INTERNAL_SERVER_ERROR, "ZIP processing failed.".into())
}

async fn upload(
    multipart: Result<Multipart, MultipartRejection>,
    allow_selection: bool,
) -> ApiResult<(NamedTempFile, Option<Selection>)> {
    let mut form = multipart.map_err(|_| invalid("Expected multipart/form-data."))?;
    let mut archive = None;
    let mut selection = None;
    let malformed = |error: axum::extract::multipart::MultipartError| {
        api_error(error.status(), "Invalid multipart data.".into())
    };
    while let Some(mut field) = form.next_field().await.map_err(malformed)? {
        match field.name() {
            Some("archive") if archive.is_none() && field.file_name().is_some() => {
                let mut file = spawn_blocking(NamedTempFile::new)
                    .await
                    .map_err(internal)?
                    .map_err(internal)?;
                let mut remaining = 1024 * 1024 * 1024usize;
                while let Some(chunk) = field.chunk().await.map_err(malformed)? {
                    remaining = remaining.checked_sub(chunk.len()).ok_or_else(|| {
                        api_error(StatusCode::PAYLOAD_TOO_LARGE, "ZIP exceeds 1 GiB.".into())
                    })?;
                    file = spawn_blocking(move || {
                        file.write_all(&chunk)?;
                        Ok::<_, std::io::Error>(file)
                    })
                    .await
                    .map_err(internal)?
                    .map_err(internal)?;
                }
                archive = Some(file);
            }
            Some("selection")
                if allow_selection && selection.is_none() && field.file_name().is_none() =>
            {
                let mut bytes = Vec::new();
                while let Some(chunk) = field.chunk().await.map_err(malformed)? {
                    if chunk.len() > 32 * 1024 - bytes.len() {
                        return Err(api_error(
                            StatusCode::PAYLOAD_TOO_LARGE,
                            "Selection exceeds 32 KiB.".into(),
                        ));
                    }
                    bytes.extend_from_slice(&chunk);
                }
                if !bytes.trim_ascii_start().starts_with(b"{") {
                    return Err(invalid("Expected a selection object."));
                }
                selection = Some(
                    serde_json::from_slice(&bytes).map_err(|_| invalid("Invalid selection."))?,
                );
            }
            _ => return Err(invalid("Unexpected or duplicate multipart field.")),
        }
    }
    Ok((archive.ok_or_else(|| invalid("Missing ZIP file."))?, selection))
}

pub async fn preview(
    multipart: Result<Multipart, MultipartRejection>,
) -> ApiResult<Json<Value>> {
    let (file, _) = upload(multipart, false).await?;
    spawn_blocking(move || inspect(&file)).await.map_err(internal)?
}

fn inspect(file: &NamedTempFile) -> ApiResult<Json<Value>> {
    let items = transfer::inspect(file.reopen().map_err(internal)?)
        .map_err(|_| invalid("Invalid track ZIP."))?;
    let sha256 = install_record::sha256_of(file.path()).map_err(internal)?;
    Ok(Json(json!({"sha256": sha256, "items": items})))
}

pub async fn apply(
    State(state): State<AppState>,
    multipart: Result<Multipart, MultipartRejection>,
) -> ApiResult<Json<Value>> {
    let (file, selection) = upload(multipart, true).await?;
    let selection = selection.ok_or_else(|| invalid("Missing selection."))?;
    spawn_blocking(move || import(&state.library, &file, selection))
        .await
        .map_err(internal)?
}

fn import(
    library: &library::Library,
    file: &NamedTempFile,
    selection: Selection,
) -> ApiResult<Json<Value>> {
    if selection.sha256.len() != 64
        || !selection.sha256.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
    {
        return Err(invalid("Invalid SHA-256 digest."));
    }
    if install_record::sha256_of(file.path()).map_err(internal)? != selection.sha256 {
        return Err(api_error(StatusCode::CONFLICT, "ZIP changed since preview.".into()));
    }
    let mut batch = transfer::Batch::new(file.reopen().map_err(internal)?)
        .map_err(|_| invalid("Invalid track ZIP."))?;
    let mut seen = HashSet::new();
    if selection.indices.is_empty()
        || selection.indices.iter().any(|&i| i >= batch.len() || !seen.insert(i))
    {
        return Err(invalid("Select distinct song indices from the preview."));
    }

    let mut results = Vec::with_capacity(selection.indices.len());
    for index in selection.indices {
        let result = batch
            .read(index)
            .map_err(|_| "Cannot read or verify song audio.")
            .and_then(|(item, audio)| save(library, item, audio));
        results.push(match result {
            Ok(id) => json!({"index": index, "id": id}),
            Err(error) => json!({"index": index, "error": error}),
        });
    }
    Ok(Json(json!({"results": results})))
}

fn save(
    library: &library::Library,
    item: transfer::Item,
    audio: Vec<u8>,
) -> Result<String, &'static str> {
    let extension = item.extension.to_ascii_lowercase();
    validate_audio(&extension, &audio).map_err(|_| "Invalid or unsupported audio.")?;
    let mut metadata = json!({});
    if let Some(duration) = library::audio_duration_seconds(&audio, &extension, None)
        .filter(|value| value.is_finite() && *value > 0.0)
    {
        metadata["duration_seconds"] = json!(duration);
    }
    let imported = library.import_audio_song(library::AudioImportInput {
        title: item.title,
        caption: item.caption,
        lyrics: item.lyrics,
        metadata,
        generation_settings: Value::Null,
        engine_id: "imported-audio".into(),
        profile_id: None,
        source: "audio_import".into(),
        audio_extension: extension,
        audio,
    }).map_err(|_| "Could not save song.")?;
    Ok(imported.song.id)
}

fn validate_audio(extension: &str, audio: &[u8]) -> Result<()> {
    ensure!(audio_pcm::plays_in_window(extension, audio), "Unsupported audio");
    let mut probe = tempfile::Builder::new().suffix(&format!(".{extension}")).tempfile()?;
    probe.write_all(audio)?;
    let format = audio_pcm::open_format(probe.path())?;
    ensure!(format.default_track(TrackType::Audio).is_some(), "Missing audio track");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::{Seek, SeekFrom};
    use std::path::Path;

    const TITLE: &str = "Same title";
    const CAPTION: &str = "  тихая песня\n\nPrompt\nSettings\n{} ";
    const LYRICS: &str = "Куплет\r\n\nLyrics\nПрипев\n\nSettings\n{\"seed\": 12}\n";

    fn open_library(root: &Path) -> library::Library {
        let media = root.join("media");
        fs::create_dir(&media).unwrap();
        library::Library::open_at(root.join("library.sqlite"), media).unwrap()
    }

    fn archive() -> NamedTempFile {
        let root = tempfile::tempdir().unwrap();
        let source = open_library(root.path());
        let mut ids = Vec::new();
        for (index, filename) in ["first.wav", "bad.mp3", "second.wav", "third.wav"].iter().enumerate() {
            let path = root.path().join("media").join(filename);
            if index == 1 {
                fs::write(&path, b"not an audio stream").unwrap();
            } else {
                let amplitude = 0.5 / (index + 1) as f32;
                audio_pcm::write_wav24_interleaved(&path, 44100, 2, &[amplitude, -amplitude]).unwrap();
            }
            let song = source.create_song(serde_json::from_value(json!({
                "title": TITLE, "caption": CAPTION, "lyrics": format!("{index}\n{LYRICS}"),
                "audio_path": filename, "engine_id": "original", "generation_settings": {"seed": 123}
            })).unwrap()).unwrap();
            ids.push(song.id);
        }
        super::super::build(&source, ids).unwrap()
    }

    fn selection(preview: &Value, indices: &[usize]) -> Selection {
        Selection {
            sha256: preview["sha256"].as_str().unwrap().to_owned(),
            indices: indices.to_vec(),
        }
    }

    #[test]
    fn selected_songs_round_trip_in_order_with_fresh_ids() {
        let file = archive();
        let target = tempfile::tempdir().unwrap();
        let library = open_library(target.path());
        let count = || fs::read_dir(target.path().join("media")).unwrap().count();
        let Json(preview) = inspect(&file).ok().unwrap();
        assert_eq!(count(), 0);
        assert_eq!(preview["items"].as_array().unwrap().len(), 4);
        let mut ids = HashSet::new();
        for run in 1..=2 {
            let Json(response) = import(&library, &file, selection(&preview, &[3, 0])).ok().unwrap();
            let results = response["results"].as_array().unwrap();
            assert_eq!(results.len(), 2);
            assert_eq!(count(), run * 2);
            for (result, index) in results.iter().zip([3usize, 0]) {
                assert_eq!(result["index"], index);
                let id = result["id"].as_str().unwrap();
                assert!(ids.insert(uuid::Uuid::parse_str(id).unwrap()));
                let item = &preview["items"][index];
                assert_ne!(item["song_id"], id);
                assert_eq!(item["index"], index);
                let song = library.get_song(id).unwrap().unwrap();
                assert_eq!(song.title, TITLE);
                assert_eq!(song.caption, CAPTION);
                assert_eq!(song.lyrics, format!("{index}\n{LYRICS}"));
                assert!(song.generation_settings.is_null());
                assert!(song.metadata["duration_seconds"].as_f64().unwrap() > 0.0);
                let (_, bytes) = transfer::read(file.reopen().unwrap(), index).unwrap();
                assert_eq!(fs::read(library.media_path_for_song(&song).unwrap()).unwrap(), bytes);
            }
        }
    }

    #[test]
    fn invalid_requests_leave_target_empty() {
        let file = archive();
        let target = tempfile::tempdir().unwrap();
        let library = open_library(target.path());
        let Json(preview) = inspect(&file).ok().unwrap();
        for indices in [&[][..], &[0, 0], &[0, 4]] {
            assert!(import(&library, &file, selection(&preview, indices)).is_err());
        }
        for (sha256, status) in [
            ("A".repeat(64), StatusCode::BAD_REQUEST),
            ("0".repeat(64), StatusCode::CONFLICT),
        ] {
            let request = Selection { sha256, indices: vec![0] };
            assert_eq!(import(&library, &file, request).err().unwrap().0, status);
        }
        let mut bad = NamedTempFile::new().unwrap();
        bad.write_all(b"not a ZIP").unwrap();
        assert!(inspect(&bad).is_err());
        let request = Selection {
            sha256: install_record::sha256_of(bad.path()).unwrap(),
            indices: vec![0],
        };
        assert!(import(&library, &bad, request).is_err());
        assert_eq!(fs::read_dir(target.path().join("media")).unwrap().count(), 0);
    }

    #[test]
    fn invalid_audio_and_crc_do_not_discard_valid_neighbours() {
        let mut file = archive();
        let data = fs::read(file.path()).unwrap();
        let (_, audio) = transfer::read(file.reopen().unwrap(), 2).unwrap();
        let start = data.windows(audio.len()).position(|w| w == audio).unwrap();
        let offset = start + audio.len() - 1;
        file.seek(SeekFrom::Start(offset as u64)).unwrap();
        file.write_all(&[data[offset] ^ 1]).unwrap();
        let Json(preview) = inspect(&file).ok().unwrap();
        let target = tempfile::tempdir().unwrap();
        let library = open_library(target.path());
        let request = selection(&preview, &[0, 1, 2, 3]);
        let Json(response) = import(&library, &file, request).ok().unwrap();
        let results = response["results"].as_array().unwrap();
        assert_eq!(results.len(), 4);
        for (index, result) in results.iter().enumerate() {
            assert_eq!(result["index"], index);
            if index == 1 || index == 2 {
                assert!(result["error"].is_string());
                assert!(result.get("id").is_none());
            } else {
                let id = result["id"].as_str().unwrap();
                assert_eq!(library.get_song(id).unwrap().unwrap().lyrics, format!("{index}\n{LYRICS}"));
            }
        }
        assert_eq!(fs::read_dir(target.path().join("media")).unwrap().count(), 2);
    }
}
