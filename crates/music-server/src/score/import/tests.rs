//! The scores YuE2-ComfyUI's Load MIDI wrote from four files, written again here:
//! a band with a named vocal, markers and drums; a .kar file in Windows-1251
//! with paragraphs and a repeated chorus; a score saved as MIDI by the score
//! editor, chords track and all; and a file played in by hand whose tempo and
//! meter change. `fixtures/expected.json` is the reference's own output.

use axum::Json;
use base64::Engine;
use serde_json::{json, Value};

use super::super::{abc, api, export, rebuild, sections, smf, Q};
use super::{convert_editor, convert_with, parts::Pick, EditorError, Mode, Options};

fn score_header(key: &str) -> String {
    format!("X:1\nT:\nM:4/4\nL:1/16\nQ:1/4=120\n{}\n{}\nK:{key}\n", abc::VOICE_LINES[0], abc::VOICE_LINES[1])
}

fn editor_score() -> String {
    score_header("C") + concat!(
        "% intro\nV: Vocal\n\"C\"C,8\"Am7\"C,8|\nV: Ins\nE,,16|\n",
        "% verse\nV: Vocal\n\"F/A\"F,16|\nV: Ins\nA,,16|\n",
        "% chorus\nV: Vocal\n\"G7sus4\"G,16|\nV: Ins\nG,,16|\n",
    )
}

#[tokio::test]
async fn editor_apply_keeps_the_score_and_false_keeps_the_auto_response() {
    let source = editor_score();
    let data = base64::engine::general_purpose::STANDARD.encode(export::midi_of(&source).unwrap());
    let request = |editor| {
        let mut body = json!({ "data": data, "mode": "melody", "sections": true });
        if let Some(editor) = editor {
            body["editor"] = json!(editor);
        }
        api::from_midi(Json(serde_json::from_value(body).unwrap()))
    };
    let Json(answer) = request(Some(true)).await.unwrap();
    assert_eq!(answer["ok"], true, "{answer}");
    assert_eq!(answer["unused_tracks"], json!([]));
    let result = answer["abc"].as_str().unwrap();
    let before = abc::parse(&source).unwrap();
    let after = abc::parse(result).unwrap();
    for voice in [abc::VOCAL, abc::INS] {
        assert_eq!(after.voices[voice].notes, before.voices[voice].notes);
    }
    assert_eq!(after.voices[abc::VOCAL].chords, before.voices[abc::VOCAL].chords);
    assert_eq!(sections::sections(result).unwrap(), sections::sections(&source).unwrap());
    let Json(previous) = request(None).await.unwrap();
    assert_eq!(request(Some(false)).await.unwrap().0, previous);
    assert!(previous.get("unused_tracks").is_none());
    assert!(abc::parse(previous["abc"].as_str().unwrap()).unwrap().voices[abc::VOCAL].chords.is_empty());
}

#[test]
fn editor_reads_all_exported_chord_shapes_at_their_exact_onsets() {
    for (key, names) in [("F", rebuild::FLAT_NAMES), ("G", rebuild::SHARP_NAMES)] {
        let mut source = score_header(key);
        let mut symbols = Vec::new();
        for (quality, _) in export::QUALITY_STEPS {
            for root in names {
                symbols.push(format!("{root}{quality}"));
                for bass in names {
                    symbols.push(format!("{root}{quality}/{bass}"));
                }
            }
        }
        for bar in symbols.chunks(16) {
            source.push_str("V: Vocal\n");
            for symbol in bar {
                source.push_str(&format!("\"{symbol}\"C"));
            }
            source.push_str(&"z".repeat(16 - bar.len()));
            source.push_str("|\nV: Ins\nZ|\n");
        }
        let song = smf::read(&export::midi_of(&source).unwrap()).unwrap();
        let (converted, _) = convert_editor(&song).unwrap();
        let read = abc::parse(&converted.abc).unwrap();
        let expected: Vec<_> = symbols.into_iter().enumerate().map(|(index, symbol)| (Q::new(index as i64, 4), symbol)).collect();
        assert_eq!(read.voices[abc::VOCAL].chords, expected);
    }
}

#[test]
fn editor_reads_octave_doubled_bass_without_accepting_an_unsupported_chord() {
    let mut song = smf::read(&export::midi_of(&editor_score()).unwrap()).unwrap();
    let index = song.tracks.iter().position(|track| track.name == b"Chords").unwrap();
    let tick = export::tick(Q::int(2));
    let example = *song.tracks[index].notes.iter().find(|note| note.start == tick).unwrap();
    for (pitches, wanted) in [
        ([34, 46, 50, 53], Some("A#")),
        ([29, 41, 46, 50], Some("A#/F")),
        ([34, 46, 47, 48], None),
    ] {
        let track = &mut song.tracks[index];
        track.notes.retain(|note| note.start != tick);
        track.notes.extend(pitches.map(|pitch| smf::Note { pitch, ..example }));
        match wanted {
            Some(wanted) => {
                let (converted, _) = convert_editor(&song).unwrap();
                let score = abc::parse(&converted.abc).unwrap();
                assert_eq!(score.voices[abc::VOCAL].chords[1], (Q::int(2), wanted.to_string()));
            }
            None => assert!(matches!(convert_editor(&song), Err(EditorError::ChordUnreadable { .. }))),
        }
    }
}

#[test]
fn editor_applies_chord_changes_and_honors_cleared_lanes() {
    let mut song = smf::read(&export::midi_of(&editor_score()).unwrap()).unwrap();
    let chords = song.tracks.iter_mut().find(|track| track.name == b"Chords").unwrap();
    let tick = export::tick(Q::int(2));
    let example = *chords.notes.iter().find(|note| note.start == tick).unwrap();
    chords.notes.retain(|note| note.start != tick);
    chords.notes.extend(export::chord_pitches("Dm(maj7)").unwrap().into_iter().map(|pitch| smf::Note { pitch: pitch as u8, ..example }));
    let (changed, _) = convert_editor(&song).unwrap();
    let score = abc::parse(&changed.abc).unwrap();
    assert_eq!(score.voices[abc::VOCAL].chords[1], (Q::int(2), "Dm(maj7)".to_string()));

    let chords = song.tracks.iter_mut().find(|track| track.name == b"Chords").unwrap();
    chords.notes.retain(|note| note.start != tick);
    chords.notes.extend([50, 53, 57, 60, 64].map(|pitch| smf::Note { pitch, ..example }));
    assert!(matches!(convert_editor(&song), Err(EditorError::ChordUnreadable { .. })));
    song.tracks.iter_mut().find(|track| track.name == b"Chords").unwrap().notes.clear();
    let (no_chords, _) = convert_editor(&song).unwrap();
    assert!(abc::parse(&no_chords.abc).unwrap().voices[abc::VOCAL].chords.is_empty());

    song.tracks.retain(|track| track.name != b"Chords");
    song.markers.clear();
    let (no_sections, _) = convert_editor(&song).unwrap();
    assert!(!no_sections.abc.lines().any(|line| line.starts_with("% ")));
    assert!(abc::parse(&no_sections.abc).unwrap().voices[abc::VOCAL].chords.is_empty());
}

#[test]
fn editor_reports_other_pitched_tracks_without_using_them() {
    let mut song = smf::read(&export::midi_of(&editor_score()).unwrap()).unwrap();
    let before = convert_editor(&song).unwrap().0.abc;
    let note = smf::Note { start: 0, end: 480, pitch: 93, velocity: 100, channel: 3 };
    song.tracks.insert(1, smf::Track { name: b"Strings".to_vec(), notes: vec![note], end: 16 * 480, ..Default::default() });
    let (made, unused) = convert_editor(&song).unwrap();
    assert_eq!(unused, ["Strings"]);
    assert_eq!(made.abc, before);
    song.tracks.push(smf::Track { notes: vec![note], ..Default::default() });
    song.tracks.push(smf::Track { name: b"Drums".to_vec(), notes: vec![smf::Note { channel: 9, ..note }], ..Default::default() });
    assert_eq!(convert_editor(&song).unwrap().1, ["Strings", "Track 6"]);

    song.tracks.iter_mut().find(|track| track.name == b"Ins").unwrap().name = b"ins".to_vec();
    let (made, unused) = convert_editor(&song).unwrap();
    assert_eq!(unused, ["Strings", "ins", "Track 6"]);
    assert!(abc::parse(&made.abc).unwrap().voices[abc::INS].notes.is_empty());
}

#[test]
fn editor_keeps_repeated_and_custom_section_names_at_their_bars() {
    let mut song = smf::read(&export::midi_of(&editor_score()).unwrap()).unwrap();
    song.markers[0].1 = b"Chorus 2".to_vec();
    song.markers[1].1 = b"Chorus 3".to_vec();
    song.markers[2].1 = b"Final refrain".to_vec();
    let (made, _) = convert_editor(&song).unwrap();
    let found: Vec<_> = sections::sections(&made.abc).unwrap().into_iter().map(|section| (section.start, section.label)).collect();
    assert_eq!(found, [(Q::ZERO, "chorus".into()), (Q::int(4), "chorus".into()), (Q::int(8), "Final refrain".into())]);
}

#[test]
fn editor_snaps_notes_chords_and_sections() {
    let source = editor_score();
    let mut song = smf::read(&export::midi_of(&source).unwrap()).unwrap();
    let chord_start = export::tick(Q::int(2));
    let offset = export::tick(Q::new(1, 8));
    let chords = song.tracks.iter_mut().find(|track| track.name == b"Chords").unwrap();
    for note in &mut chords.notes {
        if note.start == chord_start {
            note.start += offset;
        }
    }
    song.markers[1].0 += export::tick(Q::new(1, 2));

    let (made, _) = convert_editor(&song).unwrap();
    let actual = abc::parse(&made.abc).unwrap();
    let expected = abc::parse(&source).unwrap();
    assert_eq!(actual.voices[abc::VOCAL].chords, expected.voices[abc::VOCAL].chords);
    assert_eq!(sections::sections(&made.abc).unwrap(), sections::sections(&source).unwrap());

    let instrument = song.tracks.iter_mut().find(|track| track.name == b"Ins").unwrap();
    instrument.notes[0].start += 17;
    let (made, _) = convert_editor(&song).unwrap();
    let actual = abc::parse(&made.abc).unwrap();
    assert_eq!(actual.voices[abc::INS].notes, expected.voices[abc::INS].notes);
}

#[tokio::test]
async fn editor_api_reports_the_bar_beat_and_notes_of_an_unreadable_chord() {
    let start = export::tick(Q::int(5));
    let end = export::tick(Q::int(6));
    let conductor = vec![(0, smf::key(0, false))];
    let mut chords = vec![(0, smf::text(smf::NAME, "Chords"))];
    for pitch in [60, 64, 68] {
        chords.push((start, smf::note_on(2, pitch, 64)));
        chords.push((end, smf::note_off(2, pitch)));
    }
    let midi = smf::write(&[conductor, chords], smf::DIVISION, end).unwrap();
    let data = base64::engine::general_purpose::STANDARD.encode(midi);
    let request = serde_json::from_value(json!({ "editor": true, "data": data })).unwrap();
    let Json(answer) = api::from_midi(Json(request)).await.unwrap();
    assert_eq!(answer, json!({
        "ok": false,
        "code": "chord_unreadable",
        "bar": 2,
        "beat": 2,
        "notes": ["C4", "E4", "G#4"],
    }));
}

#[test]
fn manual_grid_and_octaves_keep_the_parts_and_move_every_note() {
    let song = smf::read(FILES[0].1).unwrap();
    let original = convert_with(&song, Mode::Full, Pick::Auto, Pick::Number(2), Options { grid: Some(32), ..Options::default() }).unwrap();
    let moved = convert_with(&song, Mode::Full, Pick::Auto, Pick::Number(2), Options { grid: Some(32), vocal_octaves: 1, instrument_octaves: -1 }).unwrap();
    assert_eq!(moved.facts.grid, 32);
    let before = super::super::notation::read(&original.abc).unwrap();
    let after = super::super::notation::read(&moved.abc).unwrap();
    assert!(!before.notes.Vocal.is_empty());
    assert!(!before.notes.Ins.is_empty());
    for (old, new, step) in [(&before.notes.Vocal, &after.notes.Vocal, 12), (&before.notes.Ins, &after.notes.Ins, -12)] {
        assert_eq!(old.len(), new.len());
        for (old, new) in old.iter().zip(new) {
            assert_eq!((old.start, old.length), (new.start, new.length));
            assert_eq!(new.pitch, old.pitch + step);
        }
    }
    assert_eq!(before.chords, after.chords);
    for invalid in [Options { grid: Some(64), ..Options::default() }, Options { vocal_octaves: 4, ..Options::default() }] {
        assert!(convert_with(&song, Mode::Full, Pick::Auto, Pick::Auto, invalid).is_err());
    }
}

const FILES: [(&str, &[u8]); 4] = [
    ("band.mid", include_bytes!("fixtures/band.mid")),
    ("karaoke.kar", include_bytes!("fixtures/karaoke.kar")),
    ("roundtrip.mid", include_bytes!("fixtures/roundtrip.mid")),
    ("tempo.mid", include_bytes!("fixtures/tempo.mid")),
];

fn expected() -> Value {
    serde_json::from_str(include_str!("fixtures/expected.json")).expect("the reference output is JSON")
}

#[test]
fn every_file_makes_the_score_the_reference_makes() {
    let expected = expected();
    for (name, data) in FILES {
        let song = smf::read(data).unwrap_or_else(|error| panic!("{name}: {error}"));
        for (mode, key) in [(Mode::Melody, "melody"), (Mode::Full, "full")] {
            let wanted = &expected[name][key];
            let made = convert_with(&song, mode, Pick::Auto, Pick::Auto, Options::default()).unwrap_or_else(|error| panic!("{name} {key}: {error}"));
            assert_eq!(made.abc, wanted["abc"].as_str().unwrap(), "{name} {key}: the score");
            assert_eq!(made.lyrics, wanted["lyrics"].as_str().unwrap(), "{name} {key}: the lyrics");
            let texts: Vec<String> = made.notices.iter().map(|notice| notice.text()).collect();
            assert_eq!(serde_json::to_value(&texts).unwrap(), wanted["notices"], "{name} {key}: the notices");
            assert_eq!(serde_json::to_value(&made.parts).unwrap(), wanted["parts"], "{name} {key}: the parts");
            let mut facts = serde_json::to_value(&made.facts).unwrap();
            let mut wanted_facts = wanted["facts"].clone();
            let seconds = (facts["seconds"].as_f64().unwrap(), wanted_facts["seconds"].as_f64().unwrap());
            assert!((seconds.0 - seconds.1).abs() < 0.051, "{name} {key}: {seconds:?} seconds");
            facts["seconds"] = Value::Null;
            wanted_facts["seconds"] = Value::Null;
            assert_eq!(facts, wanted_facts, "{name} {key}: the facts");
        }
    }
}

#[test]
fn a_track_the_file_does_not_have_or_drums_is_refused_with_the_list() {
    let expected = expected();
    for (name, data) in FILES {
        let song = smf::read(data).unwrap();
        let error = convert_with(&song, Mode::Melody, Pick::Number(4), Pick::Number(4), Options::default()).unwrap_err();
        let listing = expected[name]["same_track"].as_str().unwrap().split(": ").last().unwrap().to_string();
        assert!(error.ends_with(&listing), "{name}: {error}");
    }
}

