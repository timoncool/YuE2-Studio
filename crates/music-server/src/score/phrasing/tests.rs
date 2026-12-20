//! Lyrics laid along four bare tunes by YuE2-ComfyUI, laid again here, with the
//! syllables and section labels it counts. `expected.json` is the reference's
//! own output; its notices name 'max_seconds', where the studio says
//! "an automatic length".

use serde_json::Value;

use super::{label_of, lay, section_labels, sections, syllables};

fn expected() -> Value {
    serde_json::from_str(include_str!("expected.json")).expect("the reference output is JSON")
}

#[test]
fn lyrics_are_laid_along_a_bare_tune_the_way_the_reference_lays_them() {
    let expected = expected();
    for (name, wanted) in expected["laid"].as_object().unwrap() {
        let laid = lay(wanted["input"].as_str().unwrap(), wanted["lyrics"].as_str().unwrap()).unwrap_or_else(|| panic!("{name}: not laid"));
        assert_eq!(laid.score, wanted["score"].as_str().unwrap(), "{name}: the score");
        assert!((laid.seconds - wanted["seconds"].as_f64().unwrap()).abs() < 1e-9, "{name}: {} seconds", laid.seconds);
        let notices: Vec<Value> = laid.notices.iter().map(|(level, text)| serde_json::json!([level, text])).collect();
        let wanted_notices: Vec<Value> = wanted["notices"]
            .as_array()
            .unwrap()
            .iter()
            .map(|notice| serde_json::json!([notice[0], notice[1].as_str().unwrap().replace("with 'max_seconds' at 0", "with an automatic length")]))
            .collect();
        assert_eq!(notices, wanted_notices, "{name}: the notices");
    }
}

#[test]
fn a_named_score_and_lyrics_without_a_sung_line_are_sung_as_they_come() {
    let expected = expected();
    let input = expected["laid"]["band"]["input"].as_str().unwrap();
    assert!(lay(&format!("{input}\n% verse"), "La la la").is_none());
    assert!(lay(input, "[Intro]\n\n[Outro]\n...").is_none());
}

#[test]
fn a_chinese_chorus_counts_adjacent_latin_words_without_needing_spaces() {
    let compact = "你好，世界hello！";
    let spaced = "你好，世界 hello！";
    assert_eq!(syllables(compact), 4 + syllables("hello"));
    assert_eq!(syllables(compact), syllables(spaced));
    assert_eq!(syllables("你好世界"), 4);
    assert_eq!(syllables("，！"), 0);

    use crate::score::{abc, schedule};
    let lyrics = format!("[Chorus]\n{compact}\n\n[Chorus]\n{compact}");
    let characters: Vec<_> = lyrics.chars().collect();
    for (vocal, crowded) in [("C2D2E2F2G2A6", false), ("C16", true)] {
        let input = format!(
            "X:1\nT:\nM:4/4\nL:1/16\nQ:1/4=120\n{}\n{}\nK:C\nV: Vocal\n{vocal}|\nV: Ins\nZ|\n",
            abc::VOICE_LINES[0], abc::VOICE_LINES[1],
        );
        let first = lay(&input, &lyrics).unwrap();
        let second = lay(&input, &lyrics).unwrap();
        assert_eq!(first.score, second.score);
        assert_eq!(first.notices, second.notices);
        assert_eq!(first.notices.iter().any(|(level, text)| *level == "warn" && text.contains("more syllables")), crowded);
        let timed = schedule::schedule(&first.score, &lyrics).unwrap();
        assert_eq!(timed.len(), 2);
        assert_eq!((timed[0].start_sec, timed[1].start_sec), (0.0, 2.0));
        for entry in timed {
            let words = characters[entry.lyric.0..entry.lyric.1].iter().collect::<String>();
            assert_eq!(words, format!("[Chorus]\n{compact}"));
        }
        assert!(lay(&first.score, &lyrics).is_none());
        assert!(lay(&input, "[Chorus]\n  \n").is_none());
    }
}

#[test]
fn section_titles_take_priority_over_descriptions() {
    for (tag, label) in sections::TAGS {
        assert_eq!(label_of(tag), tag);
        assert_eq!(label_of(&format!("{tag} 2: {label}")), tag);
    }
    for (tag, label) in [
        ("Verse - rap over the bridge", "verse"),
        ("Pre Chorus (build)", "pre-chorus"),
        ("Final Pre-Chorus", "pre-chorus"),
        ("Big PreChorus", "pre-chorus"),
        ("Final Chorus", "chorus"),
        ("Chorus: everyone sings", "chorus"),
        ("post_chorus 2 — тихо", "post-chorus"),
        ("Last postchorus", "post-chorus"),
        ("Last Post-Chorus, softly", "post-chorus"),
        ("Main HOOK | вместе", "chorus"),
        ("Last refrain / 全員", "chorus"),
        ("Accordion solo", "instrumental"),
        ("Instrumental Break", "instrumental"),
        ("Short interlude", "interlude"),
        ("Fast rap", "rap"),
        ("unhooked", "verse"),
        ("Chorusline", "verse"),
        ("Spoken", "verse"),
        ("Куплет", "verse"),
        ("Unknown", "verse"),
    ] {
        assert_eq!(label_of(tag), label, "{tag}");
    }
    for separator in [":", "–", "—", " - ", "(", ",", "|", "/"] {
        let tag = format!("Spoken{separator}chorus");
        assert_eq!(label_of(&tag), "verse", "{tag}");
    }
}

#[test]
fn described_headers_keep_their_sections_even_without_sung_lines() {
    let lyrics = "[Intro – piano]\n[Verse 1]\n[CHORUS – big]\n[BRIDGE – quiet]\n[Final Chorus – explosive]\n[OUTRO – accordion]";
    assert_eq!(section_labels(lyrics), ["intro", "verse", "chorus", "bridge", "chorus", "outro"]);
    let lyrics = "[Pre Chorus (build)]\n[Verse - rap over the bridge]\n[Chorus: everyone sings]\n[post_chorus 2 — тихо]\n[Spoken: chorus]\n[Куплет]";
    assert_eq!(section_labels(lyrics), ["pre-chorus", "verse", "chorus", "post-chorus", "verse", "verse"]);
}

#[test]
fn syllables_and_labels_are_counted_as_the_reference_counts_them() {
    let expected = expected();
    for (word, count) in expected["syllables"].as_object().unwrap() {
        assert_eq!(syllables(word) as u64, count.as_u64().unwrap(), "{word}");
    }
    for (tag, label) in expected["labels"].as_object().unwrap() {
        assert_eq!(label_of(tag), label.as_str().unwrap(), "{tag}");
    }
}
