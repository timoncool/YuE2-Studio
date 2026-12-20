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
async fn imported_editor_midi_keeps_exact_tempo_and_complete_meta_events() {
    // Independent format-1 input. 07 A1 FF = 500223 us / quarter; the
    // visible 120 BPM alone would turn the last byte into 20 (500000).
    let mut original = include_bytes!("fixtures/band.mid").to_vec();
    assert_eq!(&original[23..29], &[0xff, 0x51, 3, 7, 0xa1, 0x20]);
    original[28] = 0xff;
    let Json(answer) = api::from_midi(Json(serde_json::from_value(json!({
        "data": base64::engine::general_purpose::STANDARD.encode(original),
        "preserve_tempo": true, "mode": "melody", "instrument": "none",
    })).unwrap())).await.unwrap();
    assert_eq!(answer["ok"], true, "{answer}");
    let abc = answer["abc"].as_str().unwrap();
    assert!(abc.contains("Q:1/4=120"));
    let decode = |data: &Value| base64::engine::general_purpose::STANDARD.decode(data.as_str().unwrap()).unwrap();
    let attached = decode(&answer["editor_midi"]);
    assert_eq!(&attached[..10], b"MThd\0\0\0\x06\0\x01");
    let count = u16::from_be_bytes([attached[10], attached[11]]);
    assert_eq!(count, 2, "only the conductor and selected voice should remain");
    // Check bytes and declared chunk boundaries, not just our tolerant reader.
    let mut at = 14;
    for name in ["YuE2 score", "Vocal"] {
        assert_eq!(&attached[at..at + 4], b"MTrk");
        let len = u32::from_be_bytes(attached[at + 4..at + 8].try_into().unwrap()) as usize;
        at += 8;
        let body = &attached[at..at + len];
        assert_eq!(&body[..4], &[0, 0xff, 3, name.len() as u8]);
        assert_eq!(&body[4..4 + name.len()], name.as_bytes());
        assert!(body.ends_with(&[0xff, 0x2f, 0]));
        at += len;
    }
    assert_eq!(at, attached.len());
    let Json(ordinary) = api::midi(Json(serde_json::from_value(json!({ "abc": abc })).unwrap())).await.unwrap();
    let mut canonical = decode(&ordinary["data"]);
    let pos = canonical.windows(6).position(|w| w == [0xff, 0x51, 3, 7, 0xa1, 0x20]).unwrap();
    canonical[pos + 5] = 0xff;
    assert_eq!(attached, canonical, "only the imported tempo may differ from the converted score");
}

fn scan_export(bytes: &[u8]) -> (u16, Vec<Vec<(u64, Vec<u8>)>>) {
    fn read_vlq(bytes: &[u8], cursor: &mut usize) -> usize {
        let mut length = 0;
        for _ in 0..4 {
            let byte = bytes[*cursor];
            *cursor += 1;
            length = (length << 7) | usize::from(byte & 0x7f);
            if byte < 0x80 {
                return length;
            }
        }
        panic!("an SMF VLQ has at most four bytes");
    }

    assert_eq!(&bytes[..10], b"MThd\0\0\0\x06\0\x01");
    let count = u16::from_be_bytes([bytes[10], bytes[11]]);
    let division = u16::from_be_bytes([bytes[12], bytes[13]]);
    let mut at = 14;
    let mut tracks = Vec::new();
    for _ in 0..count {
        assert_eq!(&bytes[at..at + 4], b"MTrk");
        let len = u32::from_be_bytes(bytes[at + 4..at + 8].try_into().unwrap()) as usize;
        at += 8;
        let body = &bytes[at..at + len];
        at += len;
        let mut cursor = 0;
        let mut tick = 0;
        let mut events = Vec::new();
        while cursor < body.len() {
            tick += read_vlq(body, &mut cursor) as u64;
            let start = cursor;
            match body[cursor] {
                0xff => {
                    cursor += 2;
                    let size = read_vlq(body, &mut cursor);
                    cursor += size;
                }
                0x80..=0xbf | 0xe0..=0xef => cursor += 3,
                0xc0..=0xdf => cursor += 2,
                status => panic!("unexpected event in Studio export: {status:02x}"),
            }
            let data = &body[start..cursor];
            if data.starts_with(&[0xff, 0x2f]) {
                assert_eq!(cursor, body.len(), "events after end-of-track");
            }
            events.push((tick, data.to_vec()));
        }
        assert_eq!(events.last().unwrap().1, [0xff, 0x2f, 0]);
        tracks.push(events);
    }
    assert_eq!(at, bytes.len(), "unexpected data after the last track");
    (division, tracks)
}

#[tokio::test]
async fn imported_editor_midi_keeps_ppq_and_the_tempo_map_on_the_selected_grid() {
    // Independent SMF, 960 PPQ, with two tempos away from tick zero, a
    // leading rest, and a voice slightly late for the selected 1/16 grid.
    let original: &[u8] = &[
        0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 3, 3, 0xc0,
        0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 30,
        0, 0xff, 3, 5, b'T', b'e', b'm', b'p', b'o',
        0x83, 0x60, 0xff, 0x51, 3, 7, 0xa1, 0xff, // tick 480, 500223 µs/quarter
        0x87, 0x40, 0xff, 0x51, 3, 5, 0x16, 0x15, // tick 1440, 333333 µs/quarter
        0x92, 0x60, 0xff, 0x2f, 0,
        0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 24,
        0, 0xff, 3, 5, b'V', b'o', b'c', b'a', b'l',
        0x87, 0x4a, 0x90, 60, 80, // tick 970, to be quantized to tick 960
        0x87, 0x36, 0x80, 60, 0,
        0x8f, 0, 0xff, 0x2f, 0,
        0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 23,
        0, 0xff, 3, 5, b'O', b't', b'h', b'e', b'r',
        0, 0x91, 76, 80, 0x87, 0x40, 0x81, 76, 0,
        0x96, 0x40, 0xff, 0x2f, 0,
    ];
    let (source_division, source_tracks) = scan_export(original);
    let tempo_map = |track: &[(u64, Vec<u8>)]| track.iter()
        .filter(|(_, data)| data.starts_with(&[0xff, 0x51]))
        .cloned()
        .collect::<Vec<_>>();
    let source_tempos = tempo_map(&source_tracks[0]);
    assert_eq!(source_tempos, [(480, vec![0xff, 0x51, 3, 7, 0xa1, 0xff]), (1440, vec![0xff, 0x51, 3, 5, 0x16, 0x15])]);

    let data = base64::engine::general_purpose::STANDARD.encode(original);
    let request = |preserve| api::from_midi(Json(serde_json::from_value(json!({
        "data": data, "mode": "melody", "vocal": "1", "instrument": "none",
        "grid": 16, "vocal_octaves": 1, "preserve_tempo": preserve,
    })).unwrap()));
    let Json(normal) = request(false).await.unwrap();
    let Json(mut imported) = request(true).await.unwrap();
    assert_eq!(normal["ok"], true, "{normal}");
    let attachment = imported.as_object_mut().unwrap().remove("editor_midi").expect("an editor attachment for a tempo map");
    assert_eq!(imported, normal, "retaining MIDI timing must not change the converted score");

    let bytes = base64::engine::general_purpose::STANDARD.decode(attachment.as_str().unwrap()).unwrap();
    let (division, tracks) = scan_export(&bytes);
    assert_eq!(division, source_division);
    assert_eq!(tracks.len(), 2, "only the selected voice and conductor should remain");
    assert_eq!(tracks[0][0], (0, b"\xff\x03\x0aYuE2 score".to_vec()));
    assert_eq!(tracks[1][0], (0, b"\xff\x03\x05Vocal".to_vec()));
    assert_eq!(tempo_map(&tracks[0]), source_tempos);
    assert!(tracks[1].contains(&(960, vec![0x90, 72, 100])), "the voice is snapped to the grid and raised an octave");
    assert!(tracks[1].contains(&(1920, vec![0x80, 72, 0])));
    assert_eq!(tracks[1].last().unwrap().0, 3840);

    let Json(plain) = api::midi(Json(serde_json::from_value(json!({ "abc": normal["abc"] })).unwrap())).await.unwrap();
    let bytes = base64::engine::general_purpose::STANDARD.decode(plain["data"].as_str().unwrap()).unwrap();
    let (plain_division, plain_tracks) = scan_export(&bytes);
    assert_eq!(plain_division, 480);
    assert_eq!(tempo_map(&plain_tracks[0]).iter().map(|(tick, _)| *tick).collect::<Vec<_>>(), [0]);
    assert!(plain_tracks[1].contains(&(480, vec![0x90, 72, 100])));
}

#[tokio::test]
async fn ordinary_tempos_keep_the_existing_score_conversion() {
    let data = base64::engine::general_purpose::STANDARD.encode(include_bytes!("fixtures/band.mid"));
    let request = |preserve| api::from_midi(Json(serde_json::from_value(json!({
        "data": data, "mode": "melody", "preserve_tempo": preserve,
    })).unwrap()));
    let Json(normal) = request(false).await.unwrap();
    let Json(imported) = request(true).await.unwrap();
    assert_eq!(normal["ok"], true, "{normal}");
    assert!(imported.get("editor_midi").is_none());
    assert_eq!(imported, normal);
}

#[test]
fn tempo_change_survives_format_one_and_projects_through_long_import() {
    // 240 quarters at 120 BPM, 20 at 60 BPM, then 40 at 120 BPM.
    // ABC deliberately represents them with one averaged tempo; exact MIDI
    // times use the full conductor map and should not move to the average.
    for (middle, times, note_times) in [
        (1_000_000, [120.0, 130.0, 140.0, 160.0], [(0.0, 120.0), (130.0, 140.0), (150.0, 160.0)]),
        (500_000, [120.0, 125.0, 130.0, 150.0], [(0.0, 120.0), (125.0, 130.0), (140.0, 150.0)]),
    ] {
        let ppq = 960;
        let at = |quarter: u64| quarter * u64::from(ppq);
        let map = [(0, 500_000), (at(240), middle), (at(260), 500_000)];
        let conductor = map.iter().map(|&(tick, tempo)| (tick, smf::tempo(tempo))).collect();
        let part = vec![
            (0, smf::text(smf::NAME, "Vocal")), (0, smf::note_on(0, 60, 90)), (at(240), smf::note_off(0, 60)),
            (at(250), smf::note_on(0, 62, 90)), (at(260), smf::note_off(0, 62)),
            (at(280), smf::note_on(0, 64, 90)), (at(300), smf::note_off(0, 64)),
        ];
        let bytes = smf::write(&[conductor, part], ppq, at(300)).unwrap();
        let song = smf::read(&bytes).unwrap();
        assert_eq!(song.tempos, map);
        assert_eq!(song.end(), at(300));
        for (quarter, expected) in [240, 250, 260, 300].into_iter().zip(times) {
            assert_eq!(super::seconds_at(&song, Q::int(at(quarter) as i64)), expected);
        }
        let notes = crate::midi_edit::read(&bytes).unwrap();
        assert_eq!(notes.iter().map(|note| (note.start, note.end)).collect::<Vec<_>>(), note_times);

        // Pick numbers enumerate musical parts, not the conductor track.
        let converted = convert_with(&song, Mode::Melody, Pick::Number(1), Pick::None, Options::default()).unwrap();
        assert_eq!(converted.facts.seconds, times[3]);
        assert_eq!(converted.facts.bars, 75);
        assert_eq!(converted.notices.iter().any(|notice| matches!(notice, super::Notice::TempoChanges { .. })), middle != 500_000);
        let parsed = abc::parse(&converted.abc).unwrap();
        assert_eq!(parsed.voices[abc::VOCAL].notes.iter().map(|note| note.start).collect::<Vec<_>>(),
            [Q::ZERO, Q::int(250), Q::int(280)]);
        assert_eq!(parsed.voices[abc::VOCAL].time, Q::int(300));
    }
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

#[tokio::test]
async fn imported_boundary_notes_and_native_header_survive_repair_and_instrumental_replay() {
    use super::super::{check, edits, notation};

    let source = score_header("C") + "% verse\nV: Vocal\nz8z4z2zC|\"C\"Dz8z4z2z|\nV: Ins\nz8z4z2E2|Fz8z4z2z|\n";
    let midi = export::midi_of(&source).unwrap();
    let Json(answer) = api::from_midi(Json(serde_json::from_value(json!({
        "data": base64::engine::general_purpose::STANDARD.encode(midi),
        "editor": true, "mode": "melody", "sections": true,
    })).unwrap())).await.unwrap();
    assert_eq!(answer["ok"], true, "{answer}");
    let abc = answer["abc"].as_str().unwrap();
    let sheet = notation::read(abc).unwrap();
    let notes = |part: &[notation::SheetNote]| part.iter()
        .map(|note| (note.start, note.length, note.pitch)).collect::<Vec<_>>();
    assert_eq!(notes(&sheet.notes.Vocal), [(15, 1, 60), (16, 1, 62)]);
    assert_eq!(notes(&sheet.notes.Ins), [(14, 2, 64), (16, 1, 65)]);
    assert_eq!(sheet.chords, [notation::SheetChord { start: 16, name: "C".into() }]);
    assert_eq!(sheet.total, 32);

    let styled = abc.replace("V: Vocal", "V:Vocal").replace("V: Ins", "V:\t Ins").replace('\n', "\r\n");
    let declarations: Vec<_> = styled.lines().filter(|line| line.contains("clef=treble")).collect();
    assert_eq!(declarations.len(), 2);
    for (field, default) in [("M:", "M:4/4"), ("L:", "L:1/16"), ("K:", "K:C")] {
        let missing: String = styled.split_inclusive('\n').filter(|line| !line.starts_with(field)).collect();
        assert!(matches!(check::problem(&missing), Some(check::Problem::HeaderMissing { .. })));
        let (fixed, added) = check::fill_header(&missing);
        assert_eq!(added, [default]);
        assert_eq!(fixed, styled);
        assert!(check::problem(&fixed).is_none());
        assert!(notation::read(&fixed).is_ok());
    }
    assert_eq!(check::fill_header(&styled), (styled.clone(), vec![]));
    let missing_definition = styled.replace(&format!("{}\r\n", declarations[1]), "");
    let (restored, added) = check::fill_header(&missing_definition);
    assert_eq!(added, [abc::VOICE_LINES[abc::INS]]);
    assert_eq!(check::fill_header(&restored), (restored.clone(), vec![]));
    assert_eq!(notation::read(&restored).unwrap().notes.Ins, sheet.notes.Ins);

    let transfer = |abc: &str| api::instrumental(Json(serde_json::from_value(json!({ "abc": abc })).unwrap()));
    let words = edits::mark("pop", "[Verse]\n原来的 words", "full");
    let without_key: String = styled.split_inclusive('\n').filter(|raw| !raw.starts_with("K:")).collect();
    let restored_key = check::fill_header(&without_key).0;
    let marked = format!("{}\r\n{}{} keep\r\n", restored_key.trim_end(), edits::MARK_PREFIX, words);
    let Json(made) = transfer(&marked).await.unwrap();
    assert_eq!(made["ok"], true, "{made}");
    let replay = made["abc"].as_str().unwrap();
    let edit = edits::read(replay);
    assert_eq!(edit.words.as_deref(), Some(words.as_str()));
    assert!(edit.keep);
    assert_eq!(edit.score.lines().filter(|line| line.contains("clef=treble")).collect::<Vec<_>>(), declarations);
    let after = notation::read(&edit.score).unwrap();
    assert!(after.notes.Vocal.is_empty());
    assert_eq!(after.chords, sheet.chords);
    assert_eq!(after.sections, sheet.sections);
    assert_eq!(notes(&after.notes.Ins), [(14, 1, 64), (15, 1, 60), (16, 1, 62)]);
    let copy = format!("{}\r\n{}{} keep\r\n", edit.score, edits::MARK_PREFIX, words);
    let Json(unchanged) = transfer(&copy).await.unwrap();
    assert_eq!(unchanged["moved"], 0);
    assert_eq!(unchanged["abc"], copy);

    for malformed in [
        missing_definition,
        styled.replacen(declarations[0], &format!("{}\r\n{}", declarations[0], declarations[0]), 1),
    ] {
        let Json(refused) = transfer(&malformed).await.unwrap();
        assert_eq!(refused["ok"], false, "{refused}");
        assert!(refused["error"].as_str().unwrap().contains("Preserve native Vocal and Ins voice definitions"));
        assert!(refused.get("abc").is_none());
    }
    let no_ins = styled.split_inclusive('\n').filter(|raw| !raw.contains("V:\t Ins") && !raw.contains("Fz15")).collect::<String>();
    assert!(notation::read(&check::fill_header(&no_ins).0).is_err());
    assert!(notation::read(&check::fill_header("").0).is_err());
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
fn editor_reads_alternating_basses_and_triads_on_every_beat() {
    let division = 480;
    let beat = u64::from(division);
    let conductor = vec![(0, smf::meter(4, 4)), (0, smf::key(0, false))];
    let vocal = vec![
        (0, smf::text(smf::NAME, "Vocal")),
        (0, smf::note_on(0, 67, 90)),
        (beat, smf::note_off(0, 67)),
    ];
    let mut chords = vec![(0, smf::text(smf::NAME, "Chords"))];
    let mut start = 0;
    for (first, third, triad) in [
        (43, 38, [55, 59, 62]),
        (41, 36, [53, 57, 60]),
        (36, 31, [48, 52, 55]),
        (38, 33, [50, 54, 57]),
    ] {
        for pitches in [&[first][..], &triad, &[third], &triad] {
            for &pitch in pitches {
                chords.push((start, smf::note_on(2, pitch, 64)));
                chords.push((start + beat, smf::note_off(2, pitch)));
            }
            start += beat;
        }
    }
    let midi = smf::write(&[conductor, vocal, chords], division, start).unwrap();
    let expected: Vec<_> = [
        "G", "G", "G/D", "G", "F", "F", "F/C", "F",
        "C", "C", "C/G", "C", "D", "D", "D/A", "D",
    ].into_iter().enumerate().map(|(index, name)| (Q::int(index as i64), name.to_string())).collect();
    let (converted, _) = convert_editor(&smf::read(&midi).unwrap()).unwrap();
    assert_eq!(abc::parse(&converted.abc).unwrap().voices[abc::VOCAL].chords, expected);
    let saved = export::midi_of(&converted.abc).unwrap();
    let (reopened, _) = convert_editor(&smf::read(&saved).unwrap()).unwrap();
    assert_eq!(abc::parse(&reopened.abc).unwrap().voices[abc::VOCAL].chords, expected);
}

#[test]
fn editor_requires_a_chord_tone_and_a_full_chord_on_the_next_beat_in_the_bar() {
    let mut song = smf::read(&export::midi_of(&editor_score()).unwrap()).unwrap();
    let index = song.tracks.iter().position(|track| track.name == b"Chords").unwrap();
    let example = song.tracks[index].notes[0];
    let beat = u64::from(song.division);
    for (start, bass, next, pitches, position, name) in [
        (0, 42, beat, &[55, 59, 62][..], 1, "F#2"),
        (0, 55, beat, &[55, 59, 62], 1, "G3"),
        (0, 43, beat, &[38], 1, "G2"),
        (0, 43, beat, &[55, 59], 1, "G2"),
        (0, 43, beat, &[55, 56, 57], 1, "G2"),
        (0, 43, 2 * beat, &[55, 59, 62], 1, "G2"),
        (3 * beat, 43, 4 * beat, &[55, 59, 62], 4, "G2"),
        (beat / 2, 43, beat + beat / 2, &[55, 59, 62], 1, "G2"),
        (0, 43, beat / 2, &[55, 59, 62], 1, "G2"),
    ] {
        let notes = &mut song.tracks[index].notes;
        notes.clear();
        notes.push(smf::Note { start, end: next, pitch: bass, ..example });
        notes.extend(pitches.iter().map(|&pitch| smf::Note { start: next, end: next + beat, pitch, ..example }));
        assert!(matches!(convert_editor(&song),
            Err(EditorError::ChordUnreadable { bar: 1, beat, notes }) if beat == position && notes == [name]
        ), "{start} {bass} {next} {pitches:?}");
    }
    let notes = &mut song.tracks[index].notes;
    notes.clear();
    notes.push(smf::Note { start: 0, end: beat, pitch: 43, ..example });
    notes.extend([55, 59, 62].map(|pitch| smf::Note { start: 1, end: beat, pitch, ..example }));
    assert!(matches!(convert_editor(&song), Err(EditorError::ChordsOverlap { bar: 1, beat: 1 })));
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

#[test]
fn quantized_short_notes_at_a_bar_boundary_keep_both_parts_in_order() {
    use super::super::notation;
    let track = |name: &str, channel, notes: &[(u64, u64, u8)]| {
        let mut events = vec![(0, smf::text(smf::NAME, name))];
        for &(start, end, pitch) in notes {
            events.push((start, smf::note_on(channel, pitch, 90)));
            events.push((end, smf::note_off(channel, pitch)));
        }
        events
    };
    let conductor = vec![(0, smf::tempo(500_000)), (0, smf::meter(4, 4))];
    let vocal = track("Vocal", 0, &[(3580, 3590, 60), (3840, 3850, 62), (4080, 4090, 64)]);
    let ins = track("Ins", 1, &[(3580, 3590, 67), (3580, 3590, 71), (3840, 3850, 69), (4080, 4090, 72)]);
    let empty = track("Empty", 2, &[]);
    let song = smf::read(&smf::write(&[conductor, vocal, ins, empty], 960, 7680).unwrap()).unwrap();

    for grid in [None, Some(16)] {
        let options = Options { grid, ..Options::default() };
        let converted = convert_with(&song, Mode::Melody, Pick::Number(1), Pick::Number(2), options).unwrap();
        let score = notation::read(&converted.abc).unwrap();
        let notes = |part: &[notation::SheetNote]| part.iter()
            .map(|note| (note.start, note.length, note.pitch % 12)).collect::<Vec<_>>();
        // Both edges of the short events snap to the same point. Keep a
        // single grid unit for each, with the normal monophonic chord rule.
        assert_eq!(notes(&score.notes.Vocal), [(15, 1, 0), (16, 1, 2), (17, 1, 4)]);
        assert_eq!(notes(&score.notes.Ins), [(15, 1, 11), (16, 1, 9), (17, 1, 0)]);
        let without_ins = convert_with(&song, Mode::Melody, Pick::Number(1), Pick::None, options).unwrap();
        let without_ins = notation::read(&without_ins.abc).unwrap();
        assert_eq!(without_ins.notes.Vocal, score.notes.Vocal);
        assert!(without_ins.notes.Ins.is_empty());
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

