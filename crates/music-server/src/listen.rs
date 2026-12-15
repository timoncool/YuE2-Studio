//! Describing a song by ear, as HOT-Step's Training Studio does.
//!
//! MOSS-Music-8B hears the recording through `ace-caption` (HOT-Step's native
//! GGML port) and writes a plain caption of it. It is unreliable on numbers,
//! so the tempo it states is replaced with the one `audio_facts` measured. The YuE2 style sentence is then written from what MOSS heard by
//! the writing assistant, with HOT-Step's YuE2 caption prompt.
//!
//! Prompts, sampling and the caption clean-up follow HOT-Step-CPP 3e7a0778:
//! server/src/services/training/{captionPrompt,mossCaption}.ts and
//! server/src/services/lireek/prompts.ts.

use std::{collections::HashMap, path::Path, process::Command};

use anyhow::{bail, Context, Result};
use regex::Regex;

use crate::audio_facts::Facts;

/// captionPrompt.ts CAPTION_INSTRUCTIONS, with the genre line first: named
/// before any prose exists, the genre stays what the model heard.
pub const PROSE_PROMPT: &str = "Write music dataset metadata grounded in the song's audible content. If audio is attached, describe what you actually HEAR and use title, artist, and lyrics only as weak secondary context.

Return EXACTLY 5 lines in plain text and nothing else. Each field must start at the beginning of its own new line. Never place two fields on the same line.

Use this exact output template:
genre: <comma-separated genre/style tags, most specific first>
caption: <2 to 4 sentences on one line>
bpm: <estimated BPM as integer, e.g. 120>
key: <note plus lowercase mode, e.g. 'C minor' or 'F# major'>
signature: <numerator only — one of 2, 3, 4, 6>

Caption rules:
- Line 1 is REQUIRED and must begin with `genre:`. Line 2 is REQUIRED and must begin with `caption:` followed by the description. Never omit it, never leave it blank, and never answer with the metadata fields alone. If you are unsure of everything else, still write the caption.
- The caption is 2 to 4 sentences, roughly 25 to 60 words, on a single line. Reference captions average about 30 words; a longer caption is not a better one, and padding it with invented detail is worse than stopping.
- Cover these, woven into flowing description rather than listed:
    - genre and subgenre, named plainly
    - the instruments actually present, named concretely
    - vocal character (or state that the track is instrumental and name what carries the lead line)
    - mood and atmosphere
    - production style and sonic character
- NEVER state BPM, key, or time signature in the caption text. They have dedicated fields below, and repeating them in the caption does not match how this model was trained.
- The genre you name in the caption MUST agree with the `genre:` field. Contradicting yourself between the two is worse than naming neither.
- Describe the WHOLE track, weighted by how much of it each part occupies. Intros, outros, interludes and breakdowns are often unrepresentative: a quiet piano or percussion intro before a heavy song does not make the song ambient or classical. Base the genre and caption on the style that dominates most of the running time; mention a contrasting intro or outro only as a secondary detail.
- Name things concretely: `808 bass`, `brushed snare`, `detuned saw lead`, `palm-muted guitar`, `upright piano` — not `interesting textures` or `lush soundscapes`.
- No vague imagery or stacked adjectives ('neon skies, electric hearts'), no marketing copy, and no listener-reaction language ('keeps you moving', 'emotionally resonant').
- Avoid generic openings like 'This track is' when more specific wording can be used immediately.
- If the track is instrumental, say so and name the instrument carrying the lead line.
- Start `genre:` on line 1, `caption:` on line 2, `bpm:` on line 3, `key:` on line 4, and `signature:` on line 5.
- Do not merge fields together. For example, do not output `genre: ... bpm: ... key: ...` on one line.
- Do not use markdown, bullets, numbering, code fences, labels before the template, or commentary after the template.
- Do not mention the artist name or song title in the caption.
- If audio is not attached or a field cannot be determined from available evidence, write N/A for that field instead of guessing.";

/// lireek/prompts.ts YUE2_CAPTION_SYSTEM_PROMPT.
pub const YUE2_SYSTEM_PROMPT: &str = "You write the style caption for the YuE2 music planner. The planner reads ONE descriptive sentence and writes the song's lead sheet from it, so the caption decides genre, voice, arrangement and tempo.

Return exactly ONE sentence, plain text, no line breaks, no quotes, no label, nothing before or after it. Build it in THIS order, each part a short comma-separated phrase, and keep the order even when a part is brief:

  1. language      — the language the vocal is sung in (\"English\", \"Italian\"). For an instrumental write \"instrumental\" here and skip the vocal part.
  2. genre         — the specific style, with era words where they help (\"early 90s pop punk\", \"classic Sanremo ballad\", \"dark synth-pop\"). Never a bare umbrella like \"rock\" or \"pop\".
  3. vocal         — register, gender and delivery of the lead voice (\"nasal male tenor lead vocal with gang-vocal shouts\"), or what carries the lead line if instrumental.
  4. instruments   — the instruments actually present, named concretely (\"distorted power-chord guitars, driving eighth-note bass, punchy live drums\").
  5. mood          — two to four plain words (\"restless, sarcastic and buoyant\").
  6. production    — the mix and era character (\"tight dry mid-90s rock mix with little reverb\").
  7. BPM           — the number followed by \" BPM\" (\"168 BPM\"). This is the ONLY place a number appears.

Rules:
- One sentence. Roughly 35-70 words. Every part present, in order.
- Concrete nouns, not review copy: \"LinnDrum\", \"gated snare\", \"arpeggiated synth bass\" — never \"lush soundscapes\" or \"keeps you moving\".
- Do not name the artist, the band, the song title, the key, or the time signature. Do not quote or summarise the lyrics.
- The genre must agree with the evidence you are given; do not collapse it to an umbrella term.
- Output the sentence and NOTHING else.";

/// What MOSS heard in one recording.
#[derive(Clone, Debug, Default)]
pub struct Heard {
    /// Genre tags from the plain caption, most specific first.
    pub genre: String,
    /// The plain caption's description, facts corrected.
    pub caption: String,
}

/// The card memory a run of the captioner takes at its peak, in GiB, by the seconds of audio it hears: MOSS-Music
/// 8B Q8_0 and Q4_K_M with the F16 audio tower, ace-caption 9c481fff on CUDA 13.
const PEAK_Q8_0: [(f64, f64); 4] = [(60.0, 10.6), (180.0, 12.0), (300.0, 14.6), (420.0, 18.0)];
const PEAK_Q4_K_M: [(f64, f64); 4] = [(60.0, 7.1), (180.0, 8.8), (300.0, 11.4), (420.0, 14.9)];
/// What the desktop and the driver keep of the card besides the captioner.
const CARD_RESERVE_GB: f64 = 2.0;
/// The longest stretch the captioner hears (its own limit), and what it hears on the processor.
const MAX_SECONDS: f64 = 420.0;
const PROCESSOR_SECONDS: f64 = 120.0;

/// How this machine hears a song: the MOSS-Music build, the card or the processor, and how many seconds of the song
/// fit in the card's memory.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hearing {
    /// The file name of the MOSS-Music build in the models folder.
    pub lm: &'static str,
    pub on_card: bool,
    pub seconds: f64,
}

/// The seconds that fit in `budget` GiB by a table of peaks: none when not even its first row fits.
fn seconds_within(peaks: &[(f64, f64)], budget: f64) -> Option<f64> {
    if budget < peaks[0].1 {
        return None;
    }
    for pair in peaks.windows(2) {
        let ((s0, m0), (s1, m1)) = (pair[0], pair[1]);
        if budget < m1 {
            return Some((s0 + (budget - m0) / (m1 - m0) * (s1 - s0)).floor());
        }
    }
    Some(MAX_SECONDS)
}

pub fn hearing(hardware: &crate::hardware::Hardware, processor_chosen: bool) -> Hearing {
    // the Mac's captioner computes on Metal in the memory it shares with the system, which the table does not measure
    if cfg!(target_os = "macos") {
        return Hearing { lm: "moss-lm-q8_0.gguf", on_card: true, seconds: MAX_SECONDS };
    }
    let budget = hardware.total_vram_gb - CARD_RESERVE_GB;
    let cuda13 = hardware.card_cuda == Some(crate::hardware::CudaBuild::Cuda13);
    let card = if cuda13 {
        seconds_within(&PEAK_Q8_0, budget)
            .filter(|seconds| *seconds >= 120.0)
            .map(|seconds| Hearing { lm: "moss-lm-q8_0.gguf", on_card: true, seconds })
            .or_else(|| seconds_within(&PEAK_Q4_K_M, budget).map(|seconds| Hearing { lm: "moss-lm-q4_k_m.gguf", on_card: true, seconds }))
    } else {
        None
    };
    match card {
        // the processor chosen in Settings is kept to here too, with the build this machine downloaded for its card
        Some(card) if processor_chosen => Hearing { lm: card.lm, on_card: false, seconds: PROCESSOR_SECONDS },
        Some(card) => card,
        None => Hearing { lm: "moss-lm-q4_k_m.gguf", on_card: false, seconds: PROCESSOR_SECONDS },
    }
}

/// Quick is the default for the interactive Describe-by-ear button. Detailed
/// retains the longer sample and the assistant rewrite; dataset training uses
/// hearing() directly and remains completely unchanged.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DescribeQuality {
    #[default]
    Fast,
    Detailed,
}

pub const FAST_MOSS_MODEL: &str = "moss-lm-q4_k_m.gguf";
pub const FULL_MOSS_MODEL: &str = "moss-lm-q8_0.gguf";

pub fn interactive_hearing(
    hardware: &crate::hardware::Hardware,
    processor_chosen: bool,
    quality: DescribeQuality,
    fast_model_installed: bool,
    detailed_model_installed: bool,
) -> Hearing {
    let mut selected = hearing(hardware, processor_chosen);
    match quality {
        DescribeQuality::Fast => {
            // A 16 GB card normally installs Q8 for training. Prefer Q4 when
            // downloaded, but never point ace-caption at a file not installed.
            if fast_model_installed {
                selected.lm = FAST_MOSS_MODEL;
            }
            selected.seconds = selected.seconds.min(20.0);
        }
        DescribeQuality::Detailed => {
            // A user who installed only Q4 can still request a longer,
            // assistant-polished caption without downloading Q8 as well.
            if selected.lm == FULL_MOSS_MODEL && !detailed_model_installed && fast_model_installed {
                selected.lm = FAST_MOSS_MODEL;
            }
            selected.seconds = selected.seconds.min(if selected.on_card { 60.0 } else { 45.0 });
        }
    }
    if selected.lm == FAST_MOSS_MODEL && !fast_model_installed && detailed_model_installed {
        selected.lm = FULL_MOSS_MODEL;
        let budget = hardware.total_vram_gb - CARD_RESERVE_GB;
        if !cfg!(target_os = "macos") && seconds_within(&PEAK_Q8_0, budget).is_none_or(|seconds| seconds < selected.seconds) {
            selected.on_card = false;
        }
    }
    selected
}

/// One run of the captioner over several songs, the way HOT-Step labels a
/// dataset: the model loads once, and each song's caption is handed to `done`
/// as soon as it is written, with its index. `libraries` goes first on PATH:
/// the captioner's ggml-cuda imports cuBLAS from the engine's folder, and
/// without it ggml would quietly run the whole model on the processor.
/// Existing dataset preparation continues to use the full-length batch workflow.
pub fn hear_batch(
    exe: &Path,
    moss: &Path,
    hearing: &Hearing,
    libraries: Option<&Path>,
    audio: &[std::path::PathBuf],
    cancel: &std::sync::atomic::AtomicBool,
    done: impl FnMut(usize, Result<String>),
) -> Result<Vec<String>> {
    hear_batch_inner(exe, moss, hearing, libraries, audio, cancel, None, done)
}

/// The interactive Create → Cover action must not hang forever waiting for a silent
/// subprocess. The deadline starts after spawning the captioner, not during model setup.
pub fn hear_batch_bounded(
    exe: &Path,
    moss: &Path,
    hearing: &Hearing,
    libraries: Option<&Path>,
    audio: &[std::path::PathBuf],
    cancel: &std::sync::atomic::AtomicBool,
    max_runtime: std::time::Duration,
    done: impl FnMut(usize, Result<String>),
) -> Result<Vec<String>> {
    hear_batch_inner(exe, moss, hearing, libraries, audio, cancel, Some(max_runtime), done)
}

fn hear_batch_inner(
    exe: &Path,
    moss: &Path,
    hearing: &Hearing,
    libraries: Option<&Path>,
    audio: &[std::path::PathBuf],
    cancel: &std::sync::atomic::AtomicBool,
    max_runtime: Option<std::time::Duration>,
    done: impl FnMut(usize, Result<String>),
) -> Result<Vec<String>> {
    use std::io::BufRead;

    let work = tempfile::tempdir().context("make a working folder for the captioner")?;
    let prompt = work.path().join("prompt.prose.txt");
    std::fs::write(&prompt, PROSE_PROMPT)?;
    let list = work.path().join("songs.tsv");
    // ace-caption reads WAV and MP3 only and wants ffmpeg for the rest, and hears a song from its start up to its
    // limit: a song kept as FLAC, or longer than the card holds, goes in as the 16 kHz mono WAV the captioner would
    // have made of it, of the middle of the song when it is longer
    let mut inputs = Vec::with_capacity(audio.len());
    for (index, path) in audio.iter().enumerate() {
        let readable = path.extension().and_then(|extension| extension.to_str()).is_some_and(|extension| extension.eq_ignore_ascii_case("wav") || extension.eq_ignore_ascii_case("mp3"));
        let longer = crate::audio_pcm::duration_seconds(path).is_none_or(|seconds| seconds > hearing.seconds);
        if readable && !longer {
            inputs.push(path.clone());
        } else {
            let wav = work.path().join(format!("{index}.source.wav"));
            crate::audio_pcm::write_wav16k_mono_middle(path, &wav, hearing.seconds).with_context(|| format!("decode {} for the captioner", path.display()))?;
            inputs.push(wav);
        }
    }
    let listing: Vec<String> = inputs.iter().enumerate().map(|(index, path)| format!("{}\t{}", path.display(), work.path().join(index.to_string()).display())).collect();
    std::fs::write(&list, listing.join("\n"))?;

    music_core::process::runtime_beside(exe);
    let mut command = Command::new(exe);
    if let Some(path) = music_core::process::own_libraries_first(exe) {
        command.env("LD_LIBRARY_PATH", path);
    }
    dub_core::proc::outside_appimage(&mut command);
    command
        .arg("--models")
        .arg(moss)
        .arg("--lm")
        .arg(moss.join(hearing.lm))
        .arg("--max-seconds")
        .arg(hearing.seconds.to_string())
        .arg("--src-list")
        .arg(&list)
        .args(["--mode", "prose", "--temperature", "0", "--rep-penalty", "1.0", "--freq-penalty", "0.3"])
        .arg("--prompt-file")
        .arg(format!("prose={}", prompt.display()))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());
    if let Some(libraries) = libraries {
        let mut paths = vec![std::path::PathBuf::from(libraries.as_os_str())];
        paths.extend(std::env::var_os("PATH").iter().flat_map(std::env::split_paths));
        if let Ok(path) = std::env::join_paths(paths) {
            command.env("PATH", path);
        }
    }
    if !hearing.on_card {
        command.env("CUDA_VISIBLE_DEVICES", "-1");
    } else if !cfg!(target_os = "macos") {
        let plan = crate::cached_engine_gpu().map_err(anyhow::Error::msg)?;
        apply_gpu_plan(&mut command, &plan)?;
    }
    quiet(&mut command);
    let started_as = format!("{command:?}");
    let mut child = command.spawn().with_context(|| format!("start {}", exe.display()))?;
    let stderr = child.stderr.take().context("the captioner's messages")?;
    // Read stderr on a separate thread. The original blocking lines() loop
    // couldn't check cancellation or a deadline while MOSS emitted no output.
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(stderr).lines() {
            if send.send(line).is_err() { break; }
        }
    });
    monitor_captioner(&mut child, receive, audio.len(), cancel, max_runtime, done, &started_as)
}

fn monitor_captioner(
    child: &mut std::process::Child,
    receive: std::sync::mpsc::Receiver<std::io::Result<String>>,
    count: usize,
    cancel: &std::sync::atomic::AtomicBool,
    max_runtime: Option<std::time::Duration>,
    mut done: impl FnMut(usize, Result<String>),
    started_as: &str,
) -> Result<Vec<String>> {
    let started = std::time::Instant::now();

    // "[MOSS] prose   -> <base> (6.1s)": a single mode writes the bare base
    let written = Regex::new(r"^\[MOSS\]\s+prose\s+->\s+(.+?)\s+\([0-9.]+s\)\s*$").expect("valid regex");
    let mut reported = vec![false; count];
    let mut log: Vec<String> = Vec::new();
    loop {
        if cancel.load(std::sync::atomic::Ordering::Relaxed) {
            child.kill().ok();
            child.wait().ok();
            bail!("cancelled");
        }
        if let Some(limit) = max_runtime.filter(|limit| started.elapsed() >= *limit) {
            child.kill().ok();
            child.wait().ok();
            bail!("MOSS-Music took longer than {} seconds. Check whether the captioner runs on the CPU; CUDA 13 needs an NVIDIA driver version 580 or newer.", limit.as_secs());
        }
        let line = match receive.recv_timeout(std::time::Duration::from_millis(250)) {
            Ok(Ok(line)) => line,
            Ok(Err(error)) => {
                child.kill().ok();
                child.wait().ok();
                return Err(error).context("read the captioner's messages");
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                // Closing stderr is not process termination. Keep the deadline
                // and cancellation active until wait() can return immediately.
                if child.try_wait()?.is_some() { break; }
                std::thread::sleep(std::time::Duration::from_millis(50));
                continue;
            }
        };
        if let Some(found) = written.captures(&line) {
            let path = std::path::PathBuf::from(&found[1]);
            let index = path.file_name().and_then(|name| name.to_str()).and_then(|name| name.parse::<usize>().ok());
            if let Some(index) = index.filter(|&index| index < count) {
                reported[index] = true;
                done(index, std::fs::read_to_string(&path).map(|text| text.trim().to_string()).context("read the caption"));
            }
        } else if !line.starts_with("[MOSS] (") {
            log.push(line);
        }
    }
    let pid = child.id();
    let status = child.wait().context("wait for the captioner")?;
    let mut tail = log.iter().rev().take(8).rev().cloned().collect::<Vec<_>>().join(" | ");
    // a crash that wrote nothing says where it happened only in Windows' record of it
    if !status.success() && (tail.is_empty() || music_core::process::exited_on_exception(status.code())) {
        if let Some(fault) = music_core::process::fault_of(pid, std::time::Duration::from_secs(5)) {
            tail = if tail.is_empty() { fault.to_string() } else { format!("{tail} | {fault}") };
        }
    }
    // a captioner that failed leaves its whole run in the studio's log, which a report carries: how it was started,
    // every line it wrote, how it ended
    if !status.success() || reported.iter().any(|seen| !seen) {
        studio_log!("[ERROR] the captioner ended with {status}, {} of {} songs described, {} lines of its own; started as {started_as}", reported.iter().filter(|seen| **seen).count(), reported.len(), log.len());
        for line in &log {
            studio_log!("[captioner] {line}");
        }
        if log.is_empty() {
            studio_log!("[captioner] it wrote nothing before it ended{}", if tail.is_empty() { ", and Windows kept no record of a fault" } else { "" });
        }
    }
    for (index, seen) in reported.iter().enumerate() {
        if !seen {
            done(index, Err(anyhow::anyhow!("the captioner wrote nothing for this song ({status}): {tail}")));
        }
    }
    Ok(log)
}

/// What MOSS heard in one song, its numbers replaced with the measured ones.
pub fn heard(prose: &str, facts: &Facts) -> Result<Heard> {
    let fields = parse_prose(prose);
    let genre = fields.get("genre").cloned().filter(|value| !is_na(value)).unwrap_or_default();
    let caption = fields.get("caption").cloned().filter(|value| !is_na(value)).unwrap_or_default();
    if caption.is_empty() {
        bail!("the captioner wrote no description");
    }
    Ok(Heard { caption: correct_facts_in_prose(&caption, facts), genre })
}

/// The captioner runs on the CUDA card the plan chose; a plan without one is an error.
fn apply_gpu_plan(command: &mut Command, plan: &crate::EngineOptions) -> Result<()> {
    use music_engine::yue_server::{ChildGpu, apply_child_gpu};
    apply_child_gpu(command, ChildGpu::Cuda(&plan.require_cuda()?.uuid));
    Ok(())
}

fn quiet(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = command;
}

fn is_na(value: &str) -> bool {
    value.trim().eq_ignore_ascii_case("n/a") || value.trim().is_empty()
}

/// `genre:` / `caption:` / ... lines, keys lowercased; a line without a
/// label continues the previous field.
fn parse_prose(text: &str) -> HashMap<String, String> {
    let label = Regex::new(r"^\s*(genre|caption|bpm|key|signature)\s*:\s*(.*)$").expect("valid regex");
    let mut fields: HashMap<String, String> = HashMap::new();
    let mut last: Option<String> = None;
    for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let line = line.trim_start_matches(['*', '-', ' ']);
        if let Some(found) = label.captures(&line.to_lowercase()) {
            let key = found[1].to_string();
            let value = line[line.find(':').map(|at| at + 1).unwrap_or(0)..].trim().trim_matches('*').trim().to_string();
            fields.insert(key.clone(), value);
            last = Some(key);
        } else if let Some(key) = &last {
            let entry = fields.entry(key.clone()).or_default();
            entry.push(' ');
            entry.push_str(line);
        }
    }
    fields
}

/// mossCaption.ts correctFactsInProse: a stated tempo becomes the measured one.
pub fn correct_facts_in_prose(text: &str, facts: &Facts) -> String {
    let bpm = Regex::new(r"\b(\d{2,3})(\s*)(BPM|bpm)\b").expect("valid regex");
    bpm.replace_all(text, |found: &regex::Captures| format!("{}{}{}", facts.bpm, &found[2], &found[3])).into_owned()
}

/// The user message for the YuE2 caption, as yue2CaptionJob.ts builds it.
pub fn yue2_request(heard: &Heard, facts: &Facts, language: &str, lyrics: &str, instrumental: bool) -> String {
    let mut lines = Vec::new();
    if !heard.caption.is_empty() {
        lines.push("EVIDENCE — a caption written from this recording for a different music model (source material, not a template):".to_string());
        lines.push(format!("  \"{}\"", heard.caption));
        lines.push(String::new());
    }
    if !heard.genre.is_empty() {
        lines.push(format!("Genre tags from listening: {}", heard.genre));
    }
    lines.push(format!(
        "Language: {}",
        if instrumental { "instrumental (no vocal)".to_string() } else if language.is_empty() { "unknown — infer it from the lyrics excerpt below".to_string() } else { language.to_string() }
    ));
    lines.push(format!("BPM: {} — end the sentence with exactly \"{} BPM\".", facts.bpm, facts.bpm));
    if instrumental {
        lines.push("This track is INSTRUMENTAL: write \"instrumental\" as the language part and name the lead instrument in the vocal part.".into());
    } else if !lyrics.trim().is_empty() {
        let excerpt: String = lyrics.chars().take(400).collect();
        lines.push(String::new());
        lines.push("Lyrics excerpt (evidence of the language and structure only):".into());
        lines.push(excerpt);
    }
    lines.push(String::new());
    lines.push("Write the one-sentence YuE2 caption now.".into());
    lines.join("\n")
}

/// prompts.ts normalizeYue2Caption: labels, quotes and line breaks off, and
/// the tempo tail rebuilt from the measured number.
pub fn normalize_yue2(raw: &str, bpm: u32) -> String {
    let mut text = raw.to_string();
    if let Some(found) = Regex::new(r"(?s)```(?:[a-z]*)\n(.*?)```").expect("valid regex").captures(&text) {
        text = found[1].to_string();
    }
    let text = Regex::new(r"(?i)^\s*(caption|yue2 caption|style)\s*:\s*").expect("valid regex").replace(&text, "").into_owned();
    let text = text.replace(['\r', '\n'], " ").replace("**", "");
    let text = text.trim_matches(|c: char| c.is_whitespace() || "\"'“”‘’".contains(c)).to_string();
    let text = Regex::new(r"\s+").expect("valid regex").replace_all(&text, " ").into_owned();
    let tail = Regex::new(r"(?i),?\s*(?:at\s+|around\s+|~\s*)?\d{2,3}\s*bpm\.?\s*$").expect("valid regex");
    let text = tail.replace(&text, "").into_owned();
    format!("{}, {bpm} BPM", text.trim_end_matches(|c: char| ".,; ".contains(c)))
}

/// prompts.ts validateYue2Caption: what is wrong with a caption, none if nothing.
pub fn validate_yue2(caption: &str) -> Vec<String> {
    let text = caption.trim();
    if text.is_empty() {
        return vec!["empty".into()];
    }
    let mut issues = Vec::new();
    if text.contains(['\r', '\n']) {
        issues.push("contains a line break (must be one sentence)".to_string());
    }
    let words = text.split_whitespace().count();
    if words < 20 {
        issues.push(format!("too short ({words} words; expect roughly 35-70)"));
    }
    if words > 110 {
        issues.push(format!("too long ({words} words; expect roughly 35-70)"));
    }
    let bpm = Regex::new(r"(?i)\d{2,3}\s*bpm").expect("valid regex");
    if !Regex::new(r"(?i)\d{2,3}\s*bpm\s*\.?$").expect("valid regex").is_match(text) {
        issues.push("must END with the tempo as \"<N> BPM\"".into());
    }
    if bpm.find_iter(text).count() > 1 {
        issues.push("states BPM more than once".into());
    }
    if text.contains("**") || text.starts_with('#') {
        issues.push("contains markdown".into());
    }
    issues
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stderr_eof_does_not_disable_the_captioner_deadline() {
        const CHILD: &str = "YUE2_TEST_CAPTIONER_IDLE";
        if std::env::var_os(CHILD).is_some() {
            std::thread::sleep(std::time::Duration::from_secs(5));
            return;
        }
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("stderr_eof_does_not_disable_the_captioner_deadline")
            .env(CHILD, "1")
            .stdout(std::process::Stdio::null())
            .spawn().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        drop(tx); // Reader completed while the process is still alive.
        let result = monitor_captioner(&mut child, rx, 0, &false.into(),
            Some(std::time::Duration::from_millis(150)), |_, _| unreachable!(), "fixture");
        assert!(result.unwrap_err().to_string().contains("took longer"));
        assert!(child.try_wait().unwrap().is_some());
    }

    fn facts() -> Facts {
        Facts { bpm: 104 }
    }

    #[test]
    fn the_captioner_gets_the_planned_cuda_card_and_refuses_a_plan_without_one() {
        use crate::gpu_plan_fixtures::{UUID, cuda, env, vulkan};
        let mut command = Command::new("captioner");
        apply_gpu_plan(&mut command, &cuda((8, 9), None)).unwrap();
        assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), Some(std::ffi::OsStr::new(UUID)));
        assert_eq!(env(&command, "CUDA_DEVICE_ORDER"), Some(std::ffi::OsStr::new("PCI_BUS_ID")));
        let mut refused = Command::new("captioner");
        assert!(apply_gpu_plan(&mut refused, &vulkan()).is_err());
        assert_eq!(env(&refused, "CUDA_VISIBLE_DEVICES"), None);
    }

    #[test]
    fn a_card_hears_what_its_memory_holds() {
        if cfg!(target_os = "macos") {
            return;
        }
        let card = |gb: f64, cuda: Option<crate::hardware::CudaBuild>| crate::hardware::Hardware {
            gpu_name: None,
            total_vram_gb: gb,
            total_ram_gb: 32.0,
            nvidia: cuda.is_some(),
            cuda,
            runs_cuda: cuda.is_some(),
            card_cuda: cuda,
            compute_capability: None,
            driver_major: None,
            recommended: None,
            vulkan: false,
            on_processor: false,
            short_of_smallest_set: None,
        };
        let cuda13 = Some(crate::hardware::CudaBuild::Cuda13);
        assert_eq!(hearing(&card(24.0, cuda13), false), Hearing { lm: "moss-lm-q8_0.gguf", on_card: true, seconds: 420.0 });
        let sixteen = hearing(&card(16.0, cuda13), false);
        assert_eq!(sixteen.lm, "moss-lm-q8_0.gguf");
        assert!(sixteen.on_card && sixteen.seconds >= 240.0 && sixteen.seconds < 300.0, "{sixteen:?}");
        let twelve = hearing(&card(12.0, cuda13), false);
        assert_eq!((twelve.lm, twelve.on_card), ("moss-lm-q4_k_m.gguf", true));
        assert!(twelve.seconds > 180.0 && twelve.seconds < 300.0, "{twelve:?}");
        assert_eq!(interactive_hearing(&card(12.0, cuda13), false, DescribeQuality::Fast, true, false),
            Hearing { lm: FAST_MOSS_MODEL, on_card: true, seconds: 20.0 });
        assert_eq!(interactive_hearing(&card(12.0, Some(crate::hardware::CudaBuild::Cuda12)), false, DescribeQuality::Fast, true, false),
            Hearing { lm: FAST_MOSS_MODEL, on_card: false, seconds: 20.0 });
        assert_eq!(interactive_hearing(&card(16.0, cuda13), false, DescribeQuality::Fast, true, true),
            Hearing { lm: FAST_MOSS_MODEL, on_card: true, seconds: 20.0 });
        assert_eq!(interactive_hearing(&card(16.0, cuda13), false, DescribeQuality::Fast, false, true),
            Hearing { lm: FULL_MOSS_MODEL, on_card: true, seconds: 20.0 },
            "fast mode uses the installed Q8 if the optional Q4 download is absent");
        assert_eq!(interactive_hearing(&card(16.0, cuda13), false, DescribeQuality::Detailed, true, true),
            Hearing { lm: FULL_MOSS_MODEL, on_card: true, seconds: 60.0 });
        assert_eq!(interactive_hearing(&card(12.0, cuda13), false, DescribeQuality::Detailed, false, false),
            Hearing { lm: FAST_MOSS_MODEL, on_card: true, seconds: 60.0 });
        assert_eq!(interactive_hearing(&card(16.0, cuda13), false, DescribeQuality::Detailed, true, false),
            Hearing { lm: FAST_MOSS_MODEL, on_card: true, seconds: 60.0 },
            "detailed mode may fall back to an installed Q4 when Q8 is absent");
        let small = Hearing { lm: "moss-lm-q4_k_m.gguf", on_card: false, seconds: PROCESSOR_SECONDS };
        assert_eq!(hearing(&card(8.0, cuda13), false), small, "not a minute fits in 8 GB");
        assert_eq!(hearing(&card(6.0, cuda13), false), small);
        assert_eq!(hearing(&card(24.0, None), false), small, "the captioner's CUDA 13 does not run on this card");
        // the processor chosen in Settings keeps the captioner off the card, with the build downloaded for the card
        assert_eq!(hearing(&card(24.0, cuda13), true), Hearing { lm: "moss-lm-q8_0.gguf", on_card: false, seconds: PROCESSOR_SECONDS });
        assert_eq!(hearing(&card(8.0, cuda13), true), small);
    }

    #[test]
    fn the_guessed_numbers_give_way_to_the_measured_ones() {
        let fixed = correct_facts_in_prose("Builds up at 115 BPM in C minor over Cm and Abmaj7, then G major.", &facts());
        assert_eq!(fixed, "Builds up at 104 BPM in C minor over Cm and Abmaj7, then G major.");
    }

    #[test]
    fn the_plain_caption_splits_into_its_fields() {
        let fields = parse_prose("genre: indie pop, synth-pop\ncaption: A bright song.\nIt ends softly.\nbpm: 118\nkey: N/A");
        assert_eq!(fields["genre"], "indie pop, synth-pop");
        assert_eq!(fields["caption"], "A bright song. It ends softly.");
        assert!(is_na(&fields["key"]));
    }

    #[test]
    fn the_yue2_caption_ends_on_the_measured_tempo() {
        let raw = "\"Russian, 2010s indie pop, young female lead vocal, synths and drum machine, wistful and playful, crisp bedroom-pop mix, 120 BPM.\"";
        let caption = normalize_yue2(raw, 104);
        assert!(caption.ends_with(", 104 BPM"), "{caption}");
        assert!(!caption.contains("120"), "{caption}");
        assert!(validate_yue2(&caption).is_empty(), "{:?}", validate_yue2(&caption));
        assert!(validate_yue2("Russian indie pop, 104 BPM").iter().any(|issue| issue.starts_with("too short")));
    }
}
