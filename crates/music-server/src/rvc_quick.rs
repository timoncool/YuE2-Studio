use std::collections::BTreeMap;
use std::future::Future;
use std::path::{Path as FsPath, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use anyhow::Context;
use axum::{
    Json,
    extract::{FromRef, Path, State, rejection::JsonRejection},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    AppState, MusicJobStatus, StemRevisions, coded_error, htdemucs_installed, roformer_on_card, rvc_audition,
    rvc_apply::{self, ApplyRequest, Backend},
    rvc_voices, separate_song_audio, separation, stem_path,
};

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub(super) struct Options {
    pub(super) voice_id: String,
    #[serde(default)]
    pub(super) backend: Backend,
    #[serde(default)]
    pub(super) semitone_shift: i32,
    #[serde(default)]
    pub(super) retrieval_blend: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub(super) struct Request {
    #[serde(default)]
    kind: Kind,
    song_id: String,
    voice_id: Option<String>,
    reference: Option<Reference>,
    backend: Option<Backend>,
    semitone_shift: Option<i32>,
    retrieval_blend: Option<f64>,
    start_seconds: Option<f64>,
    end_seconds: Option<f64>,
    #[serde(default)]
    reseparate: bool,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Kind {
    #[default]
    Take,
    Preview,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Model {
    SeedVc,
    SoulxSingerSvc,
}

impl Model {
    fn id(self) -> &'static str {
        match self {
            Self::SeedVc => "seed_vc",
            Self::SoulxSingerSvc => "soulx_singer_svc",
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
struct Reference {
    song_id: Option<String>,
    upload_id: Option<String>,
    start_seconds: Option<f64>,
    end_seconds: Option<f64>,
    #[serde(default)]
    separate: bool,
    title: Option<String>,
    model: Model,
}

impl Reference {
    fn key(&self) -> Value {
        json!({
            "song_id": self.song_id, "upload_id": self.upload_id, "separate": self.separate,
            "start_seconds": self.start_seconds, "end_seconds": self.end_seconds, "model": self.model
        })
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct ReferenceLabel {
    title: String,
    model: Model,
}

fn selection_path(state: &AppState) -> std::path::PathBuf {
    crate::update_data_root(state).join("rvc/selection.json")
}

fn selection(state: &AppState) -> Result<Option<Options>, Failure> {
    match std::fs::read(selection_path(state)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(internal),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(internal(error)),
    }
}

pub(super) async fn select(
    State(state): State<AppState>,
    options: Result<Json<Options>, JsonRejection>,
) -> Result<Json<Options>, Failure> {
    let Json(options) = options.map_err(|error| invalid(error.body_text()))?;
    rvc_apply::check_options(options.semitone_shift, options.retrieval_blend)?;
    installed_voice(&state, &options.voice_id)?;
    let path = selection_path(&state);
    let parent = path.parent().expect("RVC settings are in the rvc folder");
    std::fs::create_dir_all(parent).map_err(internal)?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(internal)?;
    serde_json::to_writer(file.as_file_mut(), &options).map_err(internal)?;
    file.persist(path).map_err(internal)?;
    Ok(Json(options))
}

pub(super) async fn selected(State(state): State<AppState>) -> Result<Json<Option<Options>>, Failure> {
    Ok(Json(selection(&state)?.filter(|options| installed_voice(&state, &options.voice_id).is_ok())))
}

pub(super) fn installed_voice(state: &AppState, voice_id: &str) -> Result<rvc_voices::Voice, Failure> {
    if voice_id.len() != 64 || !voice_id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(invalid("Use an installed RVC voice ID."));
    }
    let voice_root = crate::update_data_root(state).join("rvc/voices");
    rvc_voices::read_voice(&voice_root, voice_id).ok_or_else(|| coded_error(
        StatusCode::NOT_FOUND, "voice_missing", "Этого голоса больше нет.",
    ))
}

#[derive(Default)]
pub(super) struct Queue {
    history: Mutex<Option<Arc<Mutex<History>>>>,
    convert: tokio::sync::Mutex<()>,
    pub(super) separation: Arc<tokio::sync::Mutex<()>>,
    pub(super) installer: rvc_apply::Installer,
}

/// How many jobs of each kind the queue remembers, in memory and on disk.
const HISTORY: usize = 50;

struct History {
    path: PathBuf,
    jobs: BTreeMap<String, Entry>,
}

struct Entry {
    progress: Progress,
    cancelled: Arc<tokio::sync::Notify>,
}

impl From<Progress> for Entry {
    fn from(progress: Progress) -> Self {
        Self { progress, cancelled: Arc::default() }
    }
}

impl History {
    fn restore(path: PathBuf) -> anyhow::Result<Self> {
        let mut jobs = BTreeMap::new();
        match std::fs::File::open(&path) {
            Ok(file) => match serde_json::from_reader::<_, Vec<Progress>>(file) {
                Ok(saved) => {
                    for progress in saved.into_iter().filter(|progress| progress.kind == Kind::Take) {
                        jobs.insert(progress.id.clone(), Entry::from(progress));
                    }
                }
                Err(error) => {
                    let aside = path.with_extension("corrupt.json");
                    std::fs::rename(&path, &aside).with_context(|| {
                        format!("Setting aside the unreadable vocal replacement queue ({error})")
                    })?;
                    eprintln!(
                        "[ERROR] The vocal replacement queue was unreadable ({error}); kept as {}",
                        aside.display()
                    );
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error).context("Opening the vocal replacement queue"),
        }
        let mut changed = false;
        for entry in jobs.values_mut() {
            let progress = &mut entry.progress;
            if progress.status.active() {
                progress.set_stage(Stage::Interrupted);
                progress.code = Some("interrupted".into());
                progress.detail = Some("Задание прервано перезапуском студии.".into());
                changed = true;
            } else {
                changed |= progress.conversion_progress.take().is_some();
            }
        }
        let history = Self { path, jobs };
        if changed {
            history.save()?;
        }
        Ok(history)
    }

    fn save(&self) -> anyhow::Result<()> {
        let queue: Vec<_> = self.jobs.values().rev()
            .map(|entry| &entry.progress)
            .filter(|job| job.kind == Kind::Take)
            .take(HISTORY)
            .collect();
        let parent = self.path.parent().context("Missing queue directory")?;
        std::fs::create_dir_all(parent)?;
        let mut file = tempfile::NamedTempFile::new_in(parent)?;
        serde_json::to_writer(file.as_file_mut(), &queue)?;
        file.as_file().sync_all()?;
        file.persist(&self.path).context("Saving the vocal replacement queue")?;
        Ok(())
    }

    /// Memory keeps what the disk keeps: the last `HISTORY` finished jobs of each kind; running ones are never dropped.
    fn evict_finished(&mut self) {
        for kind in [Kind::Take, Kind::Preview] {
            let finished: Vec<String> = self.jobs.values().rev()
                .filter(|entry| entry.progress.kind == kind && !entry.progress.status.active())
                .skip(HISTORY).map(|entry| entry.progress.id.clone()).collect();
            for id in finished {
                self.jobs.remove(&id);
            }
        }
    }

    fn update(&mut self, progress: Progress) -> anyhow::Result<()> {
        let entry = self.jobs.get_mut(&progress.id).expect("running job is registered");
        let id = progress.id.clone();
        let persistent = progress.kind == Kind::Take;
        let previous = std::mem::replace(&mut entry.progress, progress);
        if persistent && let Err(error) = self.save() {
            self.jobs.get_mut(&id).expect("running job is registered").progress = previous;
            return Err(error);
        }
        Ok(())
    }
}

impl Queue {
    fn history(&self, root: &FsPath) -> anyhow::Result<Arc<Mutex<History>>> {
        let mut history = self.history.lock().unwrap();
        if let Some(history) = history.as_ref() {
            return Ok(history.clone());
        }
        let restored = Arc::new(Mutex::new(History::restore(root.join("rvc/quick.json"))?));
        *history = Some(restored.clone());
        Ok(restored)
    }

    pub(super) fn restore(&self, root: &FsPath) -> anyhow::Result<()> {
        self.history(root).map(|_| ())
    }
}

pub(super) struct Run {
    id: String,
    history: Arc<Mutex<History>>,
    cancelled: Arc<tokio::sync::Notify>,
}

pub(super) struct Commit<'a> {
    history: MutexGuard<'a, History>,
    progress: Progress,
}

impl Commit<'_> {
    pub(super) fn complete(mut self, take: Value) -> anyhow::Result<()> {
        self.progress.complete(take);
        self.history.update(self.progress)
    }

    pub(super) fn complete_preview(mut self, preview: rvc_audition::Preview) -> anyhow::Result<()> {
        anyhow::ensure!(self.progress.kind == Kind::Preview, "Cannot publish a preview for a take.");
        self.progress.preview = Some(preview);
        self.progress.set_stage(Stage::Completed);
        self.history.update(self.progress)
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub(super) struct Progress {
    id: String,
    kind: Kind,
    song_id: String,
    voice_id: Option<String>,
    reference: Option<ReferenceLabel>,
    label: String,
    backend: Backend,
    semitone_shift: i32,
    retrieval_blend: f64,
    status: Stage,
    #[serde(skip_serializing_if = "Option::is_none")]
    waiting: Option<Waiting>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    conversion_progress: Option<f64>,
    take: Option<Value>,
    existing_take_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    preview: Option<rvc_audition::Preview>,
    code: Option<String>,
    detail: Option<String>,
    request: Request,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Stage {
    Queued,
    Separating,
    Converting,
    Completed,
    Cancelled,
    Failed,
    Interrupted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Waiting {
    Song,
    Score,
    Training,
    Engine,
    Replace,
    Separation,
}

impl Stage {
    fn active(self) -> bool {
        matches!(self, Self::Queued | Self::Separating | Self::Converting)
    }
}

impl Progress {
    fn set_stage(&mut self, stage: Stage) {
        self.status = stage;
        self.waiting = None;
        if stage != Stage::Converting {
            self.conversion_progress = None;
        }
    }

    fn complete(&mut self, take: Value) {
        self.take = Some(take);
        self.set_stage(Stage::Completed);
    }
}

impl Run {
    pub(super) fn id(&self) -> &str {
        &self.id
    }

    pub(super) fn commit(&self) -> anyhow::Result<Commit<'_>> {
        let history = self.history.lock().unwrap();
        let progress = history.jobs[&self.id].progress.clone();
        anyhow::ensure!(progress.status.active(), "RVC conversion cancelled.");
        Ok(Commit { history, progress })
    }

    pub(super) fn cancelled(&self) -> bool {
        self.history.lock().unwrap().jobs[&self.id].progress.status == Stage::Cancelled
    }

    fn cancel(&self) -> Result<Progress, Failure> {
        let mut history = self.history.lock().unwrap();
        let mut progress = history.jobs[&self.id].progress.clone();
        if progress.status.active() {
            progress.set_stage(Stage::Cancelled);
            progress.code = Some("cancelled".into());
            progress.detail = Some("Отменено. Оригинал не тронут.".into());
            history.update(progress.clone()).map_err(internal)?;
            self.cancelled.notify_one();
        }
        Ok(progress)
    }

    fn progress(&self) -> Progress {
        self.history.lock().unwrap().jobs[&self.id].progress.clone()
    }

    fn transition(&self, stage: Stage, waiting: Option<Waiting>) -> Result<(), Failure> {
        let mut commit = self.commit().map_err(|_| cancelled())?;
        if commit.progress.status == stage && commit.progress.waiting == waiting {
            return Ok(());
        }
        commit.progress.set_stage(stage);
        commit.progress.waiting = waiting;
        commit.history.update(commit.progress).map_err(internal)
    }

    pub(super) fn converting(&self) -> Result<(), Failure> {
        self.transition(Stage::Converting, None)
    }

    pub(super) fn set_conversion_progress(&self, fraction: Option<f64>) -> anyhow::Result<()> {
        let mut commit = self.commit()?;
        if commit.progress.kind != Kind::Take {
            return Ok(());
        }
        anyhow::ensure!(commit.progress.status == Stage::Converting, "The take is not converting.");
        let previous = commit.progress.conversion_progress;
        if let Some(fraction) = fraction {
            anyhow::ensure!((0.0..=1.0).contains(&fraction), "Invalid RVC conversion progress.");
            if previous.is_some_and(|previous| fraction <= previous) {
                return Ok(());
            }
        } else if previous.is_none() {
            return Ok(());
        }
        commit.progress.conversion_progress = fraction;
        commit.history.update(commit.progress)
    }

    pub(super) async fn wait_for<T>(
        &self,
        reason: Waiting,
        resource: impl Future<Output = T>,
    ) -> Result<T, Failure> {
        self.transition(Stage::Queued, Some(reason))?;
        self.or_cancel(resource).await
    }

    async fn or_cancel<T>(&self, pending: impl Future<Output = T>) -> Result<T, Failure> {
        if self.cancelled() {
            return Err(cancelled());
        }
        tokio::select! {
            biased;
            _ = self.cancelled.notified() => Err(cancelled()),
            value = pending => Ok(value),
        }
    }
}

pub(super) type Failure = (StatusCode, Json<Value>);

pub(super) fn internal(error: impl std::fmt::Display) -> Failure {
    coded_error(StatusCode::INTERNAL_SERVER_ERROR, "conversion_failed", error.to_string())
}

pub(super) fn invalid(error: impl Into<String>) -> Failure {
    coded_error(StatusCode::BAD_REQUEST, "invalid_request", error)
}

fn cancelled() -> Failure {
    coded_error(StatusCode::CONFLICT, "cancelled", "Отменено. Оригинал не тронут.")
}

pub(super) async fn start(
    State(state): State<AppState>,
    request: Result<Json<Request>, JsonRejection>,
) -> Result<(StatusCode, Json<Progress>), Failure> {
    let Json(request) = request.map_err(|error| invalid(error.body_text()))?;
    enqueue(state, request).map(|job| (StatusCode::ACCEPTED, Json(job)))
}

/// A stem track is already a part of another song and has no stems of its own to take.
fn is_stem_track(song: &crate::library::Song) -> bool {
    song.metadata["derived"]["tool"] == "stems"
}

pub(super) fn source_song(state: &AppState, song_id: &str) -> Result<crate::library::Song, Failure> {
    let song = state
        .library
        .get_song(song_id)
        .map_err(internal)?
        .ok_or_else(|| coded_error(StatusCode::NOT_FOUND, "song_not_found", "Песни больше нет."))?;
    if crate::library::is_trashed(&song) {
        return Err(coded_error(StatusCode::CONFLICT, "song_trashed", "Песня в корзине."));
    }
    if is_stem_track(&song) {
        return Err(coded_error(
            StatusCode::BAD_REQUEST, "song_is_stem", "Это дорожка песни. Выберите саму песню.",
        ));
    }
    Ok(song)
}

pub(super) fn source_audio(state: &AppState, song: &crate::library::Song) -> Result<PathBuf, Failure> {
    state.library.media_path_for_song(song).filter(|path| path.is_file()).ok_or_else(|| {
        coded_error(StatusCode::CONFLICT, "song_file_missing", "Файл песни пропал с диска.")
    })
}

fn sample_missing() -> Failure {
    coded_error(StatusCode::BAD_REQUEST, "sample_missing", "Образец пропал.")
}

fn sample_too_short() -> Failure {
    coded_error(StatusCode::BAD_REQUEST, "sample_too_short", "Образец короче секунды.")
}

impl Reference {
    fn bounds(&self) -> Result<Option<(f64, f64)>, Failure> {
        match (self.start_seconds, self.end_seconds) {
            (Some(start), Some(end)) if start.is_finite() && start >= 0.0 && end.is_finite() => {
                if end - start < 1.0 {
                    return Err(sample_too_short());
                }
                Ok(Some((start, end)))
            }
            (None, None) => Ok(None),
            _ => Err(invalid("Both sample bounds must be valid seconds.")),
        }
    }

    fn song(&self, state: &AppState, id: &str) -> Result<(crate::library::Song, PathBuf), Failure> {
        let song = state.library.get_song(id).map_err(internal)?
            .filter(|song| !crate::library::is_trashed(song))
            .ok_or_else(sample_missing)?;
        let audio = state.library.media_path_for_song(&song)
            .filter(|path| path.is_file()).ok_or_else(sample_missing)?;
        Ok((song, audio))
    }

    fn upload(&self, state: &AppState, id: &str) -> Result<PathBuf, Failure> {
        if !id.starts_with("reference-") {
            return Err(sample_missing());
        }
        crate::processing::workspace_file(state.library.media_dir(), id).ok_or_else(sample_missing)
    }

    fn label(&self, state: &AppState) -> Result<ReferenceLabel, Failure> {
        self.bounds()?;
        let source_title = match (&self.song_id, &self.upload_id) {
            (Some(id), None) => self.song(state, id)?.0.title,
            (None, Some(id)) if !self.separate => {
                self.upload(state, id)?;
                "Образец".into()
            }
            _ => return Err(invalid("Choose one sample song or an uploaded reference.")),
        };
        let title = self.title.as_deref().map(str::trim).filter(|title| !title.is_empty())
            .map_or(source_title, str::to_owned);
        Ok(ReferenceLabel { title, model: self.model })
    }
}

impl Request {
    fn preview_range(&self) -> Result<rvc_audition::Range, Failure> {
        let (start, end) = self.start_seconds.zip(self.end_seconds)
            .ok_or_else(rvc_audition::range_error)?;
        rvc_audition::Range::new(start, end)
    }

    fn validate(&self) -> Result<(), Failure> {
        if self.reference.is_some() && (
            self.voice_id.is_some() || self.kind == Kind::Preview || self.backend.is_some()
                || self.semitone_shift.is_some() || self.retrieval_blend.is_some()
        ) {
            return Err(invalid("A sample cannot be combined with a voice, its options, or a preview."));
        }
        if self.kind == Kind::Preview {
            self.preview_range()?;
        } else if self.start_seconds.is_some() || self.end_seconds.is_some() {
            return Err(invalid("Top-level time bounds are only for a preview."));
        }
        rvc_apply::check_options(self.semitone_shift.unwrap_or(0), self.retrieval_blend.unwrap_or(0.0))?;
        Ok(())
    }

    fn progress(self, state: &AppState) -> Result<Progress, Failure> {
        self.validate()?;
        let (voice_id, reference, label, backend, semitone_shift, retrieval_blend) =
            if let Some(reference) = &self.reference {
                let reference = reference.label(state)?;
                let label = format!("по образцу «{}»", reference.title);
                (None, Some(reference), label, Backend::Auto, 0, 0.0)
            } else {
                let stored = if self.voice_id.is_none() || self.backend.is_none()
                    || self.semitone_shift.is_none() || self.retrieval_blend.is_none()
                {
                    selection(state)?
                } else {
                    None
                };
                let voice_id = chosen_voice(self.voice_id.as_deref(), stored.as_ref())?;
                let backend = self.backend.unwrap_or_else(|| {
                    stored.as_ref().map_or(Backend::Auto, |options| options.backend)
                });
                let shift = self.semitone_shift.unwrap_or_else(|| {
                    stored.as_ref().map_or(0, |options| options.semitone_shift)
                });
                let blend = self.retrieval_blend.unwrap_or_else(|| {
                    stored.as_ref().map_or(0.0, |options| options.retrieval_blend)
                });
                rvc_apply::check_options(shift, blend)?;
                let voice = installed_voice(state, &voice_id)?;
                (Some(voice_id), None, voice.title().to_owned(), backend, shift, blend)
            };
        source_audio(state, &source_song(state, &self.song_id)?)?;
        Ok(Progress {
            id: uuid::Uuid::now_v7().to_string(),
            kind: self.kind,
            song_id: self.song_id.clone(),
            voice_id, reference, label, backend, semitone_shift, retrieval_blend,
            status: Stage::Queued,
            waiting: None,
            conversion_progress: None,
            take: None,
            existing_take_id: None,
            preview: None,
            code: None,
            detail: None,
            request: self,
        })
    }
}

/// The voice a replacement sings with: the one asked for, else the saved choice.
fn chosen_voice(asked: Option<&str>, stored: Option<&Options>) -> Result<String, Failure> {
    asked.map(str::to_owned)
        .or_else(|| stored.map(|options| options.voice_id.clone()))
        .ok_or_else(|| coded_error(StatusCode::BAD_REQUEST, "no_voice_selected", "Выберите голос."))
}

impl Progress {
    fn matches_running(&self, other: &Self) -> bool {
        other.status.active()
            && self.kind == other.kind
            && self.song_id == other.song_id
            && self.voice_id == other.voice_id
            && self.backend == other.backend
            && self.semitone_shift == other.semitone_shift
            && self.retrieval_blend == other.retrieval_blend
            && self.request.reference.as_ref().map(Reference::key)
                == other.request.reference.as_ref().map(Reference::key)
            && self.request.start_seconds == other.request.start_seconds
            && self.request.end_seconds == other.request.end_seconds
            && self.request.reseparate == other.request.reseparate
    }
}

fn enqueue(state: AppState, request: Request) -> Result<Progress, Failure> {
    let progress = request.progress(&state)?;
    let (progress, run) = state.rvc_quick.register(crate::update_data_root(&state), &state.library, progress)?;
    if let Some(run) = run {
        tokio::spawn(process(state, run));
    }
    Ok(progress)
}

impl Queue {
    fn register(
        &self, root: &FsPath, library: &crate::library::Library, mut progress: Progress,
    ) -> Result<(Progress, Option<Arc<Run>>), Failure> {
        let history = self.history(root).map_err(internal)?;
        let mut store = history.lock().unwrap();
        if let Some(running) = store.jobs.values().map(|entry| &entry.progress)
            .find(|other| progress.matches_running(other)).cloned()
        {
            return Ok((running, None));
        }
        if progress.kind == Kind::Take && !progress.request.reseparate
            && let Some(take) = saved_take(library, &progress).map_err(internal)?
        {
            let id = take["song_id"].as_str().expect("saved take has a song ID");
            progress.existing_take_id = Some(id.to_owned());
            progress.complete(take);
        }
        let entry = Entry::from(progress.clone());
        let run = Arc::new(Run {
            id: progress.id.clone(),
            history: history.clone(),
            cancelled: entry.cancelled.clone(),
        });
        store.jobs.insert(progress.id.clone(), entry);
        if progress.kind == Kind::Take && let Err(error) = store.save() {
            store.jobs.remove(&progress.id);
            return Err(internal(error));
        }
        store.evict_finished();
        let run = progress.status.active().then_some(run);
        Ok((progress, run))
    }

    fn list(&self, root: &FsPath) -> Result<Vec<Progress>, Failure> {
        let history = self.history(root).map_err(internal)?;
        let store = history.lock().unwrap();
        Ok(store.jobs.values().rev()
            .map(|entry| &entry.progress)
            .filter(|job| job.kind == Kind::Take)
            .cloned().collect())
    }
}

fn saved_take(
    library: &crate::library::Library,
    progress: &Progress,
) -> anyhow::Result<Option<Value>> {
    let requested = serde_json::to_value(progress.backend)?;
    let reference = progress.request.reference.as_ref().map(Reference::key);
    Ok(library.list_songs()?.into_iter().find_map(|song| {
        let details = &song.metadata["derived"];
        let settings = &details["settings"];
        let same_input = if let Some(reference) = &reference {
            settings.get("reference") == Some(reference)
        } else {
            details["tool"] == "rvc"
                && settings["voice_id"].as_str() == progress.voice_id.as_deref()
                && settings["requested_backend"] == requested
        };
        (details["from"] == progress.song_id
            && same_input
            && settings["quick"] == true
            && settings["semitone_shift"].as_i64().unwrap_or(0) == i64::from(progress.semitone_shift)
            && settings["requested_retrieval_blend"].as_f64()
                .or_else(|| settings["retrieval_blend"].as_f64()).unwrap_or(0.0) == progress.retrieval_blend
            && library
                .media_path_for_song(&song)
                .is_some_and(|path| path.is_file()))
        .then(|| {
            json!({
                "song_id": song.id, "audio_url": format!("/v1/library/media/{}", song.id),
                "requested_backend": settings["requested_backend"], "effective_backend": settings["effective_backend"],
                "fallback_reason": settings["fallback_reason"],
            })
        })
    }))
}

pub(super) struct QueueRead {
    root: PathBuf,
    queue: Arc<Queue>,
    auditions: Arc<rvc_audition::Cache>,
}

impl FromRef<AppState> for QueueRead {
    fn from_ref(state: &AppState) -> Self {
        Self {
            root: crate::update_data_root(state).to_path_buf(),
            queue: state.rvc_quick.clone(),
            auditions: state.rvc_auditions.clone(),
        }
    }
}

impl QueueRead {
    fn read(&self, id: &str) -> Result<Run, Failure> {
        let history = self.queue.history(&self.root).map_err(internal)?;
        let cancelled = {
            let store = history.lock().unwrap();
            let entry = store.jobs.get(id).ok_or_else(rvc_audition::expired)?;
            if entry.progress.kind == Kind::Preview && entry.progress.status == Stage::Completed
                && !self.auditions.contains(id)
            {
                return Err(rvc_audition::expired());
            }
            entry.cancelled.clone()
        };
        Ok(Run { id: id.to_owned(), history, cancelled })
    }
}

pub(super) async fn list(State(state): State<QueueRead>) -> Result<Json<Vec<Progress>>, Failure> {
    state.queue.list(&state.root).map(Json)
}

pub(super) async fn status(
    State(state): State<QueueRead>,
    Path(id): Path<String>,
) -> Result<Json<Progress>, Failure> {
    Ok(Json(state.read(&id)?.progress()))
}

pub(super) async fn cancel(
    State(state): State<QueueRead>,
    Path(id): Path<String>,
) -> Result<Json<Progress>, Failure> {
    Ok(Json(state.read(&id)?.cancel()?))
}

async fn process(state: AppState, run: Arc<Run>) {
    let result = async {
        wait_for_studio(&state, &run).await?;
        let _guard = match state.rvc_quick.convert.try_lock() {
            Ok(guard) => guard,
            Err(_) => run.wait_for(Waiting::Replace, state.rvc_quick.convert.lock()).await?,
        };
        wait_for_studio(&state, &run).await?;
        process_job(&state, &run).await
    }.await;
    if let Err((_, Json(error))) = result {
        let mut store = run.history.lock().unwrap();
        let mut progress = store.jobs[&run.id].progress.clone();
        if progress.status.active() {
            progress.set_stage(Stage::Failed);
            progress.code = error["code"].as_str().map(str::to_owned);
            progress.detail = error["error"].as_str().map(str::to_owned);
            if let Err(error) = store.update(progress.clone()) {
                eprintln!("Could not save failed vocal replacement {}: {error:#}", run.id);
                progress.code = Some("conversion_failed".into());
                progress.detail = Some(format!("Could not save the failed job: {error:#}"));
                store.jobs.get_mut(&run.id).expect("running job is registered").progress = progress;
            }
        }
    }
}

async fn studio_waiting(state: &AppState) -> Option<Waiting> {
    if state.jobs.read().await.values()
        .any(|job| matches!(job.status, MusicJobStatus::Queued | MusicJobStatus::Running))
    {
        Some(Waiting::Song)
    } else if crate::score_at_work(state).await {
        Some(Waiting::Score)
    } else if state.training.active_run().await.is_some() {
        Some(Waiting::Training)
    } else {
        None
    }
}

async fn wait_for_studio(state: &AppState, run: &Run) -> Result<(), Failure> {
    while let Some(reason) = studio_waiting(state).await {
        run.wait_for(reason, tokio::time::sleep(Duration::from_millis(250))).await?;
    }
    let progress = run.progress();
    if progress.waiting.is_some() {
        run.transition(Stage::Queued, None)?;
    } else if !progress.status.active() {
        return Err(cancelled());
    }
    Ok(())
}

pub(super) async fn wait_for_engine(
    state: &AppState, run: &Run,
) -> Result<tokio::sync::OwnedRwLockWriteGuard<()>, Failure> {
    loop {
        wait_for_studio(state, run).await?;
        let lease = match state.engine_use.clone().try_write_owned() {
            Ok(lease) => lease,
            Err(_) => run.wait_for(Waiting::Engine, state.engine_use.clone().write_owned()).await?,
        };
        if studio_waiting(state).await.is_none() {
            run.converting()?;
            return Ok(lease);
        }
    }
}

async fn process_job(state: &AppState, run: &Arc<Run>) -> Result<(), Failure> {
    let progress = run.progress();
    let song = source_song(state, &progress.song_id)?;
    let source = source_audio(state, &song)?;
    crate::evict_kept_models(state, "to convert vocals").await;
    let separation = match state.rvc_quick.separation.try_lock() {
        Ok(guard) => guard,
        Err(_) => run.wait_for(Waiting::Separation, state.rvc_quick.separation.lock()).await?,
    };
    wait_for_studio(state, run).await?;
    prepare_stems(
        state, run.clone(), &song.id, source, progress.request.reseparate, progress.kind == Kind::Take,
    ).await?;
    if let Some(reference) = &progress.request.reference {
        let sample = prepare_reference(state, run, reference, &song.id).await?;
        drop(separation);
        run.converting()?;
        return process_reference(state, run, &song, &progress, reference, sample.id()).await;
    }
    drop(separation);
    let voice_id = progress.voice_id.ok_or_else(|| internal("Missing job voice"))?;
    let request = ApplyRequest {
        song_id: progress.song_id,
        voice_id,
        backend: progress.backend,
        semitone_shift: progress.semitone_shift,
        retrieval_blend: progress.retrieval_blend,
    };
    match progress.kind {
        Kind::Take => rvc_apply::apply_with(state.clone(), request, Some(run.clone())).await?,
        Kind::Preview => {
            let mut range = progress.request.preview_range()?;
            range.run = Some(run.clone());
            rvc_audition::render(state.clone(), request, range).await?
        }
    };
    Ok(())
}

enum Sample {
    Upload(String),
    Clip { _path: tempfile::TempPath, id: String },
}

impl Sample {
    fn id(&self) -> &str {
        match self {
            Self::Upload(id) | Self::Clip { id, .. } => id,
        }
    }
}

async fn prepare_reference(
    state: &AppState, run: &Arc<Run>, reference: &Reference, target_id: &str,
) -> Result<Sample, Failure> {
    let bounds = reference.bounds()?;
    let source = if let Some(id) = &reference.song_id {
        let (song, media) = reference.song(state, id)?;
        if reference.separate && !is_stem_track(&song) {
            if id != target_id {
                prepare_stems(state, run.clone(), &song.id, media, false, false).await?;
            }
            stem_path(state, &song.id, "vocals")
        } else {
            media
        }
    } else {
        let id = reference.upload_id.as_ref().ok_or_else(sample_missing)?;
        let source = reference.upload(state, id)?;
        if bounds.is_none() {
            return Ok(Sample::Upload(id.clone()));
        }
        source
    };
    let workspace = crate::processing::workspace(state.library.media_dir());
    tokio::task::spawn_blocking(move || {
        let whole = crate::audio_pcm::decode_stereo(&source).map_err(conversion_failed)?;
        let sample = clip_reference(whole, bounds)?;
        std::fs::create_dir_all(&workspace).map_err(internal)?;
        let file = tempfile::Builder::new().prefix("reference-").suffix(".wav")
            .tempfile_in(&workspace).map_err(internal)?;
        std::fs::write(file.path(), crate::audio_pcm::wav_f32_bytes(&sample).map_err(internal)?)
            .map_err(internal)?;
        let path = file.into_temp_path();
        let id = path.file_name().and_then(|name| name.to_str())
            .ok_or_else(|| internal("Invalid sample filename"))?.to_owned();
        Ok(Sample::Clip { _path: path, id })
    }).await.map_err(internal)?
}

fn clip_reference(
    whole: audio_post::Stereo, bounds: Option<(f64, f64)>,
) -> Result<audio_post::Stereo, Failure> {
    let sample = if let Some((start, end)) = bounds {
        let rate = f64::from(whole.rate);
        let first = ((start * rate) as usize).min(whole.frames());
        let last = ((end * rate) as usize).min(whole.frames());
        audio_post::Stereo::new(
            whole.left[first..last].to_vec(), whole.right[first..last].to_vec(), whole.rate,
        )
    } else {
        crate::seed_vc::loudest_window(whole, crate::seed_vc::LONGEST_SAMPLE)
    };
    if (sample.frames() as f64) < f64::from(sample.rate) {
        return Err(sample_too_short());
    }
    Ok(sample)
}

fn conversion_failed(error: impl std::fmt::Display) -> Failure {
    coded_error(StatusCode::BAD_GATEWAY, "conversion_failed", error.to_string())
}

async fn process_reference(
    state: &AppState, run: &Arc<Run>, original: &crate::library::Song,
    progress: &Progress, reference: &Reference, upload_id: &str,
) -> Result<(), Failure> {
    let input = crate::seed_vc::Apply::new(original.id.clone(), upload_id.to_owned(), reference.model.id());
    let queued = crate::seed_vc::Queued {
        run: run.clone(), label: progress.label.clone(), reference: reference.key(),
    };
    crate::seed_vc::convert(state.clone(), input, Some(queued)).await
        .map_err(|(status, Json(error))| coded_error(status, &error.code, error.error))?;
    Ok(())
}

async fn prepare_stems(
    state: &AppState, run: Arc<Run>, id: &str, source: PathBuf, force: bool, needs_backing: bool,
) -> Result<(), Failure> {
    let has_backing = stem_path(state, id, "instrumental").is_file()
        || separation::STEMS
            .iter()
            .filter(|name| **name != "vocals")
            .all(|name| stem_path(state, id, name).is_file());
    if !force && stem_path(state, id, "vocals").is_file() && (!needs_backing || has_backing) {
        return Ok(());
    }
    let config = state.separation_config.read().await.clone();
    let runtime = config.runtime;
    let engine = config.engine;
    let gpu = roformer_on_card(state, runtime);
    match engine {
        separation::Engine::Roformer if !state.separator.roformer_installed(gpu) => {
            return Err(coded_error(StatusCode::CONFLICT, "separator_missing",
                "Install Mel-Band RoFormer in Settings → Models → Stems."));
        }
        separation::Engine::Htdemucs if !htdemucs_installed(state, runtime) => {
            return Err(coded_error(StatusCode::CONFLICT, "separator_missing",
                "Install HT-Demucs in Settings → Models → Stems."));
        }
        _ => {}
    }
    let wanted: Vec<_> = crate::engine_stems(engine).iter().copied()
        .filter(|name| (needs_backing || *name == "vocals")
            && (force || !stem_path(state, id, name).is_file()))
        .map(str::to_owned).collect();
    run.transition(Stage::Separating, None)?;
    let state = state.clone();
    let id = id.to_owned();
    let outcome = tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let staging = force.then(|| tempfile::tempdir_in(state.library.media_dir())).transpose()?;
        let mut staged_id = None;
        if let Some(folder) = staging.as_ref() {
            let relative = folder.path().file_name().and_then(|name| name.to_str())
                .context("Invalid stem staging directory")?;
            staged_id = Some(format!("{relative}/staged"));
        }
        let destination = staged_id.as_deref().unwrap_or(&id);
        let (written, _) = separate_song_audio(&state, destination, &source, engine, runtime, gpu, &wanted, &|| {
            run.cancelled()
        })?;
        anyhow::ensure!(wanted.iter().all(|name| written.contains(name)), "Missing separated stems.");
        if let Some(staged_id) = staged_id {
            anyhow::ensure!(!run.cancelled(), "Separation cancelled.");
            publish_reseparated_stems(&state.library, &state.stem_revisions, &id, &staged_id, engine, &written)?;
        }
        Ok(())
    })
    .await
    .map_err(internal)?;
    outcome.map_err(|error| coded_error(StatusCode::BAD_GATEWAY, "separation_failed", format!("{error:#}")))
}

fn publish_reseparated_stems(
    library: &crate::library::Library, revisions: &StemRevisions, id: &str, staged_id: &str,
    engine: separation::Engine, written: &[String],
) -> anyhow::Result<()> {
    let stems: Vec<_> = written.iter().map(|name| {
        (crate::library_stem_path(library, staged_id, name), crate::library_stem_path(library, id, name))
    }).collect();
    let replaces_backing = engine == separation::Engine::Htdemucs && separation::STEMS.iter()
        .filter(|name| **name != "vocals")
        .all(|name| written.iter().any(|written| written.as_str() == *name));
    let stale = replaces_backing.then(|| crate::library_stem_path(library, id, "instrumental"));
    publish_stems(revisions, &stems, stale.as_deref())
}

fn set_aside_path(path: &FsPath) -> PathBuf {
    PathBuf::from(format!("{}.earlier", path.display()))
}

/// Puts new stems in place all together: the old file of each waits beside it and every one comes back when a
/// later move fails, so a song never keeps a mix of old and new stems.
pub(super) fn publish_stems(
    revisions: &StemRevisions, stems: &[(PathBuf, PathBuf)], stale: Option<&FsPath>,
) -> anyhow::Result<()> {
    let targets = stems.iter().map(|(_, target)| std::path::absolute(target))
        .collect::<std::io::Result<Vec<_>>>()?;
    let stale = stale.map(std::path::absolute).transpose()?;
    let mut revisions = revisions.blocking_lock();
    let mut placed: Vec<(&FsPath, bool)> = Vec::new();
    let moved = (|| -> anyhow::Result<()> {
        for ((staged, _), target) in stems.iter().zip(&targets) {
            let had_earlier = target.try_exists()?;
            if had_earlier {
                std::fs::rename(target, set_aside_path(target))
                    .with_context(|| format!("set {} aside", target.display()))?;
            }
            placed.push((target, had_earlier));
            std::fs::rename(staged, target).with_context(|| format!("publish {}", target.display()))?;
        }
        Ok(())
    })();
    if let Err(error) = moved {
        let mut left = Vec::new();
        for (target, had_earlier) in placed.iter().rev() {
            if let Err(problem) = std::fs::remove_file(target)
                && problem.kind() != std::io::ErrorKind::NotFound
            {
                revisions.remove(*target);
                left.push(format!("{}: {problem}", target.display()));
                continue;
            }
            if *had_earlier && let Err(problem) = std::fs::rename(set_aside_path(target), target) {
                revisions.remove(*target);
                left.push(format!("{}: {problem}", target.display()));
            }
        }
        return Err(if left.is_empty() { error } else {
            error.context(format!("the earlier stems were not all put back: {}", left.join("; ")))
        });
    }
    for target in &targets {
        revisions.remove(target);
    }
    for (target, had_earlier) in &placed {
        if *had_earlier {
            std::fs::remove_file(set_aside_path(target))
                .with_context(|| format!("remove the earlier {}", target.display()))?;
        }
    }
    if let Some(stale) = stale {
        if stale.try_exists()? {
            std::fs::remove_file(&stale).with_context(|| format!("remove stale {}", stale.display()))?;
        }
        revisions.remove(&stale);
    }
    Ok(())
}

pub(super) fn after_generation(state: AppState, id: String, options: Options) {
    tokio::spawn(async move {
        loop {
            let job = state.jobs.read().await.get(&id).cloned();
            let Some(job) = job else { return };
            match job.status {
                MusicJobStatus::Completed => {
                    let songs = if job.songs.is_empty() {
                        job.song.into_iter().collect()
                    } else {
                        job.songs
                    };
                    for song in songs {
                        let request = Request {
                            kind: Kind::Take, song_id: song.id, voice_id: Some(options.voice_id.clone()),
                            backend: Some(options.backend), semitone_shift: Some(options.semitone_shift),
                            retrieval_blend: Some(options.retrieval_blend), reference: None,
                            start_seconds: None, end_seconds: None, reseparate: false,
                        };
                        if let Err((_, Json(error))) = enqueue(state.clone(), request) {
                            eprintln!("Could not queue RVC for generation {id}: {}", error["error"]);
                        }
                    }
                    return;
                }
                MusicJobStatus::Cancelled | MusicJobStatus::Failed => return,
                _ => tokio::time::sleep(Duration::from_millis(250)).await,
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{AudioImportInput, Library};

    fn progress() -> Progress {
        let request = serde_json::from_value(json!({ "song_id": "original", "voice_id": "voice" })).unwrap();
        Progress {
            id: "job".into(),
            kind: Kind::Take,
            song_id: "original".into(),
            voice_id: Some("voice".into()),
            reference: None,
            label: "Voice".into(),
            backend: Backend::Auto,
            semitone_shift: 0,
            retrieval_blend: 0.0,
            status: Stage::Queued,
            waiting: None,
            conversion_progress: None,
            take: None,
            existing_take_id: None,
            preview: None,
            code: None,
            detail: None,
            request,
        }
    }

    fn library(root: &FsPath) -> Library {
        Library::open_at(root.join("library.sqlite"), root.join("media")).unwrap()
    }

    #[test]
    fn cancellation_and_save_have_one_commit_boundary() {
        let scratch = tempfile::tempdir().unwrap();
        let queue = Queue::default();
        let library = library(scratch.path());
        let (_, stopped) = queue.register(scratch.path(), &library, progress()).unwrap();
        let stopped = stopped.unwrap();
        stopped.converting().unwrap();
        stopped.set_conversion_progress(Some(0.25)).unwrap();
        let cancelled = stopped.cancel().unwrap();
        assert_eq!(cancelled.code.as_deref(), Some("cancelled"));
        assert!(cancelled.conversion_progress.is_none());
        assert!(stopped.set_conversion_progress(Some(0.5)).is_err());
        assert_eq!(stopped.progress().status, Stage::Cancelled);
        assert!(stopped.commit().is_err());

        let next = Progress { id: "next".into(), ..progress() };
        let (_, saved) = queue.register(scratch.path(), &library, next).unwrap();
        let saved = saved.unwrap();
        saved.converting().unwrap();
        saved.set_conversion_progress(Some(1.0)).unwrap();
        assert_eq!(saved.progress().status, Stage::Converting);
        saved.commit().unwrap().complete(json!({"song_id":"take"})).unwrap();
        let saved = saved.cancel().unwrap();
        assert_eq!(saved.status, Stage::Completed);
        assert!(saved.conversion_progress.is_none());
        assert_eq!(saved.take.as_ref().unwrap()["song_id"], "take");
    }

    #[test]
    fn take_progress_is_monotonic_and_clears_on_fallback_or_failure() {
        let scratch = tempfile::tempdir().unwrap();
        let queue = Queue::default();
        let library = library(scratch.path());
        let (_, run) = queue.register(scratch.path(), &library, progress()).unwrap();
        let run = run.unwrap();
        run.converting().unwrap();
        run.set_conversion_progress(Some(0.5)).unwrap();
        run.set_conversion_progress(Some(0.25)).unwrap();
        let rows = serde_json::to_value(queue.list(scratch.path()).unwrap()).unwrap();
        assert_eq!(rows[0]["conversion_progress"], 0.5);
        run.set_conversion_progress(None).unwrap();
        assert_eq!(run.progress().status, Stage::Converting);
        assert!(run.progress().conversion_progress.is_none());

        run.set_conversion_progress(Some(0.75)).unwrap();
        run.transition(Stage::Failed, None).unwrap();
        assert!(run.set_conversion_progress(Some(1.0)).is_err());
        assert_eq!(run.progress().status, Stage::Failed);
        assert!(run.progress().conversion_progress.is_none());
    }

    #[test]
    fn restored_terminal_takes_never_expose_conversion_progress() {
        let scratch = tempfile::tempdir().unwrap();
        let path = scratch.path().join("rvc/quick.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut finished = progress();
        finished.complete(json!({"song_id": "take"}));
        let legacy = serde_json::to_value(&finished).unwrap();
        assert!(legacy.get("conversion_progress").is_none());
        let mut stale = legacy.clone();
        stale["id"] = json!("stale");
        stale["conversion_progress"] = json!(1.0);
        std::fs::write(&path, serde_json::to_vec(&[legacy, stale]).unwrap()).unwrap();

        let queue = Queue::default();
        let rows = queue.list(scratch.path()).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().all(|job| job.status == Stage::Completed && job.conversion_progress.is_none()));
        let saved = std::fs::read_to_string(path).unwrap();
        assert!(!saved.contains("\"conversion_progress\""));
    }

    #[tokio::test]
    async fn preview_handlers_expose_progress_and_cancellation_only_by_id() {
        let scratch = tempfile::tempdir().unwrap();
        let queue = Arc::new(Queue::default());
        let library = library(scratch.path());
        let cache = Arc::new(rvc_audition::Cache::default());
        let state = || State(QueueRead {
            root: scratch.path().to_path_buf(),
            queue: queue.clone(),
            auditions: cache.clone(),
        });
        let mut item = Progress { kind: Kind::Preview, ..progress() };
        item.request.kind = Kind::Preview;
        item.request.start_seconds = Some(0.0);
        item.request.end_seconds = Some(1.0);
        let (_, run) = queue.register(scratch.path(), &library, item.clone()).unwrap();
        let run = run.unwrap();
        let id = || Path(item.id.clone());

        assert_eq!(status(state(), id()).await.unwrap().0.status, Stage::Queued);
        run.transition(Stage::Separating, None).unwrap();
        assert_eq!(status(state(), id()).await.unwrap().0.status, Stage::Separating);
        run.converting().unwrap();
        run.set_conversion_progress(Some(0.5)).unwrap();
        let converting = status(state(), id()).await.unwrap().0;
        assert_eq!(converting.status, Stage::Converting);
        assert!(converting.conversion_progress.is_none());
        assert!(list(state()).await.unwrap().0.is_empty());

        let stopped = cancel(state(), id()).await.unwrap().0;
        assert_eq!(stopped.status, Stage::Cancelled);
        assert_eq!(stopped.code.as_deref(), Some("cancelled"));
        assert!(run.commit().is_err());
        assert!(!cache.contains(&item.id));
        assert!(!scratch.path().join("rvc/quick.json").exists());

        item.id = "completed".into();
        let (_, run) = queue.register(scratch.path(), &library, item.clone()).unwrap();
        let mut range = item.request.preview_range().unwrap();
        range.run = Some(run.unwrap());
        let samples = vec![0.25; 1000];
        let audio = audio_post::Stereo::new(samples.clone(), samples, 1000);
        range.stage(&audio, scratch.path()).unwrap()
            .publish(&cache, audio, Backend::Auto, Backend::AudioCpp, None).unwrap();
        let job = status(state(), Path(item.id.clone())).await.unwrap().0;
        assert_eq!(job.status, Stage::Completed);
        assert!(job.take.is_none());
        assert_eq!(serde_json::to_value(job).unwrap()["preview"], json!({
            "before_url": "/v1/rvc/preview/completed/before",
            "after_url": "/v1/rvc/preview/completed/after",
        }));
        assert!(list(state()).await.unwrap().0.is_empty());
        assert!(library.list_songs().unwrap().is_empty());
        assert!(!scratch.path().join("rvc/quick.json").exists());
        let (status, Json(error)) = status(
            State(QueueRead { auditions: Arc::default(), ..state().0 }), Path(item.id),
        ).await.unwrap_err();
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(error["code"], "preview_expired");
    }

    #[test]
    fn restart_keeps_fifty_takes_and_never_saves_or_lists_previews() {
        let scratch = tempfile::tempdir().unwrap();
        let queue = Queue::default();
        let library = library(scratch.path());
        for num in 0..51 {
            let mut item = progress();
            item.id = format!("take-{num:02}");
            item.song_id = item.id.clone();
            item.request.song_id = item.song_id.clone();
            let (_, run) = queue.register(scratch.path(), &library, item).unwrap();
            if num == 50 {
                let run = run.unwrap();
                run.converting().unwrap();
                run.set_conversion_progress(Some(0.5)).unwrap();
            }
        }
        let mut preview = Progress { id: "preview".into(), kind: Kind::Preview, ..progress() };
        preview.request.kind = Kind::Preview;
        let (_, preview) = queue.register(scratch.path(), &library, preview).unwrap();
        assert_eq!(preview.unwrap().progress().kind, Kind::Preview);
        assert_eq!(queue.list(scratch.path()).unwrap().len(), 51);
        let path = scratch.path().join("rvc/quick.json");
        let saved: Vec<Value> = serde_json::from_reader(std::fs::File::open(&path).unwrap()).unwrap();
        assert_eq!(saved[0]["conversion_progress"], 0.5);
        assert!(saved[1].get("conversion_progress").is_none());
        let restarted = Queue::default();
        restarted.restore(scratch.path()).unwrap();
        let restored = restarted.list(scratch.path()).unwrap();
        assert_eq!(restored.len(), 50);
        assert_eq!(restored.last().unwrap().id, "take-01");
        assert!(restored.iter().all(|job| job.status == Stage::Interrupted
            && job.code.as_deref() == Some("interrupted")
            && job.request.song_id == job.song_id
            && job.conversion_progress.is_none()
            && job.waiting.is_none()));
        let disk = std::fs::read_to_string(path).unwrap();
        assert!(!disk.contains("\"kind\":\"preview\""));
        assert!(disk.contains("\"status\":\"interrupted\""));
    }

    #[tokio::test]
    async fn every_waiting_reason_is_queued_and_cancellable() {
        let scratch = tempfile::tempdir().unwrap();
        let queue = Queue::default();
        let library = library(scratch.path());
        for (reason, name) in [
            (Waiting::Song, "song"), (Waiting::Score, "score"), (Waiting::Training, "training"),
            (Waiting::Engine, "engine"), (Waiting::Replace, "replace"), (Waiting::Separation, "separation"),
        ] {
            let item = Progress { id: name.into(), ..progress() };
            let (_, run) = queue.register(scratch.path(), &library, item).unwrap();
            let run = run.unwrap();
            let (waited, ()) = tokio::join!(
                run.wait_for(reason, std::future::pending::<()>()),
                async {
                    let job = run.progress();
                    assert_eq!(job.status, Stage::Queued);
                    assert_eq!(serde_json::to_value(job).unwrap()["waiting"], name);
                    assert!(run.cancel().unwrap().waiting.is_none());
                }
            );
            assert_eq!(waited.unwrap_err().1.0["code"], "cancelled");
        }
    }

    #[test]
    fn validates_preview_options_and_reference_bounds_with_codes() {
        let mut request = progress().request;
        request.kind = Kind::Preview;
        request.start_seconds = Some(0.0);
        request.end_seconds = Some(0.49);
        assert_eq!(request.validate().unwrap_err().1.0["code"], "preview_range");
        request.end_seconds = Some(0.5);
        assert!(request.validate().is_ok());
        let reference: Reference = serde_json::from_value(json!({
            "song_id": "sample", "start_seconds": 3.0, "end_seconds": 3.5,
            "separate": true, "model": "soulx_singer_svc",
        })).unwrap();
        assert_eq!(reference.bounds().unwrap_err().1.0["code"], "sample_too_short");
        request.reference = Some(reference);
        assert_eq!(request.validate().unwrap_err().1.0["code"], "invalid_request");
        request.kind = Kind::Take;
        assert_eq!(request.validate().unwrap_err().1.0["code"], "invalid_request");
    }

    #[test]
    fn an_untrimmed_vocal_sample_uses_the_loudest_window_after_a_silent_intro() {
        let rate = 1_000;
        let mut vocal = vec![0.0; 60_000];
        vocal[30_000..55_000].fill(0.25);
        let stem = audio_post::Stereo::new(vocal.clone(), vocal, rate);
        let mut reference: Reference = serde_json::from_value(json!({
            "song_id": "sample", "separate": true, "model": "seed_vc",
        })).unwrap();

        let automatically_selected = clip_reference(stem.clone(), reference.bounds().unwrap()).unwrap();
        assert_eq!(automatically_selected.frames(), 25_000);
        assert_eq!(automatically_selected.left, vec![0.25; 25_000]);

        reference.start_seconds = Some(10.0);
        assert_eq!(reference.bounds().unwrap_err().1.0["code"], "invalid_request");
        reference.end_seconds = Some(30.0);
        let manually_selected = clip_reference(stem, reference.bounds().unwrap()).unwrap();
        assert_eq!(manually_selected.left, vec![0.0; 20_000]);
    }

    #[test]
    fn no_voice_is_refused_until_one_is_asked_for_or_saved() {
        let saved = Options {
            voice_id: "saved".into(), backend: Backend::Auto, semitone_shift: 0, retrieval_blend: 0.0,
        };
        let (status, Json(error)) = chosen_voice(None, None).unwrap_err();
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(error["code"], "no_voice_selected");
        assert_eq!(chosen_voice(None, Some(&saved)).unwrap(), "saved");
        assert_eq!(chosen_voice(Some("asked"), Some(&saved)).unwrap(), "asked");
        assert_eq!(chosen_voice(Some("asked"), None).unwrap(), "asked");
    }

    #[test]
    fn a_stem_track_is_not_a_song_with_stems_of_its_own() {
        let scratch = tempfile::tempdir().unwrap();
        let library = library(scratch.path());
        let wav = crate::audio_pcm::wav_f32_bytes(&audio_post::Stereo::new(
            vec![0.25; 100], vec![0.5; 100], 44_100,
        )).unwrap();
        let import = |metadata| library.import_audio_song(AudioImportInput {
            title: "Fixture".into(), caption: String::new(), lyrics: String::new(), metadata,
            generation_settings: Value::Null, engine_id: "stems".into(), profile_id: None,
            source: "stems".into(), audio_extension: "wav".into(), audio: wav.clone(),
        }).unwrap().song;
        assert!(!is_stem_track(&import(Value::Null)));
        assert!(is_stem_track(&import(json!({"derived": {"from": "song", "tool": "stems"}}))));
    }

    fn stem_files(folder: &FsPath, names: &[(&str, &str)]) -> Vec<(PathBuf, PathBuf)> {
        std::fs::create_dir_all(folder.join("staged")).unwrap();
        names.iter().map(|(name, content)| {
            let staged = folder.join("staged").join(name);
            std::fs::write(&staged, content).unwrap();
            (staged, folder.join(name))
        }).collect()
    }

    #[test]
    fn forced_htdemucs_preview_keeps_the_roformer_instrumental_until_backing_is_replaced() {
        let scratch = tempfile::tempdir().unwrap();
        let library = library(scratch.path());
        std::fs::create_dir_all(library.media_dir()).unwrap();
        let revisions = StemRevisions::default();
        let vocals = crate::library_stem_path(&library, "song", "vocals");
        let instrumental = crate::library_stem_path(&library, "song", "instrumental");
        let staged_vocals = crate::library_stem_path(&library, "staged", "vocals");
        std::fs::write(&vocals, "RoFormer vocals").unwrap();
        std::fs::write(&instrumental, "RoFormer instrumental").unwrap();
        std::fs::write(&staged_vocals, "HT-Demucs vocals").unwrap();

        publish_reseparated_stems(&library, &revisions, "song", "staged", separation::Engine::Htdemucs,
            &["vocals".into()]).unwrap();
        assert_eq!(std::fs::read_to_string(&vocals).unwrap(), "HT-Demucs vocals");
        assert_eq!(std::fs::read_to_string(&instrumental).unwrap(), "RoFormer instrumental");

        let written: Vec<_> = separation::STEMS.iter().map(|&name| name.to_owned()).collect();
        for name in &written {
            std::fs::write(crate::library_stem_path(&library, "staged", name), name).unwrap();
        }
        publish_reseparated_stems(&library, &revisions, "song", "staged", separation::Engine::Htdemucs, &written).unwrap();
        for name in &written {
            let path = crate::library_stem_path(&library, "song", name);
            assert_eq!(std::fs::read_to_string(&path).unwrap(), name.as_str());
            assert!(!set_aside_path(&path).exists());
        }
        assert!(!instrumental.exists());
    }

    #[test]
    fn a_failed_move_puts_every_earlier_stem_back() {
        let scratch = tempfile::tempdir().unwrap();
        let stems = stem_files(scratch.path(), &[("song-vocals.wav", "new vocals"), ("song-drums.wav", "new drums")]);
        std::fs::write(&stems[0].1, "old vocals").unwrap();
        std::fs::write(&stems[1].1, "old drums").unwrap();
        std::fs::remove_file(&stems[1].0).unwrap();
        let stale = scratch.path().join("song-instrumental.wav");
        std::fs::write(&stale, "old mix").unwrap();
        let error = publish_stems(&StemRevisions::default(), &stems, Some(&stale)).unwrap_err();
        assert!(format!("{error:#}").contains("song-drums.wav"), "{error:#}");
        assert_eq!(std::fs::read_to_string(scratch.path().join("song-vocals.wav")).unwrap(), "old vocals");
        assert_eq!(std::fs::read_to_string(scratch.path().join("song-drums.wav")).unwrap(), "old drums");
        assert_eq!(std::fs::read_to_string(&stale).unwrap(), "old mix");
        assert!(!set_aside_path(&scratch.path().join("song-vocals.wav")).exists());
        assert!(!set_aside_path(&scratch.path().join("song-drums.wav")).exists());
    }

    #[test]
    fn an_unreadable_queue_file_is_kept_aside_and_the_queue_starts_empty() {
        let scratch = tempfile::tempdir().unwrap();
        let file = scratch.path().join("rvc/quick.json");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, b"{not json").unwrap();
        let queue = Queue::default();
        queue.restore(scratch.path()).unwrap();
        assert!(queue.list(scratch.path()).unwrap().is_empty());
        assert!(!file.exists());
        assert_eq!(std::fs::read(scratch.path().join("rvc/quick.corrupt.json")).unwrap(), b"{not json");
    }

    #[test]
    fn memory_keeps_only_the_latest_finished_jobs_of_each_kind() {
        let scratch = tempfile::tempdir().unwrap();
        let library = library(scratch.path());
        let queue = Queue::default();
        for num in 0..60 {
            let item = Progress { id: format!("take-{num:02}"), status: Stage::Completed, ..progress() };
            queue.register(scratch.path(), &library, item).unwrap();
        }
        let running = Progress { id: "take-99".into(), ..progress() };
        queue.register(scratch.path(), &library, running).unwrap();
        let jobs = queue.list(scratch.path()).unwrap();
        assert_eq!(jobs.len(), 51);
        assert_eq!(jobs[0].id, "take-99");
        assert_eq!(jobs[1].id, "take-59");
        assert_eq!(jobs.last().unwrap().id, "take-10");
    }

    #[test]
    fn a_queued_sample_take_is_named_keyed_and_completed_at_one_boundary() {
        let scratch = tempfile::tempdir().unwrap();
        let library = library(scratch.path());
        let wav = crate::audio_pcm::wav_f32_bytes(&audio_post::Stereo::new(
            vec![0.25; 100], vec![0.5; 100], 44_100,
        )).unwrap();
        let original = library.import_audio_song(AudioImportInput {
            title: "Song".into(), caption: String::new(), lyrics: String::new(), metadata: Value::Null,
            generation_settings: Value::Null, engine_id: "yue2".into(), profile_id: None,
            source: "yue2".into(), audio_extension: "wav".into(), audio: wav.clone(),
        }).unwrap().song;
        let reference: Reference = serde_json::from_value(json!({
            "song_id": "sample", "start_seconds": 1.0, "end_seconds": 8.0, "title": "Anna",
            "separate": true, "model": "seed_vc",
        })).unwrap();
        let mut job = Progress {
            song_id: original.id.clone(), voice_id: None, label: "по образцу «Anna»".into(), ..progress()
        };
        job.request.reference = Some(reference.clone());
        let queue = Queue::default();
        let (_, run) = queue.register(scratch.path(), &library, job.clone()).unwrap();
        let run = run.unwrap();
        let queued = crate::seed_vc::Queued {
            run: run.clone(), label: job.label.clone(), reference: reference.key(),
        };
        let (song, commit) = crate::seed_vc::save_take(
            &library, &original, crate::seed_vc::Converter::SeedVc, Some(&queued), wav, 1.0, 10.0, 0,
        ).unwrap();
        assert_eq!(song.title, "Song · по образцу «Anna»");
        commit.unwrap().complete(json!({"song_id": song.id})).unwrap();
        assert_eq!(run.progress().status, Stage::Completed);
        assert_eq!(saved_take(&library, &job).unwrap().unwrap()["song_id"], song.id);

        let mut again = Progress { id: "stopped".into(), ..job.clone() };
        again.request.reseparate = true;
        let (_, stopped) = queue.register(scratch.path(), &library, again).unwrap();
        let stopped = stopped.unwrap();
        stopped.cancel().unwrap();
        let queued = crate::seed_vc::Queued {
            run: stopped, label: job.label.clone(), reference: reference.key(),
        };
        assert!(crate::seed_vc::save_take(
            &library, &original, crate::seed_vc::Converter::SeedVc, Some(&queued), Vec::new(), 1.0, 10.0, 0,
        ).is_err());
        assert_eq!(library.list_songs().unwrap().len(), 2);
    }

    #[test]
    fn reuses_only_the_saved_quick_take_for_the_same_source_voice_and_backend() {
        let scratch = tempfile::tempdir().unwrap();
        let library = library(scratch.path());
        let wav = crate::audio_pcm::wav_f32_bytes(&audio_post::Stereo::new(
            vec![0.25; 100],
            vec![0.5; 100],
            44_100,
        ))
        .unwrap();
        let import = |metadata| {
            library
                .import_audio_song(AudioImportInput {
                    title: "Fixture".into(),
                    caption: String::new(),
                    lyrics: String::new(),
                    metadata,
                    generation_settings: Value::Null,
                    engine_id: "rvc".into(),
                    profile_id: None,
                    source: "rvc".into(),
                    audio_extension: "wav".into(),
                    audio: wav.clone(),
                })
                .unwrap()
                .song
        };
        let source = import(Value::Null);
        let mut same = progress();
        same.song_id = source.id.clone();
        let take = import(
            json!({"derived": {"from": source.id, "tool": "rvc", "settings": {
                "voice_id": same.voice_id, "quick": true, "requested_backend": "auto", "effective_backend": "audio.cpp"
            }}}),
        );
        assert_eq!(
            saved_take(&library, &same).unwrap().unwrap()["song_id"],
            take.id
        );
        let queue = Queue::default();
        let (existing, run) = queue.register(scratch.path(), &library, same.clone()).unwrap();
        assert_eq!(existing.status, Stage::Completed);
        assert_eq!(existing.existing_take_id.as_deref(), Some(take.id.as_str()));
        assert!(run.is_none());
        let mut forced = Progress { id: "forced".into(), ..same.clone() };
        forced.request.reseparate = true;
        let (forced, run) = queue.register(scratch.path(), &library, forced).unwrap();
        assert!(forced.existing_take_id.is_none());
        assert!(run.is_some());
        let different_voice = Progress {
            voice_id: Some("different".into()),
            ..same.clone()
        };
        assert!(saved_take(&library, &different_voice).unwrap().is_none());
        let different_pitch = Progress {
            semitone_shift: 3,
            ..same.clone()
        };
        assert!(saved_take(&library, &different_pitch).unwrap().is_none());
        let different_backend = Progress {
            backend: Backend::VocalFastRs,
            ..same
        };
        assert!(saved_take(&library, &different_backend).unwrap().is_none());
        assert_eq!(library.list_songs().unwrap().len(), 2);
        assert_eq!(
            std::fs::read(library.media_path_for_song(&source).unwrap()).unwrap(),
            wav
        );
        let reference: Reference = serde_json::from_value(json!({
            "song_id": "sample", "start_seconds": 1.0, "end_seconds": 8.0, "model": "seed_vc",
        })).unwrap();
        let mut sample_job = Progress { song_id: source.id.clone(), voice_id: None, ..progress() };
        sample_job.request.reference = Some(reference.clone());
        let sample_take = import(json!({
            "derived": {"from": source.id, "tool": "seed_vc", "settings": {
                "reference": reference.key(), "quick": true, "effective_backend": "audio.cpp"
            }}
        }));
        let same_sample = saved_take(&library, &sample_job).unwrap().unwrap();
        assert_eq!(same_sample["song_id"], sample_take.id);
        let mut renamed = reference.clone();
        renamed.title = Some("Another title".into());
        assert_eq!(renamed.key(), reference.key());
        for changed in [
            Reference { start_seconds: Some(2.0), ..reference.clone() },
            Reference { end_seconds: Some(9.0), ..reference.clone() },
            Reference { separate: true, ..reference.clone() },
            Reference { model: Model::SoulxSingerSvc, ..reference },
        ] {
            sample_job.request.reference = Some(changed);
            assert!(saved_take(&library, &sample_job).unwrap().is_none());
        }
    }
}
