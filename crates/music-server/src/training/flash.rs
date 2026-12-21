//! Flash LM and DiT train on a corpus built from recordings or generated from
//! prompts. Never train with silently skipped examples.
use super::{
    Active, CardHooks, Dataset, Run, RunStatus, Training, TrainingStepRecord, new_id, now,
};
use crate::{ApiError, AppState, Json, State, StatusCode, api_error, hardware::CudaBuild, music_recipes};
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

pub(super) mod checkpoints;
pub(super) mod pack;
mod plan;
mod resume;
mod soft;

pub(crate) const RECORDING_SCOPE: &str = "training-flash-recordings";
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
    queue_recording_assets(downloader, assets)
}

fn queue_recording_assets(
    downloader: &crate::downloads::Downloader,
    assets: Vec<&'static crate::downloads::Asset>,
) -> Result<(
    crate::downloads::RequestId,
    impl std::future::Future<Output = bool> + use<>,
)> {
    downloader.queue_flash_set_with_id(RECORDING_SCOPE.into(), assets, pack::verified)
}

pub(crate) fn recording_ready(training: &Training, target: Target) -> Result<()> {
    pack::resolve(training, target).map(|_| ())
}

pub(super) async fn verify_generation(
    training: &Training,
    trainer: &Path,
    identity: &super::TrainerIdentity,
) -> Result<()> {
    let downloader = training.downloader().clone();
    let trainer = trainer.to_owned();
    let identity = identity.clone();
    tokio::task::spawn_blocking(move || {
        pack::Catalogue::current()?.verify_generation(&downloader, &trainer, &identity)
    }).await?
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    #[default]
    Lm,
    Dit,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase", try_from = "String")]
pub enum AdapterType {
    #[default]
    Lora,
    Dora,
    Lokr,
}

impl TryFrom<String> for AdapterType {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        match value.as_str() {
            "lora" => Ok(Self::Lora),
            "dora" => Ok(Self::Dora),
            "lokr" => Ok(Self::Lokr),
            _ => Err("Unknown Flash adapter type"),
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    pub holdout: u32,
    pub adapter_type: AdapterType,
    pub lokr_dim: u32,
    pub lokr_factor: i32,
    pub stats_every: u32,
    pub soft: bool,
    pub abc_dropout: f64,
    pub score_every: u32,
    pub score_window: u32,
    pub rank: u32,
    pub alpha: f32,
    pub lr: f32,
    pub wd: f32,
    pub steps: u32,
    #[serde(skip_serializing_if = "pause_disabled")]
    pub pause_at: u32,
    pub save_every: u32,
    pub warmup: u32,
    pub target: Target,
    pub window: Option<u32>,
    pub accum: u32,
    pub chunk: u32,
    pub depth: u32,
    pub plan_lm: bool,
    pub plan_depth: u32,
    pub no_bass_patch: bool,
    pub seed: u64,
    pub caption_filter: String,
}

fn pause_disabled(step: &u32) -> bool {
    *step == 0
}

impl Default for Settings {
    fn default() -> Self {
        // HOT-Step 60b27f5c, flash-{lm,dit}-train-run.h.
        Self {
            holdout: 3,
            adapter_type: AdapterType::Lora,
            lokr_dim: 0,
            lokr_factor: 8,
            stats_every: 0,
            soft: false,
            abc_dropout: 0.5,
            score_every: 5,
            score_window: 256,
            rank: 16,
            alpha: 16.,
            lr: 1e-4,
            wd: 0.,
            steps: 2000,
            pause_at: 0,
            save_every: 250,
            warmup: 50,
            target: Target::Lm,
            window: None,
            accum: 1,
            chunk: 1024,
            depth: 2,
            plan_lm: false,
            plan_depth: 2,
            no_bass_patch: false,
            seed: 1,
            caption_filter: String::new(),
        }
    }
}

#[derive(Deserialize)]
struct Entry {
    id: String,
    tokens: String,
    n_tokens: Option<usize>,
    #[serde(default)]
    latents: String,
    caption: String,
    #[serde(default)]
    seconds_requested: f64,
    #[serde(default)]
    topk_ids: serde_json::Value,
    #[serde(default)]
    topk_probs: serde_json::Value,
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

    fn lokr_dimension(&self) -> u32 {
        if self.lokr_dim == 0 { self.rank } else { self.lokr_dim }
    }

    fn validate(&self, source: Source) -> Result<()> {
        let defaults = Self::default();
        ensure!(
            self.pause_at == 0 || source == Source::Recordings,
            "Flash pause requires recordings"
        );
        ensure!(
            self.pause_at == 0 || self.pause_at < self.steps,
            "Flash pause step must be below the training step limit"
        );
        ensure!(
            self.pause_at == 0 || self.steps < i32::MAX as u32,
            "Flash training with a planned pause requires a resumable step limit below 2147483647"
        );
        ensure!(
            !self.plan_lm || source == Source::Recordings,
            "Flash LM planning requires recordings"
        );
        ensure!(
            (1..=3).contains(&self.plan_depth),
            "Flash plan depth must be 1, 2 or 3"
        );
        ensure!(
            self.plan_lm || self.plan_depth == defaults.plan_depth,
            "Custom Flash plan depth requires LM planning"
        );
        ensure!(
            !self.no_bass_patch || (source == Source::Recordings && self.target == Target::Dit),
            "Disabling the MS2 bass patch requires Flash DiT training on recordings"
        );
        ensure!(
            (source == Source::Recordings && self.target == Target::Lm)
                || (!self.soft && self.abc_dropout == defaults.abc_dropout
                    && self.score_every == defaults.score_every
                    && self.score_window == defaults.score_window),
            "Flash soft labels and ABC training require LM training on recordings"
        );
        ensure!(
            (0.0..=1.0).contains(&self.abc_dropout)
                && (self.score_every == 0 || self.score_every >= 2)
                && self.score_window >= 2,
            "Invalid Flash ABC dropout, score interval or score window"
        );
        ensure!(
            source == Source::Recordings
                || (self.adapter_type == AdapterType::Lora && self.stats_every == 0),
            "Flash adapter selection and statistics require recordings"
        );
        if self.adapter_type == AdapterType::Lokr {
            ensure!(
                (1..=65536).contains(&self.lokr_dimension())
                    && matches!(self.lokr_factor, -1 | 1..=65536),
                "Invalid Flash LoKr dimension or factor"
            );
        } else {
            ensure!(
                self.lokr_dim == 0 && self.lokr_factor == 8,
                "Flash LoKr settings require a LoKr adapter"
            );
        }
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
            self.stats_every,
            self.score_every,
            self.score_window,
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
        self.check_corpus_for(folder, Source::Prompts)
    }

    fn check_corpus_for(&self, folder: &Path, source: Source) -> Result<usize> {
        self.validate(source)?;
        let recordings = source == Source::Recordings;
        if recordings {
            ensure!(fs::symlink_metadata(folder)?.is_dir(), "Expected a Flash recording corpus directory");
        }
        let root = folder.canonicalize()?;
        let path = root
            .join("manifest.jsonl")
            .canonicalize()
            .context("Select a flash-corpus folder with manifest.jsonl")?;
        ensure!(path.starts_with(&root), "Flash manifest outside the corpus");
        if recordings {
            ensure!(path == root.join("manifest.jsonl"), "Unexpected Flash recording manifest");
        }
        let mut ids = HashSet::new();
        for (index, line) in BufReader::new(fs::File::open(path)?).lines().enumerate() {
            let line = line?;
            if line.trim().is_empty() {
                ensure!(!recordings, "Empty Flash recording row {}", index + 1);
                continue;
            }
            // Serde also accepts positional arrays for structs; recordings require named fields.
            ensure!(
                !recordings || line.trim_start().starts_with('{'),
                "Expected a Flash recording object at row {}", index + 1
            );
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
                ensure!(!recordings, "Unexpected Flash recording at row {}", index + 1);
                continue;
            }
            let tokens = root
                .join(&row.tokens)
                .canonicalize()
                .with_context(|| row.tokens.clone())?;
            ensure!(tokens.starts_with(&root), "Flash tokens outside the corpus");
            if recordings {
                ensure!(tokens == root.join(&row.tokens), "Unexpected Flash recording token path");
            }
            let n = token_count(&tokens).with_context(|| row.id.clone())?;
            if recordings {
                ensure!(row.n_tokens == Some(n), "Missing or incorrect Flash token count at row {}", index + 1);
                if self.soft {
                    soft::check(&root, &row, n)
                        .with_context(|| format!("Invalid Flash soft labels at row {}", index + 1))?;
                }
            }
            if self.target == Target::Dit {
                ensure!(n >= 8 && row.latents == format!("latents/{}.npy", row.id),
                    "Missing or invalid Flash latents for {}", row.id);
                let file = root.join(&row.latents).canonicalize()?;
                ensure!(file.starts_with(&root), "Latents outside the corpus");
                if recordings {
                    ensure!(file == root.join(&row.latents), "Unexpected Flash recording latent path");
                }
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
        source: Source,
        trigger: &str,
    ) -> Result<TrainingStage> {
        ensure!(
            !output.try_exists()?,
            "Flash training needs a new output folder"
        );
        self.training_stage(lm, dit, corpus, output, expected, source, trigger)
    }

    fn training_stage(
        &self,
        lm: &Path,
        dit: &Path,
        corpus: &Path,
        output: &Path,
        expected: usize,
        source: Source,
        trigger: &str,
    ) -> Result<TrainingStage> {
        ensure!(!trigger.contains('\0'), "Invalid Flash trigger");
        let trigger = trigger.trim();
        ensure!(source == Source::Recordings || trigger.is_empty(), "Flash triggers require recordings");
        ensure!(
            self.check_corpus_for(corpus, source)? == expected,
            "Flash did not prepare the entire corpus"
        );
        ensure!(lm.is_file(), "Install the Flash language model first");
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
        if source == Source::Recordings {
            if self.pause_at != 0 {
                args.extend(["--pause-at".into(), self.pause_at.to_string().into()]);
            }
            let kind = match self.adapter_type {
                AdapterType::Lora => "lora",
                AdapterType::Dora => "dora",
                AdapterType::Lokr => "lokr",
            };
            args.extend(["--adapter-type".into(), kind.into()]);
            if self.adapter_type == AdapterType::Lokr {
                args.extend([
                    "--lokr-dim".into(), self.lokr_dimension().to_string().into(),
                    "--lokr-factor".into(), self.lokr_factor.to_string().into(),
                ]);
            }
            if self.stats_every != 0 {
                args.extend(["--stats-every".into(), self.stats_every.to_string().into()]);
            }
            if !trigger.is_empty() {
                args.extend(["--trigger".into(), trigger.into()]);
            }
            if self.target == Target::Lm {
                let defaults = Self::default();
                if self.soft {
                    args.push("--soft".into());
                }
                if self.abc_dropout != defaults.abc_dropout {
                    args.extend(["--abc-dropout".into(), self.abc_dropout.to_string().into()]);
                }
                if self.score_every != defaults.score_every {
                    args.extend(["--score-every".into(), self.score_every.to_string().into()]);
                }
                if self.score_window != defaults.score_window {
                    args.extend(["--score-window".into(), self.score_window.to_string().into()]);
                }
            }
        }
        Ok(TrainingStage {
            id: self.stage_id(),
            args,
        })
    }
}

pub(super) const CORPUS: &str = "flash-corpus";
pub(super) const PREPARE: &str = "flash-prepare";
const LATENT_ENCODER: &str = "flash-latent-encoder-ms2-f16";
pub(super) const TRAIN: &str = "flash-lm-train";
pub(super) const DIT_TRAIN: &str = "flash-dit-train";

pub(super) fn corpus_program(trainer: &Path) -> PathBuf {
    trainer.with_file_name(format!("flash-corpus{}", std::env::consts::EXE_SUFFIX))
}

pub(super) fn companion_program(trainer: &Path, stage: &str) -> Option<PathBuf> {
    (stage == CORPUS).then(|| corpus_program(trainer))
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

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase", try_from = "String")]
enum Source {
    #[default]
    Prompts,
    Recordings,
}

impl TryFrom<String> for Source {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        match value.as_str() {
            "prompts" => Ok(Self::Prompts),
            "recordings" => Ok(Self::Recordings),
            _ => Err("Unknown Flash training source"),
        }
    }
}

impl Source {
    fn is_prompts(&self) -> bool {
        *self == Self::Prompts
    }

    fn public_error(self, error: anyhow::Error, message: &'static str) -> anyhow::Error {
        // Native diagnostics can include absolute recording and model paths.
        match self {
            Self::Recordings => anyhow::Error::msg(message),
            Self::Prompts => error,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunSettings {
    profile: String,
    settings: Settings,
    #[serde(default, skip_serializing_if = "Source::is_prompts")]
    source: Source,
}

impl RunSettings {
    pub(crate) fn uses_recordings(&self) -> bool {
        self.source == Source::Recordings
    }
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

impl Start {
    fn validate_source(&self) -> Result<()> {
        ensure!(
            self.generate_from_prompts == self.flash.source.is_prompts(),
            "Confirm prompt generation or explicitly select Flash recordings without generation."
        );
        self.flash.settings.validate(self.flash.source)
    }
}

pub(super) fn recording_stage(
    flash: Option<&RunSettings>,
    identity: Option<&super::TrainerIdentity>,
    stage: &TrainingStage,
) -> Result<bool> {
    let recording_tools = identity.is_some_and(|trainer| trainer.id == pack::TRAINER_ID);
    let Some(run) = flash.filter(|run| run.uses_recordings()) else {
        ensure!(!recording_tools && stage.id != PREPARE, "Expected a Flash recording run");
        return Ok(false);
    };
    ensure!(
        recording_tools && identity.is_some_and(|trainer| trainer.generation.is_some()),
        "Flash recordings require the signed recording tools"
    );
    ensure!(
        (stage.id == PREPARE || stage.id == run.settings.stage_id())
            && stage.args.first().is_some_and(|arg| arg == stage.id),
        "Unexpected Flash recording stage"
    );
    Ok(true)
}

enum Tools {
    Prompts(PathBuf, super::TrainerIdentity),
    Recordings(pack::Resolved),
}

fn prepare_stage(
    dir: &Path,
    settings: &Settings,
    tools: &pack::Resolved,
    lm: &Path,
    decoder: &Path,
) -> Result<TrainingStage> {
    settings.validate(Source::Recordings)?;
    let corpus = dir.join("corpus");
    ensure!(!corpus.try_exists()?, "Flash preparation needs a new corpus folder");
    let mut args = vec![
        PREPARE.into(),
        "--dataset".into(), dir.join("dataset.json").into_os_string(),
        "--out".into(), corpus.into_os_string(),
        "--mert".into(), tools.mert.as_os_str().to_owned(),
        "--head".into(), tools.head.as_os_str().to_owned(),
    ];
    if settings.plan_lm {
        args.extend([
            "--plan-lm".into(), lm.as_os_str().to_owned(),
            "--plan-depth".into(), settings.plan_depth.to_string().into(),
        ]);
    }
    if settings.target == Target::Dit {
        let encoder = tools.encoder.as_deref().context("Missing Flash latent encoder")?;
        let filename = format!("{LATENT_ENCODER}.gguf");
        ensure!(
            encoder.file_name() == Some(std::ffi::OsStr::new(&filename)),
            "Unexpected Flash latent encoder filename"
        );
        let models = encoder.parent().filter(|dir| !dir.as_os_str().is_empty())
            .context("Missing Flash latent encoder folder")?;
        let registry = dir.join("model-registry.json");
        serde_json::to_writer(fs::File::create_new(&registry)?, &serde_json::json!({
            "files": [{
                "id": LATENT_ENCODER, "role": "flash",
                "variant": "latent-encoder", "filename": filename
            }]
        }))?;
        args.extend([
            "--latent-encoder".into(), LATENT_ENCODER.into(),
            "--models".into(), models.as_os_str().to_owned(),
            "--model-registry".into(), registry.into_os_string(),
            "--decoder".into(), decoder.as_os_str().to_owned(),
        ]);
        if settings.no_bass_patch {
            args.push("--no-bass-patch".into());
        }
    }
    Ok(TrainingStage { id: PREPARE, args })
}

fn prompts(dataset: &Dataset, settings: &Settings) -> Result<(Vec<u8>, usize)> {
    settings.validate(Source::Prompts)?;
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
    settings.validate(Source::Recordings)?;
    ensure!(!dataset.trigger.contains('\0'), "Invalid Flash trigger");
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
    let source = input.flash.source;
    let result: Result<Run> = async {
        input.validate_source()?;
        crate::trainer_ready(&state).map_err(anyhow::Error::msg)?;
        let dl = state.hotstep_cover.clone();
        let profile = input.flash.profile.clone();
        let target = input.flash.settings.target;
        let models = tokio::task::spawn_blocking(move || {
            music_recipes::flash_training_models(&dl, &profile, target == Target::Dit)
        }).await?.map_err(|error| {
            source.public_error(error, "Check the selected Flash model set and its installation")
        })?;
        let _exclusive = state.engine_use.try_write().context("The local music engine is busy.")?;
        crate::no_song_rendering(&state).await.map_err(anyhow::Error::msg)?;
        let preparing = || state.prepare.lock().unwrap_or_else(|p| p.into_inner())
            .as_ref().is_some_and(|job| !job.finished);
        ensure!(!preparing(), "The training dataset is still being prepared.");
        let tools = match source {
            Source::Prompts => {
                ensure!(!crate::trainer_runtime_missing(&state), "Install the CUDA training runtime first.");
                let (trainer, identity) = state.training.flash_trainer()?;
                Tools::Prompts(trainer, identity)
            }
            Source::Recordings => {
                let training = state.training.clone();
                let resolved = tokio::task::spawn_blocking(move || pack::resolve(&training, target))
                    .await?.context("Install the verified Flash recording tools for this target")?;
                Tools::Recordings(resolved)
            }
        };
        let reserved = state.training.reserve_flash_dataset(&input, preparing).await?;
        state.ace_runtime.stop().await
            .map_err(|error| source.public_error(error.into(), "Cannot stop the local music engine"))?;
        state.minimax.stop().await;
        crate::evict_kept_models(&state, "before Flash training").await;
        let hooks = crate::card_hooks(&state).await;
        state.training.start_flash(reserved, input, models, tools, hooks, state.engine_runtime.library_dir())
            .map_err(|error| source.public_error(error, "Cannot start the Flash training run"))
    }.await;
    result
        .map(Json)
        .map_err(|error| {
            let message = if source.is_prompts() { format!("{error:#}") } else { error.to_string() };
            api_error(StatusCode::CONFLICT, message)
        })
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

struct ReservedDataset<'a> {
    active: tokio::sync::RwLockWriteGuard<'a, Option<Active>>,
    dataset: Dataset,
    data: Vec<u8>,
    expected: usize,
}

pub(crate) struct AdapterRuntime {
    trainer: PathBuf,
    identity: super::TrainerIdentity,
    build: CudaBuild,
}

impl AdapterRuntime {
    fn select(
        training: &Training,
        shared_cuda: Option<CudaBuild>,
        trainer_cuda: Option<CudaBuild>,
        cublas_missing: bool,
        catalogue: Result<pack::Catalogue>,
    ) -> Result<Self> {
        let build = trainer_cuda.context("Flash LoRA requires CUDA")?;
        ensure!(shared_cuda == Some(build), "Incompatible Flash LoRA CUDA build");
        ensure!(!cublas_missing, "Install the shared CUDA libraries for Flash LoRA");
        let (trainer, identity) = match catalogue.and_then(|pack| pack.adapter_trainer(training.downloader())) {
            Ok(pair) => pair,
            Err(error) => {
                let pair = training.flash_adapter_trainer()
                    .with_context(|| format!("Flash tools unavailable: {error}"))?;
                if cfg!(windows) && build == CudaBuild::Cuda12 {
                    ensure!(training.downloader().is_verified_install(super::cuda12_backend()),
                        "Install the HOT-Step CUDA 12 backend");
                }
                pair
            }
        };
        Ok(Self { trainer, identity, build })
    }

    pub(crate) fn for_plan(state: &AppState, shared_cuda: Option<CudaBuild>) -> Result<Self> {
        Self::select(
            &state.training, shared_cuda, crate::trainer_cuda_build(),
            crate::trainer_cublas_missing(state), pack::Catalogue::for_adapter(),
        )
    }

    fn signed(&self) -> bool {
        self.identity.id == pack::TRAINER_ID
    }

    fn executable(&self, training: &Training, dir: &Path) -> Result<PathBuf> {
        let mut exe = corpus_program(&self.trainer);
        if self.signed() {
            return Ok(exe);
        }
        let (trainer, identity) = training.flash_adapter_trainer()?;
        ensure!(trainer == self.trainer && identity.version == self.identity.version,
            "Flash trainer changed");
        if cfg!(windows) && self.build == CudaBuild::Cuda12 {
            let backend = super::cuda12_backend();
            let downloader = training.downloader();
            ensure!(downloader.is_verified_install(backend), "Install the HOT-Step CUDA 12 backend");
            exe = super::stage_cuda12_trainer(&exe, &downloader.picked_into(backend).join(backend.marker), dir)?;
        }
        music_core::process::runtime_beside(&exe);
        Ok(exe)
    }
}

fn in_flash_generation(program: &Path) -> bool {
    program.ancestors().skip(1).any(|dir| {
        let Some(name) = dir.file_name().and_then(|name| name.to_str()) else { return false };
        name.to_ascii_lowercase().strip_prefix("flash-training-")
            .is_some_and(|suffix| suffix.len() == 12 && suffix.bytes().all(|b| b.is_ascii_hexdigit()))
    })
}

impl Training {
    fn flash_adapter_trainer(&self) -> Result<(PathBuf, super::TrainerIdentity)> {
        let Some(local) = std::env::var_os("YUE_TRAIN_BIN") else {
            return self.flash_trainer();
        };
        let current = self.downloader().picked_into(&super::selected_pack()[0]);
        let previous = self.previous_trainer();
        let previous = previous.parent().context("Missing previous trainer directory")?;
        // An override must not bypass managed receipts, even through a directory alias.
        for program in [PathBuf::from(&local), corpus_program(Path::new(&local))] {
            let resolved = fs::canonicalize(&program)?;
            ensure!(!in_flash_generation(&program) && !in_flash_generation(&resolved),
                "Managed Flash tools require a verified generation");
            for managed in [current.as_path(), previous] {
                ensure!(!program.starts_with(managed)
                    && !(managed.try_exists()? && resolved.starts_with(fs::canonicalize(managed)?)),
                    "Remove YUE_TRAIN_BIN to use managed HOT-Step tools with a verified receipt");
            }
        }
        let (trainer, identity) = self.select_builtin_trainer(None, false, super::BuiltinPackage::Current)?;
        ensure!(trainer == Path::new(&local) && identity.version.starts_with("local-")
            && corpus_program(&trainer).is_file(), "Invalid local Flash trainer or missing flash-corpus");
        Ok((trainer, identity))
    }

    /// The stock HTTP endpoint ignores LoRA. Render one song with the author's
    /// companion binary, without starting a training job or retaining its corpus.
    pub(crate) async fn render_flash_adapter(
        self: &Arc<Self>,
        paths: &std::collections::BTreeMap<String, PathBuf>,
        file: &Path,
        body: serde_json::Value,
        libraries: PathBuf,
        runtime: AdapterRuntime,
    ) -> Result<(Vec<u8>, serde_json::Value)> {
        let gpu = crate::cached_engine_gpu().map_err(anyhow::Error::msg)?;
        let card = gpu.require_cuda()?;
        ensure!(crate::trainer_cuda_build() == Some(runtime.build), "Flash LoRA CUDA build changed");
        let work = tempfile::Builder::new().prefix("flash-render-").tempdir_in(&self.root)?;
        let training = self.clone();
        let source = file.to_owned();
        let (work, exe, file, dit) = tokio::task::spawn_blocking(move || {
            if runtime.signed() {
                pack::Catalogue::for_adapter()?.verify_adapter_generation(
                    training.downloader(), &runtime.trainer, &runtime.identity,
                )?;
            }
            let exe = runtime.executable(&training, work.path())?;
            let (file, dit) = music_recipes::adapter::prepare_for_render(source, work.path())?;
            Ok::<_, anyhow::Error>((work, exe, file, dit))
        }).await??;
        let dir = work.path();
        let prompt = adapter_prompt(&body, &file, dit)?;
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

    async fn reserve_flash_dataset(
        &self,
        input: &Start,
        preparing: impl FnOnce() -> bool,
    ) -> Result<ReservedDataset<'_>> {
        let active = self.active.write().await;
        ensure!(active.is_none(), "A training run is already going.");
        // Preparation could have started while the recording package was being verified.
        ensure!(!preparing(), "The training dataset is still being prepared.");
        let source = input.flash.source;
        let dataset = self.dataset(&input.dataset_id)
            .map_err(|error| source.public_error(error, "Cannot open the Flash dataset"))?;
        let (data, expected) = match source {
            Source::Prompts => prompts(&dataset, &input.flash.settings)?,
            Source::Recordings => {
                ensure!(dataset.id == input.dataset_id, "Unexpected Flash dataset identity");
                let dir = self.dataset_dir(&input.dataset_id)?;
                original_dataset(&dataset, &dir, &input.flash.settings)
                    .context("Check the original WAV files, song metadata and Flash settings")?
            }
        };
        Ok(ReservedDataset { active, dataset, data, expected })
    }

    fn save_flash_pause(&self, id: &str, target: Target, pause_at: u32) -> Result<()> {
        let dir = self.run_dir(id)?;
        ensure!(
            matches!(checkpoints::latest(&dir, target)?, Some((step, _)) if step == pause_at),
            "Missing Flash checkpoint pair at pause step {pause_at}"
        );
        let _edit = self.edits.lock().unwrap_or_else(|p| p.into_inner());
        let mut run = self.run(id)?;
        run.code = Some("flash_paused".into());
        self.save_run(&run)
    }

    fn start_flash(
        self: &Arc<Self>,
        reserved: ReservedDataset<'_>,
        input: Start,
        [lm, dit, decoder]: [PathBuf; 3],
        tools: Tools,
        card: CardHooks,
        libraries: PathBuf,
    ) -> Result<Run> {
        let ReservedDataset { mut active, dataset, data, expected } = reserved;
        let id = new_id();
        let dir = self.run_dir(&id)?;
        let corpus = dir.join("corpus");
        let output = dir.join("flash-output");
        let settings = input.flash.settings.clone();
        let source = input.flash.source;
        fs::create_dir_all(&dir)?;
        let (trainer, identity, first) = match tools {
            Tools::Prompts(trainer, identity) => {
                let prompt_path = dir.join("prompts.jsonl");
                fs::write(&prompt_path, data)?;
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
                (trainer, identity, render)
            }
            Tools::Recordings(resolved) => {
                let prepare = prepare_stage(&dir, &settings, &resolved, &lm, &decoder)?;
                fs::File::create_new(dir.join("dataset.json"))?.write_all(&data)?;
                (resolved.trainer, resolved.identity, prepare)
            }
        };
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
            trigger: match source {
                Source::Prompts => String::new(),
                Source::Recordings => dataset.trigger.trim().into(),
            },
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
            stage: Some(first.id.into()),
            stages: vec![first.id.into(), settings.stage_id().into()],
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
        let trigger = run.trigger.clone();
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
                if !training
                    .work(
                        &trainer,
                        Some(&libraries),
                        &dir,
                        &id,
                        vec![first],
                        cancel.clone(),
                    )
                    .await.map_err(|error| {
                        source.public_error(error, "Flash recording preparation failed; check the training log and installed tools")
                    })?
                {
                    return Ok(false);
                }
                let base = lm.clone();
                let target = output.clone();
                let steps = settings.steps;
                let pause_at = settings.pause_at;
                let train_target = settings.target;
                let stage = tokio::task::spawn_blocking(move || {
                    settings.stage(&base, &dit, &corpus, &target, expected, source, &trigger)
                })
                .await?.map_err(|error| {
                    source.public_error(error, "Flash recording corpus or training inputs failed validation")
                })?;
                if !training
                    .work(&trainer, Some(&libraries), &dir, &id, vec![stage], cancel)
                    .await.map_err(|error| {
                        source.public_error(error, "Flash training failed; check the training log and installed recording tools")
                    })?
                {
                    return Ok(false);
                }
                let key = id.clone();
                if pause_at != 0 {
                    let training = training.clone();
                    tokio::task::spawn_blocking(move || {
                        training.save_flash_pause(&key, train_target, pause_at)
                    })
                    .await?.map_err(|error| {
                        source.public_error(error, "Cannot verify or save the planned Flash pause")
                    })?;
                    return Ok(false);
                }
                let adapter = tokio::task::spawn_blocking(move || {
                    music_recipes::publish_flash_adapter(
                        &lm,
                        &output.join(format!("adapter-step{steps:06}.safetensors")),
                        &key,
                        train_target == Target::Dit,
                    )
                })
                .await?.map_err(|error| source.public_error(error, "Cannot publish the Flash recording adapter"))?;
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
    fn flash_pause_defaults_and_boundaries() -> Result<()> {
        use serde_json::json;
        let legacy: RunSettings = serde_json::from_value(json!({"profile":"flash","settings":{}}))?;
        assert_eq!(legacy.settings.pause_at, 0);
        legacy.settings.validate(Source::Prompts)?;
        assert!(serde_json::to_value(legacy)?["settings"].get("pause_at").is_none());
        for invalid in [json!(-1), json!(1.5), json!("1"), json!(null), json!(4294967296_u64)] {
            assert!(serde_json::from_value::<Settings>(json!({"pause_at":invalid})).is_err());
        }
        let max = i32::MAX as u32;
        for target in [Target::Lm, Target::Dit] {
            for (steps, pause_at, valid) in [
                (1, 0, true), (1, 1, false), (2, 1, true), (10, 9, true),
                (10, 10, false), (10, 11, false), (max - 1, max - 2, true),
                (max, 0, true), (max, 1, false), (max, max - 1, false),
                (max, max, false), (max + 1, max, false), (10, u32::MAX, false),
            ] {
                let settings: Settings = serde_json::from_value(json!({
                    "target":target, "steps":steps, "pause_at":pause_at
                }))?;
                assert_eq!(settings.validate(Source::Recordings).is_ok(), valid);
                assert_eq!(settings.validate(Source::Prompts).is_ok(), pause_at == 0);
                if valid && pause_at != 0 {
                    assert_eq!(serde_json::to_value(settings)?["pause_at"], pause_at);
                }
            }
        }
        Ok(())
    }

    #[test]
    fn flash_soft_defaults_and_saved_run() -> Result<()> {
        let mut saved: RunSettings = serde_json::from_str(
            r#"{"profile":"flash","source":"recordings","settings":{}}"#,
        )?;
        let settings = &mut saved.settings;
        assert!(!settings.soft);
        assert_eq!(settings.abc_dropout, 0.5);
        assert_eq!((settings.score_every, settings.score_window), (5, 256));
        settings.soft = true;
        settings.abc_dropout = 0.25;
        settings.score_every = 0;
        settings.score_window = 512;
        let expected = serde_json::to_value(&saved)?;
        let mut run = recording_run();
        run.flash_settings = Some(saved);
        let temp = tempfile::tempdir()?;
        let training = Training::new(temp.path(), "hotstep");
        training.save_run(&run)?;
        assert_eq!(serde_json::to_value(training.run(&run.id)?.flash_settings)?, expected);
        Ok(())
    }

    #[test]
    fn flash_soft_settings_boundaries_and_sources() -> Result<()> {
        use serde_json::json;
        let (dir, dataset, defaults) = recordings();
        for value in [
            json!({"soft":1}), json!({"abc_dropout":"0"}), json!({"score_every":-1}),
            json!({"score_window":2.5}),
        ] {
            assert!(serde_json::from_value::<Settings>(value).is_err());
        }
        for dropout in [-0.01, 1.01, f64::NAN, f64::INFINITY] {
            let settings = Settings { abc_dropout: dropout, ..defaults.clone() };
            assert!(original_dataset(&dataset, dir.path(), &settings).is_err());
        }
        let max = i32::MAX as u32;
        for (score_every, score_window) in [(1, 2), (max + 1, 2), (2, 0), (2, 1), (2, max + 1)] {
            let settings = Settings { score_every, score_window, ..defaults.clone() };
            assert!(original_dataset(&dataset, dir.path(), &settings).is_err());
        }
        for value in [
            json!({"soft":true}), json!({"abc_dropout":0}), json!({"abc_dropout":1}),
            json!({"score_every":0}), json!({"score_every":2}), json!({"score_every":max}),
            json!({"score_window":2}), json!({"score_window":max}),
        ] {
            let mut settings = Settings { holdout: 0, ..serde_json::from_value::<Settings>(value)? };
            original_dataset(&dataset, dir.path(), &settings)?;
            assert!(prompts(&dataset, &settings).is_err());
            settings.target = Target::Dit;
            assert!(original_dataset(&dataset, dir.path(), &settings).is_err());
            assert!(prompts(&dataset, &settings).is_err());
        }
        Ok(())
    }

    #[test]
    fn flash_soft_recording_lm_arguments_and_manifest() -> Result<()> {
        let folder = corpus(8, 1);
        let root = folder.path();
        let manifest = root.join("manifest.jsonl");
        let mut row: serde_json::Value = serde_json::from_slice(&fs::read(&manifest)?)?;
        row["n_tokens"] = 8.into();
        fs::write(&manifest, row.to_string())?;
        let stage = |settings: &Settings, source| {
            settings.stage(&manifest, &manifest, root, &root.join("out"), 1, source, "")
        };
        let mut settings = Settings { holdout: 0, window: Some(8), ..Settings::default() };
        let mut expected = stage(&settings, Source::Recordings)?.args;
        let mut dit = Settings { target: Target::Dit, ..settings.clone() };
        row["latents"] = "latents/a.npy".into();
        fs::write(&manifest, row.to_string())?;
        fs::create_dir(root.join("latents"))?;
        let header = "{'descr':'<f4','fortran_order':False,'shape':(8,128),}";
        fs::write(root.join("latents/a.npy"), npy(1, header, &[0; 8 * 512]))?;
        let mut dit_args = stage(&dit, Source::Prompts)?.args;
        dit_args.extend(["--adapter-type".into(), "lora".into()]);
        assert_eq!(stage(&dit, Source::Recordings)?.args, dit_args);
        dit.score_every = 0;
        assert!(stage(&dit, Source::Recordings).is_err());
        assert!(stage(&dit, Source::Prompts).is_err());
        settings.abc_dropout = 0.25;
        settings.score_every = 0;
        settings.score_window = 2;
        let score = ["--abc-dropout", "0.25", "--score-every", "0", "--score-window", "2"];
        let mut hard = expected.clone();
        hard.extend(score.map(std::ffi::OsString::from));
        assert_eq!(stage(&settings, Source::Recordings)?.args, hard);
        settings.soft = true;
        assert!(stage(&settings, Source::Recordings).is_err());
        fs::create_dir(root.join("topk"))?;
        for (key, suffix, dtype) in [("topk_ids", "ids", "i"), ("topk_probs", "probs", "f")] {
            let path = format!("topk/a.{suffix}.npy");
            let dict = format!("{{'descr': '<{dtype}4', 'fortran_order': False, 'shape': (8, 8), }}");
            let value = if dtype == "i" { 1u32.to_le_bytes() } else { 0.1f32.to_le_bytes() };
            fs::write(root.join(&path), npy(1, &dict, &value.repeat(64)))?;
            row[key] = path.into();
        }
        fs::write(&manifest, row.to_string())?;
        expected.push("--soft".into());
        expected.extend(score.map(std::ffi::OsString::from));
        assert_eq!(stage(&settings, Source::Recordings)?.args, expected);
        assert!(stage(&settings, Source::Prompts).is_err());
        for key in ["topk_ids", "topk_probs"] {
            for invalid in [serde_json::Value::Null, 1.into(), "topk/../topk/a.ids.npy".into()] {
                let mut bad = row.clone();
                bad[key] = invalid;
                fs::write(&manifest, bad.to_string())?;
                assert!(stage(&settings, Source::Recordings).is_err());
            }
        }
        settings.holdout = 1;
        fs::copy(root.join("tokens/a.npy"), root.join("tokens/b.npy"))?;
        let mut other = row.clone();
        other["id"] = "b".into();
        other["tokens"] = "tokens/b.npy".into();
        for rows in [format!("{row}\n{other}"), format!("{other}\n{row}")] {
            fs::write(&manifest, rows)?;
            assert!(settings.check_corpus_for(root, Source::Recordings).is_err());
            let hard = Settings { soft: false, ..settings.clone() };
            assert_eq!(hard.check_corpus_for(root, Source::Recordings)?, 2);
        }
        Ok(())
    }

    #[test]
    fn flash_kind_legacy_defaults_and_saved_run_round_trip() -> Result<()> {
        use serde_json::json;
        let mut request = json!({
            "dataset_id":"demo", "generate_from_prompts":false,
            "flash":{"profile":"flash","source":"recordings","settings":{"holdout":0}}
        });
        let legacy: Start = serde_json::from_value(request.clone())?;
        legacy.validate_source()?;
        let defaults = &legacy.flash.settings;
        assert_eq!(defaults.adapter_type, AdapterType::Lora);
        assert_eq!((defaults.lokr_dim, defaults.lokr_factor, defaults.stats_every), (0, 8, 0));
        request["flash"]["settings"] = json!({
            "adapter_type":"lokr", "lokr_dim":65536, "lokr_factor":-1, "stats_every":2147483647
        });
        let input: Start = serde_json::from_value(request.clone())?;
        input.validate_source()?;
        let mut run = recording_run();
        run.flash_settings = Some(input.flash);
        let temp = tempfile::tempdir()?;
        let training = Training::new(temp.path(), "hotstep");
        training.save_run(&run)?;
        let saved = training.run(&run.id)?.flash_settings.unwrap();
        assert!(saved.uses_recordings());
        let settings = serde_json::to_value(saved.settings)?;
        for key in ["adapter_type", "lokr_dim", "lokr_factor", "stats_every"] {
            assert_eq!(settings[key], request["flash"]["settings"][key]);
        }
        request["generate_from_prompts"] = json!(true);
        assert!(serde_json::from_value::<Start>(request.clone())?.validate_source().is_err());
        request["flash"]["source"] = json!("prompts");
        assert!(serde_json::from_value::<Start>(request)?.validate_source().is_err());
        Ok(())
    }

    #[test]
    fn flash_kind_rejects_invalid_settings_before_preparation() {
        use serde_json::json;
        let (dir, mut dataset, settings) = recordings();
        for invalid in [
            json!({"adapter_type":"LoRA"}), json!({"adapter_type":"unknown"}),
            json!({"adapter_type":{"lora":null}}), json!({"adapter_type":null}),
            json!({"trigger":"client"}), json!({"lokr_dim":-1}), json!({"stats_every":-1}),
            json!({"lokr_factor":"8"}), json!({"stats_every":1.5}),
        ] {
            assert!(serde_json::from_value::<Settings>(invalid).is_err());
        }
        for invalid in [
            json!({"lokr_dim":1}), json!({"lokr_factor":-1}),
            json!({"adapter_type":"dora","lokr_dim":1}),
            json!({"adapter_type":"dora","lokr_factor":1}),
            json!({"adapter_type":"lokr","lokr_dim":65537}),
            json!({"adapter_type":"lokr","lokr_factor":0}),
            json!({"adapter_type":"lokr","lokr_factor":-2}),
            json!({"adapter_type":"lokr","lokr_factor":65537}),
            json!({"stats_every":2147483648_u32}),
        ] {
            let invalid = Settings { holdout: 0, ..serde_json::from_value(invalid).unwrap() };
            assert!(original_dataset(&dataset, dir.path(), &invalid).is_err());
            assert!(prompts(&dataset, &invalid).is_err());
        }
        dataset.trigger = "мой\0звук".into();
        assert!(original_dataset(&dataset, dir.path(), &settings).is_err());
    }

    #[test]
    fn flash_kind_native_arguments_for_both_targets() -> Result<()> {
        let folder = corpus(512, 1);
        let root = folder.path();
        let manifest = root.join("manifest.jsonl");
        let mut row: serde_json::Value = serde_json::from_slice(&fs::read(&manifest)?)?;
        row["n_tokens"] = 512.into();
        row["latents"] = "latents/a.npy".into();
        fs::write(&manifest, row.to_string())?;
        fs::create_dir(root.join("latents"))?;
        let header = "{'descr':'<f4','fortran_order':False,'shape':(512,128),}";
        fs::write(root.join("latents/a.npy"), npy(1, header, &vec![0; 512 * 512]))?;
        for target in [Target::Lm, Target::Dit] {
            let stage = |settings: &Settings, source, trigger: &str| {
                settings.stage(&manifest, &manifest, root, &root.join("out"), 1, source, trigger)
            };
            let defaults = Settings { target, holdout: 0, ..Settings::default() };
            let legacy = stage(&defaults, Source::Prompts, "")?;
            assert!(!legacy.args.iter().any(|arg| matches!(arg.to_str(),
                Some("--adapter-type" | "--trigger" | "--lokr-dim" | "--lokr-factor" | "--stats-every")
            )));
            assert!(stage(&defaults, Source::Prompts, "звук").is_err());
            assert!(stage(&defaults, Source::Recordings, "a\0b").is_err());
            let lora = stage(&defaults, Source::Recordings, "  ")?;
            let mut expected = legacy.args.clone();
            expected.extend(["--adapter-type".into(), "lora".into()]);
            assert_eq!(lora.args, expected);
            let paused = Settings { pause_at: 17, ..defaults.clone() };
            let mut tools = recording_tools(root);
            tools.encoder = Some(root.join("flash-latent-encoder-ms2-f16.gguf"));
            let prepare = prepare_stage(root, &paused, &tools, &manifest, &manifest)?;
            assert!(!prepare.args.iter().any(|arg| arg == "--pause-at"));
            assert!(stage(&paused, Source::Prompts, "").is_err());
            let train = stage(&paused, Source::Recordings, "")?;
            assert_eq!(train.id, defaults.stage_id());
            assert_eq!(train.args.iter().filter(|arg| *arg == "--pause-at").count(), 1);
            assert!(train.args.windows(2).any(|args| args[0] == "--pause-at" && args[1] == "17"));
            assert!(train.args.windows(2).any(|args| args[0] == "--steps" && args[1] == "2000"));
            for (kind, dim, factor, stats, name) in [
                (AdapterType::Lora, 0, 8, 1, "lora"),
                (AdapterType::Dora, 0, 8, 0, "dora"),
                (AdapterType::Lokr, 0, -1, i32::MAX as u32, "lokr"),
                (AdapterType::Lokr, 1, 65536, 0, "lokr"),
                (AdapterType::Lokr, 65536, 1, 2, "lokr"),
            ] {
                let settings = Settings {
                    adapter_type: kind, lokr_dim: dim, lokr_factor: factor, stats_every: stats,
                    ..defaults.clone()
                };
                assert!(stage(&settings, Source::Prompts, "").is_err());
                let train = stage(&settings, Source::Recordings, "  Мой  звук  ")?;
                assert_eq!(train.id, legacy.id);
                let mut expected = legacy.args.clone();
                expected.extend(["--adapter-type".into(), name.into()]);
                if kind == AdapterType::Lokr {
                    let dimension = if dim == 0 { 16 } else { dim };
                    expected.extend([
                        "--lokr-dim".into(), dimension.to_string().into(),
                        "--lokr-factor".into(), factor.to_string().into(),
                    ]);
                }
                if stats != 0 {
                    expected.extend(["--stats-every".into(), stats.to_string().into()]);
                }
                expected.extend(["--trigger".into(), "Мой  звук".into()]);
                assert_eq!(train.args, expected);
            }
            let invalid = Settings { lokr_factor: 0, ..defaults };
            assert!(stage(&invalid, Source::Recordings, "").is_err());
        }
        Ok(())
    }

    #[test]
    fn recording_source_requires_an_explicit_consistent_choice() {
        use serde_json::json;
        let mut request = json!({
            "dataset_id": "demo", "flash": {"profile": "flash", "settings": {}},
            "generate_from_prompts": true
        });
        let parse = |value: &serde_json::Value| serde_json::from_value::<Start>(value.clone());
        let legacy = parse(&request).unwrap();
        legacy.validate_source().unwrap();
        assert_eq!(legacy.flash.source, Source::Prompts);
        assert!(serde_json::to_value(&legacy.flash).unwrap().get("source").is_none());
        request["generate_from_prompts"] = json!(false);
        assert!(parse(&request).unwrap().validate_source().is_err());
        request["flash"]["source"] = json!("recordings");
        let original = parse(&request).unwrap();
        original.validate_source().unwrap();
        assert_eq!(serde_json::to_value(&original.flash).unwrap()["source"], "recordings");
        let error = original.flash.source.public_error(
            anyhow::anyhow!("Cannot read /private/recording.wav"), "Flash preparation failed",
        );
        assert_eq!(format!("{error:#}"), "Flash preparation failed");
        request["generate_from_prompts"] = json!(true);
        assert!(parse(&request).unwrap().validate_source().is_err());
        for invalid in [json!(null), json!("unknown"), json!(""), json!(false), json!({"recordings":null})] {
            request["flash"]["source"] = invalid;
            assert!(parse(&request).is_err());
        }
        request.as_object_mut().unwrap().remove("generate_from_prompts");
        request["flash"]["source"] = json!("recordings");
        assert!(parse(&request).is_err());
        request["flash"].as_object_mut().unwrap().remove("source");
        assert!(parse(&request).is_err());
    }

    fn recording_tools(dir: &Path) -> pack::Resolved {
        pack::Resolved {
            trainer: dir.join(format!("music-train{}", std::env::consts::EXE_SUFFIX)),
            identity: crate::training::TrainerIdentity {
                id: pack::TRAINER_ID.into(),
                version: "1".into(),
                generation: Some("a".repeat(64)),
                optimizer_format: "flash-state-v1".into(),
                weights_revision: "ace-music-flash-v1".into(),
            },
            mert: dir.join("models/yue2-tok-f16.gguf"),
            head: dir.join("models/flash-training/flash-token-head-f16.gguf"),
            encoder: None,
        }
    }

    pub(super) fn recording_run() -> Run {
        Run {
            id: "flash-test".into(),
            engine: "hotstep".into(),
            dataset_id: "demo".into(),
            dataset_name: "Demo".into(),
            name: "Recordings".into(),
            trigger: String::new(),
            recipe: Default::default(),
            trainer: Some(recording_tools(Path::new("tools")).identity),
            training_base: None,
            status: RunStatus::Running,
            stage: Some(PREPARE.into()),
            stages: vec![PREPARE.into(), TRAIN.into()],
            steps: vec![],
            error: None,
            created_at: now(),
            finished_at: None,
            installed: vec![],
            continuations: vec![],
            output_adapter: None,
            hotstep_sa3_settings: None,
            hotstep_heartmula_settings: None,
            flash_settings: Some(RunSettings {
                profile: "flash".into(),
                settings: Settings { holdout: 0, ..Settings::default() },
                source: Source::Recordings,
            }),
            rvc_burn_settings: None,
            rvc_voice_id: None,
            install_error: None,
            code: None,
        }
    }

    #[test]
    fn recording_log_view_keeps_paths_private_even_in_device_and_stage_lines() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let training = Training::new(temp.path(), "hotstep");
        let mut run = recording_run();
        training.save_run(&run)?;
        let log = training.run_dir(&run.id)?.join("run.log");
        let raw = "==== flash-prepare\nfailed: C:\\private\\song.wav\n==== /private/model\n[Load] LM backend: /private/cuda\n";
        fs::write(&log, raw)?;
        assert_eq!(training.log_view(&run.id, 12), (vec!["==== flash-prepare".to_string()], None));
        assert_eq!(fs::read_to_string(&log)?, raw);
        run.status = RunStatus::Failed;
        training.save_run(&run)?;
        fs::write(&log, format!("{raw}==== flash-lm-train\n[Load] LM backend: CUDA0 (/private/model)\n"))?;
        assert_eq!(training.log_view(&run.id, 1), (vec!["==== flash-lm-train".to_string()], Some("CUDA0".to_string())));
        run.trainer = None;
        training.save_run(&run)?;
        assert_eq!(training.log_view(&run.id, 1).0, ["==== flash-lm-train"]);
        run.flash_settings.as_mut().unwrap().source = Source::Prompts;
        training.save_run(&run)?;
        assert_eq!(training.log_view(&run.id, 1).0, ["[Load] LM backend: CUDA0 (/private/model)"]);
        Ok(())
    }

    #[tokio::test]
    async fn preparation_started_during_verification_blocks_the_reserved_run() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let training = Training::new(temp.path(), "hotstep");
        let input = Start {
            dataset_id: "demo".into(),
            name: String::new(),
            flash: recording_run().flash_settings.unwrap(),
            generate_from_prompts: false,
        };
        let preparing = std::cell::Cell::new(false);
        let reader = training.active.read().await;
        let (reservation, ()) = tokio::join!(
            biased;
            training.reserve_flash_dataset(&input, || {
                assert!(training.active.try_read().is_err());
                preparing.get()
            }),
            async {
                preparing.set(true);
                drop(reader);
            }
        );
        let Err(error) = reservation else {
            panic!("Flash accepted a dataset while preparation was running");
        };
        assert_eq!(error.to_string(), "The training dataset is still being prepared.");
        assert!(training.active.try_read()?.is_none());
        Ok(())
    }

    #[tokio::test]
    async fn recording_reservation_reloads_the_dataset_and_excludes_late_deletion() -> Result<()> {
        let (temp, dataset, _) = recordings();
        let training = Training::new(temp.path(), "hotstep");
        training.save_dataset(&dataset)?;
        let dir = training.dataset_dir(&dataset.id)?;
        for item in &dataset.items {
            let file = Path::new("audio").join(&item.file);
            fs::copy(temp.path().join(&file), dir.join(&file))?;
        }
        let run = recording_run();
        let input = Start {
            dataset_id: dataset.id.clone(),
            name: String::new(),
            flash: run.flash_settings.clone().unwrap(),
            generate_from_prompts: false,
        };
        assert!(!training.dataset_in_use(&dataset.id).await);
        training.remove_item(&dataset.id, "one")?;
        let mut reserved = training.reserve_flash_dataset(&input, || false).await?;
        assert_eq!(reserved.expected, 1);
        assert_eq!(reserved.dataset.items[0].id, "two");
        assert!(training.remove_item(&dataset.id, "two").is_err());
        assert!(training.remove_dataset(&dataset.id).is_err());
        training.save_run(&run)?;
        *reserved.active = Some(Active { run_id: run.id, cancel: Default::default() });
        drop(reserved);
        let alias = dataset.id.to_ascii_uppercase();
        assert_eq!(training.dataset_in_use(&alias).await, cfg!(windows));
        #[cfg(windows)]
        {
            assert!(training.remove_item(&alias, "two").is_err());
            assert!(training.remove_dataset(&alias).is_err());
        }
        assert!(training.remove_item(&dataset.id, "two").is_err());
        assert!(training.remove_dataset(&dataset.id).is_err());
        assert!(dir.join("audio/пиано.wav").is_file());
        *training.active.write().await = None;
        training.remove_dataset(&dataset.id)?;
        assert!(training.reserve_flash_dataset(&input, || false).await.is_err());
        Ok(())
    }

    #[tokio::test]
    async fn cancelled_recording_stages_never_wait_for_verification_or_launch() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let training = Training::new(temp.path(), "hotstep");
        let mut run = recording_run();
        let dir = training.run_dir(&run.id)?;
        let tools = recording_tools(temp.path());
        for id in [PREPARE, TRAIN, DIT_TRAIN] {
            if id == DIT_TRAIN {
                run.flash_settings.as_mut().unwrap().settings.target = Target::Dit;
                run.stages[1] = DIT_TRAIN.into();
            }
            training.save_run(&run)?;
            let stage = TrainingStage { id, args: vec![id.into()] };
            let cancel = Arc::new(tokio::sync::Notify::new());
            cancel.notify_one();
            assert!(!training.work(&tools.trainer, None, &dir, &run.id, vec![stage], cancel).await?);
        }
        Ok(())
    }

    #[test]
    fn flash_prepare_legacy_defaults_and_saved_run_round_trip() -> Result<()> {
        let mut saved: RunSettings = serde_json::from_str(
            r#"{"profile":"flash","source":"recordings","settings":{}}"#,
        )?;
        let settings = &mut saved.settings;
        assert!(!settings.plan_lm && !settings.no_bass_patch);
        assert_eq!(settings.plan_depth, 2);
        settings.validate(Source::Prompts)?;
        settings.validate(Source::Recordings)?;

        settings.target = Target::Dit;
        settings.plan_lm = true;
        settings.plan_depth = 3;
        settings.no_bass_patch = true;
        settings.validate(Source::Recordings)?;
        let mut run = recording_run();
        run.flash_settings = Some(saved);
        let temp = tempfile::tempdir()?;
        let training = Training::new(temp.path(), "hotstep");
        training.save_run(&run)?;
        let restored = training.run(&run.id)?.flash_settings.unwrap().settings;
        assert!(restored.plan_lm && restored.no_bass_patch);
        assert_eq!(restored.plan_depth, 3);
        Ok(())
    }

    #[test]
    fn flash_prepare_rejects_invalid_depth_source_target_and_client_paths() {
        use serde_json::json;
        for invalid in [
            json!({"plan_lm":"model.gguf"}), json!({"plan_lm":1}),
            json!({"plan_depth":-1}), json!({"plan_depth":1.5}),
            json!({"no_bass_patch":"true"}), json!({"plan_lm_path":"model.gguf"}),
        ] {
            assert!(serde_json::from_value::<Settings>(invalid).is_err());
        }
        for target in [Target::Lm, Target::Dit] {
            let mut settings = Settings { target, ..Settings::default() };
            for depth in [0, 1, 3, 4, u32::MAX] {
                settings.plan_depth = depth;
                assert!(settings.validate(Source::Recordings).is_err());
                assert!(settings.validate(Source::Prompts).is_err());
            }
            settings.plan_lm = true;
            for depth in [0, 1, 2, 3, 4, u32::MAX] {
                settings.plan_depth = depth;
                assert_eq!(settings.validate(Source::Recordings).is_ok(), (1..=3).contains(&depth));
                assert!(settings.validate(Source::Prompts).is_err());
            }
            let bass = Settings { target, no_bass_patch: true, ..Settings::default() };
            assert_eq!(bass.validate(Source::Recordings).is_ok(), target == Target::Dit);
            assert!(bass.validate(Source::Prompts).is_err());
        }
    }

    #[test]
    fn flash_prepare_uses_selected_lm_and_independent_depth_only_for_preparation() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path();
        let tools = recording_tools(dir);
        let lm = dir.join("selected LM.gguf");
        let decoder = dir.join("decoder.gguf");
        fs::write(&lm, b"lm")?;
        let settings = Settings {
            depth: 1, holdout: 0, plan_lm: true, ..Settings::default()
        };
        let prepare = prepare_stage(dir, &settings, &tools, &lm, &decoder)?;
        let mut expected = prepare_stage(dir, &Settings::default(), &tools, &lm, &decoder)?.args;
        expected.extend([
            "--plan-lm".into(), lm.as_os_str().to_owned(),
            "--plan-depth".into(), "2".into(),
        ]);
        assert_eq!(prepare.args, expected);

        let folder = corpus(512, 1);
        let manifest = folder.path().join("manifest.jsonl");
        let mut row: serde_json::Value = serde_json::from_slice(&fs::read(&manifest)?)?;
        row["n_tokens"] = 512.into();
        fs::write(manifest, row.to_string())?;
        let train = settings.training_stage(
            &lm, &decoder, folder.path(), &dir.join("out"), 1, Source::Recordings, "",
        )?;
        assert!(train.args.windows(2).any(|pair| pair[0] == "--depth" && pair[1] == "1"));
        assert!(!train.args.iter().any(|arg| arg == "--plan-lm" || arg == "--plan-depth"));
        Ok(())
    }

    #[test]
    fn flash_prepare_dit_planning_and_ms2_bass_opt_out() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path();
        let mut tools = recording_tools(dir);
        tools.encoder = Some(dir.join("flash-latent-encoder-ms2-f16.gguf"));
        let lm = dir.join("selected LM.gguf");
        let decoder = dir.join("decoder.gguf");
        let settings = Settings {
            target: Target::Dit, plan_lm: true, plan_depth: 3, no_bass_patch: true,
            ..Settings::default()
        };
        let prepare = prepare_stage(dir, &settings, &tools, &lm, &decoder)?;
        assert!(prepare.args.windows(4).any(|args| {
            args[0] == "--plan-lm" && args[1] == lm.as_os_str()
                && args[2] == "--plan-depth" && args[3] == "3"
        }));
        assert!(prepare.args.windows(3).any(|args| {
            args[0] == "--decoder" && args[1] == decoder.as_os_str() && args[2] == "--no-bass-patch"
        }));
        Ok(())
    }

    #[test]
    fn preparation_uses_music_train_and_only_the_target_resources() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path().join("Мои записи");
        fs::create_dir(&dir)?;
        let mut tools = recording_tools(&dir);
        let model = dir.join("lm.gguf");
        let decoder = dir.join("decoder.gguf");
        let registry = dir.join("model-registry.json");
        let corpus = dir.join("corpus");
        let mut settings = Settings::default();
        let lm = prepare_stage(&dir, &settings, &tools, &model, &decoder)?;
        assert_eq!(lm.id, "flash-prepare");
        assert!(companion_program(&tools.trainer, lm.id).is_none());
        assert_eq!(companion_program(&tools.trainer, CORPUS), Some(corpus_program(&tools.trainer)));
        let mut expected = vec![
            "flash-prepare".into(),
            "--dataset".into(), dir.join("dataset.json").into_os_string(),
            "--out".into(), corpus.clone().into_os_string(),
            "--mert".into(), tools.mert.clone().into_os_string(),
            "--head".into(), tools.head.clone().into_os_string(),
        ];
        assert_eq!(lm.args, expected);
        assert!(!registry.exists() && !corpus.exists());
        settings.target = Target::Dit;
        assert!(prepare_stage(&dir, &settings, &tools, &model, &decoder).is_err());
        let models = dir.join("models/flash-training");
        tools.encoder = Some(models.join("unexpected.gguf"));
        assert!(prepare_stage(&dir, &settings, &tools, &model, &decoder).is_err());
        assert!(!registry.exists());
        tools.encoder = Some(models.join("flash-latent-encoder-ms2-f16.gguf"));
        let dit = prepare_stage(&dir, &settings, &tools, &model, &decoder)?;
        assert_eq!(dit.id, "flash-prepare");
        assert!(companion_program(&tools.trainer, dit.id).is_none());
        expected.extend([
            "--latent-encoder".into(), "flash-latent-encoder-ms2-f16".into(),
            "--models".into(), models.into_os_string(),
            "--model-registry".into(), registry.clone().into_os_string(),
            "--decoder".into(), decoder.clone().into_os_string(),
        ]);
        assert_eq!(dit.args, expected);
        assert!(!corpus.exists());
        let contents: serde_json::Value = serde_json::from_slice(&fs::read(&registry)?)?;
        assert_eq!(contents, serde_json::json!({"files":[{
            "id":"flash-latent-encoder-ms2-f16","role":"flash","variant":"latent-encoder",
            "filename":"flash-latent-encoder-ms2-f16.gguf"
        }]}));
        assert!(prepare_stage(&dir, &settings, &tools, &model, &decoder).is_err());
        fs::create_dir(&corpus)?;
        settings.target = Target::Lm;
        assert!(prepare_stage(&dir, &settings, &tools, &model, &decoder).is_err());
        Ok(())
    }

    #[test]
    fn recording_generation_is_bound_to_source_target_and_subcommand() -> Result<()> {
        let mut tools = recording_tools(Path::new("tools"));
        let mut run = RunSettings {
            profile: "flash".into(), settings: Settings::default(), source: Source::Recordings,
        };
        let stage = |id: &'static str, command: &str| TrainingStage {
            id, args: vec![command.into()],
        };
        let prepare = stage(PREPARE, PREPARE);
        let lm = stage(TRAIN, TRAIN);
        let dit = stage(DIT_TRAIN, DIT_TRAIN);
        let identity = Some(&tools.identity);
        assert!(recording_stage(Some(&run), identity, &prepare)?);
        assert!(recording_stage(Some(&run), identity, &lm)?);
        assert!(recording_stage(Some(&run), identity, &dit).is_err());
        assert!(companion_program(&tools.trainer, lm.id).is_none());
        assert!(companion_program(&tools.trainer, dit.id).is_none());
        run.settings.target = Target::Dit;
        assert!(recording_stage(Some(&run), identity, &dit)?);
        for invalid in [
            lm, stage(CORPUS, CORPUS), stage("other", "other"),
            stage(PREPARE, DIT_TRAIN), stage(DIT_TRAIN, PREPARE),
            TrainingStage { id: PREPARE, args: vec![] },
        ] {
            assert!(recording_stage(Some(&run), identity, &invalid).is_err());
        }
        assert!(recording_stage(None, identity, &prepare).is_err());
        assert!(recording_stage(Some(&run), None, &prepare).is_err());
        run.source = Source::Prompts;
        assert!(recording_stage(Some(&run), identity, &dit).is_err());
        assert!(!recording_stage(Some(&run), None, &stage(CORPUS, "--lm"))?);
        assert!(recording_stage(Some(&run), None, &prepare).is_err());
        run.source = Source::Recordings;
        tools.identity.generation = None;
        assert!(recording_stage(Some(&run), Some(&tools.identity), &prepare).is_err());
        tools.identity.id = "other".into();
        tools.identity.generation = Some("b".repeat(64));
        assert!(recording_stage(Some(&run), Some(&tools.identity), &dit).is_err());
        Ok(())
    }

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

    pub(super) fn npy(version: u8, dict: &str, payload: &[u8]) -> Vec<u8> {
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

    pub(super) fn corpus(count: usize, last: u32) -> tempfile::TempDir {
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
    fn recording_manifest_must_match_every_sample_and_actual_token_array() -> Result<()> {
        let folder = corpus(512, 1);
        let root = folder.path();
        let manifest = root.join("manifest.jsonl");
        let settings = Settings {
            caption_filter: "jazz".into(), holdout: 0, ..Settings::default()
        };
        let stage = |expected| {
            settings.stage(&manifest, &manifest, root, &root.join("out"), expected, Source::Recordings, "")
        };
        assert_eq!(settings.check_corpus(root)?, 1);
        assert!(stage(1).is_err());
        let mut row: serde_json::Value = serde_json::from_slice(&fs::read(&manifest)?)?;
        fs::write(&manifest, r#"["a","tokens/a.npy",512,"","jazz",120]"#)?;
        assert!(stage(1).is_err());
        for invalid in [serde_json::json!(null), serde_json::json!("512"), 511.into(), 513.into()] {
            row["n_tokens"] = invalid;
            fs::write(&manifest, row.to_string())?;
            assert!(stage(1).is_err());
        }
        row["n_tokens"] = 512.into();
        fs::write(&manifest, format!("  {row}\n"))?;
        assert_eq!(stage(1)?.id, TRAIN);
        assert!(stage(2).is_err());
        let mut extra = row.clone();
        extra["caption"] = "other".into();
        extra["id"] = "b".into();
        extra["tokens"] = "tokens/b.npy".into();
        fs::write(&manifest, format!("{row}\n{extra}"))?;
        assert_eq!(settings.check_corpus(root)?, 1);
        assert!(stage(1).is_err());
        fs::copy(root.join("tokens/a.npy"), root.join("tokens/b.npy"))?;
        assert!(stage(1).is_err());
        extra["caption"] = "jazz".into();
        fs::write(&manifest, format!("{row}\n{extra}"))?;
        assert!(stage(1).is_err());
        assert_eq!(stage(2)?.id, TRAIN);
        for invalid in ["", "{", &row.to_string()] {
            fs::write(&manifest, format!("{row}\n{invalid}\n"))?;
            assert!(stage(1).is_err());
        }
        row["tokens"] = "tokens/../tokens/a.npy".into();
        fs::write(&manifest, row.to_string())?;
        assert!(stage(1).is_err());
        Ok(())
    }

    #[test]
    #[cfg(unix)]
    fn recording_manifest_cannot_redirect_tokens_to_another_subfolder() -> Result<()> {
        let folder = corpus(512, 1);
        let root = folder.path();
        let manifest = root.join("manifest.jsonl");
        let mut row: serde_json::Value = serde_json::from_slice(&fs::read(&manifest)?)?;
        row["n_tokens"] = 512.into();
        fs::write(&manifest, row.to_string())?;
        fs::rename(root.join("tokens"), root.join("other"))?;
        std::os::unix::fs::symlink(root.join("other"), root.join("tokens"))?;
        let settings = Settings { holdout: 0, ..Settings::default() };
        assert!(settings.check_corpus_for(root, Source::Recordings).is_err());
        Ok(())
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
        let stage = settings.stage(&path, &latent, root, &root.join("out"), 1, Source::Prompts, "").unwrap();
        assert_eq!(stage.id, DIT_TRAIN);
        assert!(stage.args.windows(2).any(|p| p[0] == "--window" && p[1] == "768"));
        assert!(stage.args.windows(2).any(|p| p[0] == "--accum" && p[1] == "1"));
        assert!(!stage.args.iter().any(|a| a == "--chunk" || a == "--holdout" || a == "--depth"));
        assert!(settings.check_corpus_for(root, Source::Recordings).is_err());
        let mut recording: serde_json::Value = serde_json::from_str(row).unwrap();
        recording["n_tokens"] = 16.into();
        fs::write(&path, recording.to_string()).unwrap();
        assert_eq!(settings.check_corpus_for(root, Source::Recordings).unwrap(), 1);
        bytes.pop();
        fs::write(latent, bytes).unwrap();
        assert!(settings.check_corpus(root).is_err());
        assert!(settings.check_corpus_for(root, Source::Recordings).is_err());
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
        assert!(settings.stage(&file, &file, root, &output, 2, Source::Prompts, "").is_err());
        let stage = settings.stage(&file, &file, root, &output, 1, Source::Prompts, "").unwrap();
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
        assert!(settings.stage(&file, &file, root, &output, 1, Source::Prompts, "").is_err());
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
