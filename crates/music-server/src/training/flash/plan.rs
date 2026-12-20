pub(super) fn meter(value: &str) -> &str {
    let value = value.trim();
    let numerator = match value.split_once('/') {
        Some((top, bottom)) if bottom.trim().parse::<u32>().is_ok_and(|n| n > 0) => top.trim(),
        Some(_) => return "",
        None => value,
    };
    match numerator {
        "2" | "3" | "4" | "6" => numerator,
        _ => "",
    }
}

pub(super) fn keyscale(value: &str) -> String {
    let value = value.trim().to_ascii_lowercase();
    let (note, mode) = if let Some(note) = value.strip_suffix("major") {
        (note, "major")
    } else if let Some(note) = value.strip_suffix("minor") {
        (note, "minor")
    } else {
        return String::new();
    };
    let note = note.trim_end().replace('♯', "#").replace('♭', "b");
    let pitch = match note.as_str() {
        "c" | "b#" => "C",
        "c#" | "db" => "C#",
        "d" => "D",
        "d#" | "eb" => "E♭",
        "e" | "fb" => "E",
        "f" | "e#" => "F",
        "f#" | "gb" => "F#",
        "g" => "G",
        "g#" | "ab" if mode == "major" => "A♭",
        "g#" | "ab" => "G#",
        "a" => "A",
        "a#" | "bb" => "B♭",
        "b" | "cb" => "B",
        _ => return String::new(),
    };
    format!("{pitch} {mode}")
}

pub(super) fn abc(value: &str, bpm: Option<u32>) -> String {
    let mut text = format!("{}\n\n", value.trim());
    let Some(bpm) = bpm.map(f64::from) else {
        return text;
    };
    const PREFIX: &str = "Q:1/4=";
    let mut offset = 0;
    for line in text.split_inclusive('\n') {
        if let Some(rest) = line.strip_prefix(PREFIX) {
            let mut len = rest.bytes().take_while(u8::is_ascii_digit).count();
            if let Some(fraction) = rest[len..].strip_prefix('.') {
                let digits = fraction.bytes().take_while(u8::is_ascii_digit).count();
                if digits > 0 {
                    len += 1 + digits;
                }
            }
            if let Ok(old) = rest[..len].parse::<f64>() {
                if old > 0. && old.is_finite() {
                    let mut nearest = bpm;
                    for candidate in [bpm / 2., bpm * 2.] {
                        if (candidate / old).ln().abs() < (nearest / old).ln().abs() {
                            nearest = candidate;
                        }
                    }
                    let start = offset + PREFIX.len();
                    text.replace_range(start..start + len, &nearest.round().to_string());
                }
                break;
            }
        }
        offset += line.len();
    }
    text
}
