//! A song's MIDI for a DAW, each file saying where its notes come from.
//!
//! Two sources, never mixed and never passed off as each other:
//!
//! - **From the score**: the score the song was generated with, written out
//!   by the score exporter - the whole score, or one line of it (lead, voice,
//!   chords) - at the score's tempo, meter and key, with its section markers.
//!   These are the notes the model was asked to play; the recording follows
//!   them as closely as the model did, which nothing here measures.
//! - **The track's own MIDI**: what the audio-to-MIDI transcriber heard in the
//!   recording (an estimate), or a file edited in the MIDI editor.
//!
//! A song generated without a score has no score MIDI: none is made up.

use std::{fs, io::Write, path::Path, sync::RwLock};

use anyhow::Context as _;
use axum::extract::{Path as UrlPath, State};
use axum::http::{header, StatusCode};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::score::{abc, edits, export, notation};
use crate::{api_error, ApiError, AppState};

pub(crate) const ORIGIN_HEADER: header::HeaderName = header::HeaderName::from_static("x-midi-origin");

static OWN_MIDI_FILES: RwLock<()> = RwLock::new(());

pub(crate) fn with_own_midi_read<T>(read: impl FnOnce() -> T) -> T {
    let _read = OWN_MIDI_FILES.read().unwrap_or_else(|error| error.into_inner());
    read()
}

pub(crate) fn with_own_midi_write<T>(write: impl FnOnce() -> T) -> T {
    let _write = OWN_MIDI_FILES.write().unwrap_or_else(|error| error.into_inner());
    write()
}

fn stage(path: &Path, bytes: &[u8]) -> anyhow::Result<tempfile::NamedTempFile> {
    let parent = path.parent().context("MIDI file has no parent directory")?;
    let mut staged = tempfile::Builder::new().prefix(".studio-midi-").tempfile_in(parent)
        .with_context(|| format!("stage {}", path.display()))?;
    staged.write_all(bytes).with_context(|| format!("stage {}", path.display()))?;
    Ok(staged)
}

fn replace(staged: tempfile::NamedTempFile, path: &Path) -> anyhow::Result<()> {
    staged.persist(path).map_err(|error| error.error)
        .with_context(|| format!("keep {}", path.display()))?;
    Ok(())
}

/// What a writer says the track's own MIDI must be for its write to go through.
#[derive(Debug, PartialEq)]
pub(crate) enum Precondition {
    Any,
    /// `If-Match: *`: some MIDI exists.
    Exists,
    /// `If-Match: "<revision>"`: that exact snapshot is still the current one.
    Match(String),
    /// `If-None-Match: *`: the track has no MIDI yet.
    Absent,
}

#[derive(Debug)]
pub(crate) struct PreconditionFailed;

impl std::fmt::Display for PreconditionFailed {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("the track's MIDI is not the version the request was made against")
    }
}

impl std::error::Error for PreconditionFailed {}

const MAX_VALIDATOR: usize = 128;

fn validators(headers: &axum::http::HeaderMap, name: header::HeaderName) -> Result<Option<String>, (StatusCode, Json<ApiError>)> {
    let mut values = headers.get_all(&name).iter();
    let Some(first) = values.next() else { return Ok(None) };
    let bad = |reason: &str| api_error(StatusCode::BAD_REQUEST, format!("{name}: {reason}"));
    if values.next().is_some() {
        return Err(bad("more than one value"));
    }
    let text = first.to_str().map_err(|_| bad("not text"))?.trim();
    if text.len() > MAX_VALIDATOR {
        return Err(bad("too long"));
    }
    let quoted = text.len() >= 2 && text.starts_with('"') && text.ends_with('"') && !text[1..text.len() - 1].contains(['"', ',']);
    if text == "*" || quoted {
        Ok(Some(text.to_string()))
    } else {
        Err(bad("expected * or one quoted revision"))
    }
}

/// The write conditions a request carries; a malformed or contradictory pair is a 400.
pub(crate) fn preconditions(headers: &axum::http::HeaderMap, creates: bool) -> Result<Precondition, (StatusCode, Json<ApiError>)> {
    let matched = validators(headers, header::IF_MATCH)?;
    let none_matched = validators(headers, header::IF_NONE_MATCH)?;
    match (matched, none_matched) {
        (None, None) => Ok(Precondition::Any),
        (Some(_), Some(_)) => Err(api_error(StatusCode::BAD_REQUEST, "If-Match and If-None-Match cannot be sent together".into())),
        (Some(tag), None) if tag == "*" => Ok(Precondition::Exists),
        (Some(tag), None) => Ok(Precondition::Match(tag)),
        (None, Some(tag)) if creates && tag == "*" => Ok(Precondition::Absent),
        (None, Some(_)) => Err(api_error(StatusCode::BAD_REQUEST, "If-None-Match is only accepted as * when a MIDI file is written".into())),
    }
}

/// 412 when the snapshot moved on, 500 for anything the disk refused.
pub(crate) fn write_error(error: anyhow::Error) -> (StatusCode, Json<ApiError>) {
    if error.downcast_ref::<PreconditionFailed>().is_some() {
        return api_error(StatusCode::PRECONDITION_FAILED, "this track's MIDI changed since it was read; reload it before saving again".into());
    }
    api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}"))
}

fn snapshot_validator(revision: Option<uuid::Uuid>, bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect::<String>();
    match revision {
        Some(revision) => format!("{revision}-{digest}"),
        None => format!("legacy-{digest}"),
    }
}

/// The strong validator of the snapshot on disk; the caller holds the lock.
fn etag(file: &Path, bytes: &[u8]) -> anyhow::Result<String> {
    let sidecar = crate::midi_sidecar(file);
    let revision = match fs::read(&sidecar) {
        Ok(text) => {
            let metadata: Value = serde_json::from_slice(&text)
                .with_context(|| format!("parse {}", sidecar.display()))?;
            let metadata = metadata.as_object()
                .with_context(|| format!("{} is not a JSON object", sidecar.display()))?;
            match metadata.get("revision") {
                None | Some(Value::Null) => None,
                Some(revision) => Some(serde_json::from_value::<uuid::Uuid>(revision.clone())
                    .with_context(|| format!("invalid MIDI revision in {}", sidecar.display()))?),
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error).with_context(|| format!("read {}", sidecar.display())),
    };
    let validator = snapshot_validator(revision, bytes);
    Ok(format!("\"{validator}\""))
}

fn current_etag(file: &Path) -> anyhow::Result<Option<String>> {
    match fs::read(file) {
        Ok(bytes) => etag(file, &bytes).map(Some),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("read {}", file.display())),
    }
}

fn check(file: &Path, precondition: &Precondition) -> anyhow::Result<()> {
    if *precondition == Precondition::Any {
        return Ok(());
    }
    let current = current_etag(file)?;
    let holds = match (precondition, &current) {
        (Precondition::Exists, Some(_)) | (Precondition::Absent, None) => true,
        (Precondition::Match(tag), Some(current)) => tag == current,
        _ => false,
    };
    if holds { Ok(()) } else { Err(PreconditionFailed.into()) }
}

/// Keep the MIDI and the JSON beside it as one snapshot for the studio's readers; the new snapshot's validator.
pub(crate) fn publish_own_midi(
    file: &Path, bytes: &[u8], metadata: &[u8], stopped: impl FnOnce() -> bool,
) -> anyhow::Result<String> {
    publish_own_midi_if(file, bytes, metadata, &Precondition::Any, stopped)
}

/// As `publish_own_midi`, once the snapshot on disk is the one `precondition` names, decided under the same lock.
pub(crate) fn publish_own_midi_if(
    file: &Path, bytes: &[u8], metadata: &[u8], precondition: &Precondition, stopped: impl FnOnce() -> bool,
) -> anyhow::Result<String> {
    let sidecar = crate::midi_sidecar(file);
    let revision = uuid::Uuid::new_v4();
    let mut metadata: Value = serde_json::from_slice(metadata).context("the MIDI's metadata is not JSON")?;
    metadata.as_object_mut().context("the MIDI's metadata is not an object")?.insert("revision".into(), Value::String(revision.to_string()));
    let staged_midi = stage(file, bytes)?;
    let staged_sidecar = stage(&sidecar, &serde_json::to_vec(&metadata)?)?;
    with_own_midi_write(|| {
        check(file, precondition)?;
        let previous_sidecar = match fs::read(&sidecar) {
            Ok(previous) => Some(stage(&sidecar, &previous)?),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error).with_context(|| format!("read {}", sidecar.display())),
        };
        anyhow::ensure!(!stopped(), "cancelled");
        replace(staged_sidecar, &sidecar)?;
        // Until this replacement succeeds the old MIDI is still on disk.
        if let Err(error) = replace(staged_midi, file) {
            let restored = match previous_sidecar {
                Some(previous) => replace(previous, &sidecar),
                None => fs::remove_file(&sidecar).map_err(anyhow::Error::from),
            };
            if let Err(restore) = restored {
                return Err(error.context(format!("restore {}: {restore:#}", sidecar.display())));
            }
            return Err(error);
        }
        Ok(snapshot_validator(Some(revision), bytes))
    })
}

pub(crate) fn delete_own_midi(file: &Path, precondition: &Precondition) -> anyhow::Result<bool> {
    with_own_midi_write(|| {
        check(file, precondition)?;
        if !file.is_file() {
            return Ok(false);
        }
        fs::remove_file(file).with_context(|| format!("remove {}", file.display()))?;
        let sidecar = crate::midi_sidecar(file);
        if sidecar.is_file() {
            fs::remove_file(&sidecar).with_context(|| format!("remove {}", sidecar.display()))?;
        }
        Ok(true)
    })
}

/// One file a song's score can be written as: which of the score's lines it keeps.
pub struct Part {
    pub id: &'static str,
    pub label: &'static str,
    lines: &'static [&'static str],
}

pub const PARTS: [Part; 4] = [
    Part { id: "score", label: "Full score", lines: &["Vocal", "Ins", "Chords"] },
    Part { id: "lead", label: "Lead", lines: &["Ins"] },
    Part { id: "voice", label: "Voice line", lines: &["Vocal"] },
    Part { id: "chords", label: "Chords", lines: &["Chords"] },
];

/// The score a song was generated with, as the exporter reads it; none when it was made without one.
pub fn song_score(generation_settings: &Value, replay_request: Option<&Value>) -> Option<String> {
    let text = generation_settings
        .get("abc")
        .and_then(Value::as_str)
        .or_else(|| replay_request.and_then(|replay| replay.get("abc")).and_then(Value::as_str))
        .filter(|text| !text.trim().is_empty())?;
    let score = edits::read(text).score;
    Some(notation::whole_groups(&score).unwrap_or(score))
}

#[derive(Debug, Serialize, PartialEq)]
pub struct ScoreFacts {
    pub bpm: u32,
    pub meter: String,
    pub key: String,
    /// The parts this score has notes for, with how many notes each.
    pub parts: Vec<PartFacts>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct PartFacts {
    pub id: &'static str,
    pub label: &'static str,
    /// Notes of the melodic lines.
    pub notes: usize,
    /// Chord symbols, each held until the next.
    pub chords: usize,
}

/// What a score holds, part by part; an error when it does not parse.
pub fn facts(score: &str) -> Result<ScoreFacts, String> {
    let parsed = abc::parse(score)?;
    let vocal = &parsed.voices[abc::VOCAL];
    let notes = |line: &str| match line {
        "Vocal" => parsed.voices[abc::VOCAL].notes.len(),
        "Ins" => parsed.voices[abc::INS].notes.len(),
        _ => 0,
    };
    let parts = PARTS
        .iter()
        .map(|part| PartFacts {
            id: part.id,
            label: part.label,
            notes: part.lines.iter().map(|line| notes(line)).sum(),
            chords: if part.lines.contains(&"Chords") { vocal.chords.len() } else { 0 },
        })
        .filter(|part| part.notes + part.chords > 0)
        .collect();
    let meter = vocal.bars.first().map(|bar| bar.meter).unwrap_or(vocal.meter);
    let key = vocal.keys.first().map(|(_, key)| key.clone()).unwrap_or_else(|| vocal.key.clone());
    Ok(ScoreFacts { bpm: parsed.bpm, meter: format!("{}/{}", meter.0, meter.1), key, parts })
}

/// One part of a score as a MIDI file.
pub fn part_midi(score: &str, part: &str) -> Result<Vec<u8>, String> {
    let part = PARTS.iter().find(|candidate| candidate.id == part).ok_or_else(|| format!("no part {part}"))?;
    export::midi_with(score, |line| part.lines.contains(&line))
}

/// A file name that says what the file is, safe on every filesystem.
pub fn file_name(title: &str, what: &str) -> String {
    let title: String = title.chars().map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { '_' } else { c }).collect();
    let title = title.trim();
    format!("{} - {what}.mid", if title.is_empty() { "track" } else { title })
}

/// What the track's own MIDI is: transcribed from the audio, or edited by hand.
pub fn own_midi_origin(sidecar: Option<&Path>) -> &'static str {
    let size = sidecar
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|value| value.get("size").and_then(Value::as_str).map(str::to_owned));
    match size.as_deref() {
        Some("edited") => "edited",
        _ => "transcribed",
    }
}

/// The bytes, origin and validator of one snapshot, read together under the lock.
struct OwnFile {
    bytes: Vec<u8>,
    origin: &'static str,
    etag: String,
}

fn read_own_file(own: &Path) -> anyhow::Result<Option<OwnFile>> {
    with_own_midi_read(|| {
        let bytes = match fs::read(own) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error).with_context(|| format!("read {}", own.display())),
        };
        let etag = etag(own, &bytes)?;
        Ok(Some(OwnFile { bytes, origin: own_midi_origin(Some(&crate::midi_sidecar(own))), etag }))
    })
}

/// A song's own MIDI with its validator, for the file endpoint.
pub(crate) async fn own_snapshot(file: std::path::PathBuf) -> Result<Option<(Vec<u8>, &'static str, String)>, (StatusCode, Json<ApiError>)> {
    let read = tokio::task::spawn_blocking(move || read_own_file(&file)).await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")))?;
    Ok(read.map(|own| (own.bytes, own.origin, own.etag)))
}

fn song_or_404(state: &AppState, id: &str) -> Result<crate::library::Song, (StatusCode, Json<ApiError>)> {
    state
        .library
        .get_song(id)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))
}

/// The MIDI a song has: from its score, and its own, each labelled with its source.
pub async fn list(State(state): State<AppState>, UrlPath(id): UrlPath<String>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let song = song_or_404(&state, &id)?;
    let score = song_score(&song.generation_settings, song.replay_request.as_ref());
    let score_view = match score.as_deref().map(facts) {
        Some(Ok(facts)) => {
            let files: Vec<Value> = facts
                .parts
                .iter()
                .map(|part| json!({ "part": part.id, "label": part.label, "notes": part.notes, "chords": part.chords, "file_name": file_name(&song.title, &format!("{} (from score)", part.label)) }))
                .collect();
            json!({ "bpm": facts.bpm, "meter": facts.meter, "key": facts.key, "files": files })
        }
        Some(Err(reason)) => json!({ "error": reason }),
        None => Value::Null,
    };
    let own = crate::midi_path(&state, &id);
    let own_view = with_own_midi_read(|| {
        if !own.is_file() {
            return Value::Null;
        }
        let origin = own_midi_origin(Some(&crate::midi_sidecar(&own)));
        let what = if origin == "edited" { "MIDI (edited)" } else { "audio to MIDI (estimated)" };
        json!({ "origin": origin, "file_name": file_name(&song.title, what) })
    });
    Ok(Json(json!({ "song_id": id, "title": song.title, "score": score_view, "own": own_view })))
}

struct MidiFile {
    bytes: Vec<u8>,
    name: String,
    origin: &'static str,
}

/// One of a song's MIDI files: a part of its score, or `own` for the track's own MIDI.
async fn part_file(state: &AppState, id: &str, part: &str) -> Result<MidiFile, (StatusCode, Json<ApiError>)> {
    let song = song_or_404(state, id)?;
    if part == "own" {
        let own = crate::midi_path(state, id);
        let (bytes, origin, _) = own_snapshot(own).await?
            .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "this track has no MIDI of its own".into()))?;
        let what = if origin == "edited" { "MIDI (edited)" } else { "audio to MIDI (estimated)" };
        return Ok(MidiFile { bytes, name: file_name(&song.title, what), origin });
    }
    let score = song_score(&song.generation_settings, song.replay_request.as_ref())
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "this song was generated without a score, so it has no score MIDI".into()))?;
    let label = PARTS.iter().find(|candidate| candidate.id == part).map(|candidate| candidate.label).ok_or_else(|| api_error(StatusCode::BAD_REQUEST, format!("no part {part}")))?;
    let bytes = part_midi(&score, part).map_err(|reason| api_error(StatusCode::UNPROCESSABLE_ENTITY, reason))?;
    Ok(MidiFile { bytes, name: file_name(&song.title, &format!("{label} (from score)")), origin: "score" })
}

/// One of a song's MIDI files, for the window's Save dialog.
pub async fn file(State(state): State<AppState>, UrlPath((id, part)): UrlPath<(String, String)>) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    let MidiFile { bytes, name, origin } = part_file(&state, &id, &part).await?;
    let disposition = format!("attachment; filename=\"score.mid\"; filename*=UTF-8''{}", crate::mcp::segment(&name));
    axum::response::Response::builder()
        .header(header::CONTENT_TYPE, "audio/midi")
        .header(header::CONTENT_DISPOSITION, disposition)
        .header(ORIGIN_HEADER, origin)
        .body(axum::body::Body::from(bytes))
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))
}

#[derive(Debug, Deserialize)]
pub struct Into {
    /// The folder of the person's to write the file into, a full path.
    pub folder: String,
}

/// One of a song's MIDI files written into a folder, for a caller without the window's Save dialog (an agent).
/// The file never replaces another: a taken name gets a number.
pub async fn write(State(state): State<AppState>, UrlPath((id, part)): UrlPath<(String, String)>, Json(into): Json<Into>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let folder = std::path::PathBuf::from(into.folder.trim());
    if !folder.is_absolute() {
        return Err(api_error(StatusCode::BAD_REQUEST, "folder must be a full path".into()));
    }
    let MidiFile { bytes, name, .. } = part_file(&state, &id, &part).await?;
    tokio::fs::create_dir_all(&folder).await.map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("create {}: {error}", folder.display())))?;
    let stem = name.trim_end_matches(".mid");
    let path = std::iter::once(folder.join(&name))
        .chain((2..).map(|n| folder.join(format!("{stem} ({n}).mid"))))
        .find(|path| !path.exists())
        .expect("some number is free");
    tokio::fs::write(&path, &bytes).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("write {}: {error}", path.display())))?;
    Ok(Json(json!({ "path": path.display().to_string(), "bytes": bytes.len() })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::score::smf;

    /// A short instrumental score: lead on Ins, chords on the Vocal line's rests, at 92 BPM in D minor.
    pub const SCORE: &str = "X:1\nT:\nM:4/4\nL:1/16\nQ:1/4=92\nV: Vocal clef=treble name=\"Vocal Melody\" snm=\"Vocal\"\nV: Ins clef=treble name=\"Ins Melody\" snm=\"Inst.\"\nK:Dm\n% intro\nV: Vocal\n\"Dm\"z16|\"Bb\"z16|\nV: Ins\nD4F4A4d4|c8B8|\n";

    #[test]
    fn the_score_midi_carries_the_scores_notes_and_tempo() {
        let parsed = abc::parse(SCORE).unwrap();
        let song = smf::read(&part_midi(SCORE, "score").unwrap()).unwrap();
        // tempo: 92 BPM exactly as microseconds per quarter
        assert_eq!(song.tempos, vec![(0, (60e6f64 / 92.0).round() as u32)]);
        assert_eq!(song.meters, vec![(0, 4, 4)]);
        assert_eq!(song.keys.first().map(|key| (key.1, key.2)), Some((-1, true)));
        assert_eq!(song.markers.first().map(|marker| marker.1.clone()), Some(b"intro".to_vec()));
        // every lead note at its score position and length, in ticks of 480 per quarter
        let lead = song.tracks.iter().find(|track| track.name == b"Ins").expect("an Ins track");
        let expected: Vec<(u64, u64, u8)> = parsed.voices[abc::INS]
            .notes
            .iter()
            .map(|note| (export::tick(note.start), export::tick(note.start + note.duration), note.pitch as u8))
            .collect();
        let written: Vec<(u64, u64, u8)> = lead.notes.iter().map(|note| (note.start, note.end, note.pitch)).collect();
        assert_eq!(written, expected);
        assert_eq!(written.first(), Some(&(0, 480, 62)), "D4 is the first sixteenth-unit quarter");
        // the chords held bar by bar: Dm then Bb, each a bar of 1920 ticks
        let chords = song.tracks.iter().find(|track| track.name == b"Chords").expect("a Chords track");
        let mut held: Vec<(u64, u64, u8)> = chords.notes.iter().map(|note| (note.start, note.end, note.pitch)).collect();
        held.sort();
        let dm: Vec<u8> = export::chord_pitches("Dm").unwrap().into_iter().map(|pitch| pitch as u8).collect();
        let bb: Vec<u8> = export::chord_pitches("Bb").unwrap().into_iter().map(|pitch| pitch as u8).collect();
        let mut expected_chords: Vec<(u64, u64, u8)> = dm.iter().map(|pitch| (0, 1920, *pitch)).chain(bb.iter().map(|pitch| (1920, 3840, *pitch))).collect();
        expected_chords.sort();
        assert_eq!(held, expected_chords);
        assert_eq!(export::tick(parsed.voices[abc::VOCAL].time), 3840);
    }

    #[test]
    fn a_part_keeps_only_its_line_and_the_conductor() {
        let lead = smf::read(&part_midi(SCORE, "lead").unwrap()).unwrap();
        let names: Vec<Vec<u8>> = lead.tracks.iter().map(|track| track.name.clone()).collect();
        assert_eq!(names, vec![b"YuE2 score".to_vec(), b"Ins".to_vec()]);
        assert_eq!(lead.tempos.len(), 1, "every part keeps the tempo");
        let chords = smf::read(&part_midi(SCORE, "chords").unwrap()).unwrap();
        assert_eq!(chords.tracks.iter().map(|track| track.name.clone()).collect::<Vec<_>>(), vec![b"YuE2 score".to_vec(), b"Chords".to_vec()]);
        assert!(part_midi(SCORE, "bass").is_err(), "no part is made up");
    }

    #[test]
    fn facts_list_only_the_parts_with_notes() {
        let facts = facts(SCORE).unwrap();
        assert_eq!((facts.bpm, facts.meter.as_str(), facts.key.as_str()), (92, "4/4", "Dm"));
        let ids: Vec<&str> = facts.parts.iter().map(|part| part.id).collect();
        assert_eq!(ids, vec!["score", "lead", "chords"], "the voice line has only rests here");
        assert_eq!((facts.parts[0].notes, facts.parts[0].chords), (6, 2));
        assert_eq!((facts.parts[1].notes, facts.parts[1].chords), (6, 0));
        assert_eq!((facts.parts[2].notes, facts.parts[2].chords), (0, 2));
    }

    #[test]
    fn the_score_is_found_where_a_song_keeps_it_and_never_invented() {
        assert!(song_score(&json!({}), None).is_none());
        assert!(song_score(&json!({ "abc": "  " }), None).is_none());
        assert!(song_score(&json!({}), Some(&json!({ "abc": SCORE }))).is_some());
        assert!(song_score(&json!({ "abc": SCORE }), None).unwrap().contains("Q:1/4=92"));
    }

    #[test]
    fn file_names_say_what_the_file_is() {
        assert_eq!(file_name("Night: drive", "Lead (from score)"), "Night_ drive - Lead (from score).mid");
        assert_eq!(file_name("  ", "audio to MIDI (estimated)"), "track - audio to MIDI (estimated).mid");
        let dir = std::env::temp_dir().join(format!("song-midi-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let edited = dir.join("a.json");
        std::fs::write(&edited, br#"{"size":"edited"}"#).unwrap();
        let heard = dir.join("b.json");
        std::fs::write(&heard, br#"{"size":"base"}"#).unwrap();
        assert_eq!(own_midi_origin(Some(&edited)), "edited");
        assert_eq!(own_midi_origin(Some(&heard)), "transcribed");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn own_midi_reader_holds_one_snapshot_during_editor_save_and_delete() {
        for delete in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let file = directory.path().join("track.mid");
            publish_own_midi(&file, b"edited A", br#"{"size":"edited"}"#, || false).unwrap();
            std::thread::scope(|scope| {
                let (read_bytes, reading) = std::sync::mpsc::sync_channel::<()>(0);
                let (checked_lock, checked) = std::sync::mpsc::sync_channel::<()>(0);
                let target = &file;
                let writer = scope.spawn(move || {
                    reading.recv().unwrap();
                    assert!(matches!(OWN_MIDI_FILES.try_write(), Err(std::sync::TryLockError::WouldBlock)));
                    checked_lock.send(()).unwrap();
                    if delete {
                        assert!(delete_own_midi(target, &Precondition::Any).unwrap());
                    } else {
                        publish_own_midi(target, b"transcribed B", br#"{"size":"base"}"#, || false).unwrap();
                    }
                });
                let snapshot = with_own_midi_read(|| {
                    let bytes = fs::read(&file).unwrap();
                    read_bytes.send(()).unwrap();
                    checked.recv().unwrap();
                    (bytes, own_midi_origin(Some(&crate::midi_sidecar(&file))))
                });
                writer.join().unwrap();
                assert_eq!(snapshot, (b"edited A".to_vec(), "edited"));
            });
            if delete {
                assert_eq!(pair(&file), None);
                assert!(!crate::midi_sidecar(&file).exists());
            } else {
                assert_eq!(pair(&file), Some((b"transcribed B".to_vec(), "transcribed")));
            }
        }
    }

    #[test]
    fn own_midi_legacy_bytes_survive_a_failed_sidecar_update() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("track.mid");
        fs::write(&file, b"legacy A").unwrap();
        assert_eq!(pair(&file), Some((b"legacy A".to_vec(), "transcribed")));
        fs::create_dir(crate::midi_sidecar(&file)).unwrap();
        assert!(publish_own_midi(&file, b"edited B", br#"{"size":"edited"}"#, || false).is_err());
        assert_eq!(directory.path().read_dir().unwrap().count(), 2);
        fs::remove_dir(crate::midi_sidecar(&file)).unwrap();
        assert_eq!(pair(&file), Some((b"legacy A".to_vec(), "transcribed")));
    }

    #[test]
    fn own_midi_failed_replacement_restores_previous_sidecar() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("track.mid");
        let sidecar = crate::midi_sidecar(&file);
        let edited = br#"{"size":"edited"}"#;
        fs::write(&sidecar, edited).unwrap();
        fs::create_dir(&file).unwrap();
        let error = publish_own_midi(&file, b"transcribed B", br#"{"size":"base"}"#, || false).unwrap_err();
        assert!(error.to_string().contains("keep "));
        assert_eq!(fs::read(&sidecar).unwrap(), edited);
        assert_eq!(directory.path().read_dir().unwrap().count(), 2);
    }

    #[cfg(windows)]
    #[test]
    fn own_midi_windows_open_file_keeps_both_parts_when_replacement_is_refused() {
        use std::os::windows::fs::OpenOptionsExt as _;

        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("track.mid");
        publish_own_midi(&file, b"edited A", br#"{"size":"edited"}"#, || false).unwrap();
        // FILE_SHARE_READ allows readers of A, while refusing to replace its path.
        let reader = fs::OpenOptions::new().read(true).share_mode(1).open(&file).unwrap();
        assert!(publish_own_midi(&file, b"transcribed B", br#"{"size":"base"}"#, || false).is_err());
        drop(reader);
        assert_eq!(pair(&file), Some((b"edited A".to_vec(), "edited")));
    }

    fn pair(file: &Path) -> Option<(Vec<u8>, &'static str)> {
        read_own_file(file).unwrap().map(|own| (own.bytes, own.origin))
    }

    fn etag_of(file: &Path) -> Option<String> {
        read_own_file(file).unwrap().map(|own| own.etag)
    }

    fn headers(pairs: &[(&str, &str)]) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        for (name, value) in pairs {
            headers.append(axum::http::HeaderName::from_bytes(name.as_bytes()).unwrap(), value.parse().unwrap());
        }
        headers
    }

    #[test]
    fn a_stale_revision_is_refused_and_the_snapshot_stays() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("track.mid");
        let first = publish_own_midi(&file, b"A", br#"{"size":"edited"}"#, || false).unwrap();
        assert_eq!(etag_of(&file), Some(format!("\"{first}\"")));
        // two clients captured the same revision: one wins, the other is refused with the winner's bytes kept
        let held = Precondition::Match(format!("\"{first}\""));
        let second = publish_own_midi_if(&file, b"B", br#"{"size":"edited"}"#, &held, || false).unwrap();
        let refused = publish_own_midi_if(&file, b"C", br#"{"size":"edited"}"#, &held, || false).unwrap_err();
        assert!(refused.downcast_ref::<PreconditionFailed>().is_some());
        assert_eq!(pair(&file), Some((b"B".to_vec(), "edited")));
        assert_eq!(etag_of(&file), Some(format!("\"{second}\"")));
        assert_ne!(first, second);
        assert_eq!(directory.path().read_dir().unwrap().count(), 2);
    }

    #[test]
    fn replacing_only_the_midi_bytes_invalidates_if_match() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("track.mid");
        publish_own_midi(&file, b"A", br#"{"size":"edited"}"#, || false).unwrap();
        let sidecar = crate::midi_sidecar(&file);
        let metadata = fs::read(&sidecar).unwrap();
        let before = etag_of(&file).unwrap();

        fs::write(&file, b"B").unwrap();
        assert_ne!(etag_of(&file).unwrap(), before);
        let held = preconditions(&headers(&[("if-match", &before)]), true).unwrap();
        let refused = publish_own_midi_if(&file, b"C", br#"{"size":"edited"}"#, &held, || false).unwrap_err();
        assert_eq!(write_error(refused).0, StatusCode::PRECONDITION_FAILED);
        assert_eq!(fs::read(&file).unwrap(), b"B");
        assert_eq!(fs::read(&sidecar).unwrap(), metadata);
    }

    #[test]
    fn a_legacy_snapshot_has_a_stable_validator_until_its_first_write() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("track.mid");
        fs::write(&file, b"legacy A").unwrap();
        fs::write(crate::midi_sidecar(&file), br#"{"size":"base"}"#).unwrap();
        let legacy = etag_of(&file).unwrap();
        assert_eq!(etag_of(&file), Some(legacy.clone()), "reading does not change the file");
        assert_eq!(fs::read(crate::midi_sidecar(&file)).unwrap(), br#"{"size":"base"}"#);
        publish_own_midi_if(&file, b"edited B", br#"{"size":"edited"}"#, &Precondition::Match(legacy.clone()), || false).unwrap();
        let stale = publish_own_midi_if(&file, b"edited C", br#"{"size":"edited"}"#, &Precondition::Match(legacy), || false).unwrap_err();
        assert!(stale.downcast_ref::<PreconditionFailed>().is_some());
        assert_eq!(pair(&file), Some((b"edited B".to_vec(), "edited")));
    }

    #[test]
    fn an_unconditional_writer_advances_the_revision_and_blocks_a_stamped_one() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("track.mid");
        let first = publish_own_midi(&file, b"A", br#"{"size":"edited"}"#, || false).unwrap();
        publish_own_midi(&file, b"A", br#"{"size":"edited"}"#, || false).unwrap();
        let stale = publish_own_midi_if(&file, b"C", br#"{"size":"edited"}"#, &Precondition::Match(format!("\"{first}\"")), || false).unwrap_err();
        assert!(stale.downcast_ref::<PreconditionFailed>().is_some());
        assert_eq!(pair(&file), Some((b"A".to_vec(), "edited")));
    }

    #[test]
    fn a_revision_never_recreates_a_deleted_file_and_creation_needs_none() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("track.mid");
        let created = publish_own_midi_if(&file, b"A", br#"{"size":"edited"}"#, &Precondition::Absent, || false).unwrap();
        let again = publish_own_midi_if(&file, b"B", br#"{"size":"edited"}"#, &Precondition::Absent, || false).unwrap_err();
        assert!(again.downcast_ref::<PreconditionFailed>().is_some());
        let held = Precondition::Match(format!("\"{created}\""));
        assert!(delete_own_midi(&file, &held).unwrap());
        let stale = publish_own_midi_if(&file, b"C", br#"{"size":"edited"}"#, &held, || false).unwrap_err();
        assert!(stale.downcast_ref::<PreconditionFailed>().is_some());
        assert!(delete_own_midi(&file, &held).unwrap_err().downcast_ref::<PreconditionFailed>().is_some());
        assert_eq!(pair(&file), None);
        assert!(!crate::midi_sidecar(&file).exists());
        assert!(!delete_own_midi(&file, &Precondition::Any).unwrap());
    }

    #[test]
    fn a_stale_delete_keeps_the_file() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("track.mid");
        let first = publish_own_midi(&file, b"A", br#"{"size":"edited"}"#, || false).unwrap();
        publish_own_midi(&file, b"B", br#"{"size":"edited"}"#, || false).unwrap();
        let stale = delete_own_midi(&file, &Precondition::Match(format!("\"{first}\""))).unwrap_err();
        assert!(stale.downcast_ref::<PreconditionFailed>().is_some());
        assert_eq!(pair(&file), Some((b"B".to_vec(), "edited")));
    }

    #[test]
    fn a_refused_replacement_keeps_the_revision_that_was_read() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("track.mid");
        let sidecar = crate::midi_sidecar(&file);
        publish_own_midi(&file, b"A", br#"{"size":"edited"}"#, || false).unwrap();
        let before = fs::read(&sidecar).unwrap();
        fs::remove_file(&file).unwrap();
        fs::create_dir(&file).unwrap();
        assert!(publish_own_midi_if(&file, b"B", br#"{"size":"edited"}"#, &Precondition::Any, || false).is_err());
        assert_eq!(fs::read(&sidecar).unwrap(), before);
    }

    #[test]
    fn a_refused_condition_is_a_412_and_a_disk_failure_a_500() {
        assert_eq!(write_error(PreconditionFailed.into()).0, StatusCode::PRECONDITION_FAILED);
        assert_eq!(write_error(anyhow::anyhow!("keep track.mid: access denied")).0, StatusCode::INTERNAL_SERVER_ERROR);
    }

    #[test]
    fn write_conditions_are_parsed_strictly() {
        let tag = "\"289565fe-af51-42e3-80da-d49304be8327\"";
        assert_eq!(preconditions(&headers(&[]), true).unwrap(), Precondition::Any);
        assert_eq!(preconditions(&headers(&[("if-match", tag)]), true).unwrap(), Precondition::Match(tag.to_string()));
        assert_eq!(preconditions(&headers(&[("if-match", "*")]), true).unwrap(), Precondition::Exists);
        assert_eq!(preconditions(&headers(&[("if-none-match", "*")]), true).unwrap(), Precondition::Absent);
        for bad in [
            headers(&[("if-match", tag), ("if-match", tag)]),
            headers(&[("if-match", "unquoted")]),
            headers(&[("if-match", "W/\"weak\"")]),
            headers(&[("if-match", "\"a\", \"b\"")]),
            headers(&[("if-match", &format!("\"{}\"", "x".repeat(200)))]),
            headers(&[("if-match", tag), ("if-none-match", "*")]),
            headers(&[("if-none-match", tag)]),
        ] {
            assert_eq!(preconditions(&bad, true).unwrap_err().0, StatusCode::BAD_REQUEST);
        }
        assert_eq!(preconditions(&headers(&[("if-none-match", "*")]), false).unwrap_err().0, StatusCode::BAD_REQUEST);
    }
}
