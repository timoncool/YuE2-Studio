//! ROSVOT accepts at most 30,000 padded frames (160 seconds). Keep the
//! ordinary server MIDI for short files. For long ones give both sides of a
//! cut context, but let each own only its half of the overlap.
use super::{write_vlq, Events};
use crate::audio_pcm;
use anyhow::{ensure, Result};
use std::path::Path;

pub(crate) fn transcribe(
    input: &Path,
    work: &Path,
    mut request: impl FnMut(&Path) -> Result<serde_json::Value>,
    mut progress: impl FnMut(u32, u32, usize),
    stopped: impl Fn() -> bool,
) -> Result<(Vec<u8>, Events)> {
    ensure!(!stopped(), "cancelled");
    if let Some(seconds) = audio_pcm::duration_seconds(input) {
        ensure!(seconds > 0.008, "ROSVOT needs more than 8 ms of audio");
        if seconds <= 160.0 {
            let answer = request(input)?;
            ensure!(!stopped(), "cancelled");
            let midi = acpp_server::task_artifact(&answer, "midi")
                .map_err(|e| anyhow::anyhow!("ROSVOT: {}", crate::acpp::describe(&e)))?
                .ok_or_else(|| anyhow::anyhow!("ROSVOT returned no MIDI"))?;
            return Ok((midi.payload, notes(&answer)?));
        }
    }
    let (planes, rate) = audio_pcm::decode_channels(input)?;
    let frames = planes.iter().map(Vec::len).min().unwrap_or(0);
    let hz = rate as usize;
    ensure!(
        hz > 0 && frames > hz / 125,
        "ROSVOT needs more than 8 ms of audio"
    );
    // Distribute the remainder evenly: 160 s + one frame cannot leave a
    // one-frame final request. Two seconds of context on each side.
    let count = frames.div_ceil(156 * hz);
    let scratch = tempfile::tempdir_in(work)?;
    let mut song = Events::default();
    let mut crosses_to_next = false;
    progress(0, count as u32, 0);
    for i in 0..count {
        ensure!(!stopped(), "cancelled");
        let start = i * frames / count;
        let end = (i + 1) * frames / count;
        let from = start.saturating_sub(2 * hz);
        let to = frames.min(end + 2 * hz);
        let path = scratch.path().join(format!("{i}.wav"));
        let clip: Vec<_> = planes.iter().map(|p| p[from..to].to_vec()).collect();
        audio_pcm::write_wav_planes_f32(&path, rate, &clip)?;
        ensure!(!stopped(), "cancelled");
        let answer = request(&path)?;
        ensure!(!stopped(), "cancelled");
        let part = notes(&answer)?;
        std::fs::remove_file(&path)?;
        let sec = |frame: usize| frame as f64 / rate as f64;
        let previous_crosses = std::mem::take(&mut crosses_to_next);
        let (start, end, origin) = (sec(start), sec(end), sec(from));
        let mut first = true;
        for mut note in part.notes {
            let original_start = note.start + origin;
            let original_end = note.end + origin;
            note.start = original_start.max(start);
            note.end = original_end.min(end);
            if note.end <= note.start {
                continue;
            }
            crosses_to_next = original_end > end;
            // Touching notes can have two distinct attacks at the cut. Join
            // only if both recogniser windows heard across the shared seam.
            if first && previous_crosses && original_start < start {
                if let Some(prev) = song
                    .notes
                    .last_mut()
                    .filter(|n| n.end == note.start && n.pitch == note.pitch)
                {
                    prev.end = note.end;
                    first = false;
                    continue;
                }
            }
            first = false;
            song.notes.push(note);
        }
        progress((i + 1) as u32, count as u32, song.notes.len());
    }
    ensure!(!stopped(), "cancelled");
    song.finished = true;
    Ok((encode(&song), song))
}

fn notes(answer: &serde_json::Value) -> Result<Events> {
    let mut events = Events::default();
    events
        .take_sung(answer["text"].as_str().unwrap_or_default())
        .map_err(anyhow::Error::msg)?;
    Ok(events)
}

// One monophonic track, 480 PPQ at 120 BPM before the normal tempo pass.
fn encode(song: &Events) -> Vec<u8> {
    let mut track = vec![0, 0xff, 0x51, 3, 7, 0xa1, 0x20];
    let mut at = 0;
    for note in &song.notes {
        let start = ((note.start * 960.).round() as u64).max(at);
        let end = ((note.end * 960.).round() as u64).max(start + 1);
        write_vlq(start - at, &mut track);
        track.extend([0x90, note.pitch, 100]);
        write_vlq(end - start, &mut track);
        track.extend([0x80, note.pitch, 0]);
        at = end;
    }
    track.extend([0, 0xff, 0x2f, 0]);
    let mut out = b"MThd\0\0\0\x06\0\0\0\x01\x01\xe0MTrk".to_vec();
    out.extend((track.len() as u32).to_be_bytes());
    out.extend(track);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::Cell;

    fn sample(dir: &Path, frames: usize) -> std::path::PathBuf {
        let wav = dir.join("Голос.wav");
        audio_pcm::write_wav_planes_f32(&wav, 8000, &[vec![0.; frames]]).unwrap();
        wav
    }

    #[test]
    fn vocal_minimum_and_maximum_keep_the_original_input() {
        let dir = tempfile::tempdir().unwrap();
        for frames in [64, 65, 160 * 8000] {
            let wav = sample(dir.path(), frames);
            let mut sent = false;
            let error = transcribe(
                &wav,
                dir.path(),
                |file| {
                    assert_eq!(file, wav);
                    sent = true;
                    anyhow::bail!("original")
                },
                |_, _, _| panic!(),
                || false,
            )
            .err()
            .unwrap();
            assert_eq!(sent, frames > 64);
            assert!(error
                .to_string()
                .contains(if sent { "original" } else { "8 ms" }));
        }
    }

    #[test]
    fn vocal_long_note_spans_chunks_once_with_absolute_midi_times() {
        let dir = tempfile::tempdir().unwrap();
        for frames in [160 * 8000 + 1, 320 * 8000] {
            let wav = sample(dir.path(), frames);
            let mut progress = vec![];
            let (bytes, song) = transcribe(&wav, dir.path(), |file| {
                let duration = audio_pcm::duration_seconds(file).unwrap();
                assert!(duration > 0.008 && duration <= 160.);
                Ok(json!({"text":json!({"notes":[{"pitch":60,"start":0,"end":duration}]}).to_string()}))
            }, |done,total,_| progress.push((done,total)), || false).unwrap();
            assert_eq!(song.notes.len(), 1);
            assert_eq!(song.notes[0].start, 0.);
            assert!((song.notes[0].end - frames as f64 / 8000.).abs() < 1e-6);
            let n = frames.div_ceil(156 * 8000) as u32;
            assert_eq!(progress, (0..=n).map(|i| (i, n)).collect::<Vec<_>>());
            let (_, tracks) = super::super::chunks(&bytes).unwrap();
            let events = super::super::track_events(tracks[0].2).unwrap();
            assert_eq!(events.len(), 4);
            assert_eq!(events[2].tick, (song.notes[0].end * 960.).round() as u64);
            assert!(super::super::with_tempo(&bytes, 98).is_ok());
            assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        }
    }

    #[test]
    fn vocal_keeps_two_equal_pitch_attacks_if_either_window_does_not_cross_the_cut() {
        let dir = tempfile::tempdir().unwrap();
        let wav = sample(dir.path(), 180 * 8000);
        // Both windows have two seconds of context past the shared 90 s cut.
        // Old stitching used clamped times and joined all three cases.
        for (left_end, right_start) in [(90.0, 2.0), (91.0, 2.0), (90.0, 1.0)] {
            let mut index = 0;
            let (bytes, song) = transcribe(&wav, dir.path(), |_| {
                let (start, end) = [(89.0, left_end), (right_start, 3.0)][index];
                index += 1;
                Ok(json!({"text":json!({"notes":[{"pitch":60,"start":start,"end":end}]}).to_string()}))
            }, |_, _, _| {}, || false).unwrap();
            assert_eq!(index, 2);
            assert_eq!(song.notes.iter().map(|note| (note.pitch, note.start, note.end)).collect::<Vec<_>>(),
                [(60, 89.0, 90.0), (60, 90.0, 91.0)]);
            let (_, tracks) = super::super::chunks(&bytes).unwrap();
            let body = tracks[0].2;
            let attacks: Vec<_> = super::super::track_events(body).unwrap().into_iter()
                .filter(|event| body[event.start] == 0x90).map(|event| event.tick).collect();
            assert_eq!(attacks, [89 * 960, 90 * 960]);
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn vocal_cancel_drops_scratch_and_does_not_return_partial_output() {
        let dir = tempfile::tempdir().unwrap();
        for seconds in [1, 180] {
            let wav = sample(dir.path(), seconds * 8000);
            let stop = Cell::new(false);
            let err = transcribe(
                &wav,
                dir.path(),
                |_| {
                    assert!(!stop.replace(true));
                    // Cancellation takes priority over parsing this response.
                    Ok(json!({"text":"not a transcript"}))
                },
                |_, _, count| assert_eq!(count, 0),
                || stop.get(),
            )
            .err()
            .unwrap();
            assert_eq!(err.to_string(), "cancelled");
            assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        }
    }
}
