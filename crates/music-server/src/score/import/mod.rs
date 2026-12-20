//! A MIDI file as a score YuE2 sings, and the lyrics to go with it.
//!
//! Timing: a score has one tempo, so the file's tempo map is averaged over its
//! length and every beat is placed at that tempo; notes are placed by tick on
//! the same beats. Bars come from the file's meters (4/4 when it states none),
//! and the song runs to its last note or the end of its longest track, filled
//! out to a whole bar.
//!
//! The grid: sixteenths when every note starts and ends on one, thirty-seconds
//! when nine note edges in ten lie on one, and sixteenths for a file played in
//! by hand. A note shorter than one step is held for one.
//!
//! The two lines are the parts `parts::choose` picks, each one note at a time:
//! of notes struck together the top one is kept, a lower note starting under a
//! higher one is dropped unless most of it sounds after the higher one ends,
//! and a line whose middle pitch lies outside where YuE2's scores keep it is
//! moved by whole octaves. The key is the file's when it fits the notes, or is
//! estimated with the Krumhansl-Kessler profiles. Sections come from markers,
//! else from the karaoke paragraphs. With chords, a track named Chords is read
//! chord by chord, else the harmony is guessed, and every chord is named from
//! the key it sounds in. Ported from YuE2-ComfyUI's `midi/score.py`.

pub mod harmony;
pub mod karaoke;
pub mod parts;

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use serde_json::json;

use super::{abc, export, notation, rebuild, sections, smf, spelling, Q};

const VOICE_WINDOW: (f64, f64) = (60.0, 82.0);
const INSTRUMENT_WINDOW: (f64, f64) = (60.0, 88.0);
const ON_GRID: f64 = 0.9;
const KEY_SLACK: f64 = 0.05;
const TEMPO_SLACK: f64 = 0.01;
const SHOWN_BARS: usize = 8;
/// Beats a score may run to: an hour at 330 BPM.
const MOST_BEATS: usize = 20_000;

const MAJOR_PROFILE: [f64; 12] = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE: [f64; 12] = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const MAJOR_KEYS: [&str; 15] = ["Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#"];
const MINOR_KEYS: [&str; 15] = ["Abm", "Ebm", "Bbm", "Fm", "Cm", "Gm", "Dm", "Am", "Em", "Bm", "F#m", "C#m", "G#m", "D#m", "A#m"];

/// Whether the score gets chord symbols: `Melody` for a score sung with 'cot' at melody, `Full` with chords.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Melody,
    Full,
}

impl Mode {
    pub fn parse(value: Option<&str>) -> Result<Mode, String> {
        match value.unwrap_or("melody") {
            "melody" => Ok(Mode::Melody),
            "full" => Ok(Mode::Full),
            other => Err(format!("'mode' is '{other}'; it must be melody or full")),
        }
    }
}

/// What the import shows about the score it wrote.
#[derive(Clone, Debug, Serialize)]
pub struct Facts {
    pub bpm: i64,
    pub meter: String,
    pub bars: usize,
    pub seconds: f64,
    pub key: String,
    pub key_source: &'static str,
    pub grid: u32,
    pub voice: Option<usize>,
    pub instrument: Option<usize>,
    pub voice_shift: i32,
    pub instrument_shift: i32,
    pub karaoke: bool,
}

/// Something to say about a score written from a file, with the values a translation fills in.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum Notice {
    TempoChanges { low: f64, high: f64, bpm: f64 },
    PlayedIn,
    Moved { line: &'static str, track: usize, semitones: i32 },
    Struck { track: usize, count: usize },
    ChordsRead { track: usize, name: String },
    Unnamed { track: usize, bars: Vec<usize> },
    ChordsGuessed,
}

impl Notice {
    pub fn text(&self) -> String {
        match self {
            Notice::TempoChanges { low, high, bpm } => format!(
                "The file's tempo moves between {low:.0} and {high:.0} BPM. A score keeps one tempo, so it is written at the average, {bpm:.0} BPM, and the song will not speed up or slow down where the file does."
            ),
            Notice::PlayedIn => "The notes of the file do not sit on a grid of sixteenths or thirty-seconds -- it was probably played in by hand -- so they were rounded to the nearest sixteenth.".into(),
            Notice::Moved { line, track, semitones } => {
                let octaves = semitones.abs() / 12;
                format!(
                    "The {line} line (track {track}) sat {} for YuE2's scores, so it was moved {} {}.",
                    if *semitones > 0 { "low" } else { "high" },
                    if *semitones > 0 { "up" } else { "down" },
                    if octaves == 1 { "an octave".to_string() } else { format!("{octaves} octaves") }
                )
            }
            Notice::Struck { track, count } => {
                format!("Track {track} strikes {count} notes together with a higher one. A line of the score holds one note at a time, so the top note of each chord was kept.")
            }
            Notice::ChordsRead { track, name } => format!("The chord symbols were read from track {track}, '{name}', chord by chord."),
            Notice::Unnamed { track, bars } => format!(
                "Track {track} sounds notes that make no chord the score can name at {}, so the nearest chord was written there, or the one before it kept.",
                bar_list(bars)
            ),
            Notice::ChordsGuessed => "The chord symbols were guessed from what the file's parts play together: a harmony to follow, not a transcription of it.".into(),
        }
    }
}

/// A file's score and lyrics for one mode and one choice of parts, with what to say about them.
#[derive(Clone, Debug, Serialize)]
pub struct Converted {
    pub abc: String,
    pub lyrics: String,
    pub parts: Vec<parts::Row>,
    pub facts: Facts,
    pub notices: Vec<Notice>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Options {
    pub grid: Option<u32>,
    /// Additional octaves after fitting the line to the singing window.
    pub vocal_octaves: i32,
    pub instrument_octaves: i32,
}

/// Seconds from the start of the song to `tick`, through its tempo map.
fn seconds_at(song: &smf::Song, tick: Q) -> f64 {
    let division = song.division as f64;
    let mut seconds = 0.0;
    let mut last_tick: u64 = 0;
    let mut tempo = smf::DEFAULT_TEMPO;
    for &(change, value) in &song.tempos {
        if Q::int(change as i64) >= tick {
            break;
        }
        seconds += (change - last_tick) as f64 * tempo as f64 / 1e6 / division;
        last_tick = change;
        tempo = value;
    }
    seconds + (tick - Q::int(last_tick as i64)).to_f64() * tempo as f64 / 1e6 / division
}

fn meters(song: &smf::Song) -> Vec<(u64, i64, i64)> {
    let mut rows: Vec<(u64, i64, i64)> = Vec::new();
    for &(tick, numerator, denominator) in &song.meters {
        let row = (tick, numerator as i64, denominator as i64);
        match rows.last_mut() {
            Some(last) if last.0 == tick => *last = row,
            Some(last) if (last.1, last.2) == (row.1, row.2) => {}
            _ => rows.push(row),
        }
    }
    if rows.first().is_none_or(|first| first.0 > 0) {
        rows.insert(0, (0, 4, 4));
    }
    rows
}

/// `(tick, number, numerator, denominator)`.
type BeatRow = (Q, i64, i64, i64);

/// Every beat up to the first downbeat at or after `end`.
fn beats(song: &smf::Song, end: u64) -> Result<Vec<BeatRow>, String> {
    let meters = meters(song);
    let mut rows = Vec::new();
    let mut tick = Q::ZERO;
    let mut number = 1;
    let mut index = 0;
    let (mut numerator, mut denominator) = (meters[0].1, meters[0].2);
    loop {
        while index + 1 < meters.len() && Q::int(meters[index + 1].0 as i64) <= tick {
            index += 1;
            (numerator, denominator) = (meters[index].1, meters[index].2);
            number = 1;
        }
        rows.push((tick, number, numerator, denominator));
        if number == 1 && tick >= Q::int(end as i64) && rows.len() > 1 {
            return Ok(rows);
        }
        if rows.len() > MOST_BEATS {
            return Err(format!("the file runs past {MOST_BEATS} beats, longer than any song"));
        }
        let step = Q::new(song.division as i64 * 4, denominator);
        let following = meters.get(index + 1).map(|meter| Q::int(meter.0 as i64));
        tick = match following {
            Some(following) if tick < following && following < tick + step => following,
            _ => tick + step,
        };
        number = number % numerator + 1;
    }
}

fn on_grid(tick: u64, division: u32, per_quarter: u64) -> bool {
    (tick * per_quarter) % division as u64 == 0
}

/// 16 or 32: sixteenths when every edge lies on one, thirty-seconds when nine in ten do, else sixteenths.
fn grid_of(notes: &[smf::Note], division: u32) -> u32 {
    let edges: Vec<u64> = notes.iter().flat_map(|note| [note.start, note.end]).collect();
    if edges.iter().all(|tick| on_grid(*tick, division, 4)) {
        return 16;
    }
    if edges.iter().filter(|tick| on_grid(**tick, division, 8)).count() as f64 >= ON_GRID * edges.len() as f64 {
        return 32;
    }
    16
}

fn subbeats_of(grid: u32, rows: &[BeatRow]) -> usize {
    (i64::from(grid) / rows.iter().map(|row| row.3).min().expect("a song has beats")).max(1) as usize
}

/// The tick of every grid point: `subbeats` equal steps inside each beat, and the last beat.
fn points_of(rows: &[BeatRow], subbeats: i64) -> Vec<Q> {
    let mut points = Vec::new();
    for pair in rows.windows(2) {
        let step = (pair[1].0 - pair[0].0) / Q::int(subbeats);
        points.extend((0..subbeats).map(|k| pair[0].0 + Q::int(k) * step));
    }
    points.push(rows[rows.len() - 1].0);
    points
}

/// The index of the grid point nearest `tick`; halfway goes to the earlier one.
fn snap(points: &[Q], tick: u64) -> usize {
    let tick = Q::int(tick as i64);
    let at = points.partition_point(|point| *point < tick);
    if at == 0 {
        return 0;
    }
    if at >= points.len() {
        return points.len() - 1;
    }
    if points[at] - tick < tick - points[at - 1] { at } else { at - 1 }
}

fn snap_start(points: &[Q], tick: u64) -> usize {
    snap(points, tick).min(points.len() - 2)
}

/// Semitones, whole octaves, that bring a middle pitch inside `window`; 0 when it is inside.
fn octave_shift(median: f64, window: (f64, f64)) -> i32 {
    let (low, high) = window;
    if median < low {
        return 12 * ((low - median) / 12.0).ceil() as i32;
    }
    if median > high {
        return -12 * ((median - high) / 12.0).ceil() as i32;
    }
    0
}

/// A line of `(start, end, pitch)` on grid indices, one note at a time, and how many chord notes it dropped.
fn skyline(notes: &[(usize, usize, i32)]) -> (Vec<(usize, usize, i32)>, usize) {
    let mut ordered = notes.to_vec();
    ordered.sort_by_key(|(start, end, pitch)| (*start, -pitch, *end));
    let mut kept: Vec<(usize, usize, i32)> = Vec::new();
    let mut struck = 0;
    for (start, end, pitch) in ordered {
        let Some(last) = kept.last_mut() else {
            kept.push((start, end, pitch));
            continue;
        };
        if start >= last.1 {
            kept.push((start, end, pitch));
        } else if start == last.0 {
            struck += 1;
        } else if pitch > last.2 {
            last.1 = start;
            kept.push((start, end, pitch));
        } else if end - last.1 > last.1 - start {
            let from = last.1;
            kept.push((from, end, pitch));
        }
    }
    (kept, struck)
}

fn held(notes: &[smf::Note], points: &[Q]) -> Vec<(usize, usize, i32)> {
    notes
        .iter()
        .filter_map(|note| {
            let start = snap(points, note.start);
            let end = snap(points, note.end).max(start + 1).min(points.len() - 1);
            (end > start).then_some((start, end, note.pitch as i32))
        })
        .collect()
}

/// A part as a line on the grid, moved into `window` by the middle pitch of the notes the line keeps.
fn line(part: &parts::Part, points: &[Q], window: (f64, f64)) -> (Vec<(usize, usize, i32)>, i32, usize) {
    let (kept, struck) = skyline(&held(&part.notes, points));
    if kept.is_empty() {
        return (Vec::new(), 0, struck);
    }
    let mut pitches: Vec<i32> = kept.iter().map(|note| note.2).collect();
    pitches.sort_unstable();
    let count = pitches.len();
    let shift = octave_shift((pitches[(count - 1) / 2] + pitches[count / 2]) as f64 / 2.0, window);
    let moved = kept.into_iter().filter(|note| (0..=127).contains(&(note.2 + shift))).map(|(start, end, pitch)| (start, end, pitch + shift)).collect();
    (moved, shift, struck)
}

fn correlation(weights: &[f64; 12], profile: &[f64; 12], root: usize) -> f64 {
    let rotated: Vec<f64> = (0..12).map(|step| weights[(root + step) % 12]).collect();
    let mean_a = rotated.iter().sum::<f64>() / 12.0;
    let mean_b = profile.iter().sum::<f64>() / 12.0;
    let top: f64 = rotated.iter().zip(profile).map(|(a, b)| (a - mean_a) * (b - mean_b)).sum();
    let bottom = (rotated.iter().map(|a| (a - mean_a).powi(2)).sum::<f64>() * profile.iter().map(|b| (b - mean_b).powi(2)).sum::<f64>()).sqrt();
    if bottom != 0.0 { top / bottom } else { 0.0 }
}

/// `(correlation, root pitch class, minor)` of the key whose profile best fits twelve pitch-class weights.
fn estimate_key(weights: &[f64; 12]) -> (f64, usize, bool) {
    let mut best = (f64::NEG_INFINITY, 0, false);
    for root in 0..12 {
        for (profile, minor) in [(&MAJOR_PROFILE, false), (&MINOR_PROFILE, true)] {
            let value = correlation(weights, profile, root);
            if value > best.0 || (value == best.0 && (root, minor) > (best.1, best.2)) {
                best = (value, root, minor);
            }
        }
    }
    best
}

fn signature_name(sharps: i32, minor: bool) -> &'static str {
    (if minor { MINOR_KEYS } else { MAJOR_KEYS })[(sharps + 7) as usize]
}

fn keys(song: &smf::Song, weights: &[f64; 12], keep_signature: bool) -> Result<(Vec<(Q, String)>, &'static str), String> {
    let mut distinct: Vec<(u64, i32, bool)> = Vec::new();
    for &(tick, sharps, minor) in &song.keys {
        if distinct.last().is_none_or(|last| (last.1, last.2) != (sharps, minor)) {
            distinct.push((tick, sharps, minor));
        }
    }
    let best = estimate_key(weights);
    if distinct.len() >= 2 {
        let starts = distinct.iter().enumerate().map(|(index, (tick, sharps, minor))| (if index == 0 { Q::ZERO } else { Q::int(*tick as i64) }, signature_name(*sharps, *minor).to_string())).collect();
        return Ok((starts, "file"));
    }
    if let Some(&(_, sharps, minor)) = distinct.first() {
        let root = (7 * sharps + if minor { 9 } else { 0 }).rem_euclid(12) as usize;
        if keep_signature || correlation(weights, if minor { &MINOR_PROFILE } else { &MAJOR_PROFILE }, root) >= best.0 - KEY_SLACK {
            return Ok((vec![(Q::ZERO, signature_name(sharps, minor).to_string())], "file"));
        }
    }
    let name = rebuild::key_text(&format!("{}{}", rebuild::SHARP_NAMES[best.1], if best.2 { ":minor" } else { ":major" }))?;
    Ok((vec![(Q::ZERO, name)], "estimated"))
}

/// `(start, end, value)` from `(tick, value)` starts, each ending where the next begins or at `last`.
fn intervals<T: Clone>(starts: &[(Q, T)], last: Q) -> Vec<(Q, Q, T)> {
    let mut rows = Vec::new();
    for (index, (tick, value)) in starts.iter().enumerate() {
        let end = starts.get(index + 1).map(|next| next.0).unwrap_or(last);
        if *tick < end {
            rows.push((*tick, end, value.clone()));
        }
    }
    rows
}

/// `bar 5` or `bars 5, 9 and 12`, the first few of them and how many more.
fn bar_list(numbers: &[usize]) -> String {
    let mut shown: Vec<String> = numbers.iter().take(SHOWN_BARS).map(usize::to_string).collect();
    if numbers.len() > SHOWN_BARS {
        shown.push(format!("{} more", numbers.len() - SHOWN_BARS));
    }
    if shown.len() == 1 {
        return format!("bar {}", shown[0]);
    }
    let last = shown.pop().expect("two or more bars");
    format!("bars {} and {last}", shown.join(", "))
}

/// An ABC key such as `F#m` as the key label the chord speller reads: `F#:minor`.
fn key_label(name: &str) -> String {
    match name.strip_suffix('m') {
        Some(root) => format!("{root}:minor"),
        None => format!("{name}:major"),
    }
}

fn bars(rows: &[BeatRow]) -> Vec<(Q, Q, i64)> {
    let downbeats: Vec<(Q, i64)> = rows.iter().filter(|row| row.1 == 1).map(|row| (row.0, row.2)).collect();
    downbeats.windows(2).map(|pair| (pair[0].0, pair[1].0, pair[0].1)).collect()
}

fn section_starts(song: &smf::Song, words: Option<&karaoke::Words>, bars: &[(Q, Q, i64)]) -> Vec<(Q, String)> {
    let marked = karaoke::marker_sections(song);
    if !marked.is_empty() {
        return marked.into_iter().map(|(tick, label)| (Q::int(tick as i64), label.to_string())).collect();
    }
    let Some(words) = words else {
        return Vec::new();
    };
    let mut starts: Vec<(Q, String)> = words.sections.iter().map(|section| (Q::int(section.tick as i64), section.label.clone())).collect();
    if let (Some(first_bar), Some(first)) = (bars.first(), starts.first()) {
        if first.0 >= first_bar.1 {
            starts.insert(0, (Q::ZERO, "intro".to_string()));
        }
    }
    starts
}

#[derive(Debug, Serialize)]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum EditorError {
    ChordUnreadable { bar: usize, beat: i64, notes: Vec<String> },
    ChordsOverlap { bar: usize, beat: i64 },
    SectionsOverlap { bar: usize },
    TimingUnreadable,
    ScoreUnwritable,
}

fn editor_pitch_name(pitch: i32, accidentals: &[i32; 7]) -> String {
    let class = pitch.rem_euclid(12);
    for (letter, &accidental) in abc::LETTERS.into_iter().zip(accidentals) {
        if (abc::natural(letter) + accidental).rem_euclid(12) == class {
            let suffix = ["bb", "b", "", "#", "##"][(accidental + 2) as usize];
            return format!("{letter}{suffix}");
        }
    }
    let names = if accidentals.iter().sum::<i32>() < 0 { rebuild::FLAT_NAMES } else { rebuild::SHARP_NAMES };
    names[class as usize].to_string()
}

/// Read the export layout first, then recognize exact chords with an octave-doubled bass.
fn editor_chord_shape(pitches: &[i32]) -> Option<(i32, &'static str, Option<i32>)> {
    let bass = *pitches.first()?;
    let slash = bass < export::CHORD_ROOT;
    let upper = &pitches[usize::from(slash)..];
    if let Some(&root) = upper.first()
        && (export::CHORD_ROOT..export::CHORD_ROOT + 12).contains(&root)
        && (!slash || bass >= export::CHORD_ROOT - 12)
        && let Some((quality, _)) = export::QUALITY_STEPS.iter().find(|(_, steps)| {
            upper.iter().map(|pitch| pitch - root).eq(steps.iter().copied())
        })
    {
        return Some((root, *quality, slash.then_some(bass)));
    }

    let bass_class = bass.rem_euclid(12);
    if !pitches[1..].iter().any(|pitch| pitch.rem_euclid(12) == bass_class) {
        return None;
    }
    let label = harmony::spelled(pitches)?;
    let (root_name, descriptor) = label.split_once(':')?;
    let quality = descriptor.split('/').next()?;
    let root = rebuild::SHARP_NAMES.iter().position(|name| *name == root_name)? as i32;
    let (_, text) = rebuild::QUALITY_TEXT.iter().find(|(name, _)| *name == quality)?;
    Some((root, *text, (bass_class != root).then_some(bass)))
}

fn is_chord_rest(track: &smf::Track, kind: u8, payload: &[u8]) -> bool {
    track.name == b"Chords" && kind == smf::TEXT && payload == abc::NO_CHORD.as_bytes()
}

fn editor_chords(
    chords: Vec<(u64, Vec<i32>)>,
    points: &[Q],
    rows: &[BeatRow],
    downbeats: &[usize],
    subbeats: usize,
    keys: &[(Q, String)],
) -> Result<Vec<(usize, String)>, EditorError> {
    let mut events = chords.into_iter().map(|(tick, mut pitches)| {
        pitches.sort_unstable();
        pitches.dedup();
        let shape = editor_chord_shape(&pitches);
        (snap_start(points, tick), pitches, shape)
    }).peekable();
    let mut symbols = Vec::with_capacity(events.len());
    while let Some((start, pitches, shape)) = events.next() {
        let row = start / subbeats;
        let bar = downbeats.partition_point(|index| *index <= row);
        let beat = rows[row].1;
        if events.peek().is_some_and(|(next, _, _)| *next == start) {
            return Err(EditorError::ChordsOverlap { bar, beat });
        }
        if pitches.is_empty() {
            symbols.push((start, abc::NO_CHORD.to_string()));
            continue;
        }
        let key = &keys[keys.partition_point(|(tick, _)| *tick <= points[start]) - 1].1;
        let accidentals = abc::key_accidentals(key).map_err(|_| EditorError::TimingUnreadable)?;
        let unreadable = || {
            let notes = pitches.iter().map(|&pitch| {
                let name = editor_pitch_name(pitch, &accidentals);
                let letter = name.as_bytes()[0] as char;
                let alteration = name.matches('#').count() as i32 - name.matches('b').count() as i32;
                let octave = (pitch - abc::natural(letter) - alteration).div_euclid(12) - 1;
                format!("{name}{octave}")
            }).collect();
            EditorError::ChordUnreadable { bar, beat, notes }
        };
        let (root, quality, bass) = if let [bass] = pitches.as_slice()
            && *bass < export::CHORD_ROOT
            && start % subbeats == 0
            && let Some((next, _, Some((root, quality, _)))) = events.peek()
            && *next == start + subbeats
            && rows[row + 1].1 != 1
            && export::QUALITY_STEPS.iter().any(|(name, steps)| {
                name == quality && steps.contains(&(*bass - *root).rem_euclid(12))
            })
        {
            (*root, *quality, ((*bass - *root).rem_euclid(12) != 0).then_some(*bass))
        } else {
            shape.ok_or_else(unreadable)?
        };
        let mut symbol = format!("{}{quality}", editor_pitch_name(root, &accidentals));
        if let Some(bass) = bass {
            symbol.push('/');
            symbol.push_str(&editor_pitch_name(bass, &accidentals));
        }
        symbols.push((start, symbol));
    }
    Ok(symbols)
}

pub fn convert_editor(song: &smf::Song) -> Result<(Converted, Vec<String>), EditorError> {
    let (found, chosen, chord_track, unused_tracks) = parts::editor_parts(song);
    let part_notes = |index: Option<usize>| index.map_or(&[][..], |index| found[index].notes.as_slice());
    let voice = part_notes(chosen.voice);
    let instrument = part_notes(chosen.instrument);
    let chord_notes = part_notes(chord_track);
    let chord_lane = match chord_track {
        Some(index) => Some(&song.tracks[found[index].number - 1]),
        None => song.tracks.iter().find(|track| {
            track.notes.is_empty() && track.texts.iter().any(|(_, kind, payload)| is_chord_rest(track, *kind, payload))
        }),
    };
    let mut strikes = BTreeMap::<u64, Vec<i32>>::new();
    for note in chord_notes {
        strikes.entry(note.start).or_default().push(i32::from(note.pitch));
    }
    let mut chords: Vec<_> = strikes.into_iter().collect();
    if let Some(track) = chord_lane {
        // Keep rests separate from simultaneous strikes so the overlap check sees both.
        for (tick, kind, payload) in &track.texts {
            if is_chord_rest(track, *kind, payload) {
                chords.push((*tick, Vec::new()));
            }
        }
        chords.sort_by_key(|(tick, _)| *tick);
    }
    let conductor = song.tracks.first().filter(|track| track.notes.is_empty());
    let used_tracks = [chosen.voice, chosen.instrument].into_iter().flatten();
    let marker_end = song.markers.iter().map(|(tick, _)| tick.saturating_add(1));
    let end = conductor.into_iter().map(|track| track.end)
        .chain(used_tracks.map(|index| song.tracks[found[index].number - 1].end))
        .chain(chord_lane.map(|track| track.end))
        .chain(chords.last().filter(|(_, pitches)| pitches.is_empty()).map(|(tick, _)| tick.saturating_add(1)))
        .chain(voice.iter().chain(instrument).chain(chord_notes).map(|note| note.end))
        .chain(marker_end)
        .max().unwrap_or(0);
    let rows = beats(song, end).map_err(|_| EditorError::TimingUnreadable)?;
    let line_notes: Vec<_> = voice.iter().chain(instrument).copied().collect();
    let mut grid = grid_of(&line_notes, song.division);
    let mut subbeats = subbeats_of(grid, &rows);
    let mut points = points_of(&rows, subbeats as i64);
    // Both the rest and the next strike bound the silence, even on a coarse melody.
    let fine_rest = chords.iter().enumerate().any(|(index, (tick, pitches))| {
        let rest_boundary = pitches.is_empty() || (index > 0 && chords[index - 1].1.is_empty());
        rest_boundary && on_grid(*tick, song.division, 8) && !on_grid(*tick, song.division, 4)
    });
    let chord_starts = chords.iter().map(|(tick, _)| snap_start(&points, *tick));
    if grid == 16 && (fine_rest || !chord_starts.is_sorted_by(|left, right| left < right)) {
        grid = 32;
        subbeats = subbeats_of(grid, &rows);
        points = points_of(&rows, subbeats as i64);
    }
    let downbeats: Vec<_> = rows.iter().enumerate().filter_map(|(index, row)| (row.1 == 1).then_some(index)).collect();
    let last = rows[rows.len() - 1].0;
    let length = seconds_at(song, last);
    let per_tick = length / last.to_f64();
    let at = |tick: Q| tick.to_f64() * per_tick;
    let bpm = last.to_f64() / song.division as f64 * 60.0 / length;
    let mut weights = [0.0; 12];
    for note in voice.iter().chain(instrument).chain(chord_notes) {
        weights[(note.pitch % 12) as usize] += (note.end - note.start) as f64;
    }
    let (key_starts, key_source) = keys(song, &weights, true).map_err(|_| EditorError::TimingUnreadable)?;
    let chords = editor_chords(chords, &points, &rows, &downbeats, subbeats, &key_starts)?;
    let key_rows = intervals(&key_starts, last);
    let built = rebuild::Rows {
        beats: rows.iter().map(|(tick, number, numerator, denominator)| (at(*tick), *number, *numerator, *denominator)).collect(),
        keys: key_rows.iter().map(|(start, stop, name)| (at(*start), at(*stop), name.clone())).collect(),
        ..rebuild::Rows::default()
    };
    let empty = rebuild::build(&built, true, subbeats).map_err(|_| EditorError::TimingUnreadable)?;
    let sheet = notation::read(&empty).map_err(|_| EditorError::TimingUnreadable)?;
    let mut units = Vec::with_capacity(points.len());
    for (span, bar) in downbeats.windows(2).zip(&sheet.bars) {
        let count = (span[1] - span[0]) * subbeats;
        let step = sheet.unit / (rows[span[0]].3 * subbeats as i64);
        // Rebuild writes a short first bar as a pickup padded on the left.
        let padding = if units.is_empty() { bar.length - count as i64 * step } else { 0 };
        units.extend((0..count).map(|index| bar.start + padding + index as i64 * step));
    }
    units.push(sheet.total);
    let notes = |part: &[smf::Note]| part.iter().map(|note| {
        let start = snap_start(&points, note.start);
        let end = snap(&points, note.end).max(start + 1);
        notation::SheetNote {
            start: units[start],
            length: units[end] - units[start],
            pitch: i64::from(note.pitch),
        }
    }).collect::<Vec<_>>();
    let bar_starts: Vec<_> = downbeats[..downbeats.len() - 1].iter().map(|&index| rows[index].0).collect();
    let mut marked_bars = BTreeSet::new();
    let mut markers = Vec::new();
    for (tick, name) in karaoke::editor_sections(song) {
        let bar = snap(&bar_starts, tick);
        if !marked_bars.insert(bar) {
            return Err(EditorError::SectionsOverlap { bar: bar + 1 });
        }
        markers.push(json!({ "bar": bar, "name": name }));
    }
    let chords: Vec<_> = chords.into_iter().map(|(start, name)| notation::SheetChord { start: units[start], name }).collect();
    let abc = notation::write(&empty, &json!({
        "notes": { "Vocal": notes(voice), "Ins": notes(instrument) },
        "chords": chords,
        "sections": markers,
    })).map_err(|_| EditorError::ScoreUnwritable)?.abc;
    let mut rows_of_parts = parts::describe(&found, Some(&chosen));
    if let Some(index) = chord_track {
        rows_of_parts[index].role = "chords";
    }
    let words = karaoke::read(song);
    let lyrics = match &words {
        Some(words) => words.lyrics(),
        None => sections::skeleton(&sections::sections(&abc).map_err(|_| EditorError::ScoreUnwritable)?),
    };
    let facts = Facts {
        bpm: bpm.round_ties_even() as i64,
        meter: sheet.bars[0].meter.clone(),
        bars: sheet.bars.len(),
        seconds: (length * 10.0).round() / 10.0,
        key: key_starts[0].1.clone(),
        key_source,
        grid,
        voice: chosen.voice.map(|index| found[index].number),
        instrument: chosen.instrument.map(|index| found[index].number),
        voice_shift: 0,
        instrument_shift: 0,
        karaoke: words.is_some(),
    };
    Ok((Converted { abc, lyrics, parts: rows_of_parts, facts, notices: Vec::new() }, unused_tracks))
}

pub fn convert_with(song: &smf::Song, mode: Mode, vocal: parts::Pick, instrument: parts::Pick, options: Options) -> Result<Converted, String> {
    if options.grid.is_some_and(|grid| !matches!(grid, 16 | 32)) { return Err("The MIDI grid must be 16 or 32".into()); }
    if !(-3..=3).contains(&options.vocal_octaves) || !(-3..=3).contains(&options.instrument_octaves) { return Err("Additional octave shifts must be between -3 and 3".into()); }
    let found = parts::parts(song);
    if found.is_empty() {
        return Err("the file has no notes".into());
    }
    let words = karaoke::read(song);
    let syllables = words.as_ref().map(|words| words.syllables.clone()).unwrap_or_default();
    let chosen = parts::choose(&found, vocal, instrument, &syllables, song.division)?;
    if chosen.voice.is_none() && chosen.instrument.is_none() {
        return Err("the file has no melody to write: no part for the voice or the instrument".into());
    }
    let last_note = found.iter().flat_map(|part| part.notes.iter().map(|note| note.end)).max().unwrap_or(0);
    let rows = beats(song, song.end().max(last_note))?;
    // the line of each part: 0 the voice, 1 the instrument
    let mut lines: Vec<(usize, (f64, f64), &str, usize)> = Vec::new();
    if let Some(voice) = chosen.voice {
        lines.push((voice, VOICE_WINDOW, "voice", 0));
    }
    if let Some(instrument) = chosen.instrument {
        lines.push((instrument, INSTRUMENT_WINDOW, "instrument", 1));
    }
    let line_notes: Vec<smf::Note> = lines.iter().flat_map(|(index, _, _, _)| found[*index].notes.iter().copied()).collect();
    let grid = options.grid.unwrap_or_else(|| grid_of(&line_notes, song.division));
    let subbeats = subbeats_of(grid, &rows) as i64;
    let points = points_of(&rows, subbeats);
    let last = rows[rows.len() - 1].0;
    let length = seconds_at(song, last);
    let per_tick = length / last.to_f64();
    let bpm = last.to_f64() / song.division as f64 * 60.0 / length;
    let at = |tick: Q| tick.to_f64() * per_tick;

    let mut notices = Vec::new();
    let mut tempos: Vec<f64> = song.tempos.iter().filter(|(tick, _)| Q::int(*tick as i64) < last).map(|(_, value)| 60e6 / *value as f64).collect();
    if tempos.is_empty() {
        tempos.push(60e6 / smf::DEFAULT_TEMPO as f64);
    }
    let (low, high) = tempos.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), value| (low.min(*value), high.max(*value)));
    if high > low * (1.0 + TEMPO_SLACK) {
        notices.push(Notice::TempoChanges { low, high, bpm });
    }
    let edges: Vec<u64> = line_notes.iter().flat_map(|note| [note.start, note.end]).collect();
    if grid == 16 && !edges.is_empty() && (edges.iter().filter(|tick| on_grid(**tick, song.division, 4)).count() as f64) < ON_GRID * edges.len() as f64 {
        notices.push(Notice::PlayedIn);
    }
    let mut notes: Vec<(f64, f64, i32, usize)> = Vec::new();
    let (mut voice_shift, mut instrument_shift) = (0, 0);
    for &(index, window, name, voice) in &lines {
        let part = &found[index];
        let (mut kept, mut shift, struck) = line(part, &points, window);
        let additional = 12 * if voice == 0 { options.vocal_octaves } else { options.instrument_octaves };
        shift += additional;
        for note in &mut kept {
            note.2 += additional;
            if !(0..=127).contains(&note.2) { return Err(format!("The {name} octave shift would move notes outside MIDI pitches 0–127")); }
        }
        if voice == 0 { voice_shift = shift } else { instrument_shift = shift }
        notes.extend(kept.iter().map(|(start, stop, pitch)| (at(points[*start]), at(points[*stop]), *pitch, voice)));
        if shift != 0 {
            notices.push(Notice::Moved { line: name, track: part.number, semitones: shift });
        }
        if struck > 0 {
            notices.push(Notice::Struck { track: part.number, count: struck });
        }
    }
    let mut weights = [0.0; 12];
    for part in found.iter().filter(|part| !part.drums()) {
        for note in &part.notes {
            weights[(note.pitch % 12) as usize] += (note.end - note.start) as f64;
        }
    }
    let (key_starts, key_source) = keys(song, &weights, false)?;
    let bars = bars(&rows);
    let starts: Vec<(Q, String)> = section_starts(song, words.as_ref(), &bars).into_iter().filter(|(tick, _)| *tick < last).collect();
    let structure = intervals(&starts, last);
    let mut rows_of_parts = parts::describe(&found, Some(&chosen));
    let key_rows = intervals(&key_starts, last);
    let mut harmony: Vec<(Q, Q, String)> = Vec::new();
    if mode == Mode::Full {
        let signature = abc::key_fifths(&key_starts[0].1).ok_or_else(|| format!("the key {} has no signature", key_starts[0].1))?;
        let tonic = (7 * signature).rem_euclid(12);
        let scale: BTreeSet<i32> = [0, 2, 4, 5, 7, 9, 11].iter().map(|step| (tonic + step) % 12).collect();
        if let Some(written) = parts::chords_part(&found) {
            let part = &found[written];
            let (read, unnamed) = harmony::read(&held(&part.notes, &points), points.len() - 1, Some(&scale));
            harmony = read.into_iter().map(|(start, stop, chord)| (points[start], points[stop], chord)).collect();
            notices.push(Notice::ChordsRead { track: part.number, name: part.name.clone() });
            if !unnamed.is_empty() {
                let downbeats: Vec<Q> = bars.iter().map(|bar| bar.0).collect();
                let numbers: Vec<usize> = unnamed.iter().map(|start| downbeats.partition_point(|tick| *tick <= points[*start]).max(1)).collect::<BTreeSet<usize>>().into_iter().collect();
                notices.push(Notice::Unnamed { track: part.number, bars: numbers });
            }
            if let Some(row) = rows_of_parts.iter_mut().find(|row| row.number == part.number && row.role.is_empty()) {
                row.role = "chords";
            }
        } else {
            let heard: Vec<(Q, Q, i32, f64)> = found
                .iter()
                .enumerate()
                .filter(|(_, part)| !part.drums())
                .flat_map(|(index, part)| {
                    let weight = if Some(index) == chosen.voice { harmony::VOICE_WEIGHT } else { 1.0 };
                    part.notes.iter().map(move |note| (Q::int(note.start as i64), Q::int(note.end as i64), note.pitch as i32, weight))
                })
                .collect();
            harmony = harmony::guess(&heard, &harmony::spans(&bars), signature < 0, Some(&scale));
            notices.push(Notice::ChordsGuessed);
        }
        let labelled: Vec<(Q, Q, String)> = key_rows.iter().map(|(start, stop, name)| (*start, *stop, key_label(name))).collect();
        harmony = spelling::respelled(&harmony, &labelled);
    }
    notes.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.total_cmp(&b.1)).then(a.2.cmp(&b.2)).then(a.3.cmp(&b.3)));
    let built = rebuild::Rows {
        beats: rows.iter().map(|(tick, number, numerator, denominator)| (at(*tick), *number, *numerator, *denominator)).collect(),
        chords: harmony.iter().map(|(start, stop, chord)| (at(*start), at(*stop), chord.clone())).collect(),
        keys: key_rows.iter().map(|(start, stop, name)| (at(*start), at(*stop), name.clone())).collect(),
        structures: structure.iter().map(|(start, stop, label)| (at(*start), at(*stop), label.clone())).collect(),
        notes,
    };
    let abc = rebuild::build(&built, mode == Mode::Melody, subbeats as usize)?;
    let lyrics = match &words {
        Some(words) => words.lyrics(),
        None => sections::skeleton(&sections::sections(&abc)?),
    };
    let facts = Facts {
        bpm: bpm.round_ties_even() as i64,
        meter: format!("{}/{}", rows[0].2, rows[0].3),
        bars: bars.len(),
        seconds: (length * 10.0).round() / 10.0,
        key: key_starts[0].1.clone(),
        key_source,
        grid,
        voice: chosen.voice.map(|index| found[index].number),
        instrument: chosen.instrument.map(|index| found[index].number),
        voice_shift,
        instrument_shift,
        karaoke: words.is_some(),
    };
    Ok(Converted { abc, lyrics, parts: rows_of_parts, facts, notices })
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod chord_rest_tests {
    use super::*;

    fn score(vocal: &str, ins: &str) -> String {
        let [vocal_line, ins_line] = abc::VOICE_LINES;
        format!("X:1\nT:\nM:4/4\nL:1/16\nQ:1/4=120\n{vocal_line}\n{ins_line}\nK:C\nV: Vocal\n{vocal}\nV: Ins\n{ins}\n")
    }

    #[test]
    fn a_chord_rest_silences_only_the_harmony_and_reopens_as_a_symbol() {
        let text = score("\"Am7\"C16-|\"N.C.\"C16-|\"G7\"C16|", "Z3|");
        let song = smf::read(&export::midi_of(&text).unwrap()).unwrap();
        let bar = export::tick(Q::int(4));
        let vocal = &song.tracks[1];
        assert_eq!(vocal.notes.len(), 1);
        assert_eq!((vocal.notes[0].start, vocal.notes[0].end), (0, 3 * bar));
        let chords = &song.tracks[2];
        assert_eq!(chords.name, b"Chords");
        assert_eq!(chords.notes.len(), 8);
        assert_eq!(chords.notes.iter().filter(|note| note.start == 0 && note.end == bar).count(), 4);
        assert_eq!(chords.notes.iter().filter(|note| note.start == 2 * bar && note.end == 3 * bar).count(), 4);
        let texts: Vec<_> = chords.texts.iter().filter(|(_, kind, _)| *kind == smf::TEXT).cloned().collect();
        assert_eq!(texts, [(bar, 0x01, b"N.C.".to_vec())]);
        assert!(song.markers.is_empty());
        let (converted, _) = convert_editor(&song).unwrap();
        let read = abc::parse(&converted.abc).unwrap();
        let original = abc::parse(&text).unwrap();
        assert_eq!(read.voices[abc::VOCAL].chords, original.voices[abc::VOCAL].chords);
        assert_eq!(read.voices[abc::VOCAL].notes, original.voices[abc::VOCAL].notes);

        let filtered = smf::read(&export::midi_with(&text, |name| name != "Chords").unwrap()).unwrap();
        assert_eq!(filtered.tracks.len(), 2);
        assert!(filtered.tracks.iter().all(|track| track.texts.iter().all(|(_, _, text)| text != b"N.C.")));
    }

    #[test]
    fn leading_trailing_and_repeated_rests_survive_even_without_chord_notes() {
        let rests = "\"N.C.\"z2".repeat(8) + "|";
        for (text, note_count) in [
            (score("\"N.C.\"D4\"C\"E4\"N.C.\"F4\"N.C.\"G4|", "Z|"), 3),
            (score(&rests, "G16|"), 0),
        ] {
            let song = smf::read(&export::midi_of(&text).unwrap()).unwrap();
            let lane = song.tracks.last().unwrap();
            assert_eq!(lane.name, b"Chords");
            assert_eq!(lane.notes.len(), note_count);
            if note_count == 0 {
                assert_eq!(lane.texts.iter().filter(|(_, kind, _)| *kind == smf::TEXT).count(), 8);
            } else {
                assert!(lane.notes.iter().all(|note| note.end == export::tick(Q::int(2))));
            }
            let (converted, _) = convert_editor(&song).unwrap();
            assert!(!converted.facts.karaoke);
            let read = abc::parse(&converted.abc).unwrap();
            let original = abc::parse(&text).unwrap();
            assert_eq!(read.voices[abc::VOCAL].chords, original.voices[abc::VOCAL].chords);
            assert_eq!(read.voices[abc::INS].notes, original.voices[abc::INS].notes);
        }
    }

    #[test]
    fn only_exact_rest_text_on_the_selected_chord_track_counts() {
        let text = score("\"C\"C8\"G\"D8|", "Z|");
        let mut song = smf::read(&export::midi_of(&text).unwrap()).unwrap();
        let beat = export::tick(Q::int(1));
        let rest = (beat, smf::TEXT, b"N.C.".to_vec());
        song.tracks[1].texts.push(rest.clone());
        song.tracks[2].texts.extend([
            (beat, smf::TEXT, b"N.C. ".to_vec()),
            (beat, smf::TEXT, b"N.C".to_vec()),
            (beat, smf::LYRIC, b"N.C.".to_vec()),
        ]);
        for note in &mut song.tracks[2].notes {
            if note.start == 0 { note.end = beat; }
        }
        song.tracks.insert(1, smf::Track { name: b"Chords".to_vec(), texts: vec![rest.clone()], ..Default::default() });
        let mut unused = song.tracks[3].clone();
        unused.texts.push(rest);
        song.tracks.push(unused);
        let (converted, _) = convert_editor(&song).unwrap();
        let read = abc::parse(&converted.abc).unwrap();
        assert_eq!(read.voices[abc::VOCAL].chords, [(Q::ZERO, "C".into()), (Q::int(2), "G".into())]);
    }

    #[test]
    fn a_thirty_second_chord_onset_ends_the_rest_without_splitting_the_vocal() {
        let text = score("\"Am7\"C8-\"N.C.\"C3-\"G7\"C16-C4-C|", "Z|").replace("L:1/16", "L:1/32");
        let song = smf::read(&export::midi_of(&text).unwrap()).unwrap();
        assert_eq!(song.division, 480);
        let (converted, _) = convert_editor(&song).unwrap();
        assert_eq!(converted.facts.grid, 32);
        let read = abc::parse(&converted.abc).unwrap();
        assert_eq!(read.voices[abc::VOCAL].chords, [
            (Q::ZERO, "Am7".into()), (Q::int(1), "N.C.".into()), (Q::new(11, 8), "G7".into()),
        ]);

        let reopened = smf::read(&export::midi_of(&converted.abc).unwrap()).unwrap();
        assert_eq!(reopened.division, 480);
        let vocal = &reopened.tracks[1].notes;
        assert_eq!(vocal.len(), 1);
        assert_eq!((vocal[0].pitch, vocal[0].start, vocal[0].end), (60, 0, 1920));
        let chords = &reopened.tracks[2];
        assert!(chords.texts.contains(&(480, smf::TEXT, b"N.C.".to_vec())));
        assert_eq!(chords.notes.len(), 8);
        assert_eq!(chords.notes.iter().filter(|note| note.start == 0 && note.end == 480).count(), 4);
        assert_eq!(chords.notes.iter().filter(|note| note.start == 660 && note.end == 1920).count(), 4);
    }

    #[test]
    fn a_zero_length_triad_at_the_final_barline_does_not_add_a_bar() {
        let text = score("\"C\"C16|", "Z|");
        let mut song = smf::read(&export::midi_of(&text).unwrap()).unwrap();
        assert_eq!(song.division, 480);
        assert!(song.tracks.iter().all(|track| track.end == 1920));
        let chords = &mut song.tracks[2];
        assert_eq!(chords.name, b"Chords");
        assert_eq!(chords.notes.len(), 3);
        for note in &mut chords.notes {
            assert_eq!(note.end, 1920);
            note.start = note.end;
        }

        let (converted, _) = convert_editor(&song).unwrap();
        assert_eq!(converted.facts.bars, 1);
        let read = abc::parse(&converted.abc).unwrap();
        assert_eq!(read.voices[abc::VOCAL].time, Q::int(4));
    }

    #[test]
    fn rest_onsets_set_the_grid_and_duration_and_cannot_overlap_a_strike() {
        let text = score("\"C\"C16|", "Z|");
        let mut song = smf::read(&export::midi_of(&text).unwrap()).unwrap();
        let fine = export::tick(Q::new(1, 8));
        let bar = export::tick(Q::int(4));
        song.tracks[2].texts.push((fine, smf::TEXT, b"N.C.".to_vec()));
        song.tracks[2].texts.push((bar, smf::TEXT, b"N.C.".to_vec()));
        let (converted, _) = convert_editor(&song).unwrap();
        assert_eq!(converted.facts.grid, 32);
        assert_eq!(converted.facts.bars, 2);
        let read = abc::parse(&converted.abc).unwrap();
        assert_eq!(read.voices[abc::VOCAL].chords, [
            (Q::ZERO, "C".into()), (Q::new(1, 8), "N.C.".into()), (Q::int(4), "N.C.".into()),
        ]);
        for tick in [0, 1] {
            song.tracks[2].texts.push((tick, smf::TEXT, b"N.C.".to_vec()));
            assert!(matches!(convert_editor(&song), Err(EditorError::ChordsOverlap { bar: 1, beat: 1 })));
            song.tracks[2].texts.pop();
        }
    }
}

#[test]
fn editor_keeps_chord_changes_a_thirty_second_apart_on_a_coarse_melody() {
    let quarter = u64::from(smf::DIVISION);
    let chord_change = quarter / 8;
    let conductor = vec![(0, smf::key(0, false))];
    let vocal = vec![
        (0, smf::text(smf::NAME, "Vocal")),
        (0, smf::note_on(0, 60, 64)),
        (quarter, smf::note_off(0, 60)),
    ];
    let mut chords = vec![(0, smf::text(smf::NAME, "Chords"))];
    for (start, end, pitches) in [(0, chord_change, [48, 52, 55]), (chord_change, quarter, [50, 53, 57])] {
        for pitch in pitches {
            chords.push((start, smf::note_on(2, pitch, 64)));
            chords.push((end, smf::note_off(2, pitch)));
        }
    }
    let midi = smf::write(&[conductor, vocal, chords], smf::DIVISION, 4 * quarter).unwrap();
    let mut song = smf::read(&midi).unwrap();

    let (converted, _) = convert_editor(&song).unwrap();
    let score = abc::parse(&converted.abc).unwrap();
    assert_eq!(converted.facts.grid, 32);
    assert_eq!(score.voices[abc::VOCAL].chords, [
        (Q::ZERO, "C".to_string()),
        (Q::new(1, 8), "Dm".to_string()),
    ]);

    for note in &mut song.tracks[2].notes {
        if note.start == chord_change {
            note.start = 1;
        }
    }
    assert!(matches!(convert_editor(&song), Err(EditorError::ChordsOverlap { bar: 1, beat: 1 })));
}
