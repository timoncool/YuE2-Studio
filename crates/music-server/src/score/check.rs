//! YuE2's engine preflight and header fill, ported from `score-check.h`.

use super::abc::{self, VOICE_LINES, voice_definition};

#[derive(Debug, PartialEq, Eq)]
pub enum Problem {
    HeaderMissing { fields: Vec<&'static str> },
    NoVoiceBars,
    StrayColons { count: usize, first: String },
}

impl Problem {
    pub fn code(&self) -> &'static str {
        match self {
            Self::HeaderMissing { .. } => "header_missing",
            Self::NoVoiceBars => "no_voice_bars",
            Self::StrayColons { .. } => "stray_colons",
        }
    }
}

fn positive_fraction(value: &str) -> bool {
    // scanf's %d skips C whitespace, but its literal slash and %c do not.
    let leading_space = |c| matches!(c, ' ' | '\t'..='\r');
    let value = value.split('\0').next().expect("split yields at least one part");
    let Some((numerator, denominator)) = value.split_once('/') else {
        return false;
    };
    [numerator, denominator].into_iter().all(|part| {
        part.trim_start_matches(leading_space).parse::<i32>().is_ok_and(|number| number > 0)
    })
}

fn field(line: &str) -> bool {
    matches!(line.as_bytes(), [letter, b':', ..] if letter.is_ascii_alphabetic())
}

fn score_line(raw: &str) -> &str {
    raw.strip_suffix('\r').unwrap_or(raw)
}

fn note_line(line: &str) -> bool {
    !line.is_empty() && !line.starts_with('%') && !field(line)
}

fn stray_colons(line: &str) -> impl Iterator<Item = usize> + '_ {
    let bytes = line.as_bytes();
    let mut quoted = false;
    let mut depth = 0usize;
    bytes.iter().copied().enumerate().filter_map(move |(index, byte)| {
        match byte {
            b'"' => quoted = !quoted,
            _ if quoted => (),
            b'[' => depth += 1,
            b']' => depth = depth.saturating_sub(1),
            b':' if depth == 0 => {
                let before = bytes[..index].last();
                let after = bytes[index + 1..].first();
                if !matches!(before, Some(b'|' | b':')) && !matches!(after, Some(b'|' | b':')) {
                    return Some(index);
                }
            }
            _ => (),
        }
        None
    })
}

#[derive(Default)]
struct Header {
    meter: bool,
    length: bool,
    key: bool,
}

fn header(abc: &str) -> Header {
    let mut header = Header::default();
    for line in abc.split_terminator('\n').map(score_line).filter(|line| field(line)) {
        let value = line[2..].trim_matches([' ', '\t']);
        match line.as_bytes()[0] {
            b'M' => header.meter |= positive_fraction(value) || matches!(value, "C" | "C|" | "none"),
            b'L' => header.length |= positive_fraction(value),
            b'K' if !value.is_empty() => {
                header.key = true;
                break;
            }
            _ => (),
        }
    }
    header
}

pub fn problem(abc: &str) -> Option<Problem> {
    if let Some((_, added)) = fill_native_header(abc) {
        return Some(Problem::HeaderMissing {
            fields: added.into_iter().map(|line| line.split_once(" clef=").map_or(&line[..2], |(voice, _)| voice)).collect(),
        });
    }
    let Header { meter, length, key } = header(abc);
    let fields: Vec<_> = [(meter, "M:"), (length, "L:"), (key, "K:")]
        .into_iter()
        .filter_map(|(present, name)| (!present).then_some(name))
        .collect();
    if !fields.is_empty() {
        return Some(Problem::HeaderMissing { fields });
    }

    let mut voice = false;
    let mut bars = false;
    let mut count = 0;
    let mut first = None;
    for line in abc.split_terminator('\n').map(score_line) {
        voice |= line.starts_with("V:");
        if !note_line(line) {
            continue;
        }
        bars |= line.contains('|');
        let here = stray_colons(line).count();
        if here > 0 && first.is_none() {
            first = Some(line);
        }
        count += here;
    }
    if !voice || !bars {
        return Some(Problem::NoVoiceBars);
    }
    first.map(|line| {
        let first = if line.len() > 40 {
            format!("{}...", String::from_utf8_lossy(&line.as_bytes()[..40]))
        } else {
            line.to_owned()
        };
        Problem::StrayColons { count, first }
    })
}

/// A native header has a fixed field order: M/L after T and K after the two
/// declarations. The generic engine repair inserts its defaults elsewhere.
fn fill_native_header(abc: &str) -> Option<(String, Vec<&'static str>)> {
    let mut lines = abc.split_inclusive('\n').peekable();
    let x = lines.next()?;
    let title = lines.next()?;
    let line_end = ['\r', '\n'];
    if x.trim_end_matches(line_end) != "X:1" || title.trim_end_matches(line_end) != "T:" {
        return None;
    }
    let meter = lines.next_if(|raw| raw.starts_with("M:"));
    let length = lines.next_if(|raw| raw.starts_with("L:"));
    let tempo = lines.next()?;
    let vocal = lines.next_if(|raw| voice_definition(raw, VOICE_LINES[0]));
    let ins = lines.next_if(|raw| voice_definition(raw, VOICE_LINES[1]));
    let key = lines.next_if(|raw| raw.starts_with("K:"));
    if !tempo.starts_with("Q:1/4=")
        || (vocal.is_none() && ins.is_none())
        || lines.peek().is_some_and(|raw| raw.starts_with("V:") && raw.contains("clef="))
        || lines.peek().is_none()
        || (meter.is_some() && length.is_some() && key.is_some() && vocal.is_some() && ins.is_some())
    {
        return None;
    }
    let newline = if x.ends_with("\r\n") { "\r\n" } else { "\n" };
    let mut out = String::with_capacity(abc.len());
    let mut added = Vec::new();
    out.push_str(x);
    out.push_str(title);
    let mut field = |out: &mut String, found: Option<&str>, default: &'static str| {
        out.push_str(found.unwrap_or(default));
        if found.is_none() {
            added.push(default);
            out.push_str(newline);
        }
    };
    field(&mut out, meter, "M:4/4");
    field(&mut out, length, "L:1/16");
    out.push_str(tempo);
    field(&mut out, vocal, VOICE_LINES[0]);
    field(&mut out, ins, VOICE_LINES[1]);
    field(&mut out, key, "K:C");
    out.extend(lines);
    // A declaration may be missing from the header even though both parts
    // exist. Never synthesize a voice to compensate for missing music.
    if (vocal.is_none() || ins.is_none()) && abc::parse(&out).is_err() {
        return None;
    }
    Some((out, added))
}

pub fn fill_header(abc: &str) -> (String, Vec<&'static str>) {
    if let Some(native) = fill_native_header(abc) {
        return native;
    }
    let Header { meter, length, key } = header(abc);
    if meter && length && key {
        return (abc.to_owned(), Vec::new());
    }

    let mut kept = String::with_capacity(abc.len());
    let mut voice_at = None;
    for raw in abc.split_inclusive('\n') {
        let line = raw.trim_end_matches(['\n', '\r']);
        if voice_at.is_none() {
            if line.starts_with("V:") {
                voice_at = Some(kept.len());
            } else if note_line(line) {
                continue;
            }
        }
        kept.push_str(raw);
    }
    let kept = if voice_at.is_some() { kept.as_str() } else { abc };
    let at = if kept.starts_with("X:") {
        kept.find('\n').map_or(kept.len(), |newline| newline + 1)
    } else {
        0
    };

    let mut out = kept[..at].to_owned();
    let mut added = Vec::new();
    for (present, line) in [(meter, "M:4/4"), (length, "L:1/16")] {
        if !present {
            added.push(line);
            out.push_str(line);
            out.push('\n');
        }
    }
    let rest = &kept[at..];
    if key {
        out.push_str(rest);
    } else {
        let insert = match voice_at {
            Some(voice_at) => voice_at - at,
            None => match rest.find('|') {
                Some(bar) => rest[..bar].rfind('\n').map_or(0, |newline| newline + 1),
                None => rest.len(),
            },
        };
        let key_line = "K:C";
        added.push(key_line);
        out.push_str(&rest[..insert]);
        out.push_str(key_line);
        out.push('\n');
        out.push_str(&rest[insert..]);
    }
    (out, added)
}

pub fn remove_stray_colons(abc: &str) -> String {
    let mut out = String::with_capacity(abc.len());
    for raw in abc.split_inclusive('\n') {
        let line = score_line(raw.strip_suffix('\n').unwrap_or(raw));
        let mut from = 0;
        if note_line(line) {
            for colon in stray_colons(line) {
                out.push_str(&raw[from..colon]);
                from = colon + 1;
            }
        }
        out.push_str(&raw[from..]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOD: &str = concat!(
        "X:1\nT:\nM:2/4\nL:1/32\nQ:1/4=70\nV: Vocal clef=treble name=\"Vocal Melody\" snm=\"Vocal\"\n",
        "V: Ins clef=treble name=\"Ins Melody\" snm=\"Inst.\"\nK:Em\n% intro\nV: Vocal\n",
        "z12\"Em\"z4|\"Em\"z16|\"C\"z16|\nV: Ins\nZ|E4B4f2g4d2-|d2B4B2A2G2F2G2|\n% verse\nV: Vocal\n",
        "|:\"Em\"e8b8|\"C\"e8a4f4:|[K:G]\"G\"g16|\n",
    );

    #[test]
    fn engine_score_verdicts() {
        assert_eq!(problem(GOOD), None);
        assert_eq!(problem("X:1\nM:C\nL:1/8\nK:C\nV:1\nCDEF|GABc|\n"), None);
        for (abc, fields) in [
            ("X:1\nL:1/8\nK:C\nV:1\nCDEF|\n", vec!["M:"]),
            ("X:1\nM:4/4\nL:1/8\nV:1\nCDEF|\n", vec!["K:"]),
            ("X:1\nM:4/x\nL:\nK:C\nV:1\nCDEF|\n", vec!["M:", "L:"]),
        ] {
            assert_eq!(problem(abc), Some(Problem::HeaderMissing { fields }), "{abc}");
        }
        assert_eq!(problem("X:1\nM:4/4\nL:1/8\nK:C\n"), Some(Problem::NoVoiceBars));
        assert_eq!(
            problem("X:1\nM:4/4\nL:1/8\nK:C\nV:1\nCD:E:F|G2A2:B|\n"),
            Some(Problem::StrayColons { count: 3, first: "CD:E:F|G2A2:B|".into() }),
        );
        assert_eq!(stray_colons("|:CDEF:|::GABc|").count(), 0);
        assert_eq!(stray_colons("\"A:7\"C[K:G]D").count(), 0);
    }

    fn engine_reason(problem: Option<Problem>) -> String {
        match problem {
            None => String::new(),
            Some(Problem::HeaderMissing { fields }) => format!("its header has no well-formed {}", fields.join(", ")),
            Some(Problem::NoVoiceBars) => "it has no voice with bars".into(),
            Some(Problem::StrayColons { count, first }) => format!("colons stand inside its note runs ({count}, first in \"{first}\")"),
        }
    }

    // Verdicts written by the engine's own score-check.h on the same cases
    // (scripts/score-check-engine-verdicts.cpp); a change to either side that moves them fails here.
    #[test]
    fn engine_fixture_verdicts() {
        let cases: Vec<String> = include_str!("../../tests/fixtures/score-check/cases.txt")
            .split("@@@@\n")
            .filter(|case| !case.is_empty())
            .map(|case| case.replace("<CR>", "\r").replace("<SP>", " ").replace("<TAB>", "\t"))
            .collect();
        let verdicts: Vec<serde_json::Value> = include_str!("../../tests/fixtures/score-check/engine-verdicts.jsonl")
            .lines()
            .map(|line| serde_json::from_str(line).expect("engine verdict line"))
            .collect();
        assert_eq!(cases.len(), verdicts.len());
        assert!(cases.len() >= 30);
        for (abc, verdict) in cases.iter().zip(&verdicts) {
            assert_eq!(engine_reason(problem(abc)), verdict["problem"].as_str().unwrap(), "{abc:?}");
            let (filled, _) = fill_header(abc);
            assert_eq!(filled, verdict["filled"].as_str().unwrap(), "fill {abc:?}");
            assert_eq!(engine_reason(problem(&filled)), verdict["filled_problem"].as_str().unwrap(), "refill {abc:?}");
        }
    }

    #[test]
    fn engine_log_excerpt_cases() {
        // The engine's ASCII log excerpt is independent of the typed verdict.
        fn excerpt(abc: &[u8], limit: usize) -> String {
            abc.iter().copied().take(limit).map(|byte| match byte {
                b'\n' | 0x20..=0x7e => char::from(byte),
                _ => '?',
            }).collect()
        }
        assert_eq!(excerpt(b"K:C\n\xd0\xb0\xe4\xb8", 64), "K:C\n????");
        assert_eq!(excerpt(b"abcdef", 3), "abc");
    }

    #[test]
    fn engine_header_fills() {
        let stray_head = concat!(
            "X:1\nT:\nM:2/4\nL:1/16\nQtre Ins2=\"\n: VocalIns Ins Insadc2|B8|\n% verse\nV: Vocal\nM:1/4\nA4|\n",
            "V: Ins\nM:1/4\nZ|\nV: Vocal\nM:2/4\nB4c3c|d2d2d2c2|B4z4|\nV: Ins\nZ4|\n",
        );
        for (abc, fields, added) in [
            ("X:1\nV: Vocal\nc4d4e4f4|g4a4b4c'4|\nV: Ins\nZ4|\n", vec!["M:", "L:", "K:"], vec!["M:4/4", "L:1/16", "K:C"]),
            ("X:1\nM:4/4\nL:1/16\nV: Vocal\nc4d4e4f4|\nV: Ins\nZ4|\n", vec!["K:"], vec!["K:C"]),
            ("X:1\nK:C\nV: Vocal\nc4d4e4f4|\nV: Ins\nZ4|\n", vec!["M:", "L:"], vec!["M:4/4", "L:1/16"]),
            ("V: Vocal\nc4d4e4f4|\nV: Ins\nZ4|\n", vec!["M:", "L:", "K:"], vec!["M:4/4", "L:1/16", "K:C"]),
            (stray_head, vec!["K:"], vec!["K:C"]),
        ] {
            assert_eq!(problem(abc), Some(Problem::HeaderMissing { fields }), "{abc}");
            let (filled, lines) = fill_header(abc);
            assert_eq!(lines, added, "{abc}");
            assert_eq!(problem(&filled), None, "{filled}");
        }
        assert_eq!(fill_header(GOOD), (GOOD.to_owned(), vec![]));
        let (filled, _) = fill_header(stray_head);
        assert!(!filled.contains("Qtre") && !filled.contains("VocalIns"));
        assert!(filled.contains("K:C\nV: Vocal"));
        assert!(filled.contains("% verse"));

        let barless = "V: Vocal\nc4 d4\nV: Ins\nZ\n";
        assert_eq!(problem(barless), Some(Problem::HeaderMissing { fields: vec!["M:", "L:", "K:"] }));
        assert_eq!(problem(&fill_header(barless).0), Some(Problem::NoVoiceBars));
        let stray_body = "X:1\nV: Vocal\nc4:d4|\nV: Ins\nZ4|\n";
        assert_eq!(problem(&fill_header(stray_body).0), Some(Problem::StrayColons { count: 1, first: "c4:d4|".into() }));

        let abc = "X:1\nV:1\nCDEF|";
        assert_eq!(problem(abc), Some(Problem::HeaderMissing { fields: vec!["M:", "L:", "K:"] }));
        let (filled, _) = fill_header(abc);
        assert_eq!(filled, "X:1\nM:4/4\nL:1/16\nK:C\nV:1\nCDEF|");
        assert_eq!(problem(&filled), None);
    }

    #[test]
    fn colon_repair_keeps_fields_comments_repeats_and_line_endings() {
        let abc = "M:4/4\r\nL:1/16\r\nK:C\r\nV:1\r\n% note:comment\r\n|:\"A:7\"CD:E[K:G]F:|::G2A2:B|\r";
        assert_eq!(
            problem(abc),
            Some(Problem::StrayColons { count: 2, first: "|:\"A:7\"CD:E[K:G]F:|::G2A2:B|".into() }),
        );
        let fixed = remove_stray_colons(abc);
        assert_eq!(fixed, "M:4/4\r\nL:1/16\r\nK:C\r\nV:1\r\n% note:comment\r\n|:\"A:7\"CDE[K:G]F:|::G2A2B|\r");
        assert_eq!(problem(&fixed), None);
    }
}
