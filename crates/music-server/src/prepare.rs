//! Dataset preparation as one job on the server: the vocals separated, the
//! lyrics recognised and laid out, every song described by ear, and, when
//! asked, the training run started after. Each model loads once for the whole
//! batch and is let go when its stage ends, so the next one has the card:
//! the lyrics databases, then the separator and the recogniser for what they
//! do not know, then MOSS with the small tempo model beside it, then
//! the assistant for all the writing.
//! A single song is the same job with one item.
//!
//! Every song keeps where it stands - lyrics wanted, found or done; style
//! wanted, heard or done - and the job itself is kept on disk, so a restart
//! picks it up and each song does only what it still lacks.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use anyhow::Context;
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Serialize};

use crate::{api_error, assistant, audio_facts, listen, lyrics_db, lyrics_sync, training, ApiError, AppState};

/// Which songs a step is done for.
#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Fill {
    /// Not at all.
    None,
    /// Only where the field is empty; what the user wrote stays.
    #[default]
    Missing,
    /// Every chosen song, written over.
    All,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TrainAfter {
    #[serde(default)]
    pub name: String,
    pub recipe: training::Recipe,
    #[serde(default)]
    pub base_id: Option<String>,
    #[serde(default)]
    pub trainer_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PrepareRequest {
    /// Resume the last failed preparation without resetting work it already saved.
    #[serde(default)]
    pub retry: bool,
    /// The songs to prepare; all of the dataset's when absent.
    #[serde(default)]
    pub items: Option<Vec<String>>,
    #[serde(default)]
    pub lyrics: Fill,
    /// Look up missing lyrics without separating vocals or using a recogniser.
    #[serde(default)]
    pub skip_asr: bool,
    #[serde(default)]
    pub style: Fill,
    /// The language sung, when the user knows it.
    #[serde(default)]
    pub language: Option<String>,
    /// Start this run once every song is ready.
    #[serde(default)]
    pub train: Option<TrainAfter>,
    /// Who lays the lyrics out and writes the styles: the studio's assistant,
    /// or an agent connected over MCP, which finds the songs left `found` and
    /// `heard` with everything it needs and writes them itself.
    #[serde(default)]
    pub writer: Writer,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Writer {
    #[default]
    Studio,
    Agent,
}

#[derive(Debug, Clone, Serialize)]
pub struct Failure {
    pub item: String,
    pub step: &'static str,
    pub error: String,
}

/// The job as kept on disk: which songs, which steps. "Again" was turned
/// into song states when it started, so resuming it redoes nothing.
#[derive(Debug, Clone, Deserialize, Serialize)]
struct Job {
    dataset: String,
    items: Option<Vec<String>>,
    lyrics: bool,
    #[serde(default)]
    skip_asr: bool,
    style: bool,
    language: Option<String>,
    #[serde(default)]
    language_resolved: bool,
    train: Option<TrainAfter>,
    #[serde(default)]
    writer: Writer,
}

/// What the job is doing, for the training page to show.
#[derive(Debug, Clone, Serialize)]
pub struct PrepareStatus {
    pub dataset: String,
    /// The stages at work now, the latest last.
    pub stages: Vec<StageStatus>,
    /// Songs still to be touched by any stage.
    pub pending: Vec<String>,
    pub failures: Vec<Failure>,
    /// Why a whole step was left out, as a message key the page translates.
    pub notices: Vec<&'static str>,
    pub finished: bool,
    pub cancelled: bool,
    /// The run started after, when one was asked for.
    pub run: Option<String>,
    /// What the captioner said about the device it ran on.
    pub device: Option<String>,
    /// A run starts once every song is ready.
    pub train_after: bool,
    #[serde(skip)]
    retry: Option<Job>,
}

impl PrepareStatus {
    fn new(job: &Job) -> Self {
        Self {
            dataset: job.dataset.clone(),
            stages: Vec::new(),
            pending: Vec::new(),
            failures: Vec::new(),
            notices: Vec::new(),
            finished: false,
            cancelled: false,
            run: None,
            device: None,
            train_after: job.train.is_some(),
            retry: None,
        }
    }
}

/// One stage at work: lookup, vocals, lyrics, listen, writing, training.
#[derive(Debug, Clone, Serialize)]
pub struct StageStatus {
    pub name: &'static str,
    pub done: usize,
    pub total: usize,
    /// The song the stage works on now.
    pub current: Option<String>,
    /// The songs of the stage, in the order it takes them.
    #[serde(skip)]
    order: Vec<String>,
}

pub type Shared = Arc<Mutex<Option<PrepareStatus>>>;
/// The run to start after, changeable while the job works.
pub type TrainSlot = Arc<Mutex<Option<TrainAfter>>>;

fn update(shared: &Shared, change: impl FnOnce(&mut PrepareStatus)) {
    if let Some(status) = shared.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_mut() {
        change(status);
    }
}

fn stage(shared: &Shared, name: &'static str, order: Vec<String>) {
    update(shared, |status| {
        status.stages.retain(|stage| stage.name != name);
        status.stages.push(StageStatus { name, done: 0, total: order.len(), current: order.first().cloned(), order });
    });
}

/// `done` songs of the stage finished; the next one is the current.
fn progress(shared: &Shared, name: &'static str, done: impl FnOnce(usize) -> usize) {
    update(shared, |status| {
        if let Some(stage) = status.stages.iter_mut().find(|stage| stage.name == name) {
            stage.done = done(stage.done).min(stage.total);
            stage.current = stage.order.get(stage.done).cloned();
        }
    });
}

fn end_stage(shared: &Shared, name: &'static str) {
    update(shared, |status| status.stages.retain(|stage| stage.name != name));
}

/// Stores what a step made of a song; a song deleted meanwhile fails alone
/// and the job goes on with the others.
fn store(training: &training::Training, shared: &Shared, dataset: &str, item: &str, step: &'static str, patch: training::ItemPatch) {
    if let Err(error) = training.update_item(dataset, item, patch) {
        fail(shared, item, step, format!("{error:#}"));
    }
}

fn fail(shared: &Shared, item: &str, step: &'static str, error: impl std::fmt::Display) {
    let error = error.to_string();
    update(shared, |status| status.failures.push(Failure { item: item.into(), step, error }));
}

pub async fn start(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(request): Json<PrepareRequest>,
) -> Result<Json<PrepareStatus>, (StatusCode, Json<ApiError>)> {
    if state.training.active_run().await.is_some() {
        return Err(api_error(StatusCode::CONFLICT, "a LoRA is training on the card; prepare songs once it finishes".into()));
    }
    let mut current = state.prepare.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if current.as_ref().is_some_and(|running| !running.finished) {
        return Err(api_error(StatusCode::CONFLICT, "songs are already being prepared; wait for them or stop it".into()));
    }
    if request.retry {
        let job = current.as_ref()
            .filter(|status| status.dataset == id && status.finished)
            .and_then(|status| status.retry.clone())
            .ok_or_else(|| api_error(StatusCode::CONFLICT, "this dataset has no failed preparation to retry".into()))?;
        return Ok(Json(launch(&state, &mut current, job).map_err(crate::training_error)?));
    }
    // the agent writes after the preparation, so training cannot follow it
    if request.writer == Writer::Agent && request.train.is_some() {
        return Err(api_error(StatusCode::BAD_REQUEST, "with writer agent the songs are written after the preparation; start the training once they are, not with train".into()));
    }
    let dataset = state.training.dataset(&id).map_err(crate::training_error)?;
    let chosen: Vec<String> = dataset.items.iter().filter(|item| request.items.as_ref().is_none_or(|ids| ids.contains(&item.id))).map(|item| item.id.clone()).collect();
    if chosen.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "no songs to prepare".into()));
    }
    // "again" sends the songs back to the start of the step
    state.training.reset_states(&id, &chosen, request.lyrics == Fill::All && !request.skip_asr, request.style == Fill::All).map_err(crate::training_error)?;
    let job = Job {
        dataset: id,
        items: request.items,
        lyrics: request.lyrics != Fill::None,
        skip_asr: request.skip_asr,
        style: request.style != Fill::None,
        language: request.language,
        language_resolved: false,
        train: request.train,
        writer: request.writer,
    };
    Ok(Json(launch(&state, &mut current, job).map_err(crate::training_error)?))
}

/// Picks up the preparation a restart cut off, if there was one.
pub fn resume(state: &AppState) {
    let path = state.training.prepare_job_path();
    let Ok(bytes) = std::fs::read(&path) else { return };
    match serde_json::from_slice::<Job>(&bytes) {
        Ok(job) => {
            eprintln!("[OK] resuming the preparation of dataset {}", job.dataset);
            let mut current = state.prepare.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Err(error) = launch(state, &mut current, job) {
                eprintln!("[ERROR] resuming the preparation: {error:#}");
            }
        }
        Err(error) => eprintln!("[ERROR] {} is not a preparation job: {error}", path.display()),
    }
}

fn launch(state: &AppState, current: &mut Option<PrepareStatus>, mut job: Job) -> anyhow::Result<PrepareStatus> {
    let status = PrepareStatus::new(&job);
    // kept on disk first: a job that cannot be kept is not started
    let path = state.training.prepare_job_path();
    std::fs::write(&path, serde_json::to_vec_pretty(&job)?).with_context(|| format!("write {}", path.display()))?;
    *current = Some(status.clone());
    state.prepare_cancel.store(false, Ordering::Relaxed);
    *state.prepare_train.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = job.train.clone();
    let background = state.clone();
    tokio::spawn(async move {
        let shared = background.prepare.clone();
        let id = job.dataset.clone();
        let outcome = run(&background, &mut job).await;
        let cancelled = background.prepare_cancel.load(Ordering::Relaxed);
        // finished, stopped or failed: nothing to pick up after a restart
        let _ = std::fs::remove_file(background.training.prepare_job_path());
        let clean = outcome.is_ok()
            && !cancelled
            && shared.lock().unwrap_or_else(|p| p.into_inner()).as_ref().is_some_and(|status| status.failures.is_empty() && !status.notices.contains(&ASSISTANT_MISSING));
        let train = background.prepare_train.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take();
        if outcome.is_err() && !cancelled {
            job.train = train.clone();
        }
        if let (true, Writer::Studio, Some(train)) = (clean, job.writer, train) {
            stage(&shared, "training", Vec::new());
            match crate::start_training_run(&background, &id, &train.name, train.recipe, train.trainer_id.as_deref(), train.base_id.as_deref()).await {
                Ok(run) => update(&shared, |status| status.run = Some(run.id)),
                Err(error) => fail(&shared, "", "training", error),
            }
        }
        finish_job(&shared, job, outcome, cancelled);
    });
    Ok(status)
}

fn finish_job(shared: &Shared, job: Job, outcome: anyhow::Result<()>, cancelled: bool) {
    update(shared, |status| {
        status.stages.clear();
        status.pending.clear();
        status.finished = true;
        status.cancelled = cancelled;
        if let Err(error) = outcome && !cancelled {
            status.failures.push(Failure { item: String::new(), step: "job", error: format!("{error:#}") });
            status.retry = Some(job);
        }
    });
}

#[derive(Debug, Deserialize)]
pub struct TrainAfterRequest {
    #[serde(default)]
    pub train: Option<TrainAfter>,
}

/// Turns "train once ready" on or off for the job at work.
pub async fn set_train_after(State(state): State<AppState>, Json(request): Json<TrainAfterRequest>) -> Json<serde_json::Value> {
    let on = request.train.is_some();
    *state.prepare_train.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = request.train;
    update(&state.prepare, |status| status.train_after = on);
    Json(serde_json::json!({ "train_after": on }))
}

/// A library song's style, by ear: MOSS-Music hears it, the tempo is
/// measured, and the assistant writes the style line from both - or, with no
/// assistant, the style is what MOSS heard. For a cover of a song that came
/// without one, an imported recording.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
pub struct DescribeOptions {
    #[serde(default)]
    pub quality: listen::DescribeQuality,
}

pub async fn describe_song_style(State(state): State<AppState>, Path(song_id): Path<String>, Query(options): Query<DescribeOptions>) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    let song = state.library.get_song(&song_id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, format!("no library song {song_id}")))?;
    crate::refuse_trashed(&song)?;
    let audio = state.library.media_path_for_song(&song).ok_or_else(|| api_error(StatusCode::BAD_REQUEST, format!("{} has no audio", song.title)))?;
    describe_style_of(state, audio, song.lyrics, Some(options.quality)).await.map(|description| Json(serde_json::json!(description)))
}

/// The style of a recording the cover form took from disk (`audio` part), by
/// ear as for a library song; `lyrics` are the form's words.
pub async fn describe_recording_style(State(state): State<AppState>, Query(options): Query<DescribeOptions>, mut multipart: axum::extract::Multipart) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    let mut audio = None;
    let mut lyrics = String::new();
    while let Some(field) = multipart.next_field().await.map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))? {
        match field.name().unwrap_or_default() {
            "audio" => {
                let name = field.file_name().unwrap_or("recording.wav").to_owned();
                let bytes = field.bytes().await.map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
                audio = Some((bytes, name));
            }
            "lyrics" => lyrics = field.text().await.map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?,
            _ => {}
        }
    }
    let (bytes, name) = audio.ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "Send the recording as an audio part.".into()))?;
    if bytes.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "The audio is empty.".into()));
    }
    let extension = std::path::Path::new(&name).extension().and_then(|value| value.to_str()).unwrap_or("wav").to_ascii_lowercase();
    let path = tempfile::Builder::new().prefix("yue2-describe-").suffix(&format!(".{extension}")).tempfile()
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?.into_temp_path();
    tokio::fs::write(&path, bytes).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("write {}: {error}", path.display())))?;
    describe_style_of(state, path, lyrics, Some(options.quality)).await.map(|description| Json(serde_json::json!(description)))
}

pub async fn describe_dataset_item(State(state): State<AppState>, Path((dataset, item)): Path<(String, String)>) -> Result<Json<training::Dataset>, (StatusCode, Json<ApiError>)> {
    let audio = state.training.item_audio(&dataset, &item).map_err(crate::training_error)?;
    let song = state.training.dataset(&dataset).map_err(crate::training_error)?.items
        .into_iter().find(|song| song.id == item)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, format!("no song {item} in the dataset")))?;
    let lyrics = if song.instrumental { String::new() } else { song.lyrics };
    let description = describe_style_of(state.clone(), audio, lyrics, None).await?;
    state.training.update_item(&dataset, &item, training::ItemPatch {
        style: Some(description.style),
        style_state: Some(if description.written { training::StyleState::Done } else { training::StyleState::Heard }),
        heard: Some(Some(description.heard)),
        ..Default::default()
    }).map(Json).map_err(crate::training_error)
}

#[derive(Serialize)]
struct StyleDescription {
    style: String,
    heard: training::HeardNote,
    #[serde(skip)]
    written: bool,
}

fn style_description(
    note: training::HeardNote,
    attempt: Option<Result<Result<String, String>, tokio::time::error::Elapsed>>,
) -> StyleDescription {
    match attempt {
        Some(Ok(Ok(style))) => return StyleDescription { style, heard: note, written: true },
        Some(Ok(Err(error))) => {
            studio_log!("[describe by ear] writing assistant failed ({error}); using the heard caption");
        }
        Some(Err(_)) => {
            studio_log!("[describe by ear] writing assistant timed out; using the heard caption");
        }
        None => {}
    }
    StyleDescription { style: heard_style(&note), heard: note, written: false }
}

/// Keep the existing listening-pack runtime stable for the model installer.
pub async fn describe_style_runtime(State(state): State<AppState>) -> Json<serde_json::Value> {
    describe_runtime(&state, listen::DescribeQuality::Fast).await
}

pub async fn describe_style_runtime_for_quality(
    State(state): State<AppState>,
    Query(options): Query<DescribeOptions>,
) -> Json<serde_json::Value> {
    describe_runtime(&state, options.quality).await
}

async fn describe_runtime(state: &AppState, quality: listen::DescribeQuality) -> Json<serde_json::Value> {
    let hardware = crate::hardware::hardware();
    let chosen_processor = crate::processor_chosen(state).await;
    let q4_installed = state.training.caption_model_installed(listen::FAST_MOSS_MODEL);
    let q8_installed = state.training.caption_model_installed(listen::FULL_MOSS_MODEL);
    let runtime = listen::interactive_hearing(&hardware, chosen_processor, quality, q4_installed, q8_installed);
    let reason = if runtime.on_card { "gpu" }
        else if chosen_processor { "processor_selected" }
        else if hardware.nvidia && hardware.card_cuda != Some(crate::hardware::CudaBuild::Cuda13) { "cuda13_unavailable" }
        else { "gpu_memory_or_backend" };
    Json(serde_json::json!({
        "quality": if quality == listen::DescribeQuality::Fast { "fast" } else { "detailed" },
        "device": if runtime.on_card { "GPU" } else { "CPU" },
        "reason": reason,
        "gpu_name": hardware.gpu_name,
        "driver_major": hardware.driver_major,
        "model": runtime.lm,
        "seconds": runtime.seconds,
        "fast_model_installed": q4_installed,
        "installed": state.training.listening_support_ready() && state.training.caption_model_installed(runtime.lm),
    }))
}

/// Only downloads Q4 after an explicit request from the user. The fast mode
/// still works with an already installed Q8 while waiting for this download.
pub async fn install_fast_describe_model(State(state): State<AppState>) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    state.training.install_fast_caption_model().await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("install fast MOSS model: {error:#}")))?;
    Ok(Json(serde_json::json!({ "installed": true })))
}

async fn describe_style_of(state: AppState, audio: impl AsRef<std::path::Path> + Send + 'static, lyrics: String, quality: Option<listen::DescribeQuality>) -> Result<StyleDescription, (StatusCode, Json<ApiError>)> {
    let fast = state.training.caption_model_installed(listen::FAST_MOSS_MODEL);
    let full = state.training.caption_model_installed(listen::FULL_MOSS_MODEL);
    let hardware = crate::hardware::hardware();
    let processor = crate::processor_chosen(&state).await;
    let hearing = match quality {
        Some(quality) => listen::interactive_hearing(&hardware, processor, quality, fast, full),
        None => listen::hearing(&hardware, processor),
    };
    if !state.training.listening_support_ready() || !state.training.caption_model_installed(hearing.lm) {
        return Err(api_error(StatusCode::CONFLICT, "auto-describe (MOSS-Music) is not installed; install it on the training page".into()));
    }
    let Some(exclusive) = wait_for_idle_card(&state, || false).await else { unreachable!("a description has no stop flag") };
    // A disconnected window must not release the engine while the blocking captioner is still running.
    tokio::spawn(async move {
        let description = hear_style(&state, audio.as_ref().to_owned(), &lyrics, exclusive, hearing, quality).await;
        drop(audio);
        description
    }).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
}

async fn hear_style(state: &AppState, audio: std::path::PathBuf, lyrics: &str, exclusive: tokio::sync::OwnedRwLockWriteGuard<()>, hearing: listen::Hearing, quality: Option<listen::DescribeQuality>) -> Result<StyleDescription, (StatusCode, Json<ApiError>)> {
    // the tempo is measured on the processor, on the studio's ONNX Runtime
    state.lyrics_sync.bind_ort().map_err(|error| api_error(StatusCode::CONFLICT, format!("{error:#}")))?;
    if state.training.active_run().await.is_some() || state.prepare.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref().is_some_and(|job| !job.finished) {
        return Err(api_error(StatusCode::CONFLICT, "the card is training or preparing songs; describe once it is free".into()));
    }

    let restart = if crate::models_kept(state).await {
        crate::stop_engine_and_assistant(state).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error))?
    } else {
        crate::free_the_card_for_the_engine(state).await;
        false
    };
    studio_log!("[describe by ear] {:?}: {} via {}, analysing up to {} seconds", quality, hearing.lm, if hearing.on_card { "GPU" } else { "CPU" }, hearing.seconds);
    let heard = async {
        if hearing.on_card && crate::hardware::hardware().card_cuda == Some(crate::hardware::CudaBuild::Cuda13) {
            state.engine_runtime.install_missing(Some(crate::hardware::CudaBuild::Cuda13)).await.context("install cuBLAS for the captioner")?;
        }
        // the card's cuBLAS goes on the captioner's path only when it runs on the card
        let (captioner, moss, facts_dir, libraries) = (state.training.captioner(), state.training.moss_dir(), state.training.audio_facts_dir(), hearing.on_card.then(crate::engine_bundle_root));
        tokio::task::spawn_blocking(move || -> anyhow::Result<(listen::Heard, audio_facts::Facts)> {
            let facts = audio_facts::Measurer::load(&facts_dir)?.measure_mono(&audio_facts::decode(&audio)?)?;
            let cancel = AtomicBool::new(false);
            let mut caption: Option<anyhow::Result<String>> = None;
            listen::hear_batch_bounded(&captioner, &moss, &hearing, libraries.as_deref(), std::slice::from_ref(&audio), &cancel, std::time::Duration::from_secs(if quality == Some(listen::DescribeQuality::Fast) { 150 } else { 240 }), |_, heard| caption = Some(heard))?;
            let caption = caption.context("MOSS-Music wrote nothing for the song")??;
            Ok((listen::heard(&caption, &facts)?, facts))
        })
        .await?
    }
    .await;
    if restart {
        crate::restart_engine(state).await.map_err(|error| api_error(StatusCode::BAD_GATEWAY, error))?;
    }
    drop(exclusive);
    let (heard, facts) = heard.map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("{error:#}")))?;

    let note = training::HeardNote { genre: heard.genre.clone(), caption: heard.caption.clone(), bpm: facts.bpm };
    let can_write = quality != Some(listen::DescribeQuality::Fast) && state.assistant.read().await.available();
    let attempt = if can_write {
        let instrumental = lyrics.trim().is_empty();
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(90),
            write_style(state, &heard, &facts, lyrics, instrumental),
        ).await;
        crate::release_assistant_unless_kept(state).await;
        Some(result)
    } else {
        None
    };
    Ok(style_description(note, attempt))
}

/// The notice of a preparation that found songs to write and no assistant.
const ASSISTANT_MISSING: &str = "assistant_missing";

#[derive(Debug, Default, Deserialize)]
pub struct TakeAsIsRequest {
    #[serde(default)]
    pub items: Option<Vec<String>>,
}

/// Songs whose lyrics were found and whose style was heard, taken as they
/// are: the lyrics without their times and section tags, the style as
/// MOSS-Music described the song. For a studio with no writing assistant.
pub async fn take_as_is(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(request): Json<TakeAsIsRequest>,
) -> Result<Json<training::Dataset>, (StatusCode, Json<ApiError>)> {
    use training::{LyricsState, StyleState};
    let preparing = state.prepare.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref().is_some_and(|job| !job.finished && job.dataset == id);
    if preparing {
        return Err(api_error(StatusCode::CONFLICT, "the songs are being prepared; wait for it or stop it".into()));
    }
    let dataset = state.training.dataset(&id).map_err(crate::training_error)?;
    for item in dataset.items.iter().filter(|item| request.items.as_ref().is_none_or(|ids| ids.contains(&item.id))) {
        let mut patch = training::ItemPatch::default();
        let mut changed = false;
        if item.lyrics_state == LyricsState::Found {
            patch.lyrics = Some(plain_lyrics(&item.lyrics));
            patch.instrumental = Some(false);
            patch.lyrics_state = Some(LyricsState::Done);
            changed = true;
        }
        if item.style_state == StyleState::Heard {
            if let Some(note) = &item.heard {
                patch.style = Some(heard_style(note));
                patch.style_state = Some(StyleState::Done);
                patch.heard = Some(None);
                changed = true;
            }
        }
        if changed {
            state.training.update_item(&id, &item.id, patch).map_err(crate::training_error)?;
        }
    }
    let mut status = state.prepare.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(status) = status.as_mut().filter(|status| status.dataset == id) {
        status.notices.retain(|notice| *notice != ASSISTANT_MISSING);
    }
    drop(status);
    Ok(Json(state.training.dataset(&id).map_err(crate::training_error)?))
}

/// Found lyrics as plain lines: a recognised transcript loses its times.
fn plain_lyrics(found: &str) -> String {
    found.lines().map(|line| without_time(line.trim())).filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
}

/// The lyrics a recording sings, as plain lines laid out as dataset preparation
/// lays out what it hears. None when nothing sung is left.
pub(crate) fn recognised_lyrics(words: &[(f64, String)]) -> Option<String> {
    transcript(words).map(|timed| plain_lyrics(&timed))
}

/// The style a song is prompted with when no assistant writes it: what
/// MOSS-Music heard, its genre tags first, closed with the tempo.
fn heard_style(note: &training::HeardNote) -> String {
    let heard = match (note.genre.trim(), note.caption.trim()) {
        ("", caption) => caption.to_string(),
        (genre, "") => genre.to_string(),
        (genre, caption) => format!("{genre}. {caption}"),
    };
    listen::normalize_yue2(&heard, note.bpm)
}

pub async fn cancel(State(state): State<AppState>) -> Json<serde_json::Value> {
    state.prepare_cancel.store(true, Ordering::Relaxed);
    Json(serde_json::json!({ "cancelled": true }))
}

/// The steps a job has passed, so a song whose next step is behind leaves
/// the queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Passed {
    Nothing,
    Lyrics,
    Listening,
    Writing,
    Styles,
}

/// Whether a song still has a step ahead of it in this job.
fn has_work(item: &training::DatasetItem, job: &Job, can_listen: bool, passed: Passed) -> bool {
    use training::{LyricsState, StyleState};
    (job.lyrics && item.lyrics_state == LyricsState::Wanted && passed < Passed::Lyrics)
        || (job.lyrics && job.writer == Writer::Studio && item.lyrics_state == LyricsState::Found && passed < Passed::Writing)
        || (job.style && can_listen && item.style_state == StyleState::Wanted && passed < Passed::Listening)
        || (job.style && job.writer == Writer::Studio && item.style_state == StyleState::Heard && passed < Passed::Styles)
}

/// The queue: the songs of the job with a step still ahead, failures out.
fn settle_pending(training: &training::Training, job: &Job, shared: &Shared, can_listen: bool, passed: Passed) {
    let dataset = match training.dataset(&job.dataset) {
        Ok(dataset) => dataset,
        Err(error) => return fail(shared, "", "queue", format!("{error:#}")),
    };
    update(shared, |status| {
        let failed: Vec<String> = status.failures.iter().map(|failure| failure.item.clone()).collect();
        status.pending = dataset
            .items
            .iter()
            .filter(|item| job.items.as_ref().is_none_or(|ids| ids.contains(&item.id)))
            .filter(|item| !failed.contains(&item.id) && has_work(item, job, can_listen, passed))
            .map(|item| item.id.clone())
            .collect();
    });
}

/// The songs of the job, as they stand now.
fn songs(state: &AppState, job: &Job) -> anyhow::Result<Vec<training::DatasetItem>> {
    Ok(state.training.dataset(&job.dataset)?.items.into_iter().filter(|item| job.items.as_ref().is_none_or(|ids| ids.contains(&item.id))).collect())
}

async fn wait_for_idle_card(state: &AppState, cancelled: impl Fn() -> bool) -> Option<tokio::sync::OwnedRwLockWriteGuard<()>> {
    while !cancelled() {
        // A queued YuE2 song releases its submission lock while it renders.
        // Leave the lock free while it completes or recovers from a failed attempt.
        if let Ok(lease) = state.engine_use.clone().try_write_owned()
            && crate::no_song_rendering(state).await.is_ok()
        {
            return Some(lease);
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    None
}

async fn run_on_card(
    downloads: impl std::future::Future<Output = anyhow::Result<()>>,
    card: impl std::future::Future<Output = Option<tokio::sync::OwnedRwLockWriteGuard<()>>>,
    work: impl std::future::Future<Output = anyhow::Result<()>>,
) -> anyhow::Result<()> {
    downloads.await?;
    let Some(_exclusive) = card.await else {
        return Ok(());
    };
    work.await
}

async fn run(state: &AppState, job: &mut Job) -> anyhow::Result<()> {
    use training::{LyricsState, StyleState};
    let shared = state.prepare.clone();
    let cancel = state.prepare_cancel.clone();
    let stopped = || cancel.load(Ordering::Relaxed);
    let can_listen = state.training.listen_ready() && state.lyrics_sync.onnxruntime_library().is_some();
    let items = songs(state, job)?;
    if job.style && !can_listen && items.iter().any(|item| item.style_state == StyleState::Wanted) {
        update(&shared, |status| status.notices.push("listen_missing"));
    }
    settle_pending(&state.training, job, &shared, can_listen, Passed::Nothing);

    let mut lyric_items: Vec<&training::DatasetItem> = items.iter().filter(|item| job.lyrics && item.lyrics_state == LyricsState::Wanted).collect();
    let sheets = lookup_lyrics(state, job, &mut lyric_items).await?;
    if stopped() {
        return Ok(());
    }
    lyric_items.retain(|item| needs_recogniser(job, item));
    if record_recogniser_language(job, &sheets) {
        let path = state.training.prepare_job_path();
        crate::replace_studio_settings_file(&path, job).with_context(|| format!("write {}", path.display()))?;
    }
    let job = &*job;
    let language = job.language.clone();
    let config = state.lyrics_sync_config.read().await.clone();
    let listen_on_processor = crate::processor_chosen(state).await;
    let cuda13 = crate::hardware::CudaBuild::Cuda13;
    let downloads = async {
        if !lyric_items.is_empty() && config.available() {
            crate::ensure_local_recogniser(state, &config, &job.dataset).await.context("download the speech recogniser")?;
        }
        if !stopped() && can_listen && job.style && items.iter().any(|item| item.style_state == StyleState::Wanted)
            && !listen_on_processor && crate::hardware::hardware().card_cuda == Some(cuda13)
        {
            download_captioner_runtime(&shared, &cancel, state.engine_runtime.downloader(),
                state.engine_runtime.install_missing_with_cancel(Some(cuda13), training::LISTEN_SCOPE, Some(&stopped)),
            ).await.context("install cuBLAS for the captioner")?;
        }
        Ok(())
    };

    let work = async {
        // Binds the machine's ONNX Runtime before anything loads a session
        if !job.skip_asr || job.style && can_listen {
            if let Err(error) = state.lyrics_sync.bind_ort() {
                eprintln!("[ERROR] preparation runs without ONNX Runtime: {error:#}");
            }
        }

        // One model on the card at a time: Whisper, then MOSS, then the assistant
        let timed = lyrics_branch(state, job, &lyric_items, sheets, language, &config).await?;
        if stopped() {
            return Ok(());
        }
        settle_pending(&state.training, job, &shared, can_listen, Passed::Lyrics);
        if can_listen && job.style {
            let style_items: Vec<training::DatasetItem> = songs(state, job)?.into_iter().filter(|item| item.style_state == StyleState::Wanted).collect();
            listen_branch(state, job, &style_items.iter().collect::<Vec<_>>(), can_listen, listen_on_processor).await?;
            if stopped() {
                return Ok(());
            }
        }
        settle_pending(&state.training, job, &shared, can_listen, Passed::Listening);
        // an agent writes what is left found and heard itself
        if job.writer == Writer::Agent {
            return Ok(());
        }
        // without an assistant nothing lays the lyrics out or writes the styles:
        // the songs stay found and heard, and the page offers to set one up or
        // to take them as they are, instead of every song failing on its own
        let unwritten = songs(state, job)?
            .iter()
            .any(|item| (job.lyrics && item.lyrics_state == LyricsState::Found) || (job.style && item.style_state == StyleState::Heard));
        if unwritten && !state.assistant.read().await.available() {
            update(&shared, |status| status.notices.push(ASSISTANT_MISSING));
            return Ok(());
        }
        let outcome = async {
            if job.lyrics {
                write_lyrics(state, job, &timed, can_listen).await?;
            }
            if job.style && !stopped() {
                write_styles(state, job, can_listen).await?;
            }
            anyhow::Ok(())
        }
        .await;
        crate::release_assistant_unless_kept(state).await;
        outcome
    };
    let card_work = async {
        if state.training.active_run().await.is_some() {
            anyhow::bail!("a LoRA is training on the card; prepare songs once it finishes");
        }
        let restart = if crate::models_kept(state).await {
            crate::stop_engine_and_assistant(state).await.map_err(anyhow::Error::msg)?
        } else {
            crate::free_the_card_for_the_engine(state).await;
            false
        };
        let outcome = work.await;
        if restart {
            outcome.and(crate::restart_engine(state).await.map_err(anyhow::Error::msg))
        } else {
            outcome
        }
    };
    run_on_card(downloads, wait_for_idle_card(state, stopped), card_work).await
}

async fn download_captioner_runtime(
    shared: &Shared,
    cancel: &AtomicBool,
    downloader: &crate::downloads::Downloader,
    install: impl std::future::Future<Output = anyhow::Result<()>>,
) -> anyhow::Result<()> {
    stage(shared, "listen", Vec::new());
    tokio::pin!(install);
    let mut poll = tokio::time::interval(std::time::Duration::from_millis(50));
    let outcome = loop {
        tokio::select! {
            outcome = &mut install => break outcome,
            _ = poll.tick() => {
                if cancel.load(Ordering::Relaxed) {
                    downloader.cancel_for(training::LISTEN_SCOPE).await;
                }
            }
        }
    };
    end_stage(shared, "listen");
    outcome
}

fn needs_recogniser(job: &Job, item: &training::DatasetItem) -> bool {
    !job.skip_asr && item.lyrics_state == training::LyricsState::Wanted
}

async fn lookup_lyrics(state: &AppState, job: &Job, lyric_items: &mut Vec<&training::DatasetItem>) -> anyhow::Result<Vec<(String, String)>> {
    use training::LyricsState;
    let id = job.dataset.as_str();
    let shared = state.prepare.clone();
    let cancel = state.prepare_cancel.clone();
    let stopped = || cancel.load(Ordering::Relaxed);
    // Lyrics: the databases music players read them from first; only what
    // none of them knows has its vocals separated and is heard by Whisper
    let mut sheets: Vec<(String, String)> = Vec::new();
    let lookup: Vec<&training::DatasetItem> = lyric_items.iter().copied().filter(|item| !item.source.starts_with("song:")).collect();
    if !lookup.is_empty() {
        stage(&shared, "lookup", lookup.iter().map(|item| item.id.clone()).collect());
        let sources = Arc::new(lyrics_db::Sources::new()?);
        let fallback_artist = state.training.dataset(id).map(|dataset| dataset.name).unwrap_or_default();
        let songs: Vec<(String, lyrics_db::Song)> = lookup
            .iter()
            .map(|item| {
                let artist = if item.artist.trim().is_empty() { fallback_artist.clone() } else { item.artist.clone() };
                (item.id.clone(), lyrics_db::Song { artist, title: item.title.clone(), seconds: item.seconds })
            })
            .collect();
        // a song with no artist of its own was looked up under the dataset's
        // name; a sheet matching title, artist and length confirms that name
        let unnamed: HashMap<String, String> = lookup
            .iter()
            .filter(|item| item.artist.trim().is_empty() && !fallback_artist.trim().is_empty())
            .map(|item| (item.id.clone(), fallback_artist.clone()))
            .collect();
        // each answer is stored the moment it comes back
        let mut known: Vec<String> = Vec::new();
        let mut unreachable = 0;
        let mut asking = tokio::task::JoinSet::new();
        let mut waiting = songs.into_iter();
        loop {
            while asking.len() < 4 {
                let Some((item, song)) = waiting.next() else { break };
                let (sources, cancel) = (sources.clone(), cancel.clone());
                asking.spawn(async move {
                    let mut failed = Vec::new();
                    let found = if cancel.load(Ordering::Relaxed) { None } else { sources.find(&song, &mut failed).await };
                    (item, found, failed)
                });
            }
            let Some(answer) = asking.join_next().await else { break };
            let (item, found, failed) = answer?;
            progress(&shared, "lookup", |done| done + 1);
            if failed.len() == lyrics_db::SOURCES {
                unreachable += 1;
            }
            match found {
                Some(lyrics_db::Found::Lyrics { plain, timed, source }) => {
                    let found = training::ItemPatch {
                        lyrics: Some(plain),
                        instrumental: Some(false),
                        lyrics_source: Some(source.into()),
                        lyrics_state: Some(LyricsState::Found),
                        artist: unnamed.get(&item).cloned(),
                        ..Default::default()
                    };
                    store(&state.training, &shared, id, &item, "lyrics", found);
                    sheets.push((item.clone(), timed));
                    known.push(item);
                }
                Some(lyrics_db::Found::Instrumental { source }) => {
                    let instrumental = training::ItemPatch { lyrics: Some(String::new()), instrumental: Some(true), lyrics_source: Some(source.into()), lyrics_state: Some(LyricsState::Done), ..Default::default() };
                    store(&state.training, &shared, id, &item, "lyrics", instrumental);
                    known.push(item);
                }
                None => {}
            }
        }
        if stopped() {
            return Ok(sheets);
        }
        if unreachable > 0 && unreachable == lookup.len() {
            update(&shared, |status| status.notices.push("lyrics_db_unreachable"));
        }
        lyric_items.retain(|item| !known.contains(&item.id));
    }
    end_stage(&shared, "lookup");
    Ok(sheets)
}

fn record_recogniser_language(job: &mut Job, sheets: &[(String, String)]) -> bool {
    if job.language_resolved || job.language.is_some() {
        return false;
    }
    job.language = sung_language(sheets.iter().map(|(_, text)| text.as_str())).map(str::to_string);
    job.language_resolved = true;
    true
}

fn has_audible_vocals(samples: &[f32], cancel: &AtomicBool) -> Option<bool> {
    const FRAME_SAMPLES: usize = 1_600;
    const MIN_VOICED_SAMPLES: usize = 64_000;
    let rms_floor = 10.0_f64.powf(-35.0 / 20.0);
    let mut voiced_samples = 0;
    for frame in samples.chunks(FRAME_SAMPLES) {
        if cancel.load(Ordering::Relaxed) {
            return None;
        }
        let power = frame.iter().map(|&sample| f64::from(sample).powi(2)).sum::<f64>();
        let rms = (power / frame.len() as f64).sqrt();
        if rms >= rms_floor {
            voiced_samples += frame.len();
            if voiced_samples >= MIN_VOICED_SAMPLES {
                return Some(true);
            }
        }
    }
    Some(false)
}

fn recognised_instrumental() -> training::ItemPatch {
    training::ItemPatch {
        instrumental: Some(true),
        lyrics: Some(String::new()),
        lyrics_source: Some("recognised".into()),
        lyrics_state: Some(training::LyricsState::Done),
        ..Default::default()
    }
}

/// Each song is stored as found as soon as its words are heard. The timed text
/// is kept for the writer, which lays it out better than the plain lines.
async fn lyrics_branch(state: &AppState, job: &Job, lyric_items: &[&training::DatasetItem], sheets: Vec<(String, String)>, language: Option<String>, config: &lyrics_sync::LyricsSyncConfig) -> anyhow::Result<HashMap<String, String>> {
    use training::LyricsState;
    let id = job.dataset.as_str();
    let shared = state.prepare.clone();
    let cancel = state.prepare_cancel.clone();
    let stopped = || cancel.load(Ordering::Relaxed);
    let mut transcripts: Vec<(String, String)> = Vec::new();
    if !lyric_items.is_empty() {
        if !config.available() {
            update(&shared, |status| status.notices.push("recogniser_missing"));
        } else {
            // The vocals alone recognise far better than the mix; they are kept
            // with the dataset, where lyric timing reads them too.
            let mut heard: Vec<(String, PathBuf, bool)> = Vec::new();
            let mut to_separate: Vec<(String, PathBuf, PathBuf)> = Vec::new();
            for item in lyric_items {
                let audio = state.training.item_audio(id, &item.id)?;
                let vocals = state.training.item_vocals(id, &item.id)?;
                if vocals.is_file() {
                    heard.push((item.id.clone(), vocals, true));
                } else {
                    to_separate.push((item.id.clone(), audio, vocals));
                }
            }
            match crate::vocal_separator(state).await {
                Some(separator) if !to_separate.is_empty() => {
                    // the processor was chosen for separation on a machine with a card that runs it
                    if matches!(state.separation_config.read().await.runtime, lyrics_sync::OnnxFlavour::Cpu) && crate::separator_on_card(state, lyrics_sync::OnnxFlavour::Auto).await {
                        update(&shared, |status| status.notices.push("separator_on_cpu"));
                    }
                    stage(&shared, "vocals", to_separate.iter().map(|(item, ..)| item.clone()).collect());
                    let (task_shared, task_cancel) = (shared.clone(), cancel.clone());
                    let separated = tokio::task::spawn_blocking(move || {
                        let mut separated = Vec::new();
                        for (item, audio, vocals) in to_separate {
                            if task_cancel.load(Ordering::Relaxed) {
                                break;
                            }
                            let outcome = (|| -> anyhow::Result<()> {
                                let folder = vocals.parent().context("vocals folder")?;
                                std::fs::create_dir_all(folder)?;
                                let partial = folder.join(format!("vocals.{}.part.wav", uuid::Uuid::now_v7().simple()));
                                separator.separate(&audio, &partial)?;
                                std::fs::rename(&partial, &vocals)?;
                                Ok(())
                            })();
                            match outcome {
                                // a failed separation still leaves the mix to recognise
                                Ok(()) => separated.push((item, vocals, true)),
                                Err(error) => {
                                    eprintln!("[ERROR] separating the vocals of {item}: {error:#}");
                                    separated.push((item, audio, false));
                                }
                            }
                            progress(&task_shared, "vocals", |done| done + 1);
                        }
                        separated
                    })
                    .await?;
                    heard.extend(separated);
                }
                _ => {
                    for (item, audio, _) in to_separate {
                        heard.push((item, audio, false));
                    }
                }
            }
            let training = state.training.clone();
            let (task_shared, task_cancel, dataset) = (shared.clone(), cancel.clone(), id.to_owned());
            let heard = tokio::task::spawn_blocking(move || {
                let mut audible = Vec::with_capacity(heard.len());
                for (item, path, separated) in heard {
                    if task_cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    if !separated {
                        audible.push((item, path));
                        continue;
                    }
                    let measured = crate::audio_pcm::decode_mono_16k(&path)
                        .map(|samples| has_audible_vocals(&samples, &task_cancel));
                    if task_cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    match measured {
                        Ok(Some(true)) => audible.push((item, path)),
                        Ok(Some(false)) => store(&training, &task_shared, &dataset, &item, "lyrics", recognised_instrumental()),
                        Ok(None) => break,
                        Err(error) => fail(&task_shared, &item, "lyrics", format!("{error:#}")),
                    }
                }
                audible
            })
            .await?;
            if stopped() || heard.is_empty() {
                end_stage(&shared, "vocals");
                return Ok(sheets.into_iter().collect());
            }

            stage(&shared, "lyrics", heard.iter().map(|(item, _)| item.clone()).collect());
            // Each song's words are kept the moment they are heard: the plain
            // lines go into the song at once, the layout in sections comes later
            let found: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
            let items: Vec<String> = heard.iter().map(|(item, _)| item.clone()).collect();
            let keep = {
                let (training, shared, found, id) = (state.training.clone(), shared.clone(), found.clone(), id.to_string());
                let task_cancel = cancel.clone();
                move |index: usize, words: anyhow::Result<Vec<(f64, String)>>| {
                    if task_cancel.load(Ordering::Relaxed) {
                        return;
                    }
                    let item = &items[index];
                    progress(&shared, "lyrics", |done| done + 1);
                    match words.map_err(|error| format!("{error:#}")).and_then(|words| transcript(&words).ok_or_else(|| lyrics_sync::NO_WORDS.to_string())) {
                        Ok(text) => {
                            let plain = text.lines().map(|line| line.split_once("] ").map_or(line, |(_, words)| words)).collect::<Vec<_>>().join("\n");
                            let heard = training::ItemPatch { lyrics: Some(plain), instrumental: Some(false), lyrics_source: Some("recognised".into()), lyrics_state: Some(LyricsState::Found), ..Default::default() };
                            if let Err(error) = training.update_item(&id, item, heard) {
                                fail(&shared, item, "lyrics", format!("{error:#}"));
                            }
                            found.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push((item.clone(), text));
                        }
                        // no words at all: the song is an instrumental
                        Err(error) if error.contains(lyrics_sync::NO_WORDS) => {
                            store(&training, &shared, &id, item, "lyrics", recognised_instrumental());
                        }
                        Err(error) => fail(&shared, item, "lyrics", error),
                    }
                }
            };
            match config.provider {
                lyrics_sync::AsrProvider::OpenRouter => {
                    for (index, (_, path)) in heard.iter().enumerate() {
                        if stopped() {
                            return Ok(HashMap::new());
                        }
                        keep(index, crate::karaoke_words_from_openrouter(state, config, path, language.as_deref()).await);
                    }
                }
                _ => {
                    let (sync, task_cancel) = (state.lyrics_sync.clone(), cancel.clone());
                    let paths: Vec<PathBuf> = heard.iter().map(|(_, path)| path.clone()).collect();
                    let language = language.clone();
                    let config = config.clone();
                    let mut keep = keep;
                    let recognised = tokio::task::spawn_blocking(move || {
                        (!task_cancel.load(Ordering::Relaxed))
                            .then(|| sync.words_many(&config, &paths, language.as_deref(), &mut keep, &task_cancel))
                    })
                    .await?;
                    if recognised == Some(lyrics_sync::Recognised::OnProcessor) {
                        update(&shared, |status| status.notices.push("recogniser_on_cpu"));
                    }
                }
            }
            if stopped() {
                return Ok(HashMap::new());
            }
            transcripts = std::mem::take(&mut *found.lock().unwrap_or_else(|poisoned| poisoned.into_inner()));
        }
    }
    end_stage(&shared, "vocals");
    end_stage(&shared, "lyrics");
    Ok(sheets.into_iter().chain(transcripts).collect())
}

/// The listening: MOSS over every song in one load, the tempo measured
/// beside it. What it heard is stored with each song the moment it is heard.
async fn listen_branch(state: &AppState, job: &Job, style_items: &[&training::DatasetItem], can_listen: bool, listen_on_processor: bool) -> anyhow::Result<()> {
    let id = job.dataset.as_str();
    let shared = state.prepare.clone();
    let cancel = state.prepare_cancel.clone();
    let stopped = || cancel.load(Ordering::Relaxed);
    if !style_items.is_empty() {
        stage(&shared, "listen", style_items.iter().map(|item| item.id.clone()).collect());
        crate::release_assistant_unless_kept(state).await;
        // The captioner is a CUDA 13 build and imports cuBLAS 13 from beside
        // the engine; on a card that build does not run, it runs on the processor
        // the processor chosen in Settings is kept to here too, without the card's cuBLAS
        if !listen_on_processor && crate::hardware::hardware().card_cuda != Some(crate::hardware::CudaBuild::Cuda13) {
            update(&shared, |status| status.notices.push("listen_on_cpu"));
        }
        state.lyrics_sync.bind_ort()?;
        let (captioner, moss, facts_dir) = (state.training.captioner(), state.training.moss_dir(), state.training.audio_facts_dir());
        let ids: Vec<String> = style_items.iter().map(|item| item.id.clone()).collect();
        let audio: Vec<PathBuf> = ids.iter().map(|item| state.training.item_audio(id, item)).collect::<anyhow::Result<_>>()?;
        // the tempo is measured ahead of MOSS: four threads decode, Beat This!
        // - loaded once, on the processor - measures. Each song's
        // description is stored the moment MOSS has heard it
        let facts: Arc<Mutex<Vec<Option<Result<audio_facts::Facts, String>>>>> = Arc::new(Mutex::new(vec![None; audio.len()]));
        let (decoded_tx, decoded) = std::sync::mpsc::sync_channel::<(usize, anyhow::Result<Vec<f32>>)>(8);
        let mut measuring: Vec<std::thread::JoinHandle<()>> = (0..4)
            .map(|lane| {
                let (audio, decoded_tx) = (audio.clone(), decoded_tx.clone());
                std::thread::spawn(move || {
                    for (index, path) in audio.iter().enumerate().skip(lane).step_by(4) {
                        if decoded_tx.send((index, audio_facts::decode(path))).is_err() {
                            return;
                        }
                    }
                })
            })
            .collect();
        drop(decoded_tx);
        // set when the measurer ends, by panic too, so no song waits on a
        // measurement that will never come
        let measured_all = Arc::new(AtomicBool::new(false));
        {
            let (facts, facts_dir, finished) = (facts.clone(), facts_dir.clone(), measured_all.clone());
            measuring.push(std::thread::spawn(move || {
                struct Finished(Arc<AtomicBool>);
                impl Drop for Finished {
                    fn drop(&mut self) {
                        self.0.store(true, Ordering::Relaxed);
                    }
                }
                let _finished = Finished(finished);
                let mut measurer = audio_facts::Measurer::load(&facts_dir).map_err(|error| format!("{error:#}"));
                for (index, mono) in decoded {
                    let measured = match (&mut measurer, mono) {
                        (Ok(measurer), Ok(mono)) => measurer.measure_mono(&mono).map_err(|error| format!("{error:#}")),
                        (Err(error), _) => Err(error.clone()),
                        (_, Err(error)) => Err(format!("{error:#}")),
                    };
                    facts.lock().unwrap_or_else(|poisoned| poisoned.into_inner())[index] = Some(measured);
                }
            }));
        }
        let (task_shared, task_cancel, task_facts, task_measured_all) = (shared.clone(), cancel.clone(), facts.clone(), measured_all.clone());
        let (training, dataset_id, task_ids, task_job) = (state.training.clone(), id.to_string(), ids.clone(), job.clone());
        let hearing = listen::hearing(&crate::hardware::hardware(), listen_on_processor);
        // the card's cuBLAS goes on the captioner's path only when it runs on the card
        let libraries = hearing.on_card.then(crate::engine_bundle_root);
        let log = tokio::task::spawn_blocking(move || {
            listen::hear_batch(&captioner, &moss, &hearing, libraries.as_deref(), &audio, &task_cancel, |index, caption| {
                let item = &task_ids[index];
                let measured = loop {
                    if let Some(measured) = task_facts.lock().unwrap_or_else(|poisoned| poisoned.into_inner())[index].clone() {
                        break measured;
                    }
                    if task_cancel.load(Ordering::Relaxed) {
                        return;
                    }
                    if task_measured_all.load(Ordering::Relaxed) && task_facts.lock().unwrap_or_else(|poisoned| poisoned.into_inner())[index].is_none() {
                        break Err("the measurer stopped before this song".to_string());
                    }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                };
                let outcome = measured.map_err(|error| anyhow::anyhow!("measure the tempo: {error}")).and_then(|facts| {
                    let heard = listen::heard(&caption?, &facts)?;
                    Ok((heard, facts))
                });
                match outcome {
                    Ok((heard, facts)) => {
                        // the heard description, numbers measured, until the assistant writes the final line
                        let draft = if heard.genre.is_empty() { heard.caption.clone() } else { format!("{}. {}", heard.genre, heard.caption) };
                        let note = training::HeardNote { genre: heard.genre, caption: heard.caption, bpm: facts.bpm };
                        let patch = training::ItemPatch { style: Some(draft), style_state: Some(training::StyleState::Heard), heard: Some(Some(note)), ..Default::default() };
                        if let Err(error) = training.update_item(&dataset_id, item, patch) {
                            fail(&task_shared, item, "style", format!("{error:#}"));
                        }
                    }
                    Err(error) => fail(&task_shared, item, "style", format!("{error:#}")),
                }
                progress(&task_shared, "listen", |done| done + 1);
                settle_pending(&training, &task_job, &task_shared, can_listen, Passed::Lyrics);
            })
        })
        .await?;
        for lane in measuring {
            lane.join().map_err(|_| anyhow::anyhow!("measuring the tempo failed"))?;
        }
        if stopped() {
            return Ok(());
        }
        let log = log?;
        let device = log.iter().find(|line| line.contains("CUDA") || line.contains("Vulkan") || line.to_lowercase().contains("backend")).cloned();
        update(&shared, |status| status.device = device);
    }
    end_stage(&shared, "listen");
    Ok(())
}


/// Every found text laid out in sections by the assistant, each song stored
/// as done when its layout is: a published sheet keeps its words, a
/// recognised transcript has its mishearings fixed.
async fn write_lyrics(state: &AppState, job: &Job, timed: &HashMap<String, String>, can_listen: bool) -> anyhow::Result<()> {
    use training::LyricsState;
    let (shared, cancel) = (state.prepare.clone(), state.prepare_cancel.clone());
    let found: Vec<training::DatasetItem> = songs(state, job)?.into_iter().filter(|item| item.lyrics_state == LyricsState::Found).collect();
    if found.is_empty() {
        return Ok(());
    }
    stage(&shared, "writing", found.iter().map(|item| item.id.clone()).collect());
    for item in &found {
        if cancel.load(Ordering::Relaxed) {
            return Ok(());
        }
        let text = timed.get(&item.id).unwrap_or(&item.lyrics);
        let target = if item.lyrics_source == "recognised" { assistant::AssistTarget::Transcript } else { assistant::AssistTarget::Sheet };
        match lay_out_lyrics(state, text, target).await {
            Ok(lyrics) => {
                let done = training::ItemPatch { lyrics: Some(lyrics), instrumental: Some(false), lyrics_state: Some(LyricsState::Done), ..Default::default() };
                store(&state.training, &shared, &job.dataset, &item.id, "lyrics", done);
            }
            Err(error) => fail(&shared, &item.id, "lyrics", error),
        }
        progress(&shared, "writing", |done| done + 1);
        settle_pending(&state.training, job, &shared, can_listen, Passed::Listening);
    }
    end_stage(&shared, "writing");
    Ok(())
}

/// The style sentence of every song heard, written with its final lyrics.
async fn write_styles(state: &AppState, job: &Job, can_listen: bool) -> anyhow::Result<()> {
    use training::StyleState;
    let (shared, cancel) = (state.prepare.clone(), state.prepare_cancel.clone());
    let heard: Vec<training::DatasetItem> = songs(state, job)?.into_iter().filter(|item| item.style_state == StyleState::Heard).collect();
    if heard.is_empty() {
        return Ok(());
    }
    stage(&shared, "styles", heard.iter().map(|item| item.id.clone()).collect());
    for song in &heard {
        if cancel.load(Ordering::Relaxed) {
            return Ok(());
        }
        let outcome = match &song.heard {
            Some(note) => {
                let heard = listen::Heard { genre: note.genre.clone(), caption: note.caption.clone() };
                describe(state, &heard, &audio_facts::Facts { bpm: note.bpm }, song).await
            }
            None => Err("nothing heard is kept for this song; describe it again".to_string()),
        };
        match outcome {
            Ok(style) => {
                let done = training::ItemPatch { style: Some(style), style_state: Some(StyleState::Done), heard: Some(None), ..Default::default() };
                store(&state.training, &shared, &job.dataset, &song.id, "style", done);
            }
            Err(error) => fail(&shared, &song.id, "style", error),
        }
        progress(&shared, "styles", |done| done + 1);
        settle_pending(&state.training, job, &shared, can_listen, Passed::Writing);
    }
    end_stage(&shared, "styles");
    Ok(())
}

/// The language of Cyrillic lyrics, told by the letters only one of them
/// has: і ї є ґ Ukrainian, ў Belarusian, ы э ъ Russian. None for other
/// alphabets, which Whisper tells apart well enough itself.
fn sung_language<'a>(texts: impl Iterator<Item = &'a str>) -> Option<&'static str> {
    let (mut cyrillic, mut latin, mut russian, mut ukrainian, mut belarusian) = (0usize, 0usize, 0usize, 0usize, 0usize);
    for c in texts.flat_map(str::chars).flat_map(char::to_lowercase) {
        match c {
            'ы' | 'э' | 'ъ' => russian += 1,
            'і' | 'ї' | 'є' | 'ґ' => ukrainian += 1,
            'ў' => belarusian += 1,
            _ => {}
        }
        if ('\u{0400}'..='\u{04FF}').contains(&c) {
            cyrillic += 1;
        } else if c.is_ascii_alphabetic() {
            latin += 1;
        }
    }
    if cyrillic < 200 || cyrillic < latin * 3 {
        return None;
    }
    Some(if belarusian > russian { "be" } else if ukrainian > russian { "uk" } else { "ru" })
}

/// The recognised words as timed lines: punctuation the recogniser hangs at
/// the start of a line belongs to the line before, and an unknown-token
/// marker is not a word. None when nothing is left.
fn transcript(words: &[(f64, String)]) -> Option<String> {
    let mut lines: Vec<(f64, String)> = Vec::new();
    for (time, text) in lyrics_sync::group_words(words) {
        let text = text.replace("<unk>", "");
        let body = text.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, ',' | '.' | '!' | '?' | ';' | ':'));
        let lead = text.trim_start()[..text.trim_start().len() - body.len()].trim();
        if let (false, Some(last)) = (lead.is_empty(), lines.last_mut()) {
            last.1.push_str(lead);
        }
        if !body.trim().is_empty() {
            lines.push((time, body.trim().to_string()));
        }
    }
    (!lines.is_empty()).then(|| {
        lines
            .iter()
            .map(|(time, text)| format!("[{}:{:02}] {}", (*time as u64) / 60, (*time as u64) % 60, text.trim()))
            .collect::<Vec<_>>()
            .join("\n")
    })
}

/// A timed transcript line without its "[m:ss] " time; any other bracket at
/// the start of a line is the singer's and stays.
fn without_time(line: &str) -> &str {
    match line.strip_prefix('[').and_then(|rest| rest.split_once("] ")) {
        Some((time, words)) if !time.is_empty() && time.chars().all(|c| c.is_ascii_digit() || c == ':' || c == '.') => words,
        _ => line,
    }
}

/// The transcript laid out in tagged sections by the assistant. A small model
/// can answer a Cyrillic transcript in Latin letters; that is not the song, so
/// it is asked once more and then refused, never stored.
pub(crate) async fn lay_out_lyrics(state: &AppState, transcript: &str, target: assistant::AssistTarget) -> Result<String, String> {
    let request = assistant::AssistRequest {
        target,
        description: transcript.to_string(),
        instruction: String::new(),
        lyrics: String::new(),
        style: String::new(),
        abc: String::new(),
        duration_seconds: 0.0,
        locale: String::new(),
    };
    // a published sheet's words are exact: the assistant marks where its
    // sections start, and the sheet's own lines go under the tags
    if target == assistant::AssistTarget::Sheet {
        let sheet: Vec<&str> = transcript
            .lines()
            .map(|line| without_time(line).trim())
            .filter(|line| !line.is_empty())
            .collect();
        for _ in 0..2 {
            let answer = crate::assistant_ask(state, assistant::SHEET_SECTIONS_PROMPT, &assistant::numbered_lines(&sheet), Some(assistant::sheet_sections_schema()), target)
                .await
                .map_err(|(_, Json(error))| error.error)?;
            if let Some(laid_out) = assistant::sheet_in_sections(&answer, &sheet) {
                return Ok(laid_out);
            }
        }
        return Err("the assistant marked no sections in the published lyrics twice; lay out the sections by hand".into());
    }
    let heard_cyrillic = assistant::cyrillic_share(&request.description) > 0.5;
    let mut problem = "returned no lyrics twice";
    for _ in 0..2 {
        let draft = crate::assistant_draft(state, &request).await.map_err(|(_, Json(error))| error.error)?;
        let lyrics = assistant::cyrillic_homoglyphs(draft.get("lyrics").and_then(serde_json::Value::as_str).unwrap_or_default().trim());
        if lyrics.is_empty() {
            continue;
        }
        if heard_cyrillic && assistant::cyrillic_share(&lyrics) <= 0.5 {
            problem = "rewrote the lyrics in Latin letters twice";
            continue;
        }
        return Ok(lyrics);
    }
    Err(format!("the assistant {problem}; choose a larger assistant model or lay out the sections by hand"))
}

/// The style sentence YuE2 is prompted with, from what MOSS heard. HOT-Step
/// asks once more with the problems listed, and keeps the better answer.
async fn describe(state: &AppState, heard: &listen::Heard, facts: &audio_facts::Facts, song: &training::DatasetItem) -> Result<String, String> {
    write_style(state, heard, facts, &song.lyrics, song.instrumental).await
}

/// The style line the assistant writes from what was heard and the lyrics.
async fn write_style(state: &AppState, heard: &listen::Heard, facts: &audio_facts::Facts, lyrics: &str, instrumental: bool) -> Result<String, String> {
    let request = listen::yue2_request(heard, facts, "", lyrics, instrumental);
    let mut best: Option<(usize, String)> = None;
    let mut prompt = request.clone();
    for _ in 0..2 {
        let content = crate::assistant_ask(state, listen::YUE2_SYSTEM_PROMPT, &prompt, None, assistant::AssistTarget::Style)
            .await
            .map_err(|(_, Json(error))| error.error)?;
        let caption = listen::normalize_yue2(&content, facts.bpm);
        let issues = listen::validate_yue2(&caption);
        if best.as_ref().is_none_or(|(count, _)| issues.len() < *count) {
            best = Some((issues.len(), caption));
        }
        if issues.is_empty() {
            break;
        }
        prompt = format!("{request}\n\nYour previous answer had these problems; fix them:\n- {}", issues.join("\n- "));
    }
    Ok(best.expect("at least one answer").1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn describe_by_ear_is_fast_by_default_and_accepts_detailed_mode() {
        let default: DescribeOptions = serde_json::from_value(serde_json::json!({})).unwrap();
        assert_eq!(default.quality, listen::DescribeQuality::Fast);
        let detailed: DescribeOptions = serde_json::from_value(serde_json::json!({"quality": "detailed"})).unwrap();
        assert_eq!(detailed.quality, listen::DescribeQuality::Detailed);
        assert!(serde_json::from_value::<DescribeOptions>(serde_json::json!({"quality": "bad"})).is_err());
    }

    #[tokio::test]
    async fn only_the_successful_writer_marks_a_description_as_written() {
        let note = training::HeardNote { genre: "jazz".into(), caption: "A short acoustic trio.".into(), bpm: 95 };
        let fallback = heard_style(&note);
        let written = style_description(note.clone(), Some(Ok(Ok("Assistant style".into()))));
        assert!(written.written);
        assert_eq!(written.style, "Assistant style");
        assert_eq!(written.heard, note);

        let timed_out = tokio::time::timeout(
            std::time::Duration::ZERO,
            std::future::pending::<Result<String, String>>(),
        ).await;
        assert!(timed_out.is_err());
        for attempt in [Some(Ok(Err("writer failed".into()))), Some(timed_out), None] {
            let description = style_description(note.clone(), attempt);
            assert!(!description.written);
            assert_eq!(description.style, fallback);
            assert_eq!(description.heard, note);
        }
    }

    #[test]
    fn silence_and_sub_floor_leakage_are_not_audible_vocals() {
        let cancel = AtomicBool::new(false);
        assert_eq!(has_audible_vocals(&vec![0.0; 80_000], &cancel), Some(false));
        assert_eq!(has_audible_vocals(&vec![0.017; 80_000], &cancel), Some(false));
    }

    #[test]
    fn audible_vocals_require_four_seconds_without_rounding_up_a_partial_frame() {
        let cancel = AtomicBool::new(false);
        let samples = vec![0.018; 64_000];
        assert_eq!(has_audible_vocals(&samples, &cancel), Some(true));
        assert_eq!(has_audible_vocals(&samples[..63_999], &cancel), Some(false));
    }

    #[test]
    fn above_floor_vocals_across_quiet_frames_add_up() {
        let cancel = AtomicBool::new(false);
        let mut samples: Vec<f32> = [0.03, -0.03].repeat(24_000);
        samples[16_000..32_000].fill(0.0);
        samples.extend([0.03, -0.03].repeat(16_000));
        assert_eq!(has_audible_vocals(&samples, &cancel), Some(true));
    }

    #[tokio::test]
    async fn training_download_failure_finishes_prepare_without_taking_the_engine_lease() {
        let engine_use = Arc::new(tokio::sync::RwLock::new(()));
        let job = Job {
            dataset: "dataset".into(), items: Some(vec!["track".into()]), lyrics: true,
            skip_asr: false, style: true, language: Some("en".into()), language_resolved: false, train: None, writer: Writer::Studio,
        };
        let shared = Arc::new(Mutex::new(Some(PrepareStatus::new(&job))));
        stage(&shared, "lookup", vec!["track".into()]);
        update(&shared, |status| status.pending.push("track".into()));
        let outcome = run_on_card(
            async {
                // the engine watchdog starts the engine meanwhile: it takes the very lock the card would
                let _watchdog = engine_use.clone().try_write_owned().expect("the card is free while downloading");
                tokio::task::yield_now().await;
                anyhow::bail!("Hugging Face is unreachable");
            },
            async { panic!("a failed download must not take the card") },
            async { panic!("a failed download must not start the models") },
        ).await.context("download the speech recogniser");
        finish_job(&shared, job, outcome, false);

        assert!(engine_use.try_write().is_ok());
        let status = shared.lock().unwrap();
        let status = status.as_ref().unwrap();
        assert!(status.finished && !status.cancelled);
        assert!(status.stages.is_empty() && status.pending.is_empty());
        let [failure] = status.failures.as_slice() else { panic!("expected a job failure") };
        assert_eq!((failure.item.as_str(), failure.step), ("", "job"));
        assert_eq!(failure.error, "download the speech recogniser: Hugging Face is unreachable");
        assert_eq!(status.retry.as_ref().unwrap().items.as_deref().unwrap(), &[String::from("track")]);
    }

    #[tokio::test]
    async fn the_card_is_taken_only_after_the_downloads_and_held_for_the_work() {
        let engine_use = Arc::new(tokio::sync::RwLock::new(()));
        let events = Mutex::new(Vec::<&str>::new());
        let outcome = run_on_card(
            async {
                events.lock().unwrap().push("download");
                assert!(engine_use.clone().try_write_owned().is_ok(), "the lease is free during the download");
                Ok(())
            },
            async {
                events.lock().unwrap().push("card");
                engine_use.clone().try_write_owned().ok()
            },
            async {
                events.lock().unwrap().push("work");
                assert!(engine_use.try_write().is_err(), "the card is held while the work runs");
                Ok(())
            },
        ).await;
        outcome.unwrap();
        assert_eq!(*events.lock().unwrap(), ["download", "card", "work"]);
        assert!(engine_use.try_write().is_ok(), "the card is released after the work");
    }

    #[tokio::test]
    async fn training_reports_captioner_runtime_download_and_stop_cancels_it() {
        use crate::downloads::{Asset, AssetKind, Downloader};
        let requested = Arc::new(tokio::sync::Notify::new());
        let app = axum::Router::new().route("/cublas", axum::routing::get({
            let requested = requested.clone();
            move || {
                let requested = requested.clone();
                async move {
                    requested.notify_one();
                    std::future::pending::<&'static str>().await
                }
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let asset: &'static Asset = Box::leak(Box::new(Asset {
            id: "captioner-cublas-fixture", label: "Captioner cuBLAS fixture", kind: AssetKind::Model,
            url: Box::leak(format!("http://{address}/cublas").into_boxed_str()), relative_path: "cublas.bin", bytes: 8,
            unzip_into: None, marker: "", pick: &[], vram_gb: None, note: "",
        }));
        let root = tempfile::tempdir().unwrap();
        let downloader = Downloader::new(root.path().to_owned())
            .with_test_http(reqwest::Client::builder().no_proxy().build().unwrap());
        let job = Job { dataset: "d".into(), items: None, lyrics: false, skip_asr: false, style: true, language: None, language_resolved: false, train: None, writer: Writer::Studio };
        let shared = Arc::new(Mutex::new(Some(PrepareStatus::new(&job))));
        let cancel = AtomicBool::new(false);
        let assets = [asset];
        let download = download_captioner_runtime(&shared, &cancel, &downloader, downloader.install_all(training::LISTEN_SCOPE, &assets));
        let stop = async {
            requested.notified().await;
            let active = downloader.active_for(training::LISTEN_SCOPE).await.unwrap();
            assert_eq!((active.done, active.total_bytes), (false, asset.bytes));
            assert_eq!(shared.lock().unwrap().as_ref().unwrap().stages[0].name, "listen");
            cancel.store(true, Ordering::Relaxed);
        };
        let (outcome, ()) = tokio::time::timeout(std::time::Duration::from_secs(5), async { tokio::join!(download, stop) })
            .await.expect("Stop must cancel rather than wait for the server");
        server.abort();
        assert_eq!(outcome.unwrap_err().to_string(), "cancelled");
        assert!(!downloader.is_installed(asset));
        finish_job(&shared, job, Ok(()), cancel.load(Ordering::Relaxed));
        let status = shared.lock().unwrap();
        let status = status.as_ref().unwrap();
        assert!(status.finished && status.cancelled && status.stages.is_empty());
    }

    #[test]
    fn found_lyrics_taken_as_they_are_lose_only_their_times() {
        assert_eq!(plain_lyrics("[0:12] Среди связок\n\n[1:05] [Смех] ха-ха\nбез времени"), "Среди связок\n[Смех] ха-ха\nбез времени");
    }

    #[test]
    fn a_heard_song_gets_its_genre_first_and_its_tempo_last() {
        let note = training::HeardNote { genre: "synthpop, new wave".into(), caption: "A bright synth-pop song with a female vocal.".into(), bpm: 118 };
        assert_eq!(heard_style(&note), "synthpop, new wave. A bright synth-pop song with a female vocal, 118 BPM");
    }

    #[test]
    fn only_a_time_leaves_the_start_of_a_line() {
        assert_eq!(without_time("[1:05] Среди связок"), "Среди связок");
        assert_eq!(without_time("[Смех] ха-ха"), "[Смех] ха-ха");
        assert_eq!(without_time("[x] в горле"), "[x] в горле");
    }

    #[test]
    fn the_language_comes_from_the_letters() {
        let russian = "Ночью в лесу холодно-темно, и горит впотьмах лишь мое окно. ".repeat(10);
        assert_eq!(sung_language([russian.as_str()].into_iter()), Some("ru"));
        let ukrainian = "На Русі зима дуже люта, і в моєму лісі тим паче, їжак іде. ".repeat(10);
        assert_eq!(sung_language([ukrainian.as_str()].into_iter()), Some("uk"));
        assert_eq!(sung_language(["Thanks for all the fish ".repeat(20).as_str()].into_iter()), None);
    }

    fn song(lyrics: training::LyricsState, style: training::StyleState) -> training::DatasetItem {
        training::DatasetItem {
            id: "a".into(),
            title: String::new(),
            artist: String::new(),
            lyrics_source: String::new(),
            style: String::new(),
            lyrics: String::new(),
            instrumental: false,
            file: String::new(),
            seconds: 0.0,
            source: String::new(),
            lyrics_state: lyrics,
            style_state: style,
            heard: None,
            flash_meta: Default::default(),
        }
    }

    #[test]
    fn training_lyrics_language_uses_this_jobs_lookup_and_survives_retry() {
        let fresh: Job = serde_json::from_value(serde_json::json!({
            "dataset": "d", "lyrics": true, "style": false, "language": null,
        })).unwrap();
        let english = [("en".into(), "Thanks for all the fish ".repeat(20))];
        let russian = [("ru".into(), "Ночью в лесу холодно-темно, и горит впотьмах лишь моё окно. ".repeat(6))];
        for (original, later, expected) in [(&english, &russian, None), (&russian, &english, Some("ru"))] {
            let mut job = fresh.clone();
            assert!(record_recogniser_language(&mut job, original));
            let shared = Arc::new(Mutex::new(Some(PrepareStatus::new(&job))));
            finish_job(&shared, job, Err(anyhow::anyhow!("download failed")), false);
            let job = shared.lock().unwrap().as_ref().unwrap().retry.clone().unwrap();
            assert_eq!(job.language.as_deref(), expected);

            let mut retry: Job = serde_json::from_slice(&serde_json::to_vec(&job).unwrap()).unwrap();
            assert!(!record_recogniser_language(&mut retry, later));
            assert_eq!(retry.language.as_deref(), expected);
        }
        let mut explicit = Job { language: Some("en".into()), ..fresh };
        assert!(!record_recogniser_language(&mut explicit, &russian));
        assert_eq!(explicit.language.as_deref(), Some("en"));
    }

    #[test]
    fn a_song_leaves_the_queue_once_its_steps_are_behind() {
        use training::{LyricsState as L, StyleState as S};
        let job = Job { dataset: "d".into(), items: None, lyrics: true, skip_asr: false, style: true, language: None, language_resolved: false, train: None, writer: Writer::Studio };
        // found lyrics wait for the writing, whatever else is done
        assert!(has_work(&song(L::Found, S::Done), &job, true, Passed::Listening));
        assert!(!has_work(&song(L::Found, S::Done), &job, true, Passed::Writing));
        // a song the recogniser missed has nothing ahead once the lyrics step passed
        assert!(!has_work(&song(L::Wanted, S::Done), &job, true, Passed::Lyrics));
        // with no listening model a wanted style is no work
        assert!(!has_work(&song(L::Done, S::Wanted), &job, false, Passed::Nothing));
        // a heard song, cut off before its style was written, is picked up
        assert!(has_work(&song(L::Done, S::Heard), &job, false, Passed::Writing));
        // a lyrics-only job leaves the style alone
        let lyrics_only = Job { style: false, ..job.clone() };
        assert!(!has_work(&song(L::Done, S::Heard), &lyrics_only, true, Passed::Nothing));
    }

    #[test]
    fn mixed_dataset_can_use_lyrics_found_without_sending_missing_items_to_asr() {
        use training::{LyricsState as L, StyleState as S};
        let saved = serde_json::json!({
            "dataset": "d", "items": null, "lyrics": true, "style": false,
            "language": null, "train": null, "writer": "studio"
        });
        let original: Job = serde_json::from_value(saved).unwrap();
        assert!(!original.skip_asr);
        let skip = Job { skip_asr: true, ..original.clone() };
        let ready = song(L::Done, S::Done);
        let found = song(L::Found, S::Done);
        let missing = song(L::Wanted, S::Done);
        let mixed = [&ready, &found, &missing];
        assert_eq!(mixed.into_iter().filter(|item| needs_recogniser(&original, item)).count(), 1);
        assert!(!mixed.into_iter().any(|item| needs_recogniser(&skip, item)));
        assert!(has_work(&missing, &skip, false, Passed::Nothing)); // database lookup still runs
        assert!(has_work(&found, &skip, false, Passed::Lyrics)); // found lyrics can be laid out
        assert!(!has_work(&ready, &skip, false, Passed::Nothing));
        assert!(!has_work(&missing, &skip, false, Passed::Lyrics));
        let resumed: Job = serde_json::from_value(serde_json::to_value(&skip).unwrap()).unwrap();
        assert!(resumed.skip_asr);
    }

    #[test]
    fn transcript_moves_leading_punctuation_back() {
        let words = vec![(0.0, "hello".to_string()), (0.3, "there".to_string()), (2.0, ", again".to_string())];
        let text = transcript(&words).expect("words");
        assert!(text.starts_with("[0:00] hello there"), "{text}");
        assert!(transcript(&[(0.0, "<unk>".to_string())]).is_none());
    }

    #[test]
    fn recognised_lyrics_are_lines_without_times() {
        let words = vec![(0.0, "hello".to_string()), (0.3, "there.".to_string()), (2.0, "again".to_string()), (2.2, "now".to_string())];
        assert_eq!(recognised_lyrics(&words).as_deref(), Some("hello there.\nagain now"));
        assert!(recognised_lyrics(&[(0.0, "<unk>".to_string())]).is_none());
    }
}
