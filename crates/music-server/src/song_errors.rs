//! Why a song failed, as the window shows it.
//!
//! Each reason has a code and fields: the window translates it by the code
//! (`app/i18n/songErrors.ts`), while the English text stays for the log, the hub
//! and agents. The hub groups failures by that text, so it is word for word the
//! text of before. A reason without a kind of its own travels as `Raw` and is
//! shown as it is. The codes are the same in every music studio; a studio adds
//! codes for its own engine and never renames these.

use std::fmt;

use serde_json::{json, Map, Value};

#[derive(Debug, Clone, PartialEq)]
pub enum SongError {
    /// A reason with no kind of its own: shown as it is.
    Raw(String),
    /// MiniMax Music3's caption and lyrics over the prompt budget the engine enforces.
    PromptTooLong { tokens: u64, limit: u64 },
    TrainingOnCard,
    /// Lost with an engine that restarted: the card's memory ran out.
    LostVram,
    /// Lost to the card's memory again after the studio made the song once more with this smaller KV cache.
    LostVramRetried(u32),
    /// Lost with an engine that restarted: the computer's memory ran out.
    LostRam,
    /// Lost with an engine that restarted: the card failed, in the engine's own words when it gave any.
    LostDevice(Option<String>),
    /// Lost with an engine that restarted, whose last line says where it was.
    LostAtLine(String),
    Lost,
    /// Lost with an engine the person restarted from the window while the song was being made: theirs to do, not a failure.
    LostRestarted,
    /// Lost with an engine that ended on this exit code (`0xc0000005`), with its last line when it wrote one.
    LostExited { exit: String, line: Option<String> },
    /// Lost with an engine that could not listen on its port: `set` when YUE_ENGINE_PORT names it, else another
    /// program took the port the studio chose, which `note` says when it was not the engine's own.
    LostPort { port: u16, set: bool, note: Option<String> },
    /// The engine gave the song up while loading the models: the card's memory ran out.
    LoadVram,
    /// The engine gave the song up while loading the models: the computer's memory ran out.
    LoadRam,
    /// The engine gave the song up with this FATAL line.
    EngineFatal(String),
    EngineFailed,
    EngineUnreachable(String),
    ImportFailed(String),
    /// The request names a LoRA that is not installed.
    AdapterMissing(String),
    /// Vocals only was asked for without the stem separator installed.
    VocalsNeedSeparator,
    /// The stem separator's runtime cannot run on this computer.
    SeparatorUnavailable(String),
    /// The engine did not take the request.
    EngineRefused(String),
    /// The engine's FATAL line: the prompt and the score leave the model too
    /// few tokens for the length asked for.
    ContextShort { line: String, tokens: u64, context: u64, can_last: u64, asked: u64 },
    /// The engine's FATAL line: the score the model wrote cannot be sung;
    /// `adapters` when LoRAs were on, which the engine blames first.
    ScoreUnsingable { line: String, song: u64, problem: String, adapters: bool },
    /// The engine's FATAL line: the card gave numbers that are not sound (a velocity not finite after its retries,
    /// latents or audio that are not audio); the same request made again usually comes out right.
    NotAudio(String),
}

/// The Windows status of a process that ran an instruction the processor does not have.
const ILLEGAL_INSTRUCTION: &str = "0xc000001d";

fn exit_meaning(exit: &str) -> Option<&'static str> {
    exit_entry(exit).map(|(_, _, words)| *words)
}

/// The exit statuses of the engine a person can act on: the statuses, the window's key for them
/// (`app/i18n/songErrors.ts` `EXIT_MEANINGS`) and the English words.
const EXIT_MEANINGS: &[(&[&str], &str, &str)] = &[
    (&["0xc0000005"], "access_violation", "a crash: an access violation"),
    (&[ILLEGAL_INSTRUCTION], "illegal_instruction", "an instruction this processor does not have"),
    (&["0xc0000409"], "aborted", "a crash: the engine aborted"),
    (&["0xc00000fd"], "stack_overflow", "a crash: a stack overflow"),
    (&["0xc0000374"], "corrupted_memory", "a crash: corrupted memory"),
    (&["0xc0000135", "0xc0000139", "0xc0000142"], "library", "a library of the engine did not load"),
    (&["0xc0000017", "0xc000012d"], "out_of_memory", "the computer ran out of memory"),
];

fn exit_entry(exit: &str) -> Option<&'static (&'static [&'static str], &'static str, &'static str)> {
    EXIT_MEANINGS.iter().find(|(statuses, _, _)| statuses.contains(&exit))
}

/// The window's key for what an exit status means; `none` for a status without one.
fn exit_meaning_key(exit: &str) -> &'static str {
    exit_entry(exit).map_or("none", |(_, key, _)| *key)
}

const CONTEXT_SHORT: (&str, &str, &str, &str, &str) =
    ("the prompt and the score take ", " of the model's ", " tokens, so a song can last ", " s and ", " s were asked for");
const UNSINGABLE: (&str, &str) = ("the score the model wrote for song ", " cannot be sung: ");
const UNSINGABLE_SEED: &str = ". Draw another seed.";
const UNSINGABLE_ADAPTERS: &str = ". Adapters past their limits on the score half do this: lower their strengths or draw another seed.";

impl SongError {
    /// The reason the engine's FATAL line gives, with its fields where the
    /// line is one the window explains in its own language.
    pub fn from_fatal(line: String) -> SongError {
        if let Some(short) = context_short(&line) {
            return short;
        }
        if let Some(unsingable) = score_unsingable(&line) {
            return unsingable;
        }
        if NOT_AUDIO.iter().any(|mark| line.contains(mark)) {
            return SongError::NotAudio(line);
        }
        SongError::EngineFatal(line)
    }

    /// The code the window finds the translation by; `None` for a reason shown as it is.
    pub fn code(&self) -> Option<&'static str> {
        Some(match self {
            SongError::Raw(_) => return None,
            SongError::PromptTooLong { .. } => "prompt_too_long",
            SongError::TrainingOnCard => "training_on_card",
            SongError::LostVram => "lost_vram",
            SongError::LostVramRetried(_) => "lost_vram_retried",
            SongError::LostRam => "lost_ram",
            SongError::LostDevice(Some(_)) => "lost_device",
            SongError::LostDevice(None) => "lost_device_silent",
            SongError::LostAtLine(_) => "lost_at_line",
            SongError::Lost => "lost",
            SongError::LostRestarted => "lost_restarted",
            SongError::LostExited { exit, .. } if exit == ILLEGAL_INSTRUCTION => "lost_illegal_instruction",
            SongError::LostExited { line: Some(_), .. } => "lost_exited_at_line",
            SongError::LostExited { .. } => "lost_exited",
            SongError::LostPort { set: true, .. } => "lost_port_set",
            SongError::LostPort { set: false, .. } => "lost_port_taken",
            SongError::LoadVram => "load_vram",
            SongError::LoadRam => "load_ram",
            SongError::EngineFatal(_) => "engine_fatal",
            SongError::EngineFailed => "engine_failed",
            SongError::EngineUnreachable(_) => "engine_unreachable",
            SongError::ImportFailed(_) => "import_failed",
            SongError::AdapterMissing(_) => "adapter_missing",
            SongError::VocalsNeedSeparator => "vocals_only_no_separator",
            SongError::SeparatorUnavailable(_) => "separator_unavailable",
            SongError::EngineRefused(_) => "engine_refused",
            SongError::ContextShort { .. } => "context_short",
            SongError::ScoreUnsingable { adapters: false, .. } => "score_unsingable",
            SongError::ScoreUnsingable { adapters: true, .. } => "score_unsingable_adapters",
            SongError::NotAudio(_) => "not_audio",
        })
    }

    /// The fields put into the translation: counts, and the engine's or the network's own words.
    pub fn params(&self) -> Map<String, Value> {
        let mut params = Map::new();
        let mut put = |key: &str, value: Value| {
            params.insert(key.to_string(), value);
        };
        match self {
            SongError::LostDevice(Some(detail))
            | SongError::EngineUnreachable(detail)
            | SongError::ImportFailed(detail)
            | SongError::SeparatorUnavailable(detail)
            | SongError::EngineRefused(detail) => put("detail", json!(detail)),
            SongError::LostAtLine(line) | SongError::EngineFatal(line) | SongError::NotAudio(line) => put("line", json!(line)),
            SongError::AdapterMissing(name) => put("name", json!(name)),
            SongError::PromptTooLong { tokens, limit } => {
                put("tokens", json!(tokens));
                put("limit", json!(limit));
                put("over", json!(tokens.saturating_sub(*limit)));
            }
            SongError::LostExited { exit, line } => {
                put("exit", json!(exit));
                put("meaning", json!(exit_meaning_key(exit)));
                if let Some(line) = line {
                    put("line", json!(line));
                }
            }
            SongError::LostPort { port, .. } => put("port", json!(port)),
            SongError::LostVramRetried(max_seq) => put("n", json!(max_seq)),
            SongError::ContextShort { tokens, context, can_last, asked, .. } => {
                put("tokens", json!(tokens));
                put("context", json!(context));
                put("can_last", json!(can_last));
                put("asked", json!(asked));
            }
            SongError::ScoreUnsingable { song, problem, .. } => {
                put("song", json!(song));
                put("problem", json!(problem));
            }
            _ => {}
        }
        params
    }
}

/// The engine's FATAL lines of a run whose numbers are not sound (`nar.h`, `vae.h`).
const NOT_AUDIO: &[&str] = &["the velocity is not finite", "the solved latents are not audio", "decoded to no audio"];

fn context_short(line: &str) -> Option<SongError> {
    let (start, of, tokens_so, s_and, asked_for) = CONTEXT_SHORT;
    let rest = line.strip_prefix(start)?.strip_suffix(asked_for)?;
    let (tokens, rest) = rest.split_once(of)?;
    let (context, rest) = rest.split_once(tokens_so)?;
    let (can_last, asked) = rest.split_once(s_and)?;
    Some(SongError::ContextShort {
        line: line.to_string(),
        tokens: tokens.parse().ok()?,
        context: context.parse().ok()?,
        can_last: can_last.parse().ok()?,
        asked: asked.parse().ok()?,
    })
}

fn score_unsingable(line: &str) -> Option<SongError> {
    let (start, cannot) = UNSINGABLE;
    let (song, rest) = line.strip_prefix(start)?.split_once(cannot)?;
    let (problem, adapters) = match rest.strip_suffix(UNSINGABLE_ADAPTERS) {
        Some(problem) => (problem, true),
        None => (rest.strip_suffix(UNSINGABLE_SEED)?, false),
    };
    Some(SongError::ScoreUnsingable { line: line.to_string(), song: song.parse().ok()?, problem: problem.to_string(), adapters })
}

/// The sum of the adapters' strengths on the score half (`ar`) past which the model mostly cannot write a score: in
/// the studio's own runs one LoRA at 1.2 wrote it and at 1.5 did not, and two at 1.0 each lost the key every time.
pub const SCORE_STRENGTH_LIMIT: f64 = 1.2;

/// The sum of the adapters' score-half strengths an engine request carries.
pub fn score_strength(body: &Value) -> f64 {
    body["adapters"].as_array().map(|adapters| adapters.iter().filter_map(|adapter| adapter["ar_scale"].as_f64()).sum()).unwrap_or(0.0)
}

/// A score the model could not write, with adapters on the score half past `SCORE_STRENGTH_LIMIT`: the reason names
/// their summed strength (one decimal) instead of the general advice, `None` otherwise.
pub fn score_strength_reason(code: Option<&str>, params: &Map<String, Value>, body: &Value) -> Option<(&'static str, Map<String, Value>)> {
    if code != Some("score_unsingable_adapters") {
        return None;
    }
    let strength = score_strength(body);
    if strength <= SCORE_STRENGTH_LIMIT {
        return None;
    }
    let mut params = params.clone();
    params.insert("strength".into(), json!((strength * 10.0).round() / 10.0));
    Some(("score_unsingable_strength", params))
}

impl fmt::Display for SongError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SongError::Raw(text) => f.write_str(text),
            SongError::PromptTooLong { tokens, limit } => write!(
                f,
                "The caption and lyrics are {tokens} tokens, over the model's limit of {limit}: shorten the caption or the lyrics by {} tokens.",
                tokens.saturating_sub(*limit)
            ),
            SongError::TrainingOnCard => f.write_str("a training run has the card; songs can be made once it finishes or is stopped"),
            SongError::LostVram => f.write_str("The graphics card ran out of memory on this song and the engine restarted, so the song was lost. Choose a smaller model set in the model manager or a shorter song, and close whatever else uses the card; a card below the smallest set cannot make songs."),
            SongError::LostVramRetried(max_seq) => write!(f, "The graphics card ran out of memory on this song, and again when it was made with a {max_seq} KV cache. Choose a smaller model set or a shorter song, and close whatever else uses the card."),
            SongError::LostRam => f.write_str("The computer ran out of memory (RAM) on this song and the engine restarted, so the song was lost. Close other programs that take memory, or choose a smaller model set in the model manager or a shorter song."),
            SongError::LostDevice(Some(detail)) => write!(f, "The graphics card failed during this song ({detail}) and the engine restarted, so the song was lost. The engine log is in Settings, Engine."),
            SongError::LostDevice(None) => f.write_str("The graphics card failed during this song (a CUDA or driver error) and the engine restarted, so the song was lost. The engine log is in Settings, Engine."),
            SongError::LostAtLine(line) => write!(f, "The engine stopped during this song and restarted, so the song was lost; its last line was {line}. The engine log is in Settings, Engine."),
            SongError::Lost => f.write_str("The engine stopped during this song and restarted, so the song was lost. The engine log is in Settings, Engine."),
            SongError::LostRestarted => f.write_str("The engine was restarted from the studio while this song was being made, so the song was stopped. Make it again."),
            SongError::LostExited { exit, line } => {
                let how = match exit_meaning(exit) {
                    Some(meaning) => format!("{meaning}, exit code {exit}"),
                    None => format!("exit code {exit}"),
                };
                match line {
                    Some(line) => write!(f, "The engine stopped during this song ({how}) and restarted, so the song was lost; its last line was {line}. The engine log is in Settings, Engine."),
                    None => write!(f, "The engine stopped during this song ({how}) and restarted, so the song was lost. The engine log is in Settings, Engine."),
                }
            }
            SongError::LostPort { port, set: true, .. } => write!(f, "The engine could not listen on port {port}, which YUE_ENGINE_PORT sets, so the song was lost: another program holds it. Close that program or set another port."),
            SongError::LostPort { port, set: false, note } => {
                let chosen = note.as_deref().map(|note| format!(" (At start {note}.)")).unwrap_or_default();
                write!(f, "The engine could not listen on port {port}, so the song was lost: another program took the port after the studio chose it.{chosen} Restart the studio: it chooses a free port at start.")
            }
            SongError::LoadVram => {
                let fitting = crate::model_manager::profiles().into_iter()
                    .find(|profile| profile.id == crate::hardware::recommended_local_profile())
                    .map(|profile| format!(" The set made for this card is {}.", profile.label))
                    .unwrap_or_default();
                write!(f, "The graphics card ran out of memory while the engine was loading the models. Choose a smaller set in the model manager, or close whatever else is using the card - the writing assistant holds several gigabytes of its own.{fitting}")
            }
            SongError::LoadRam => f.write_str("The computer ran out of memory (RAM) while the engine was loading the models. Close other programs that take memory, or choose a smaller quantisation in the model manager."),
            SongError::EngineFatal(line) | SongError::ContextShort { line, .. } | SongError::ScoreUnsingable { line, .. } => f.write_str(line),
            SongError::NotAudio(line) => write!(f, "The graphics card computed something that is not sound on this song ({line}), so the engine stopped it instead of writing silence. Make the song again: a new run usually comes out right."),
            SongError::EngineFailed => f.write_str("The engine reported a failed job; its log has the reason."),
            SongError::EngineUnreachable(detail) => write!(f, "The engine stopped answering about this job: {detail}"),
            SongError::ImportFailed(detail) => write!(f, "The engine finished the job, but the studio could not import its result: {detail}"),
            SongError::AdapterMissing(name) => write!(f, "adapter {name} is not installed; add it again on the LoRA page"),
            SongError::VocalsNeedSeparator => f.write_str("Install the stem separator in Tools before requesting vocals only."),
            SongError::SeparatorUnavailable(detail) => write!(f, "The stem separator runtime is unavailable: {detail}"),
            SongError::EngineRefused(detail) => write!(f, "the engine refused the job: {detail}"),
        }
    }
}

impl From<String> for SongError {
    fn from(text: String) -> Self {
        SongError::Raw(text)
    }
}

impl From<&str> for SongError {
    fn from(text: &str) -> Self {
        SongError::Raw(text.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One reason of each code. The `match` without a wildcard does not let a new kind be forgotten here.
    fn one_of_each() -> Vec<SongError> {
        let all = vec![
            SongError::Raw("x".into()),
            SongError::PromptTooLong { tokens: 5100, limit: 5000 },
            SongError::TrainingOnCard,
            SongError::LostVram,
            SongError::LostVramRetried(16384),
            SongError::LostRam,
            SongError::LostDevice(Some("x".into())),
            SongError::LostDevice(None),
            SongError::LostAtLine("x".into()),
            SongError::Lost,
            SongError::LostRestarted,
            SongError::LostExited { exit: "0xc0000005".into(), line: None },
            SongError::LostExited { exit: "0xc0000135".into(), line: Some("x".into()) },
            SongError::LostExited { exit: ILLEGAL_INSTRUCTION.into(), line: Some("x".into()) },
            SongError::LostPort { port: 18087, set: true, note: None },
            SongError::LostPort { port: 18088, set: false, note: Some("x".into()) },
            SongError::LoadVram,
            SongError::LoadRam,
            SongError::EngineFatal("x".into()),
            SongError::EngineFailed,
            SongError::EngineUnreachable("x".into()),
            SongError::ImportFailed("x".into()),
            SongError::AdapterMissing("x".into()),
            SongError::VocalsNeedSeparator,
            SongError::SeparatorUnavailable("x".into()),
            SongError::EngineRefused("x".into()),
            SongError::ContextShort { line: "x".into(), tokens: 9700, context: 24576, can_last: 595, asked: 600 },
            SongError::ScoreUnsingable { line: "x".into(), song: 1, problem: "x".into(), adapters: false },
            SongError::ScoreUnsingable { line: "x".into(), song: 1, problem: "x".into(), adapters: true },
            SongError::NotAudio("x".into()),
        ];
        for error in &all {
            match error {
                SongError::Raw(_)
                | SongError::PromptTooLong { .. }
                | SongError::TrainingOnCard
                | SongError::LostVram
                | SongError::LostVramRetried(_)
                | SongError::LostRam
                | SongError::LostDevice(_)
                | SongError::LostAtLine(_)
                | SongError::Lost
                | SongError::LostRestarted
                | SongError::LostExited { .. }
                | SongError::LostPort { .. }
                | SongError::LoadVram
                | SongError::LoadRam
                | SongError::EngineFatal(_)
                | SongError::EngineFailed
                | SongError::EngineUnreachable(_)
                | SongError::ImportFailed(_)
                | SongError::AdapterMissing(_)
                | SongError::VocalsNeedSeparator
                | SongError::SeparatorUnavailable(_)
                | SongError::EngineRefused(_)
                | SongError::ContextShort { .. }
                | SongError::ScoreUnsingable { .. }
                | SongError::NotAudio(_) => {}
            }
        }
        all
    }

    fn dictionary_without_comments(source: &str) -> String {
        let tokens = regex::Regex::new(
            r#"(?s:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(?P<comment>//[^\n]*|/\*(?s:.*?)\*/)"#,
        )
        .expect("valid dictionary token pattern");
        let source = source.replace("\r\n", "\n");
        tokens
            .replace_all(&source, |captures: &regex::Captures<'_>| {
                let token = &captures[0];
                if captures.name("comment").is_some() {
                    token.chars().map(|character| if character == '\n' { '\n' } else { ' ' }).collect()
                } else {
                    token.to_owned()
                }
            })
            .into_owned()
    }

    fn registered_translation_tables(dictionary: &str) -> Vec<(&str, &str)> {
        let header = regex::Regex::new(
            r"(?m)^[ \t]*const\s+BY_LANGUAGE\s*:\s*Record\s*<\s*Language\s*,\s*ErrorTexts\s*>\s*=\s*\{",
        )
        .expect("valid BY_LANGUAGE declaration pattern");
        let declaration = header.find(dictionary)
            .expect("missing BY_LANGUAGE translation registry");
        let registry = &dictionary[declaration.end()..];
        let (entries, _) = registry.split_once('}').expect("missing BY_LANGUAGE closing delimiter");
        let mut owners = std::collections::HashMap::new();
        entries
            .trim()
            .trim_end_matches(',')
            .split(',')
            .map(|entry| {
                let (locale, table) = entry.split_once(':').expect("expected a locale-to-table entry in BY_LANGUAGE");
                let locale = locale.trim();
                let table = table.trim();
                assert!(!locale.is_empty(), "missing locale in BY_LANGUAGE entry: {entry}");
                assert!(!table.is_empty(), "missing table name in BY_LANGUAGE entry: {entry}");
                if let Some(owner) = owners.insert(table, locale) {
                    panic!("translation table {table} is shared by locales {owner} and {locale}");
                }
                (locale, table)
            })
            .collect()
    }

    fn translation_table_body<'a>(dictionary: &'a str, locale: &str) -> &'a str {
        let header = regex::Regex::new(&format!(
            r"(?m)^[ \t]*const\s+{}\s*:\s*ErrorTexts\s*=\s*\{{",
            regex::escape(locale)
        ))
        .expect("valid translation table declaration pattern");
        let declaration = header.find(dictionary)
            .unwrap_or_else(|| panic!("missing {locale} translation table declaration"));
        let table = &dictionary[declaration.end()..];
        let tokens = regex::Regex::new(
            r#"(?s:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(?P<declaration>(?m:^[ \t]*const\s+))|(?P<close>(?:\n[ \t]*)?\})"#,
        )
        .expect("valid table token pattern");
        let close = tokens
            .captures_iter(table)
            .find(|captures| captures.name("close").is_some() || captures.name("declaration").is_some())
            .and_then(|captures| captures.name("close"))
            .unwrap_or_else(|| panic!("missing closing delimiter for {locale} translation table"));
        let body = &table[..close.start()];
        body.trim_start_matches(|character| character != '\n')
    }

    #[test]
    fn translation_table_bodies_ignore_declaration_line_suffixes() {
        for suffix in ["", " \t", " // {not_a_parameter}", " /* {not_a_parameter} */"] {
            let source = format!("\nconst EN: ErrorTexts = {{{suffix}\n  lost: 'Lost',\n}};");
            let dictionary = dictionary_without_comments(&source);
            assert_eq!(translation_table_body(&dictionary, "EN"), "\n  lost: 'Lost',");
        }
    }

    #[test]
    fn translation_table_bodies_allow_unindented_comments_and_tab_only_lines() {
        let body = "\n// Translation note\n\t\n  lost: 'Lost',";
        let dictionary = format!("\nconst EN: ErrorTexts = {{{body}\n}};");
        assert_eq!(translation_table_body(&dictionary, "EN"), body);
    }

    #[test]
    fn translation_table_closing_brace_needs_no_semicolon_or_fixed_indentation() {
        for closing in ["\n}", "\n  }  ;", " }"] {
            let dictionary = format!(
                "\nconst EN: ErrorTexts = {{\n  lost: 'Lost at {{line}}',{closing}\nconst RU: ErrorTexts = {{\n}};"
            );
            let body = translation_table_body(&dictionary, "EN");
            assert_eq!(body.trim_end(), "\n  lost: 'Lost at {line}',");
        }
    }

    #[test]
    #[should_panic(expected = "missing closing delimiter for EN translation table")]
    fn translation_table_cannot_use_the_next_tables_closing_delimiter() {
        let dictionary = "\nconst EN: ErrorTexts = {\n  lost: 'Lost',\n\nconst RU: ErrorTexts = {\n};";
        translation_table_body(dictionary, "EN");
    }

    #[test]
    fn translation_table_boundaries_ignore_block_comment_examples() {
        let source = "\nconst EN: ErrorTexts = {\n/* Example:\nconst XX = {\n};\n  lost: 'example',\n*/\n  lost: 'Lost // /* still text */',\n};";
        let dictionary = dictionary_without_comments(source);
        let body = translation_table_body(&dictionary, "EN");
        assert_eq!(body.matches("\n  lost:").count(), 1);
        assert!(body.contains("'Lost // /* still text */'"));
    }

    #[test]
    fn translation_table_list_includes_a_newly_registered_locale() {
        let source = " /* registry */ const BY_LANGUAGE : Record < Language ,\n ErrorTexts > =\n{ en: EN, de: DE }";
        let dictionary = dictionary_without_comments(source);
        assert_eq!(registered_translation_tables(&dictionary), vec![("en", "EN"), ("de", "DE")]);
    }

    #[test]
    #[should_panic(expected = "translation table EN is shared by locales en and ru")]
    fn translation_table_registry_rejects_shared_tables() {
        registered_translation_tables("const BY_LANGUAGE: Record<Language, ErrorTexts> = { en: EN, ru: EN }");
    }

    #[test]
    fn translation_table_allows_whitespace_between_declaration_tokens() {
        let source = "\t/* table */ const\tEN :\n ErrorTexts =\n{\n  lost: 'Lost',\n};";
        let dictionary = dictionary_without_comments(source);
        assert_eq!(translation_table_body(&dictionary, "EN"), "\n  lost: 'Lost',");
    }

    #[test]
    fn translation_strings_allow_escaped_newlines() {
        let body = "\n  lost_at_line: 'Lost at \\\n{line} // still text',\n  lost: 'Lost',";
        let source = format!("const EN: ErrorTexts = {{{body}\n}};");
        let dictionary = dictionary_without_comments(&source);
        assert_eq!(translation_table_body(&dictionary, "EN"), body);
    }

    fn translation_coverage_errors(source: &str) -> Vec<String> {
        let dictionary = dictionary_without_comments(source);
        let tables: Vec<_> = registered_translation_tables(&dictionary)
            .into_iter()
            .map(|(locale, table)| (locale, translation_table_body(&dictionary, table)))
            .collect();
        let mut missing = Vec::new();
        let strength_reason = score_strength_reason(
            Some("score_unsingable_adapters"),
            &Map::new(),
            &json!({ "adapters": [{ "ar_scale": 2.0 }] }),
        )
        .expect("strength above the score limit must produce a reason");
        let reasons = one_of_each().into_iter()
            .filter_map(|error| error.code().map(|code| (code, error.params())))
            .chain([strength_reason]);
        for (code, params) in reasons {
            let entry = format!("\n  {code}:");
            for (locale, body) in &tables {
                let found = body.matches(entry.as_str()).count();
                if found != 1 {
                    missing.push(format!("{locale} {code}: expected 1 entry, found {found}"));
                }
            }
            for key in params.keys() {
                let marker = format!("{{{key}}}");
                if !tables.iter().any(|(_, body)| body.contains(marker.as_str())) {
                    missing.push(format!("{code}: no translation uses {{{key}}}"));
                }
            }
        }
        missing
    }

    #[test]
    fn every_code_has_a_translation_in_every_language() {
        let source = include_str!("../../../app/i18n/songErrors.ts");
        let dictionary = dictionary_without_comments(source);
        assert_eq!(registered_translation_tables(&dictionary).len(), 9);
        let missing = translation_coverage_errors(source);
        assert!(missing.is_empty(), "without a translation: {missing:?}");
    }

    #[test]
    fn a_new_locale_must_translate_the_score_strength_reason() {
        let source = include_str!("../../../app/i18n/songErrors.ts");
        let dictionary = dictionary_without_comments(source);
        let english = translation_table_body(&dictionary, "EN");
        let french = english.lines()
            .filter(|line| !line.starts_with("  score_unsingable_strength:"))
            .collect::<Vec<_>>()
            .join("\n");
        let fixture = format!(
            "const EN: ErrorTexts = {{{english}\n}};\nconst FR: ErrorTexts = {{{french}\n}};\n\
             const BY_LANGUAGE: Record<Language, ErrorTexts> = {{ en: EN, fr: FR }};"
        );
        assert_eq!(
            translation_coverage_errors(&fixture),
            vec!["fr score_unsingable_strength: expected 1 entry, found 0"]
        );
    }

    #[test]
    fn the_english_text_stays_what_the_hub_already_groups_by() {
        assert_eq!(
            SongError::ImportFailed("error sending request for url (x)".into()).to_string(),
            "The engine finished the job, but the studio could not import its result: error sending request for url (x)"
        );
        assert_eq!(SongError::EngineRefused("yue-server returned 400".into()).to_string(), "the engine refused the job: yue-server returned 400");
        assert_eq!(SongError::AdapterMissing("rock".into()).to_string(), "adapter rock is not installed; add it again on the LoRA page");
        assert_eq!(SongError::Raw("x".into()).code(), None);
    }

    /// The engine's own lines, as yue2.cpp `pipeline.h` prints them after `FATAL:`.
    #[test]
    fn the_engine_s_lines_the_window_explains_are_read_with_their_fields() {
        let line = "the prompt and the score take 9700 of the model's 24576 tokens, so a song can last 595 s and 600 s were asked for";
        let short = SongError::from_fatal(line.into());
        assert_eq!(short.code(), Some("context_short"));
        assert_eq!(short.params()["can_last"], 595);
        assert_eq!(short.params()["asked"], 600);
        assert_eq!(short.to_string(), line);

        let line = "the score the model wrote for song 2 cannot be sung: it has no voice with bars. Draw another seed.";
        let unsingable = SongError::from_fatal(line.into());
        assert_eq!(unsingable.code(), Some("score_unsingable"));
        assert_eq!(unsingable.params()["song"], 2);
        assert_eq!(unsingable.params()["problem"], "it has no voice with bars");
        assert_eq!(unsingable.to_string(), line);

        let line = "the score the model wrote for song 1 cannot be sung: x. Adapters past their limits on the score half do this: lower their strengths or draw another seed.";
        assert_eq!(SongError::from_fatal(line.into()).code(), Some("score_unsingable_adapters"));

        for line in [
            "the velocity is not finite at step 10 after 3 evaluations",
            "the solved latents are not audio (0 NaN, 0 Inf, 96000 zeros of 96000) for T_lat=1500",
            "the latents decoded to no audio (T=1500)",
            "tile 2/5 decoded to no audio",
        ] {
            let not_audio = SongError::from_fatal(line.into());
            assert_eq!(not_audio.code(), Some("not_audio"), "{line}");
            assert_eq!(not_audio.params()["line"], line);
        }

        let other = SongError::from_fatal("lyric_schedule needs cfg_scale 1".into());
        assert_eq!(other.code(), Some("engine_fatal"));
        assert_eq!(other.to_string(), "lyric_schedule needs cfg_scale 1");

        for line in [
            "Ins: MIDI note pitch=48 at 97.010000-97.018000 cannot be represented on the decoded subbeat grid",
            "Vocal: MIDI note pitch=67 at 299.990000-300.008000 cannot be represented on the decoded subbeat grid",
            "Vocal: MIDI note cannot be represented on the decoded subbeat grid",
        ] {
            let grid = SongError::from_fatal(line.into());
            assert_eq!(grid.code(), Some("engine_fatal"));
            assert_eq!(grid.params(), Map::from_iter([("line".into(), json!(line))]));
            assert_eq!(grid.to_string(), line);
        }
    }

    /// A score lost to LoRA past the limit on the score half names their summed strength; at or under the limit, or
    /// without LoRA, the reason stays what the engine said.
    #[test]
    fn a_score_lost_to_strong_lora_names_their_strength() {
        let line = "the score the model wrote for song 1 cannot be sung: it has no voice with bars. Adapters past their limits on the score half do this: lower their strengths or draw another seed.";
        let error = SongError::from_fatal(line.into());
        let body = |scales: &[f64]| json!({ "adapters": scales.iter().map(|ar| json!({ "name": "x", "ar_scale": ar, "nar_scale": 1.0 })).collect::<Vec<_>>() });
        let (code, params) = score_strength_reason(error.code(), &error.params(), &body(&[1.0, 1.0])).expect("two at 1.0 is past the limit");
        assert_eq!((code, params["strength"].as_f64(), params["song"].as_u64()), ("score_unsingable_strength", Some(2.0), Some(1)));
        assert_eq!(score_strength_reason(error.code(), &error.params(), &body(&[1.54])).unwrap().1["strength"], 1.5);
        assert!(score_strength_reason(error.code(), &error.params(), &body(&[SCORE_STRENGTH_LIMIT])).is_none(), "at the limit");
        let seed = SongError::from_fatal("the score the model wrote for song 1 cannot be sung: it has no voice with bars. Draw another seed.".into());
        assert!(score_strength_reason(seed.code(), &seed.params(), &json!({})).is_none(), "without LoRA");
    }

    /// A song lost with an engine that exited gives the window what the exit status means and the engine's last line,
    /// as the English text does; a status without a meaning says `none`.
    #[test]
    fn a_lost_song_carries_what_the_exit_means_and_the_last_line_to_the_window() {
        let lost = SongError::LostExited { exit: "0xc0000135".into(), line: Some("load cublas64_13.dll".into()) };
        assert_eq!(lost.code(), Some("lost_exited_at_line"));
        let params = lost.params();
        assert_eq!(params["meaning"], "library");
        assert_eq!(params["line"], "load cublas64_13.dll");
        assert!(lost.to_string().contains("a library of the engine did not load"));
        let bare = SongError::LostExited { exit: "0x00000001".into(), line: None };
        assert_eq!(bare.code(), Some("lost_exited"));
        assert_eq!(bare.params()["meaning"], "none");
        assert!(bare.params().get("line").is_none());
        for (statuses, key, _) in EXIT_MEANINGS {
            assert!(statuses.iter().all(|status| exit_meaning_key(status) == *key));
        }
    }
}
