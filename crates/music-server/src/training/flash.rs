//! The Flash LM and DiT trainers consume the author's flash-corpus output, not songs
//! from the YuE2 WAV dataset. Never train with silently skipped examples.
use super::{
    Active, CardHooks, Dataset, Run, RunStatus, Training, TrainingStepRecord, new_id, now,
};
use crate::{ApiError, AppState, Json, State, StatusCode, api_error, music_recipes};
use anyhow::{Context, Result, ensure};
use music_engine::yue_train::TrainingStage;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    io::{BufRead, BufReader},
    path::Path,
};
use std::{io::Write, path::PathBuf, sync::Arc};

pub(super) mod pack;
mod plan;

const MAX_SECONDS: f64 = 600.;
const FRAMES_PER_SECOND: f64 = 25.;
const DIT_MIN_FRAMES: u32 = 8;
const MAX_MUSIC_TOKENS: usize = 15_000;

pub(crate) fn limits() -> serde_json::Value {
    serde_json::json!({
        "max_seconds": MAX_SECONDS,
        "frames_per_second": FRAMES_PER_SECOND,
        "dit_min_frames": DIT_MIN_FRAMES,
    })
}

pub(crate) fn recording_limits(training: &Training) -> serde_json::Value {
    let mut result = limits();
    if let Ok(catalogue) = pack::Catalogue::current() {
        let recordings = catalogue.recordings(training.downloader());
        if !recordings.is_empty() {
            result["recordings"] = recordings.into();
        }
    }
    result
}

pub(crate) fn queue_recording_tools(
    training: &Training,
    target: Target,
) -> Result<(
    crate::downloads::RequestId,
    impl std::future::Future<Output = bool> + use<>,
)> {
    let downloader = training.downloader();
    let assets = pack::Catalogue::current()?.install_assets(downloader, target)?;
    downloader.queue_flash_set_with_id(super::SCOPE.into(), assets, pack::verified)
}

pub(crate) fn recording_ready(training: &Training, target: Target) -> Result<()> {
    pack::resolve(training, target).map(|_| ())
}

pub(super) fn verify_generation(
    training: &Training,
    trainer: &Path,
    identity: &super::TrainerIdentity,
) -> Result<()> {
    pack::Catalogue::current()?.verify_generation(training.downloader(), trainer, identity)
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    #[default]
    Lm,
    Dit,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    pub holdout: u32,
    pub rank: u32,
    pub alpha: f32,
    pub lr: f32,
    pub wd: f32,
    pub steps: u32,
    pub save_every: u32,
    pub warmup: u32,
    pub target: Target,
    pub window: Option<u32>,
    pub accum: u32,
    pub chunk: u32,
    pub depth: u32,
    pub seed: u64,
    pub caption_filter: String,
}

impl Default for Settings {
    fn default() -> Self {
        // HOT-Step 60b27f5c, flash-{lm,dit}-train-run.h.
        Self {
            holdout: 3,
            rank: 16,
            alpha: 16.,
            lr: 1e-4,
            wd: 0.,
            steps: 2000,
            save_every: 250,
            warmup: 50,
            target: Target::Lm,
            window: None,
            accum: 1,
            chunk: 1024,
            depth: 2,
            seed: 1,
            caption_filter: String::new(),
        }
    }
}

#[derive(Deserialize)]
struct Entry {
    id: String,
    tokens: String,
    #[serde(default)]
    latents: String,
    caption: String,
    #[serde(default)]
    seconds_requested: f64,
}

// NPY stores a Python dictionary literal, but these arrays need only three
// fields. Match the keys and their value types without evaluating that text.
fn token_shape(header: &str) -> Option<usize> {
    let mut fields = header.strip_suffix('\n')?.trim().strip_prefix('{')?.strip_suffix('}')?.trim();
    let mut dtype = false;
    let mut order = false;
    let mut count = None;
    while !fields.is_empty() {
        let quote = fields.chars().next()?;
        if !matches!(quote, '\'' | '"') {
            return None;
        }
        let (key, rest) = fields.strip_prefix(quote)?.split_once(quote)?;
        let value = rest.trim_start().strip_prefix(':')?.trim_start();
        let rest = match key {
            "descr" if !dtype => {
                dtype = true;
                value.strip_prefix("'<i4'").or_else(|| value.strip_prefix("\"<i4\""))?
            }
            "fortran_order" if !order => {
                order = true;
                // For one dimension, C and Fortran storage order coincide.
                value.strip_prefix("False").or_else(|| value.strip_prefix("True"))?
            }
            "shape" if count.is_none() => {
                let (shape, rest) = value.strip_prefix('(')?.split_once(')')?;
                let dimension = shape.trim().strip_suffix(',')?.trim();
                if dimension.is_empty() || dimension.starts_with('0')
                    || !dimension.bytes().all(|byte| byte.is_ascii_digit()) {
                    return None;
                }
                count = Some(dimension.parse().ok()?);
                rest
            }
            _ => return None,
        };
        if rest.trim().is_empty() {
            break;
        }
        fields = rest.trim_start().strip_prefix(',')?.trim_start();
    }
    if dtype && order { count } else { None }
}

fn token_count(path: &Path) -> Result<usize> {
    use std::io::Read;
    let file = fs::File::open(path).context("Missing Flash music tokens")?;
    let mut bytes = Vec::new();
    file.take(131073).read_to_end(&mut bytes)?;
    ensure!(
        (12..=131072).contains(&bytes.len()) && bytes.starts_with(b"\x93NUMPY"),
        "Invalid Flash token file"
    );
    let (start, len) = match (bytes[6], bytes[7]) {
        (1, 0) => (
            10,
            usize::from(u16::from_le_bytes(bytes[8..10].try_into()?)),
        ),
        (2 | 3, 0) => (12, usize::try_from(u32::from_le_bytes(bytes[8..12].try_into()?))?),
        _ => anyhow::bail!("Unknown Flash token file version"),
    };
    let header = bytes
        .get(start..)
        .and_then(|rest| rest.get(..len))
        .context("Truncated token header")?;
    let count = token_shape(std::str::from_utf8(header)?)
        .context("Expected a one-dimensional little-endian int32 music token array")?;
    let data = &bytes[start + len..];
    ensure!(
        (1..=MAX_MUSIC_TOKENS).contains(&count) && count.checked_mul(4) == Some(data.len()),
        "Invalid music token count"
    );
    for chunk in data.chunks_exact(4) {
        ensure!(
            u32::from_le_bytes(chunk.try_into()?) < 32768,
            "Flash music token outside the vocabulary"
        );
    }
    Ok(count)
}

fn check_latents(path: &Path, frames: usize) -> Result<()> {
    use std::io::Read;
    let mut file = fs::File::open(path)?;
    let mut prefix = [0u8; 10];
    file.read_exact(&mut prefix)?;
    // flash-corpus writes v1 NPY, contiguous [frames, 128] little-endian floats.
    ensure!(&prefix[..8] == b"\x93NUMPY\x01\x00", "Invalid Flash latent file");
    let size = u16::from_le_bytes([prefix[8], prefix[9]]) as usize;
    ensure!(size <= 1014 && file.metadata()?.len() == (10 + size + frames * 512) as u64,
        "Flash latent length does not match tokens");
    let mut header = vec![0; size];
    file.read_exact(&mut header)?;
    let header = std::str::from_utf8(&header)?.replace(' ', "");
    ensure!(header.contains("'descr':'<f4'") && header.contains("'fortran_order':False")
        && header.contains(&format!("'shape':({frames},128)")), "Invalid Flash latent shape");
    Ok(())
}

impl Settings {
    fn window(&self) -> u32 {
        self.window.unwrap_or(if self.target == Target::Dit { 768 } else { 512 })
    }

    fn held_out(&self) -> u32 {
        if self.target == Target::Dit { 0 } else { self.holdout }
    }

    fn stage_id(&self) -> &'static str {
        if self.target == Target::Dit { DIT_TRAIN } else { TRAIN }
    }

    fn validate(&self) -> Result<()> {
        ensure!(
            (1..=3).contains(&self.depth),
            "Flash depth must be 1, 2 or 3"
        );
        ensure!(
            self.rank > 0
                && self.steps > 0
                && self.save_every > 0
                && self.window() >= (if self.target == Target::Dit { 8 } else { 2 })
                && self.accum > 0
                && self.chunk > 0
                && self.depth > 0
                && self.alpha.is_finite()
                && self.alpha > 0.
                && self.lr.is_finite()
                && self.lr > 0.
                && self.wd.is_finite()
                && self.wd >= 0.
                && !self.caption_filter.contains('\0'),
            "Invalid Flash training settings"
        );
        for value in [
            self.holdout,
            self.rank,
            self.steps,
            self.save_every,
            self.warmup,
            self.window(),
            self.accum,
            self.chunk,
            self.depth,
        ] {
            i32::try_from(value).context("Flash trainer expects a signed 32-bit integer")?;
        }
        Ok(())
    }

    pub fn check_corpus(&self, folder: &Path) -> Result<usize> {
        self.validate()?;
        let root = folder.canonicalize()?;
        let path = root
            .join("manifest.jsonl")
            .canonicalize()
            .context("Select a flash-corpus folder with manifest.jsonl")?;
        ensure!(path.starts_with(&root), "Flash manifest outside the corpus");
        let mut ids = HashSet::new();
        for (index, line) in BufReader::new(fs::File::open(path)?).lines().enumerate() {
            let line = line?;
            if line.trim().is_empty() {
                continue;
            }
            let row: Entry = serde_json::from_str(&line)
                .with_context(|| format!("Invalid Flash manifest row {}", index + 1))?;
            ensure!(
                !row.id.is_empty()
                    && row
                        .id
                        .chars()
                        .all(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':' | '"'))
                    && row.tokens == format!("tokens/{}.npy", row.id),
                "Invalid Flash token path at row {}",
                index + 1
            );
            if !row.caption.contains(&self.caption_filter) {
                continue;
            }
            let tokens = root
                .join(&row.tokens)
                .canonicalize()
                .with_context(|| row.tokens.clone())?;
            ensure!(tokens.starts_with(&root), "Flash tokens outside the corpus");
            let n = token_count(&tokens).with_context(|| row.id.clone())?;
            if self.target == Target::Dit {
                ensure!(n >= 8 && row.latents == format!("latents/{}.npy", row.id),
                    "Missing or invalid Flash latents for {}", row.id);
                let file = root.join(row.latents).canonicalize()?;
                ensure!(file.starts_with(&root), "Latents outside the corpus");
                check_latents(&file, n).with_context(|| row.id.clone())?;
            }
            let limit = if row.seconds_requested > 0. {
                (row.seconds_requested * FRAMES_PER_SECOND).floor() as usize
            } else {
                15000
            };
            // The author appends a stop token only on early completion.
            ensure!(
                self.target == Target::Dit || n + usize::from(n < limit) >= self.window() as usize,
                "{} is too short for this token window",
                row.id
            );
            ensure!(ids.insert(row.id), "Repeated Flash corpus id");
        }
        ensure!(
            ids.len() > self.held_out() as usize,
            "{} matching songs; need more than {} held out",
            ids.len(),
            self.held_out()
        );
        Ok(ids.len())
    }

    fn stage(
        &self,
        lm: &Path,
        dit: &Path,
        corpus: &Path,
        output: &Path,
        expected: usize,
    ) -> Result<TrainingStage> {
        ensure!(
            self.check_corpus(corpus)? == expected,
            "Flash did not render the entire corpus"
        );
        ensure!(lm.is_file(), "Install the Flash language model first");
        ensure!(
            !output.try_exists()?,
            "Flash training needs a new output folder"
        );
        let mut args = vec![
            self.stage_id().into(),
            "--lm".into(),
            lm.as_os_str().to_owned(),
            "--corpus".into(),
            corpus.as_os_str().to_owned(),
            "--out".into(),
            output.as_os_str().to_owned(),
        ];
        if self.target == Target::Dit {
            ensure!(dit.is_file(), "Install the Flash DiT first");
            args.extend(["--dit".into(), dit.as_os_str().to_owned(), "--accum".into(), self.accum.to_string().into()]);
        } else {
            args.extend(["--holdout".into(), self.holdout.to_string().into()]);
        }
        for (flag, value) in [
            ("--rank", self.rank.to_string()),
            ("--alpha", self.alpha.to_string()),
            ("--lr", self.lr.to_string()),
            ("--wd", self.wd.to_string()),
            ("--steps", self.steps.to_string()),
            ("--save-every", self.save_every.to_string()),
            ("--warmup", self.warmup.to_string()),
            ("--window", self.window().to_string()),
            ("--chunk", self.chunk.to_string()),
            ("--depth", self.depth.to_string()),
            ("--seed", self.seed.to_string()),
        ] {
            if self.target == Target::Dit && matches!(flag, "--chunk" | "--depth") { continue; }
            args.extend([flag.into(), value.into()]);
        }
        if !self.caption_filter.is_empty() {
            args.extend(["--match".into(), self.caption_filter.clone().into()]);
        }
        Ok(TrainingStage {
            id: self.stage_id(),
            args,
        })
    }
}

pub(super) const CORPUS: &str = "flash-corpus";
pub(super) const TRAIN: &str = "flash-lm-train";
pub(super) const DIT_TRAIN: &str = "flash-dit-train";

pub(super) fn corpus_program(trainer: &Path) -> PathBuf {
    trainer.with_file_name(format!("flash-corpus{}", std::env::consts::EXE_SUFFIX))
}

pub(super) fn progress(line: &str) -> Option<TrainingStepRecord> {
    let mut words = line.strip_prefix("step ")?.split_whitespace();
    let (step, _) = words.next()?.split_once('/')?;
    if words.next()? != "loss" {
        return None;
    }
    let loss: f64 = words.next()?.parse().ok()?;
    if !loss.is_finite() || words.next_back()? != "ms" {
        return None;
    }
    Some(TrainingStepRecord {
        step: step.parse().ok()?,
        loss,
        ar_kl: None,
        step_ms: words.next_back()?.parse().ok(),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunSettings {
    profile: String,
    settings: Settings,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Start {
    dataset_id: String,
    #[serde(default)]
    name: String,
    flash: RunSettings,
    generate_from_prompts: bool,
}

fn prompts(dataset: &Dataset, settings: &Settings) -> Result<(Vec<u8>, usize)> {
    settings.validate()?;
    ensure!(
        settings.seed <= u64::from(u32::MAX),
        "The studio supports Flash seeds up to 4294967295"
    );
    let mut lines = Vec::new();
    let mut count = 0;
    for (index, item) in dataset.items.iter().enumerate() {
        if !item.style.contains(&settings.caption_filter) {
            continue;
        }
        ensure!(
            !item.style.trim().is_empty() && (item.instrumental || !item.lyrics.trim().is_empty()),
            "Flash needs a style and either lyrics or Instrumental: {}",
            item.title
        );
        ensure!(
            item.seconds.is_finite() && item.seconds > 0.,
            "Invalid duration: {}",
            item.title
        );
        let duration = item.seconds.min(MAX_SECONDS);
        ensure!(
            (duration * FRAMES_PER_SECOND).floor() >= f64::from(if settings.target == Target::Dit { DIT_MIN_FRAMES } else { settings.window() }),
            "Song shorter than the token window: {}",
            item.title
        );
        let lyrics = if item.instrumental { "" } else { &item.lyrics };
        let row = serde_json::json!({
            "id": format!("song-{index:06}"), "caption": item.style, "lyrics": lyrics,
            "seconds": duration, "seed": settings.seed.wrapping_add(index as u64), "depth": settings.depth,
        });
        serde_json::to_writer(&mut lines, &row)?;
        lines.write_all(b"\n")?;
        count += 1;
    }
    ensure!(
        count > settings.held_out() as usize,
        "Need more than {} matching songs",
        settings.held_out()
    );
    Ok((lines, count))
}

pub(super) fn original_dataset(
    dataset: &Dataset,
    dataset_dir: &Path,
    settings: &Settings,
) -> Result<(Vec<u8>, usize)> {
    settings.validate()?;
    ensure!(
        settings.seed <= u64::from(u32::MAX),
        "The studio supports Flash seeds up to 4294967295"
    );
    let root = dataset_dir.canonicalize()?;
    let audio = root.join("audio").canonicalize()?;
    ensure!(
        audio.is_dir() && audio != root && audio.starts_with(&root),
        "Expected an audio directory inside the dataset"
    );
    let trigger = dataset.trigger.trim();
    let prefix = format!("{trigger}, ");
    let min_frames = if settings.target == Target::Dit {
        DIT_MIN_FRAMES
    } else {
        settings.window()
    };
    let mut seen = HashSet::new();
    let mut samples = Vec::new();
    for item in &dataset.items {
        if !item.style.contains(&settings.caption_filter) {
            continue;
        }
        ensure!(
            !item.style.trim().is_empty() && (item.instrumental || !item.lyrics.trim().is_empty()),
            "Flash needs a style and either lyrics or Instrumental: {}",
            item.title
        );
        ensure!(
            item.seconds.is_finite() && item.seconds > 0. && item.seconds <= MAX_SECONDS,
            "Invalid original recording duration: {}",
            item.title
        );
        ensure!(
            (item.seconds * FRAMES_PER_SECOND).floor() >= f64::from(min_frames),
            "Song shorter than the token window: {}",
            item.title
        );
        ensure!(
            !item.file.contains(['/', '\\', ':', '\0'])
                && Path::new(&item.file)
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("wav")),
            "Invalid WAV file name: {}",
            item.title
        );
        let path = audio.join(&item.file).canonicalize()
            .with_context(|| format!("Missing recording: {}", item.title))?;
        ensure!(path.starts_with(&audio), "Recording outside audio: {}", item.title);
        ensure!(
            path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("wav")),
            "Recording must resolve to a WAV file: {}",
            item.title
        );
        let metadata = path.metadata()?;
        ensure!(
            metadata.is_file() && metadata.len() > 0,
            "Expected a nonempty recording: {}",
            item.title
        );
        #[cfg(unix)]
        let identity = {
            use std::os::unix::fs::MetadataExt;
            (metadata.dev(), metadata.ino())
        };
        #[cfg(windows)]
        let identity = same_file::Handle::from_path(&path)
            .with_context(|| format!("Cannot identify recording: {}", item.title))?;
        #[cfg(not(any(unix, windows)))]
        let identity = path.clone();
        ensure!(seen.insert(identity), "Duplicate recording: {}", item.title);

        let audio_path = path.to_str().context("Recording path is not UTF-8")?;
        #[cfg(windows)]
        let audio_path = match path.components().next() {
            Some(std::path::Component::Prefix(p))
                if matches!(p.kind(), std::path::Prefix::VerbatimDisk(_)) =>
            {
                audio_path.strip_prefix(r"\\?\").context("Invalid Windows drive path")?
            }
            _ => audio_path,
        };
        let caption = if trigger.is_empty() || item.style == trigger || item.style.starts_with(&prefix) {
            item.style.clone()
        } else {
            format!("{prefix}{}", item.style)
        };
        let lyrics = if item.instrumental { "" } else { &item.lyrics };
        let meta = &item.flash_meta;
        meta.validate().with_context(|| format!("Invalid Flash metadata: {}", item.title))?;
        let mut sample = serde_json::json!({
            "audio_path": audio_path,
            "caption": caption,
            "lyrics": lyrics,
            "duration": item.seconds,
            "language": meta.language.to_ascii_lowercase(),
            "bpm": meta.bpm,
            "timesignature": plan::meter(&meta.timesignature),
            "keyscale": plan::keyscale(&meta.keyscale),
        });
        if !meta.abc.trim().is_empty() {
            sample["abc"] = plan::abc(&meta.abc, meta.bpm).into();
        }
        samples.push(sample);
    }
    ensure!(
        samples.len() > settings.held_out() as usize,
        "Need more than {} matching songs",
        settings.held_out()
    );
    let input = serde_json::json!({ "trigger": trigger, "samples": samples });
    Ok((serde_json::to_vec(&input)?, samples.len()))
}

pub(crate) async fn start(
    State(state): State<AppState>,
    Json(input): Json<Start>,
) -> Result<Json<Run>, (StatusCode, Json<ApiError>)> {
    let result: Result<Run> = async {
        ensure!(input.generate_from_prompts, "Flash generates new training songs from prompts, not the original audio. Confirm this first.");
        crate::trainer_ready(&state).map_err(anyhow::Error::msg)?;
        let dl = state.hotstep_cover.clone();
        let profile = input.flash.profile.clone();
        let dit = input.flash.settings.target == Target::Dit;
        let models = tokio::task::spawn_blocking(move || music_recipes::flash_training_models(&dl, &profile, dit)).await??;
        let _exclusive = state.engine_use.try_write().context("The local music engine is busy.")?;
        crate::no_song_rendering(&state).await.map_err(anyhow::Error::msg)?;
        ensure!(!state.prepare.lock().unwrap_or_else(|p| p.into_inner()).as_ref().is_some_and(|job| !job.finished),
            "The training dataset is still being prepared.");
        ensure!(!crate::trainer_runtime_missing(&state), "Install the CUDA training runtime first.");
        let (trainer, identity) = state.training.flash_trainer()?;
        let dataset = state.training.dataset(&input.dataset_id)?;
        let (lines, expected) = prompts(&dataset, &input.flash.settings)?;
        ensure!(state.training.active_run().await.is_none(), "A training run is already going.");
        state.ace_runtime.stop().await?;
        state.minimax.stop().await;
        crate::evict_kept_models(&state, "before Flash training").await;
        let hooks = crate::card_hooks(&state).await;
        state.training.start_flash(input, dataset, models, trainer, identity, lines, expected, hooks, state.engine_runtime.library_dir()).await
    }.await;
    result
        .map(Json)
        .map_err(|error| api_error(StatusCode::CONFLICT, format!("{error:#}")))
}

fn adapter_prompt(body: &serde_json::Value, file: &Path, dit: bool) -> Result<serde_json::Value> {
    let mut prompt = serde_json::json!({
        "id":"song", "caption":body["caption"], "lyrics":body["lyrics"],
        "seed":body["seed"], "depth":body["depth"]
    });
    if let Some(duration) = body.get("duration") {
        ensure!(duration.is_number(), "Invalid Flash LoRA duration");
        prompt["seconds"] = duration.clone();
    }
    if let Some(mode) = body.get("duration_mode") {
        ensure!(matches!(mode.as_str(), Some("target" | "limit")) && body["duration"].is_number(),
            "Flash LoRA duration mode requires target or limit and a numeric duration");
        prompt["duration_mode"] = mode.clone();
    }
    let key = if dit { "dit_lora" } else { "lora" };
    prompt[key] = serde_json::to_value(file)?;
    prompt[format!("{key}_scale")] = body["adapter_scale"].as_f64().unwrap_or(1.0).into();
    Ok(prompt)
}

fn confirmed_song(prompt: &serde_json::Value, details: &serde_json::Value) -> Result<()> {
    let seconds = match prompt.get("seconds") {
        Some(value) => value.as_f64().context("Invalid Flash LoRA seconds")?,
        None => 0.0,
    };
    let (key, scale) = if prompt["dit_lora"].is_string() {
        ("dit_lora", "dit_lora_scale")
    } else {
        ("lora", "lora_scale")
    };
    ensure!(
        details["id"] == "song"
            && details["audio"] == "audio/song.wav"
            && prompt[key].is_string() && details[key] == prompt[key] && prompt[scale].is_number()
            && details["seed"] == prompt["seed"]
            && details["depth"] == prompt["depth"]
            && details["seconds_requested"].as_f64() == Some(seconds)
            && prompt.get("duration_mode").is_none_or(|mode| details.get("duration_mode") == Some(mode))
            && details[scale].as_f64().map(|v| v as f32)
                == prompt[scale].as_f64().map(|v| v as f32)
            && details["n_tokens"].as_u64().unwrap_or(0) > 0,
        "Flash LoRA did not confirm the requested adapter and song"
    );
    Ok(())
}

impl Training {
    /// The stock HTTP endpoint ignores LoRA. Render one song with the author's
    /// companion binary, without starting a training job or retaining its corpus.
    pub(crate) async fn render_flash_adapter(
        &self,
        paths: &std::collections::BTreeMap<String, PathBuf>,
        file: &Path,
        body: serde_json::Value,
        libraries: PathBuf,
    ) -> Result<(Vec<u8>, serde_json::Value)> {
        let (trainer, _) = self.flash_trainer()?;
        let gpu = crate::cached_engine_gpu().map_err(anyhow::Error::msg)?;
        let card = gpu.require_cuda()?;
        let build = crate::trainer_cuda_build().context("Flash LoRA requires CUDA")?;
        let work = tempfile::Builder::new().prefix("flash-render-").tempdir_in(&self.root)?;
        let dir = work.path();
        let mut exe = corpus_program(&trainer);
        if cfg!(windows) && build == crate::hardware::CudaBuild::Cuda12 {
            let backend = super::cuda12_backend();
            ensure!(self.downloader.is_verified_install(backend), "Install the HOT-Step CUDA 12 backend");
            exe = super::stage_cuda12_trainer(&exe, &self.downloader.picked_into(backend).join(backend.marker), dir)?;
        }
        music_core::process::runtime_beside(&exe);
        let dit = music_recipes::flash_adapter_is_dit(file)?;
        let prompt = adapter_prompt(&body, file, dit)?;
        fs::write(dir.join("prompts.jsonl"), format!("{prompt}\n"))?;
        let mut command = tokio::process::Command::new(&exe);
        for role in ["lm", "dit", "decoder"] {
            command.arg(format!("--{role}")).arg(paths.get(role).context("Missing Flash model")?);
        }
        command.current_dir(dir).args(["--prompts", "prompts.jsonl", "--out", "."])
            .stdin(std::process::Stdio::null()).kill_on_drop(true);
        dub_core::proc::outside_appimage(command.as_std_mut());
        if cfg!(target_os = "linux") {
            command.env("LD_LIBRARY_PATH", exe.parent().context("Flash tools directory")?);
        } else {
            let path = std::env::var_os("PATH").unwrap_or_default();
            command.env("PATH", std::env::join_paths(std::iter::once(libraries).chain(std::env::split_paths(&path)))?);
        }
        super::training_gpu_command(command.as_std_mut(), card);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        let output = command.output().await.context("Start flash-corpus")?;
        let errors = String::from_utf8_lossy(&output.stderr[output.stderr.len().saturating_sub(2048)..]);
        ensure!(output.status.success(), "Flash LoRA: {} {errors}", output.status);
        let manifest = tokio::fs::read(dir.join("manifest.jsonl")).await
            .with_context(|| format!("Flash LoRA produced no song: {errors}"))?;
        let details: serde_json::Value = serde_json::from_slice(&manifest)?;
        confirmed_song(&prompt, &details)?;
        let wav = tokio::fs::read(dir.join("audio/song.wav")).await?;
        Ok((wav, serde_json::json!({"abc":details["abc"]})))
    }

    pub(crate) fn queue_flash_tools(&self) -> (
        crate::downloads::RequestId,
        impl std::future::Future<Output = bool> + use<>,
    ) {
        let asset = &super::selected_pack()[0];
        self.downloader.queue_set_with_id(super::SCOPE.into(), vec![asset])
    }

    pub(crate) fn flash_trainer(&self) -> Result<(PathBuf, super::TrainerIdentity)> {
        let (trainer, identity) = self.select_builtin_trainer(None, false, super::BuiltinPackage::Current)?;
        ensure!(
            identity.supports_native_bases() && corpus_program(&trainer).is_file(),
            "Install the HOT-Step training pack with Flash support."
        );
        Ok((trainer, identity))
    }

    async fn start_flash(
        self: &Arc<Self>,
        input: Start,
        dataset: Dataset,
        [lm, dit, decoder]: [PathBuf; 3],
        trainer: PathBuf,
        identity: super::TrainerIdentity,
        lines: Vec<u8>,
        expected: usize,
        card: CardHooks,
        libraries: PathBuf,
    ) -> Result<Run> {
        let mut active = self.active.write().await;
        ensure!(active.is_none(), "A training run is already going.");
        let id = new_id();
        let dir = self.run_dir(&id)?;
        let corpus = dir.join("corpus");
        let output = dir.join("flash-output");
        let prompt_path = dir.join("prompts.jsonl");
        let settings = input.flash.settings.clone();
        let run = Run {
            id: id.clone(),
            engine: "hotstep".into(),
            dataset_id: dataset.id,
            name: if input.name.trim().is_empty() {
                dataset.name.clone()
            } else {
                input.name.trim().into()
            },
            dataset_name: dataset.name,
            trigger: String::new(),
            recipe: music_engine::yue_train::Recipe {
                preset: "hotstep-flash".into(),
                stop: "steps".into(),
                steps: settings.steps,
                save_every: settings.save_every,
                warmup: settings.warmup,
                rank: settings.rank,
                alpha: settings.alpha.into(),
                learning_rate: settings.lr.into(),
                seed: u32::try_from(settings.seed)
                    .context("The studio supports Flash seeds up to 4294967295")?,
                lyric_timing: false,
                ..music_engine::yue_train::Recipe::default()
            }.into(),
            trainer: Some(identity),
            training_base: None,
            status: RunStatus::Running,
            stage: Some(CORPUS.into()),
            stages: vec![CORPUS.into(), settings.stage_id().into()],
            steps: vec![],
            error: None,
            created_at: now(),
            finished_at: None,
            installed: vec![],
            continuations: vec![],
            output_adapter: None,
            hotstep_sa3_settings: None,
            hotstep_heartmula_settings: None,
            flash_settings: Some(input.flash),
            rvc_burn_settings: None,
            rvc_voice_id: None,
            install_error: None,
            code: None,
        };
        fs::create_dir_all(&dir)?;
        fs::write(&prompt_path, lines)?;
        self.save_run(&run)?;
        let cancel = Arc::new(tokio::sync::Notify::new());
        *active = Some(Active {
            run_id: id.clone(),
            cancel: cancel.clone(),
        });
        drop(active);
        let training = self.clone();
        tokio::spawn(async move {
            (card.take)().await;
            let outcome = async {
                let render = TrainingStage {
                    id: CORPUS,
                    args: vec![
                        "--lm".into(),
                        lm.clone().into(),
                        "--dit".into(),
                        dit.clone().into(),
                        "--decoder".into(),
                        decoder.into(),
                        "--prompts".into(),
                        prompt_path.into(),
                        "--out".into(),
                        corpus.clone().into(),
                    ],
                };
                if !training
                    .work(
                        &trainer,
                        Some(&libraries),
                        &dir,
                        &id,
                        vec![render],
                        cancel.clone(),
                    )
                    .await?
                {
                    return Ok(false);
                }
                let base = lm.clone();
                let target = output.clone();
                let steps = settings.steps;
                let train_dit = settings.target == Target::Dit;
                let stage = tokio::task::spawn_blocking(move || {
                    settings.stage(&base, &dit, &corpus, &target, expected)
                })
                .await??;
                if !training
                    .work(&trainer, Some(&libraries), &dir, &id, vec![stage], cancel)
                    .await?
                {
                    return Ok(false);
                }
                let key = id.clone();
                let adapter = tokio::task::spawn_blocking(move || {
                    music_recipes::publish_flash_adapter(
                        &lm,
                        &output.join(format!("adapter-step{steps:06}.safetensors")),
                        &key,
                        train_dit,
                    )
                })
                .await??;
                let _edit = training.edits.lock().unwrap_or_else(|p| p.into_inner());
                let mut finished = training.run(&id)?;
                finished.output_adapter = Some(adapter);
                finished.installed.push(steps);
                training.save_run(&finished)?;
                Ok(true)
            }
            .await;
            training
                .settle(&id, outcome, (card.give_back)(), None)
                .await;
        });
        Ok(run)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adapter_auto_duration_omits_seconds_and_requires_explicit_zero_confirmation() {
        use serde_json::json;
        let file = Path::new("test.safetensors");
        let mut body = json!({"seed":42,"depth":2,"adapter_scale":0.7});
        let mut manifest = json!({"id":"song","seed":42,"depth":2,"audio":"audio/song.wav",
            "n_tokens":3000,"lora":"test.safetensors","lora_scale":0.7_f32});
        let auto = adapter_prompt(&body, file, false).unwrap();
        assert!(auto.get("seconds").is_none());
        assert!(confirmed_song(&auto, &manifest).is_err());
        for invalid in [json!(null), json!("0"), json!(120), json!(-1)] {
            manifest["seconds_requested"] = invalid;
            assert!(confirmed_song(&auto, &manifest).is_err());
        }
        manifest["seconds_requested"] = json!(0);
        confirmed_song(&auto, &manifest).unwrap();
        body["duration"] = json!(120.5);
        let manual = adapter_prompt(&body, file, false).unwrap();
        assert_eq!(manual["seconds"], 120.5);
        assert!(confirmed_song(&manual, &manifest).is_err());
        manifest["seconds_requested"] = json!(120.5);
        confirmed_song(&manual, &manifest).unwrap();
        body["duration"] = json!(null);
        assert!(adapter_prompt(&body, file, false).is_err());
    }

    #[test]
    fn adapter_duration_modes_require_seconds_and_matching_confirmation() {
        use serde_json::json;
        let file = Path::new("test.safetensors");
        for (mode, other) in [("target", "limit"), ("limit", "target")] {
            let mut body = json!({"seed":42,"depth":2,"duration_mode":mode,"adapter_scale":0.7});
            assert!(adapter_prompt(&body, file, false).is_err());
            body["duration"] = json!("120.5");
            assert!(adapter_prompt(&body, file, false).is_err());
            body["duration"] = json!(120.5);
            let prompt = adapter_prompt(&body, file, false).unwrap();
            assert_eq!(prompt["seconds"], 120.5);
            assert_eq!(prompt["duration_mode"], mode);
            let mut manifest = json!({"id":"song","seed":42,"depth":2,"audio":"audio/song.wav",
                "seconds_requested":120.5,"n_tokens":3000,"lora":"test.safetensors","lora_scale":0.7_f32});
            assert!(confirmed_song(&prompt, &manifest).is_err());
            manifest["duration_mode"] = json!(other);
            assert!(confirmed_song(&prompt, &manifest).is_err());
            manifest["duration_mode"] = json!(mode);
            confirmed_song(&prompt, &manifest).unwrap();
        }
        for mode in [json!("auto"), json!("exact"), json!(null), json!(false)] {
            assert!(adapter_prompt(&json!({"duration_mode":mode,"duration":120}), file, true).is_err());
        }
    }

    #[test]
    fn render_confirms_the_requested_adapter_and_settings() {
        use serde_json::json;
        let prompt = json!({"seed":42,"seconds":120,"depth":2,"lora":"test.safetensors","lora_scale":0.7});
        let manifest = json!({"id":"song","seed":42,"seconds_requested":120.0,"depth":2,
            "audio":"audio/song.wav","n_tokens":3000,"lora":"test.safetensors","lora_scale":0.7_f32});
        confirmed_song(&prompt, &manifest).unwrap();
        let dit = json!({"seed":42,"seconds":120,"depth":2,"dit_lora":"d.safetensors","dit_lora_scale":0.8});
        assert!(confirmed_song(&dit, &manifest).is_err());
        let mut response = manifest.clone();
        response["dit_lora"] = dit["dit_lora"].clone();
        response["dit_lora_scale"] = json!(0.8_f32);
        confirmed_song(&dit, &response).unwrap();
        response["dit_lora_scale"] = json!(1.0);
        assert!(confirmed_song(&dit, &response).is_err());
        for key in ["id","seed","seconds_requested","depth","audio","n_tokens","lora","lora_scale"] {
            let mut incomplete = manifest.clone();
            incomplete[key] = serde_json::Value::Null;
            assert!(confirmed_song(&prompt, &incomplete).is_err(), "{key}");
        }
    }

    #[test]
    fn synthetic_corpus_uses_prompts_only_and_rejects_invalid_settings() {
        let mut dataset: Dataset = serde_json::from_value(serde_json::json!({
            "id":"demo","name":"example","created_at":"today","items":[
                {"id":"one","title":"Песня","file":"private.wav","seconds":120,
                 "lyrics":"[Verse]\nПривет","style":"rock","lyrics_state":"done","style_state":"done"},
                {"id":"two","title":"Piano","file":"other.wav","seconds":640,
                 "instrumental":true,"lyrics":"unused","style":"piano","lyrics_state":"done","style_state":"done"}
            ]
        })).unwrap();
        let mut settings = Settings {
            holdout: 1,
            ..Settings::default()
        };
        let (lines, count) = prompts(&dataset, &settings).unwrap();
        let rows: Vec<serde_json::Value> = std::str::from_utf8(&lines)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(count, 2);
        assert_eq!(rows[0]["lyrics"], "[Verse]\nПривет");
        assert_eq!(rows[1]["lyrics"], "");
        assert_eq!(rows[1]["seconds"], 600.0);
        assert!(rows.iter().all(|row| row.get("file").is_none() && row.get("audio_path").is_none()));
        assert!(!std::str::from_utf8(&lines).unwrap().contains(".wav"));
        settings.depth = 4;
        assert!(prompts(&dataset, &settings).is_err());
        settings.depth = 2;
        settings.caption_filter = "rock".into();
        assert!(prompts(&dataset, &settings).is_err());
        settings.holdout = 0;
        assert_eq!(prompts(&dataset, &settings).unwrap().1, 1);
        dataset.items[0].lyrics.clear();
        assert!(prompts(&dataset, &settings).is_err());
    }

    fn recordings() -> (tempfile::TempDir, Dataset, Settings) {
        let dir = tempfile::tempdir().unwrap();
        let audio = dir.path().join("audio");
        fs::create_dir(&audio).unwrap();
        fs::write(audio.join("голос.wav"), b"voice").unwrap();
        fs::write(audio.join("пиано.wav"), b"piano").unwrap();
        let dataset = serde_json::from_value(serde_json::json!({
            "id":"demo","name":"example","created_at":"today","trigger":"  Звук  ","items":[
                {"id":"one","title":"Песня","file":"голос.wav","seconds":120.5,
                 "lyrics":"[Verse]\nПривет","style":"рок","lyrics_state":"done","style_state":"done"},
                {"id":"two","title":"Пиано","file":"пиано.wav","seconds":600,
                 "instrumental":true,"lyrics":"unused","style":"Звук, джаз","lyrics_state":"done","style_state":"done"}
            ]
        })).unwrap();
        (dir, dataset, Settings { holdout: 0, ..Settings::default() })
    }

    #[test]
    fn originals_preserve_order_and_filter_before_adding_trigger() {
        let (dir, mut dataset, mut settings) = recordings();
        let root = dir.path();
        let (bytes, count) = original_dataset(&dataset, root, &settings).unwrap();
        let input: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(count, 2);
        assert_eq!(input["trigger"], "Звук");
        let samples = input["samples"].as_array().unwrap();
        assert_eq!(samples.len(), count);
        for (sample, item) in samples.iter().zip(&dataset.items) {
            let audio_path = sample["audio_path"].as_str().unwrap();
            let path = Path::new(audio_path);
            assert!(path.is_absolute());
            assert!(!audio_path.starts_with(r"\\?\") || audio_path.starts_with(r"\\?\UNC\"));
            assert_eq!(
                path.canonicalize().unwrap(),
                root.join("audio").join(&item.file).canonicalize().unwrap()
            );
            assert_eq!(sample["duration"], item.seconds);
        }
        assert_eq!(samples[0]["caption"], "Звук, рок");
        assert_eq!(samples[0]["lyrics"], "[Verse]\nПривет");
        assert_eq!(samples[1]["caption"], "Звук, джаз");
        assert_eq!(samples[1]["lyrics"], "");
        for sample in samples {
            assert_eq!(sample["language"], "");
            assert_eq!(sample.get("bpm"), Some(&serde_json::Value::Null));
            assert!(sample.get("abc").is_none());
        }

        settings.caption_filter = "Звук".into();
        dataset.items[0].file.clear();
        dataset.items[1].style = "Звук".into();
        let (bytes, count) = original_dataset(&dataset, root, &settings).unwrap();
        assert_eq!(count, 1);
        let input: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(input["samples"][0]["caption"], "Звук");
        settings.holdout = 1;
        assert!(original_dataset(&dataset, root, &settings).is_err());
    }

    #[test]
    fn originals_project_individual_flash_metadata_and_first_abc_tempo() {
        let (dir, mut dataset, mut settings) = recordings();
        let voice = &mut dataset.items[0].flash_meta;
        voice.language = "RU".into();
        voice.bpm = Some(121);
        voice.timesignature = "4/4".into();
        voice.keyscale = "  Ab MAJOR ".into();
        voice.abc = "  X:1\r\nQ:1/4=65 % темп\r\nK:C\r\nQ:1/4=80\r\nC D |  ".into();
        let piano = &mut dataset.items[1].flash_meta;
        piano.bpm = Some(90);
        piano.timesignature = "6/8".into();
        piano.keyscale = "A♭ minor".into();
        piano.abc = "Q:1/4=170\nK:Am\nA B |".into();

        let (bytes, count) = original_dataset(&dataset, dir.path(), &settings).unwrap();
        let input: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(count, 2);
        let voice = &input["samples"][0];
        assert_eq!(voice["caption"], "Звук, рок");
        assert_eq!(voice["duration"], 120.5);
        assert_eq!(voice["language"], "ru");
        assert_eq!(voice["bpm"], 121);
        assert_eq!(voice["timesignature"], "4");
        assert_eq!(voice["keyscale"], "A♭ major");
        assert_eq!(voice["abc"], "X:1\r\nQ:1/4=61 % темп\r\nK:C\r\nQ:1/4=80\r\nC D |\n\n");
        let piano = &input["samples"][1];
        assert_eq!(piano["caption"], "Звук, джаз");
        assert_eq!(piano["language"], "");
        assert_eq!(piano["bpm"], 90);
        assert_eq!(piano["timesignature"], "6");
        assert_eq!(piano["keyscale"], "G# minor");
        assert_eq!(piano["abc"], "Q:1/4=180\nK:Am\nA B |\n\n");

        settings.caption_filter = "Звук".into();
        dataset.items[0].flash_meta.language = "invalid".into();
        let piano = &mut dataset.items[1].flash_meta;
        piano.timesignature = "5/4".into();
        piano.keyscale = "C#".into();
        piano.abc = " K:C\nC D |\n".into();
        let (bytes, count) = original_dataset(&dataset, dir.path(), &settings).unwrap();
        let input: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(count, 1);
        let piano = &input["samples"][0];
        assert_eq!(piano["bpm"], 90);
        assert_eq!(piano["timesignature"], "");
        assert_eq!(piano["keyscale"], "");
        assert_eq!(piano["abc"], "K:C\nC D |\n\n");
        settings.caption_filter.clear();
        assert!(original_dataset(&dataset, dir.path(), &settings).is_err());
        dataset.items[0].flash_meta.language.clear();
        dataset.items[0].flash_meta.abc = "<abc>K:C</abc>".into();
        assert!(original_dataset(&dataset, dir.path(), &settings).is_err());
    }

    #[test]
    fn originals_validate_settings_metadata_and_unclipped_duration() {
        let (dir, mut dataset, mut settings) = recordings();
        let root = dir.path();
        settings.depth = 4;
        assert!(original_dataset(&dataset, root, &settings).is_err());
        settings.depth = 2;
        settings.seed = u64::from(u32::MAX) + 1;
        assert!(original_dataset(&dataset, root, &settings).is_err());
        settings.seed = 1;
        dataset.items[0].seconds = 8. / FRAMES_PER_SECOND;
        assert!(original_dataset(&dataset, root, &settings).is_err());
        settings.target = Target::Dit;
        settings.holdout = 3;
        assert_eq!(original_dataset(&dataset, root, &settings).unwrap().1, 2);
        for seconds in [7. / FRAMES_PER_SECOND, 0., -1., f64::NAN, f64::INFINITY, 600.01] {
            dataset.items[0].seconds = seconds;
            assert!(original_dataset(&dataset, root, &settings).is_err());
        }
        dataset.items[0].seconds = 120.;
        dataset.items[1].style.clear();
        assert!(original_dataset(&dataset, root, &settings).is_err());
        dataset.items[1].style = "джаз".into();
        dataset.items[0].lyrics.clear();
        assert!(original_dataset(&dataset, root, &settings).is_err());
    }

    #[test]
    fn originals_reject_missing_empty_duplicate_and_unsafe_files() {
        let (dir, mut dataset, settings) = recordings();
        let root = dir.path();
        fs::write(root.join("audio/empty.wav"), b"").unwrap();
        fs::create_dir(root.join("audio/dir.wav")).unwrap();
        fs::write(root.join("audio/song.mp3"), b"song").unwrap();
        fs::write(root.join("outside.wav"), b"outside").unwrap();
        for name in [
            "missing.wav", "empty.wav", "dir.wav", "song.mp3", "голос.wav",
            "../outside.wav", r"..\outside.wav", "./пиано.wav", r".\пиано.wav",
            "C:пиано.wav", "track\0.wav", "", ".", "..",
        ] {
            dataset.items[1].file = name.into();
            assert!(original_dataset(&dataset, root, &settings).is_err(), "{name:?}");
        }
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn originals_reject_hard_links_to_the_same_recording() {
        let (dir, mut dataset, settings) = recordings();
        let audio = dir.path().join("audio");
        fs::hard_link(audio.join("голос.wav"), audio.join("alias.wav")).unwrap();
        dataset.items[1].file = "alias.wav".into();
        let error = original_dataset(&dataset, dir.path(), &settings).unwrap_err();
        assert!(error.to_string().contains("Duplicate recording"), "{error:#}");
    }

    #[cfg(unix)]
    #[test]
    fn originals_reject_links_to_non_wav_or_outside_audio_or_dataset() {
        use std::os::unix::fs::symlink;
        let (dir, mut dataset, settings) = recordings();
        let root = dir.path();
        fs::write(root.join("audio/song.mp3"), b"song").unwrap();
        symlink("song.mp3", root.join("audio/track.wav")).unwrap();
        dataset.items[1].file = "track.wav".into();
        let error = original_dataset(&dataset, root, &settings).unwrap_err();
        assert!(error.to_string().contains("must resolve to a WAV file"), "{error:#}");

        fs::write(root.join("outside.wav"), b"outside").unwrap();
        symlink(root.join("outside.wav"), root.join("audio/link.wav")).unwrap();
        dataset.items[1].file = "link.wav".into();
        assert!(original_dataset(&dataset, root, &settings).is_err());
        dataset.items[1].file = "пиано.wav".into();
        let other = tempfile::tempdir().unwrap();
        symlink(root.join("audio"), other.path().join("audio")).unwrap();
        assert!(original_dataset(&dataset, other.path(), &settings).is_err());
    }

    #[test]
    fn reads_native_flash_step_not_a_corpus_message() {
        let row =
            progress("step 17/2000 loss 3.1250 (avg 3.1) lr 1.00e-04 song a prefix 111 325 ms")
                .unwrap();
        assert_eq!(row.step, 17);
        assert_eq!(row.loss, 3.125);
        assert_eq!(row.step_ms, Some(325.));
        assert!(progress("saved /adapter-step002000.safetensors").is_none());
    }

    fn npy(version: u8, dict: &str, payload: &[u8]) -> Vec<u8> {
        let mut header = dict.to_string();
        let prefix = if version == 1 { 10 } else { 12 };
        while (prefix + 1 + header.len()) % 64 != 0 {
            header.push(' ');
        }
        header.push('\n');
        let mut bytes = b"\x93NUMPY".to_vec();
        bytes.extend([version, 0]);
        if version == 1 {
            bytes.extend((header.len() as u16).to_le_bytes());
        } else {
            bytes.extend((header.len() as u32).to_le_bytes());
        }
        bytes.extend(header.as_bytes());
        bytes.extend(payload);
        bytes
    }

    fn corpus(count: usize, last: u32) -> tempfile::TempDir {
        let folder = tempfile::tempdir().unwrap();
        let tokens = folder.path().join("tokens");
        fs::create_dir(&tokens).unwrap();
        let dict = format!("{{'descr': '<i4', 'fortran_order': False, 'shape': ({count},), }}");
        let mut payload = vec![0; (count - 1) * 4];
        payload.extend(last.to_le_bytes());
        let bytes = npy(1, &dict, &payload);
        fs::write(tokens.join("a.npy"), bytes).unwrap();
        fs::write(
            folder.path().join("manifest.jsonl"),
            r#"{"id":"a","tokens":"tokens/a.npy","caption":"jazz trio","seconds_requested":120}"#,
        )
        .unwrap();
        folder
    }

    #[test]
    fn flash_token_npy_requires_exact_one_dimensional_int32_payloads() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("tokens.npy");
        let dict = "{'descr':'<i4', 'fortran_order':False, 'shape':(8,),}";
        let reordered = r#"{"shape": (8, ), "fortran_order": False, "descr": "<i4"}"#;
        let data = [0u8; 32];
        for (version, header) in [(1, dict), (2, reordered), (3, reordered)] {
            fs::write(&path, npy(version, header, &data)).unwrap();
            assert_eq!(token_count(&path).unwrap(), 8);
        }
        for header in [
            "{'descr':'<i4', 'fortran_order':False, 'shape':(8,1)}",
            "{'descr':'<i4', 'fortran_order':False, 'shape':(8)}",
            "{'descr':'<i4', 'fortran_order':False, 'shape':(9,)}",
            "{'descr':'<i4', 'fortran_order':False, 'shape':(0,)}",
            "{'descr':'<i4', 'fortran_order':False, 'shape':(184467440737095516150000000,)}",
            "{'descr':'<i4', 'fortran_order':0, 'shape':(8,)}",
            "{'descr':'<i8', 'fortran_order':False, 'shape':(8,)}",
            "{'descr':'>i4', 'fortran_order':False, 'shape':(8,)}",
            "{'other':'<i4', 'fortran_order':False, 'shape':(8,)}",
            "{'descr':'<i4', 'descr':'<i4', 'fortran_order':False, 'shape':(8,)}",
        ] {
            fs::write(&path, npy(1, header, &data)).unwrap();
            assert!(token_count(&path).is_err(), "{header}");
        }
        for wrong_size in [31, 36] {
            fs::write(&path, npy(1, dict, &vec![0; wrong_size])).unwrap();
            assert!(token_count(&path).is_err());
        }
        let mut truncated_header = npy(2, dict, &data);
        truncated_header.truncate(14);
        fs::write(&path, truncated_header).unwrap();
        assert!(token_count(&path).is_err());
        fs::write(&path, npy(1, "{'descr':'<i4','fortran_order':False,'shape':(15001,)}", &vec![0; 15001 * 4])).unwrap();
        assert!(token_count(&path).is_err());
        let mut out_of_vocabulary = data;
        out_of_vocabulary[..4].copy_from_slice(&32768u32.to_le_bytes());
        fs::write(&path, npy(1, dict, &out_of_vocabulary)).unwrap();
        assert!(token_count(&path).is_err());
    }

    #[test]
    fn dit_training_requires_matching_latents_and_uses_its_own_defaults() {
        let settings = Settings { target: Target::Dit, ..Settings::default() };
        let dir = corpus(16, 42);
        let root = dir.path();
        assert!(settings.check_corpus(root).is_err());
        let path = root.join("manifest.jsonl");
        let row = r#"{"id":"a","tokens":"tokens/a.npy","latents":"latents/a.npy","caption":"jazz trio"}"#;
        fs::create_dir(root.join("latents")).unwrap();
        let mut header = String::from("{'descr': '<f4', 'fortran_order': False, 'shape': (16,128), }");
        while (11 + header.len()) % 64 != 0 { header.push(' '); }
        header.push('\n');
        let mut bytes = b"\x93NUMPY\x01\x00".to_vec();
        bytes.extend((header.len() as u16).to_le_bytes());
        bytes.extend(header.as_bytes());
        bytes.resize(bytes.len() + 16 * 512, 0);
        let latent = root.join("latents/a.npy");
        fs::write(&latent, &bytes).unwrap();
        fs::write(&path, row.replace("latents/a.npy", "latents/./a.npy")).unwrap();
        assert!(settings.check_corpus(root).is_err());
        fs::write(&path, row).unwrap();
        let stage = settings.stage(&path, &latent, root, &root.join("out"), 1).unwrap();
        assert_eq!(stage.id, DIT_TRAIN);
        assert!(stage.args.windows(2).any(|p| p[0] == "--window" && p[1] == "768"));
        assert!(stage.args.windows(2).any(|p| p[0] == "--accum" && p[1] == "1"));
        assert!(!stage.args.iter().any(|a| a == "--chunk" || a == "--holdout" || a == "--depth"));
        bytes.pop();
        fs::write(latent, bytes).unwrap();
        assert!(settings.check_corpus(root).is_err());
    }

    #[test]
    fn stopped_song_gets_exactly_one_extra_token() {
        let settings = Settings {
            holdout: 0,
            ..Settings::default()
        };
        let folder = corpus(511, 32767);
        assert_eq!(settings.check_corpus(folder.path()).unwrap(), 1);
        let path = folder.path().join("manifest.jsonl");
        fs::write(
            &path,
            fs::read_to_string(&path).unwrap().replace("120", "20.44"),
        )
        .unwrap();
        assert!(settings.check_corpus(folder.path()).is_err());
        assert!(settings.check_corpus(corpus(510, 0).path()).is_err());
        assert!(settings.check_corpus(corpus(512, 32768).path()).is_err());
    }

    #[test]
    fn native_arguments_preserve_filter_seed_and_author_defaults() {
        let folder = corpus(512, 1);
        let root = folder.path();
        let output = root.join("run");
        // Only build argv. No weights or training process are needed.
        let file = root.join("manifest.jsonl");
        let settings = Settings {
            holdout: 0,
            seed: u64::MAX,
            caption_filter: "jazz trio".into(),
            ..Settings::default()
        };
        assert!(settings.stage(&file, &file, root, &output, 2).is_err());
        let stage = settings.stage(&file, &file, root, &output, 1).unwrap();
        assert_eq!(stage.id, "flash-lm-train");
        assert_eq!(stage.args[0], stage.id);
        assert_eq!(stage.args[1], "--lm");
        assert_eq!(stage.args[2], file.as_os_str());
        assert_eq!(stage.args[3], "--corpus");
        assert_eq!(stage.args[4], root.as_os_str());
        assert_eq!(stage.args[5], "--out");
        assert_eq!(stage.args[6], output.as_os_str());
        let args: Vec<_> = stage.args[7..]
            .iter()
            .map(|s| s.to_str().unwrap())
            .collect();
        assert_eq!(
            args,
            [
                "--holdout",
                "0",
                "--rank",
                "16",
                "--alpha",
                "16",
                "--lr",
                "0.0001",
                "--wd",
                "0",
                "--steps",
                "2000",
                "--save-every",
                "250",
                "--warmup",
                "50",
                "--window",
                "512",
                "--chunk",
                "1024",
                "--depth",
                "2",
                "--seed",
                "18446744073709551615",
                "--match",
                "jazz trio"
            ]
        );
        assert!(!output.exists());
        fs::create_dir(&output).unwrap();
        fs::write(output.join("existing"), "do not overwrite").unwrap();
        assert!(settings.stage(&file, &file, root, &output, 1).is_err());
    }

    #[test]
    fn reject_insufficient_matches_duplicates_and_escaping_paths() {
        let folder = corpus(512, 1);
        let root = folder.path();
        assert!(Settings::default().check_corpus(root).is_err());
        let settings = Settings {
            holdout: 0,
            ..Settings::default()
        };
        let path = root.join("manifest.jsonl");
        let row = fs::read_to_string(&path).unwrap();
        fs::write(&path, format!("{row}\n{row}")).unwrap();
        assert!(settings.check_corpus(root).is_err());
        fs::write(&path, row.replace("tokens/a.npy", "../a.npy")).unwrap();
        assert!(settings.check_corpus(root).is_err());
        fs::write(&path, row).unwrap();
        fs::write(
            root.join("tokens/a.npy"),
            b"\x93NUMPY\x02\x00\xff\xff\xff\xff",
        )
        .unwrap();
        assert!(settings.check_corpus(root).is_err());
    }
}
