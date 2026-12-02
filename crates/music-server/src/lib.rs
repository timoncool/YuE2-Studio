#[macro_use]
pub mod studio_log;
mod adapters;
mod acpp_install;
mod community;
mod components;
#[doc(hidden)]
mod diagnostics;
mod problem;
mod processing;
mod vst;
mod training;
mod checkpoint_listening;
mod auto_title;
mod tagging;
mod cover_art;
mod cover_prompt;
mod providers;
mod openrouter_stream;
mod native_music_models;
mod native_music_runtime;
mod native_runtime_archive;
mod native_minimax;
mod audio_cpp_heartmula;
mod audio_cpp_magenta;
mod audio_cpp_midasheng;
mod audio_cpp_minimax_h3;
mod audio_cpp_mulacover;
mod audio_cpp_music;
mod audio_cpp_yue2;
mod audio_cpp_ace_step;
mod audio_cpp_controlfoley;
mod audio_cpp_sound_effects;
mod hotstep_cover;
mod hotstep_runtime;
mod hotstep_generation;
mod hotstep_yue2;
mod hotstep_heartmula;
mod hotstep_heartmula_assets;
mod hotstep_sa3;
mod hotstep_sa3_assets;
mod hotstep_sa3_tokenizer;
mod hotstep_sa3_training;
mod hotstep_sa3_train_assets;
mod hotstep_cover_assets;
mod hotstep_cover_rolls;
mod audio_cpp_stable_audio;
mod audio_cpp_vevo2;
mod audio_cpp_soulx;
mod native_music_jobs;
mod music_pair;
mod native_ace_jobs;
mod assistant;
mod song_tokenizer;
mod prompt_check;
mod assistant_runtime;
mod audio_facts;
mod backing_harmony;
mod backing_vocals;
mod beat_dbn;
mod listen;
mod prepare;
mod audio_pcm;
mod legacy_text;
mod downloads;
mod install_record;
mod pin_sha;
mod engine_runtime;
mod engine_hip;
mod engine_start_backoff;
mod lyrics_db;
mod mcp;
mod lyrics_sync;
mod subimport;
mod comfy_export;
mod remote;
pub use remote::{set_asset_source, AssetSource};
mod credentials;
mod model_manager;
mod hardware;
mod request_log;
mod resources;
#[cfg(windows)]
mod gpu_memory;
mod tool_device;
mod mic;
// The video memory of an Intel card on Linux, whose driver publishes none.
#[cfg(not(any(windows, target_os = "macos")))]
mod vulkan_mem;
mod chunked;
mod separation;
mod restore;
mod rvc_voices;
mod rvc_catalog;
mod rvc_apply;
mod seed_vc;
mod rvc_audition;
mod rvc_burn;
mod rvc_burn_install;
mod rvc_quick;
mod rvc_fast;
mod rvc_fast_install;
mod rvc_catalog_progress;
mod midi;
mod midi_edit;
mod score;
mod sizes;
pub mod net;
mod saving;
mod export;
mod song_midi;
mod ableton;
mod ableton_project;
mod track_zip;
mod model_storage;
mod skins;
pub use saving::{set_save_dialog, SaveDialog};
mod skill;
mod legacy_library;
mod library;
mod ace;
mod engine_result;
mod progress;
mod engine_log;
mod harmony;
mod song_errors;
mod retired;
mod update_screen;
mod acpp;
mod agent_use;

use song_errors::SongError;

use std::{collections::HashMap, env, fs, net::SocketAddr, path::PathBuf, sync::Arc};
use anyhow::Context;
use futures_util::StreamExt;

use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, Multipart, Path, Query, Request, State},
    body::Body,
    http::{header, StatusCode},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{get, post},
    Json, Router,
};
use music_core::{Capability, EngineDescriptor, ExecutionMode, StudioConfiguration};
use model_manager::{InstallRequest, ModelManager};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::RwLock;
use tower::ServiceExt;
use tower_http::{services::ServeFile, set_header::SetResponseHeaderLayer, trace::TraceLayer};

const PRIMARY_MUSIC_ENGINE_ID: &str = model_manager::ENGINE_ID;
/// The program id of CONTRACT.md: the hub registration and the maker named in a track's settings tag.
const PROGRAM_ID: &str = "yue2";

#[derive(Clone)]
struct AppState {
    checkpoint_listening: Arc<tokio::sync::Mutex<()>>,
    configuration: Arc<RwLock<StudioConfiguration>>,
    jobs: Arc<RwLock<HashMap<String, MusicJob>>>,
    ace_runtime: Arc<ace::Runtime>,
    ace_cancellations: Arc<RwLock<HashMap<String, native_ace_jobs::CancelSender>>>,
    minimax: Arc<native_minimax::Runtime>,
    minimax_cancellations: Arc<RwLock<HashMap<String, native_music_jobs::CancelSender>>>,
    hotstep_cover: Arc<downloads::Downloader>,
    hotstep_sa3_install: Arc<tokio::sync::Mutex<()>>,
    hotstep_minimax_install: Arc<tokio::sync::Mutex<()>>,
    hotstep_ace_install: Arc<tokio::sync::Mutex<()>>,
    hotstep_yue_install: Arc<tokio::sync::Mutex<()>>,
    hotstep_sa3_train_install: Arc<tokio::sync::Mutex<()>>,
    audio_cpp_music_stops: Arc<RwLock<HashMap<String, Arc<std::sync::atomic::AtomicBool>>>>,
    openrouter_music_stops: Arc<RwLock<HashMap<String, Arc<tokio::sync::Notify>>>>,
    music_server: EngineClient,
    /// The engine's log, followed for the service's life: its recent lines and
    /// the running job's progress.
    engine_log: engine_log::EngineLog,
    model_manager: ModelManager,
    selected_profile_id: Arc<RwLock<Option<String>>>,
    selected_component_ids: Arc<RwLock<Option<Vec<String>>>>,
    /// The file in `models/yue2-cpp/own` that the engine runs in place of the set's backbone; none runs the set's.
    own_backbone: Arc<RwLock<Option<String>>>,
    /// Downloads of community models (`community`) into `models/yue2-cpp/own`.
    community_downloads: Arc<downloads::Downloader>,
    native_music_downloads: Arc<downloads::Downloader>,
    native_music_setup: Arc<tokio::sync::Mutex<()>>,
    rvc_native_downloads: Arc<downloads::Downloader>,
    rvc_burn_downloads: Arc<downloads::Downloader>,
    rvc_quick: Arc<rvc_quick::Queue>,
    rvc_auditions: Arc<rvc_audition::Cache>,
    settings_path: PathBuf,
    openrouter_catalog: Arc<RwLock<OpenRouterCatalogState>>,
    library: library::Library,
    /// Owned local engine process, when this service started one.
    engine: Arc<tokio::sync::Mutex<Option<music_engine::yue_server::YueServerSupervisor>>>,
    /// A restart holds this for writing because it clears the engine's job table.
    /// Songs hold it while being submitted, scores through terminal result collection.
    engine_use: Arc<tokio::sync::RwLock<()>>,
    music_pair: Arc<music_pair::Lifecycle>,
    engine_paused: Arc<std::sync::atomic::AtomicBool>,
    score_jobs: Arc<RwLock<std::collections::VecDeque<ScoreJob>>>,
    engine_options: Arc<RwLock<EngineOptions>>,
    gpu_reselect: Arc<std::sync::atomic::AtomicBool>,
    /// Devices that failed under Auto in this session - the engine did not
    /// start on them, or died with a CUDA or Vulkan error - and the one the
    /// running engine computes on. Auto walks CUDA, Vulkan, the processor and
    /// skips the failed; a restart of the studio tries them all again.
    failed_devices: Arc<RwLock<Vec<music_engine::yue_server::ComputeBackend>>>,
    /// Why the engine last failed to come up with a complete set on disk, for the setup page.
    engine_start_error: Arc<RwLock<Option<String>>>,
    active_device: Arc<RwLock<Option<music_engine::yue_server::ComputeBackend>>>,
    /// The CUDA libraries the engine binary imports. They are downloaded, not
    /// installed, so the engine cannot start until they are on disk.
    engine_runtime: Arc<engine_runtime::EngineRuntime>,
    engine_hip: engine_hip::Runtime,
    assistant: Arc<RwLock<AssistantConfig>>,
    assistant_runtime: Arc<assistant_runtime::AssistantRuntime>,
    lyrics_sync: Arc<lyrics_sync::LyricsSync>,
    lyrics_sync_config: Arc<RwLock<lyrics_sync::LyricsSyncConfig>>,
    /// Studio Hub: anonymous statistics and the news feed; None when its state file could not be read.
    hub: Option<studio_hub_client::Hub>,
    /// Saved cover looks, filled in from whichever track a cover is for.
    cover_templates: Arc<RwLock<Vec<cover_prompt::CoverTemplate>>>,
    /// The look a new cover starts from, chosen in Settings.
    cover_template_default: Arc<RwLock<Option<String>>>,
    separator: Arc<separation::Separator>,
    separation_config: Arc<RwLock<separation::SeparationConfig>>,
    /// Where each tool computes, as chosen in its window; stems keep theirs in `separation_config`.
    tool_devices: Arc<RwLock<tool_device::ToolDevices>>,
    /// audio.cpp's server: HT-Demucs, MuScriptor and SheetSage2.
    acpp: Arc<acpp::Acpp>,
    /// Draw a cover as soon as a track is finished.
    cover_auto: Arc<RwLock<bool>>,
    /// Write a track's note, style and generation settings into its file.
    file_tags_settings: Arc<RwLock<bool>>,
    /// How a track without a cover of its own looks, and whether that look is
    /// written into the track.
    cover_look: Arc<RwLock<cover_art::CoverLook>>,
    /// Why the last photo for a track could not be fetched, until one is.
    cover_problem: Arc<RwLock<Option<String>>>,
    /// One pass over the library at a time writes placeholders into tracks.
    cover_pinning: Arc<tokio::sync::Mutex<()>>,
    /// What is being done to finished tracks right now - covers, karaoke - so
    /// the interface can say it instead of leaving the user guessing.
    activity: Arc<RwLock<Vec<Activity>>>,
    /// The separation run in progress, if any. One at a time: the model wants
    /// the whole machine for a minute, and two runs would only make both slow.
    separation_run: Arc<RwLock<Option<SeparationRun>>>,
    separation_stop: Arc<std::sync::atomic::AtomicBool>,
    /// Songs made again after the card ran out of memory, by job, with the KV cache they were made again with.
    memory_retries: Arc<RwLock<HashMap<String, u32>>>,
    /// Tracks of a lost attempt that went to the library while it ran, by the job that makes the songs again: that job
    /// makes those tracks once more and leaves them out, so none is in the library twice.
    tracks_kept: Arc<RwLock<HashMap<String, usize>>>,
    /// The KV cache the running engine was started with, and the one each job was sent to: a song lost to the card's
    /// memory steps down from the cache it was made with, not from one another lost song already stepped to.
    running_cache_fit: Arc<RwLock<CacheFit>>,
    running_vulkan_gpu: Arc<RwLock<Option<VulkanGpu>>>,
    job_cache_fits: Arc<RwLock<HashMap<String, CacheFit>>>,
    /// The KV cache the running engine started with, and the card's memory free before its weights loaded, which each
    /// request's tracks are fitted to (`tracks_for_card`).
    kv_cache_running: Arc<RwLock<Option<KvChoice>>>,
    /// Whether the running engine keeps its models loaded, and why.
    keep_decision: Arc<RwLock<Option<KeepDecision>>>,
    /// When the engine last ended a song: models kept loaded go after a while without one. None before the first
    /// song of an engine's start: nothing is loaded yet.
    engine_idle_since: Arc<std::sync::Mutex<Option<std::time::Instant>>>,
    /// Auto's switch to Q8 for the window to tell once in a run of the studio: pending until the window has shown it,
    /// and `kv_q8_told` keeps a later start of the engine from asking again.
    kv_q8_notice: Arc<RwLock<Option<KvChoice>>>,
    kv_q8_told: Arc<std::sync::atomic::AtomicBool>,
    /// Songs lost together decide their step one at a time.
    memory_retry_lock: Arc<tokio::sync::Mutex<()>>,
    /// Audio to MIDI: the transcriber and its weights, the run at work or the
    /// last one, the notes it has heard so far, and the stop signal.
    midi: Arc<midi::Transcriber>,
    midi_run: Arc<RwLock<Option<midi::Run>>>,
    midi_notes: Arc<RwLock<Vec<midi::Note>>>,
    midi_stop: Arc<(std::sync::atomic::AtomicBool, tokio::sync::Notify)>,
    /// Restoring a compressed track with Apollo: the run at work or the last one, and its stop signal.
    restore_run: Arc<RwLock<Option<RestoreRun>>>,
    restore_stop: Arc<std::sync::atomic::AtomicBool>,
    /// LoRA adapters for the local engine, and the example catalogue.
    adapters: Arc<adapters::AdapterLibrary>,
    /// The processing run in progress or the last one, with its preview.
    processing_run: Arc<RwLock<Option<processing::ProcessRun>>>,
    /// Adapter training: its optional weights, datasets and runs.
    training: Arc<training::Training>,
    /// The dataset preparation in progress or the last one.
    prepare: prepare::Shared,
    prepare_cancel: Arc<std::sync::atomic::AtomicBool>,
    prepare_train: prepare::TrainSlot,
    /// The update screen's download, while it runs and after.
    update_job: Arc<RwLock<Option<update_screen::Job>>>,
}

#[derive(Clone)]
struct EngineClient {
    base_url: String,
    http: reqwest::Client,
    /// The last health answer and when it was taken. Every status poll asks,
    /// and on Windows a refused loopback connect takes about two seconds, so
    /// with the engine down the polls queued up behind each other.
    health_cache: Arc<std::sync::Mutex<Option<(std::time::Instant, bool)>>>,
}

/// One autoregressive stage's sampling preset. Every knob is optional: an
/// absent one is the checkpoint value the engine applies.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
struct SamplingPreset {
    #[serde(skip_serializing_if = "Option::is_none")]
    temperature: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    top_p: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    top_k: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    repetition_penalty: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    penalty_window: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    min_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_tokens: Option<u32>,
}

fn sampling_choices() -> &'static Value {
    static CHOICES: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    CHOICES.get_or_init(|| serde_json::from_str(include_str!("../../../app/data/yue-sampling.json"))
        .expect("bundled YuE2 sampling presets"))
}

fn sampling_choice<'de, D: serde::Deserializer<'de>>(deserializer: D, stage: &str) -> Result<Option<SamplingPreset>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Choice { Name(String), Knobs(SamplingPreset) }
    match Option::<Choice>::deserialize(deserializer)? {
        Some(Choice::Name(name)) => {
            let preset = sampling_choices()[stage].get(&name)
                .ok_or_else(|| serde::de::Error::custom(format!("Unknown {stage} preset: {name}")))?;
            serde_json::from_value(preset.clone()).map(Some).map_err(serde::de::Error::custom)
        }
        Some(Choice::Knobs(knobs)) => Ok(Some(knobs)),
        None => Ok(None),
    }
}

fn abc_choice<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<SamplingPreset>, D::Error> {
    sampling_choice(deserializer, "abc_sampling")
}

fn semantic_choice<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<SamplingPreset>, D::Error> {
    sampling_choice(deserializer, "semantic_sampling")
}

impl SamplingPreset {
    fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    /// The protocol bounds yue-server enforces, checked here so the user is
    /// told which knob is wrong instead of reading a bare 400.
    fn validate(&self, label: &str) -> Result<(), String> {
        if self.temperature.is_some_and(|value| !(0.0..=5.0).contains(&value)) {
            return Err(format!("{label}: temperature must be between 0 and 5"));
        }
        if self.top_p.is_some_and(|value| !(value > 0.0 && value <= 1.0)) {
            return Err(format!("{label}: top_p must be above 0 and at most 1"));
        }
        if self.top_k.is_some_and(|value| value < 1) {
            return Err(format!("{label}: top_k must be at least 1"));
        }
        if self.repetition_penalty.is_some_and(|value| !(value > 0.0 && value.is_finite())) {
            return Err(format!("{label}: repetition_penalty must be positive"));
        }
        if self.penalty_window.is_some_and(|value| !(1..=100).contains(&value)) {
            return Err(format!("{label}: penalty_window must be between 1 and 100"));
        }
        if self.max_tokens.is_some_and(|value| value < 1) {
            return Err(format!("{label}: max_tokens must be at least 1"));
        }
        if let (Some(min), Some(max)) = (self.min_tokens, self.max_tokens) {
            if min > max {
                return Err(format!("{label}: min_tokens cannot exceed max_tokens"));
            }
        }
        Ok(())
    }
}

/// A YuE2 generation request, in the engine's own vocabulary. Fields left
/// out are the engine's protocol defaults.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
struct CreateMusicJobRequest {
    /// Studio already prepared the lyrics and score for Instrumental mode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    instrumental_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rvc_after: Option<rvc_quick::Options>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    music_source: Option<MusicSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    openrouter: Option<providers::openrouter::MusicOptions>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    minimax: Option<native_minimax::Sampling>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ace: Option<native_ace_jobs::AceOptions>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hotstep_sa3: Option<hotstep_sa3::Options>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hotstep_heartmula: Option<hotstep_heartmula::Options>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    heartmula: Option<audio_cpp_heartmula::HeartMuLaOptions>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    stable_audio: Option<audio_cpp_stable_audio::Options>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    midasheng: Option<audio_cpp_midasheng::MiDashengPrompt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    magenta: Option<audio_cpp_magenta::MagentaOptions>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    vevo2: Option<audio_cpp_vevo2::Options>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    soulx: Option<audio_cpp_soulx::Options>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    controlfoley_video: Option<String>,
    /// The window's own mark for this request, handed back on the job so the
    /// window knows the job as its own before the response reaches it.
    client_ref: Option<String>,
    /// Comma-separated style tags, verbatim under `[Tags]`.
    #[serde(default)]
    style: String,
    /// Lyrics with their structural tags, verbatim under `[Lyrics]`.
    #[serde(default)]
    lyrics: String,
    /// ABC score to realise; empty lets the model write one.
    abc: Option<String>,
    /// Move a supplied score before singing; zero keeps its pitches.
    transpose: Option<i32>,
    /// Reveal each section's words as a supplied score reaches it; on unless false.
    #[serde(default)]
    lyric_timing: Option<bool>,
    #[serde(default)]
    vocals_only: bool,
    /// Seconds the studio fades the made song in and out over; none or 0 leaves it as sung.
    #[serde(default)]
    fade_in: Option<f32>,
    #[serde(default)]
    fade_out: Option<f32>,
    /// The playlist the made songs are added to.
    #[serde(default)]
    playlist_id: Option<String>,
    /// Chain-of-thought mode: `full`, `melody` or `off`.
    cot: Option<String>,
    /// Target length in seconds; the model may end the song earlier.
    duration_seconds: Option<f64>,
    lm_seed: Option<i64>,
    seed: Option<i64>,
    steps: Option<u32>,
    lm_batch_size: Option<u32>,
    synth_batch_size: Option<u32>,
    cfg_scale: Option<f64>,
    /// Strength of the engine's realaudio decoder companion; 0 decodes with the checkpoint alone.
    companion_scale: Option<f64>,
    /// Comma-separated semantic codes; present means the AR stage is skipped.
    semantic_tokens: Option<String>,
    #[serde(default, deserialize_with = "abc_choice")]
    abc_sampling: Option<SamplingPreset>,
    #[serde(default, deserialize_with = "semantic_choice")]
    semantic_sampling: Option<SamplingPreset>,
    /// Chord variety and section order of the score the model plans.
    #[serde(default)]
    harmony: Option<harmony::Harmony>,
    /// `abc` is the opening of a score, and the model writes the rest of the song on from it.
    #[serde(default)]
    abc_continue: bool,
    /// The acoustic ODE solver: `midpoint` (the reference) or `ab2` (about half the evaluations).
    #[serde(default)]
    solver: Option<String>,
    output_format: Option<String>,
    mp3_bitrate: Option<u32>,
    /// Library title only, never sent to the engine.
    title: Option<String>,
    /// What the cover should show, when the assistant described it.
    cover_prompt: Option<String>,
    /// Installed adapters to merge for this song, in order.
    #[serde(default)]
    adapters: Vec<AdapterUse>,
    /// The library song whose melody this song sings (a cover); the new song
    /// names it as the track it was made from.
    #[serde(default)]
    cover_of: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    backing_song_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum MusicSource {
    Local,
    Native { engine: String, model: String },
    Signed {
        engine: String,
        model: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        generation: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model_generation: Option<String>,
    },
    AudioCpp { model: String },
    #[serde(rename = "openrouter")]
    OpenRouter { model: String },
}

/// One adapter of a request: its folder and a strength per engine slot. A slot
/// left out is not changed.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
struct AdapterUse {
    id: String,
    #[serde(default)]
    scales: std::collections::BTreeMap<String, f64>,
}

/// The name this request goes into the library under: the user's, or one
/// taken from the song when they left the field empty.
fn titled(request: &CreateMusicJobRequest, library: &adapters::AdapterLibrary) -> String {
    request
        .title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            // the words that switch the song's LoRA on say nothing about it
            let triggers: Vec<String> = request.adapters.iter().filter_map(|adapter| library.trigger_of(&adapter.id)).collect();
            auto_title::auto_title(&auto_title::without_triggers(&request.style, &triggers), &request.lyrics, request.lyrics.trim().is_empty())
        })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
enum MusicJobStatus {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
enum MusicJobDispatch {
    NotConfigured,
    Local,
    OpenRouter,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
enum MusicJobPhase {
    Queued,
    Running,
    Preparing,
    Synthesizing,
    Encoding,
    ExtractingVocals,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
struct MusicJob {
    /// Where a track made from another comes from (a re-render).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    derived: Option<Value>,
    id: String,
    /// The mark the submitting window gave the request; absent for an agent's.
    #[serde(skip_serializing_if = "Option::is_none")]
    client_ref: Option<String>,
    /// When the request came in, in Unix milliseconds: a window opened later
    /// places the job among the ones it made itself.
    submitted_at: u64,
    engine_id: String,
    /// What the assistant said this track's cover should show, if anything.
    #[serde(skip_serializing_if = "Option::is_none")]
    cover_prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    status: MusicJobStatus,
    dispatch: MusicJobDispatch,
    phase: MusicJobPhase,
    style: String,
    lyrics: String,
    duration_seconds: f64,
    generation_settings: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    song: Option<CompletedSong>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    songs: Vec<CompletedSong>,
    message: String,
    /// What a failed job's message says, as a code and fields the window translates (`song_errors`).
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    params: Option<serde_json::Map<String, Value>>,
    /// The playlist the made songs go into, a project the user works in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    playlist_id: Option<String>,
    /// How the lyrics were laid along a score that came without sections.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    laid: Option<Value>,
    /// The card's memory ran out while the song was made and the driver lent the engine the computer's own memory,
    /// which makes it many times slower.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    card_memory_short: bool,
    /// The tracks the request asked for when fewer fit the card the engine started on; it made `lm_batch_size`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tracks_asked: Option<u32>,
}

impl MusicJob {
    /// Ends the job as failed, for this reason.
    fn fail(&mut self, error: SongError) {
        self.status = MusicJobStatus::Failed;
        self.phase = MusicJobPhase::Failed;
        self.say(error);
    }

    /// The message and, for a reason the window translates, its code and fields.
    fn say(&mut self, error: SongError) {
        self.code = error.code();
        self.params = self.code.map(|_| error.params());
        if let Some((code, params)) = song_errors::score_strength_reason(self.code, self.params.as_ref().unwrap_or(&serde_json::Map::new()), &self.generation_settings) {
            self.code = Some(code);
            self.params = Some(params);
        }
        self.message = error.to_string();
    }
}

fn job_status_name(status: &MusicJobStatus) -> &'static str {
    match status {
        MusicJobStatus::Queued => "queued",
        MusicJobStatus::Running => "running",
        MusicJobStatus::Completed => "completed",
        MusicJobStatus::Failed => "failed",
        MusicJobStatus::Cancelled => "cancelled",
    }
}

fn stored_job(job: &MusicJob, request: Value, attempt: u32) -> library::StoredJob {
    library::StoredJob {
        id: job.id.clone(),
        submitted_at: job.submitted_at,
        engine_id: job.engine_id.clone(),
        title: job.title.clone(),
        style: job.style.clone(),
        lyrics: job.lyrics.clone(),
        duration_seconds: job.duration_seconds,
        playlist_id: job.playlist_id.clone(),
        generation_settings: job.generation_settings.clone(),
        request,
        status: job_status_name(&job.status).into(),
        message: job.message.clone(),
        attempt,
        resumed_as: None,
    }
}

/// A job as the library kept it, for a job that ended without a result.
fn job_from_stored(stored: library::StoredJob, status: MusicJobStatus, message: String) -> MusicJob {
    let (dispatch, phase) = match status {
        MusicJobStatus::Failed => (MusicJobDispatch::Local, MusicJobPhase::Failed),
        _ => (MusicJobDispatch::Cancelled, MusicJobPhase::Cancelled),
    };
    MusicJob {
        derived: None,
        id: stored.id,
        client_ref: None,
        submitted_at: stored.submitted_at,
        engine_id: stored.engine_id,
        cover_prompt: None,
        title: stored.title,
        status,
        dispatch,
        phase,
        style: stored.style,
        lyrics: stored.lyrics,
        duration_seconds: stored.duration_seconds,
        generation_settings: stored.generation_settings,
        song: None,
        songs: vec![],
        message,
        code: None,
        params: None,
        playlist_id: stored.playlist_id,
        laid: None,
        card_memory_short: false,
        tracks_asked: None,
    }
}

/// How many times a song is started again after the studio closed on it; a
/// request that takes the engine down every time must not start for ever.
const MAX_RESUMES: u32 = 3;
/// The score stage draws up to 4096 tokens after its prompt in the same context,
/// so a smaller context fails every song before it starts.
const MIN_MAX_SEQ: u32 = 8192;

/// The seconds a later chunk of the sound hears the song again before its fade: measured at 30, the level after
/// the seam keeps within half a decibel of a song made in one piece.
const CHUNK_OVERLAP_SECONDS: u32 = 30;
/// The longest overlap the settings take; the engine itself keeps it within half a chunk.
const CHUNK_OVERLAP_MAX_SECONDS: u32 = 45;
/// The model's context in tokens, what the engine's KV cache holds when nothing sets it smaller.
const MODEL_CONTEXT: u32 = 24576;
/// One token of the KV cache in one set: 28 layers, keys and values, 8 heads of 128, two bytes each.
const KV_BYTES_PER_TOKEN: f64 = 114_688.0;
/// Without flash attention the acoustic stage holds a chunk's attention scores whole: the card took this many GiB
/// per chunk frame times the frames it attends to (the prompt and twice the chunk), measured on an RTX 4090 from
/// 1767 to 6000-frame chunks in Q8_0.
const NAR_SCORES_GIB_PER_CELL: f64 = 1.0e-7;
/// The prompt a chunk is sized for: a full score of 4096 tokens with its style and lyrics.
const NAR_PROMPT_TOKENS: f64 = 4608.0;
/// What the system and other programs keep on the card beside the engine.
const CARD_RESERVE_GIB: f64 = 1.5;
/// The shortest acoustic chunk the studio asks for, and the step it is sized in.
const NAR_CHUNK_MIN: u32 = 1024;
const NAR_CHUNK_STEP: u32 = 256;
/// What a set keeps on the card beside its KV cache with one track, by a part of its weights' file name and "keep
/// models loaded": the peak less the card's background and the stage's cache, measured on the card.
const SET_RESIDENT_GIB: &[(&str, bool, f64)] = &[("Q8_0", false, 2.8), ("BF16", false, 4.6), ("Q8_0", true, 6.6), ("BF16", true, 9.6)];
/// What the tracks of a request leave free on the card, for the driver and the peaks between two readings.
/// Times the engine writes a song's score again from another seed when the one it wrote cannot be sung; it stops at
/// eight, and its own default is two.
const SCORE_REDRAWS: u64 = 5;
const TRACKS_RESERVE_GIB: f64 = 1.0;
/// What a card keeps free beside models that stay loaded: the desktop and a browser take from the same memory after
/// the engine has started, and a card filled to the brim computes through the system's memory, many times slower.
const KEEP_HEADROOM_GIB: f64 = 2.5;

/// Songs the studio was closed on are started again, oldest first. The old
/// job stays as `cancelled`, its message naming the job that took its place.
async fn resume_unfinished_jobs(state: AppState) {
    // what ended without a result stays asked about, as it was left
    match state.library.ended_music_jobs(200) {
        Ok(ended) => {
            let mut jobs = state.jobs.write().await;
            for stored in ended {
                let status = if stored.status == "failed" { MusicJobStatus::Failed } else { MusicJobStatus::Cancelled };
                let message = stored.message.clone();
                jobs.entry(stored.id.clone()).or_insert_with(|| job_from_stored(stored, status, message));
            }
        }
        Err(error) => eprintln!("[ERROR] the songs that ended without a result could not be read: {error:#}"),
    }
    let cut_off = match state.library.unfinished_music_jobs() {
        Ok(jobs) if !jobs.is_empty() => jobs,
        Ok(_) => return,
        Err(error) => {
            eprintln!("[ERROR] the songs cut off by the last run could not be read: {error:#}");
            return;
        }
    };
    // the engine is started with the service and takes a while to answer; if
    // it never does, the songs stay as they are for the next start
    let mut cut_off = cut_off;
    cut_off.sort_by_key(|job| job.engine_id == PRIMARY_MUSIC_ENGINE_ID);
    let mut yue_ready = None;
    for old in cut_off {
        if old.engine_id == PRIMARY_MUSIC_ENGINE_ID {
            if yue_ready.is_none() {
                let mut ready = false;
                for _ in 0..90 {
                    if state.music_server.props().await.is_ok() {
                        ready = true;
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                }
                yue_ready = Some(ready);
            }
            if yue_ready == Some(false) {
                eprintln!("[ERROR] YuE2 did not answer; leaving its interrupted jobs for the next start");
                break;
            }
        }
        // tracks the cut-off job handed over while it ran are in the library: the job made again leaves them out
        let kept = state.library.songs_of_music_job(&old.id);
        let asked = tracks_asked(old.request.get("replay").unwrap_or(&old.request));
        let (resumed_as, message) = if old.attempt >= MAX_RESUMES {
            (None, format!("Cut off when the studio closed, and already started again {MAX_RESUMES} times; make it again by hand."))
        } else if let Err(error) = &kept {
            (None, format!("Cut off when the studio closed; the songs it had finished could not be counted, so it was not started again: {error:#}"))
        } else if kept.as_ref().is_ok_and(|kept| *kept >= asked) {
            (None, "Cut off when the studio closed; its songs were all in the library by then.".to_string())
        } else if let Err(reason) = check_saved_job_source(&state.library, &old.engine_id, &old.request) {
            (None, reason)
        } else if let Some(replay) = old.request.get("replay") {
            match serde_json::from_value::<ReplayMusicJobRequest>(replay.clone()) {
                Err(error) => (None, format!("Cut off when the studio closed; its request could not be read to start it again: {error}")),
                Ok(mut request) => {
                    request.client_ref = None;
                    match submit_replay_job(state.clone(), request, old.attempt + 1).await {
                        Ok((_, Json(job))) => (Some(job.id.clone()), format!("Cut off when the studio closed; started again as {}.", job.id)),
                        Err((_, Json(error))) => (None, format!("Cut off when the studio closed; it could not be started again: {}", error.error)),
                    }
                }
            }
        } else {
            match serde_json::from_value::<CreateMusicJobRequest>(old.request.clone()) {
                Err(error) => (None, format!("Cut off when the studio closed; its request could not be read to start it again: {error}")),
                Ok(mut request) => {
                    request.client_ref = None;
                    let (status, Json(job)) = submit_music_job(state.clone(), request, old.attempt + 1, Some(&old.engine_id)).await;
                    if status == StatusCode::ACCEPTED {
                        (Some(job.id.clone()), format!("Cut off when the studio closed; started again as {}.", job.id))
                    } else {
                        (None, format!("Cut off when the studio closed; it could not be started again: {}", job.message))
                    }
                }
            }
        };
        if let (Some(again), Ok(kept)) = (&resumed_as, &kept) {
            if *kept > 0 {
                state.tracks_kept.write().await.insert(again.clone(), *kept);
            }
        }
        if let Err(error) = state.library.cancel_cut_off_music_job(&old.id, resumed_as.as_deref(), &message) {
            eprintln!("[ERROR] a cut-off song could not be marked: {error:#}");
        }
        state.jobs.write().await.insert(old.id.clone(), job_from_stored(old, MusicJobStatus::Cancelled, message));
    }
}

fn unix_millis() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64)
}

/// A running job's record for the window with `elapsed_ms`, how long it has been going by the service's clock: the
/// window may run on another device, whose clock differs.
fn with_elapsed(mut run: Value) -> Value {
    if let Some(started) = run.get("started_ms").and_then(Value::as_u64) {
        run["elapsed_ms"] = Value::from(unix_millis().saturating_sub(started));
    }
    run
}

#[derive(Debug, Clone, Serialize)]
struct CompletedSong {
    id: String,
    song: library::Song,
    audio_url: String,
}

#[derive(Debug, Serialize)]
struct LocalMusicModelCatalog {
    engine_id: String,
    catalog: Value,
}

#[derive(Debug, Serialize)]
struct CapabilitiesResponse {
    engines: Vec<EngineDescriptor>,
}

#[derive(Debug, Serialize)]
struct ApiError {
    error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
}

#[derive(Debug, Deserialize)]
struct EngineSubmitResponse {
    id: String,
}

#[derive(Debug, Deserialize)]
struct EngineJobResponse {
    status: String,
    /// The tracks of a running job that are finished and can be fetched one by one; an engine before 4.1 names none.
    #[serde(default)]
    tracks_ready: usize,
}

struct EngineResultResponse {
    content_type: String,
    body: Vec<u8>,
}

#[derive(Debug, Deserialize)]
struct SetupSelectRequest {
    #[serde(default)]
    profile_id: Option<String>,
    #[serde(default)]
    component_ids: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
struct SetupDownloadRequest {
    // The panel calls this field `component_ids`. Reading only `ids` meant a
    // download request arrived empty, and an empty request quietly fell back to
    // the default set - which is how pressing "download" on the 11.9 GB set
    // started fetching the 26.6 GB one.
    #[serde(default, alias = "component_ids")]
    ids: Vec<String>,
    profile_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct ReplayMusicJobRequest {
    song_id: Option<String>,
    replay_request: Option<Value>,
    steps: Option<u32>,
    /// The acoustic ODE solver: `midpoint` or `ab2`.
    #[serde(default)]
    solver: Option<String>,
    seed: Option<i64>,
    synth_batch_size: Option<u32>,
    output_format: Option<String>,
    mp3_bitrate: Option<u32>,
    /// A title for the re-render; the source track's own name otherwise.
    title: Option<String>,
    /// Seconds to compose on after the track's last frame; its start stays as it is.
    extend_seconds: Option<f64>,
    /// The window's own mark, as on a new song.
    client_ref: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct PersistedStudioSettings {
    #[serde(default)]
    engine_options: EngineOptions,
    #[serde(default)]
    assistant: AssistantConfig,
    lyrics_sync: lyrics_sync::LyricsSyncConfig,
    configuration: StudioConfiguration,
    selected_profile_id: Option<String>,
    #[serde(default)]
    selected_component_ids: Option<Vec<String>>,
    #[serde(default)]
    own_backbone: Option<String>,
    #[serde(default)]
    cover_templates: Option<Vec<cover_prompt::CoverTemplate>>,
    #[serde(default)]
    cover_template_default: Option<String>,
    #[serde(default)]
    separation: Option<separation::SeparationConfig>,
    #[serde(default)]
    tool_devices: Option<tool_device::ToolDevices>,
    /// Whether a finished track gets its cover drawn without being asked.
    #[serde(default)]
    cover_auto: Option<bool>,
    #[serde(default)]
    cover_look: Option<cover_art::CoverLook>,
    #[serde(default)]
    file_tags_settings: Option<bool>,
    #[serde(default)]
    proxy: Option<net::ProxySettings>,
    /// Access from other computers, off unless turned on.
    #[serde(default)]
    network: Option<remote::NetworkAccess>,
    /// The saved card number could not be turned into a card: the window asks to choose again until a card is chosen.
    #[serde(default)]
    gpu_reselect: bool,
}

#[derive(Default)]
struct OpenRouterCatalogState {
    catalog: Option<providers::openrouter::CapabilityCatalog>,
    refreshed_at: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenRouterTranscriptionRequest {
    model_id: String,
    audio_base64: String,
    audio_format: String,
    language: Option<String>,
}

/// Launch flags for the local engine process. They belong to the running
/// engine, so changing one restarts it.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
struct EngineOptions {
    backend: music_engine::yue_server::ComputeBackend,
    keep_loaded: KeepLoaded,
    /// What `Auto` decided for the start at hand (`decide_keep`); never saved.
    #[serde(skip)]
    auto_keeps: bool,
    max_batch: Option<u32>,
    max_seq: Option<u32>,
    vae_core: Option<u32>,
    vae_halo: Option<u32>,
    /// How many seconds a later chunk of the sound hears the song again before it is faded in; none is
    /// `CHUNK_OVERLAP_SECONDS`.
    chunk_overlap_seconds: Option<u32>,
    flash_attention: FlashAttention,
    /// The KV cache's type: Auto keeps F16 while the card holds it and takes Q8_0, half the memory, when it does not
    /// (`kv_cache_choice`). Q8 is read through flash attention on a card, so it applies only there (`kv_q8_off_reason`).
    kv_cache: KvCache,
    /// The switch of settings saved before `kv_cache`: read once and turned into `Q8`, never written.
    #[serde(skip_serializing)]
    kv_q8: bool,
    /// The card's memory free as a start begins, in MiB, which Auto weighs the cache against; never saved.
    #[serde(skip)]
    card_free_mib: Option<u64>,
    /// The switch of settings saved before `flash_attention`: read once and turned into `Off`, never written.
    #[serde(skip_serializing)]
    disable_flash_attention: bool,
    clamp_fp16: bool,
    /// A CUDA UUID or Vulkan identity. A legacy number under Vulkan has ambiguous provenance.
    gpu: Option<hardware::GpuChoice>,
    #[serde(skip)]
    resolved_cuda_gpu: Option<CudaLaunchGpu>,
    #[serde(skip)]
    resolved_vulkan_gpu: Option<VulkanGpu>,
    /// Every other launch flag, as the line it was typed on. It reaches the
    /// engine last, so it can also override one of the flags above - and it
    /// restarts the engine like they do, because the engine reads it once at
    /// startup.
    extra_args: String,
    /// The engine executable when it is not the one the studio ships: a build
    /// of yue2.cpp compiled by hand. None is the bundled engine, and
    /// `YUE_ENGINE_BIN` still wins over whatever is saved here, so a developer
    /// build needs no settings at all.
    engine_bin: Option<String>,
    /// The KV cache the studio stepped down to after the card ran out of memory on a song, by card and backbone
    /// (`fitted_key`). Used only while `max_seq` is empty; a value set by hand always wins.
    fitted_max_seq: std::collections::BTreeMap<String, u32>,
}

#[derive(Clone)]
struct CacheFit {
    max_seq: u32,
    key: Option<String>,
}

/// The KV cache's type as Settings chooses it.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum KvCache {
    #[default]
    Auto,
    F16,
    Q8,
}

/// The KV cache a start runs with, and why: `set` (chosen in Settings), `fits` and `does_not_fit` (Auto against the
/// card's free memory, with the GiB F16 needs and the GiB free), `unmeasured` (Auto on a set or a card not measured),
/// or the reason Q8 cannot apply (`kv_q8_off_reason`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
struct KvChoice {
    q8: bool,
    reason: &'static str,
    need_gib: Option<f64>,
    free_gib: Option<f64>,
}

/// Whether the engine keeps its models on the card between songs: `Auto` keeps them when the set kept whole, a
/// full-context cache for each track and the reserve fit the card's memory free at the engine's start.
#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum KeepLoaded {
    #[default]
    Auto,
    Yes,
    No,
}

/// The saved switch of earlier settings reads as Auto either way: on, it kept the models on a card of any size.
impl<'de> Deserialize<'de> for KeepLoaded {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Saved {
            Switch(#[allow(dead_code)] bool),
            Choice(String),
        }
        Ok(match Saved::deserialize(deserializer)? {
            Saved::Switch(_) => KeepLoaded::Auto,
            Saved::Choice(word) => match word.as_str() {
                "yes" => KeepLoaded::Yes,
                "no" => KeepLoaded::No,
                "auto" => KeepLoaded::Auto,
                other => return Err(serde::de::Error::unknown_variant(other, &["auto", "yes", "no"])),
            },
        })
    }
}

/// What `Auto` decides for a start, and why: `set` (chosen in Settings), `fits` and `does_not_fit` (against the card's
/// free memory, with the GiB needed and free), `not_on_card`, `free_unknown`, `unmeasured` (a set whose weight kept
/// loaded was not measured).
#[derive(Debug, Clone, PartialEq, Serialize)]
struct KeepDecision {
    keep: bool,
    reason: &'static str,
    need_gib: Option<f64>,
    free_gib: Option<f64>,
}

/// `resident_gib`: what the set keeps on the card with its models loaded (`SET_RESIDENT_GIB`, kept); `kv_gib`: one
/// track's full-context cache.
fn keep_decision(choice: KeepLoaded, on_card: bool, resident_gib: Option<f64>, kv_gib: f64, tracks: u32, free_gib: Option<f64>) -> KeepDecision {
    let decided = |keep: bool, reason: &'static str, need_gib: Option<f64>| KeepDecision { keep, reason, need_gib, free_gib };
    match choice {
        KeepLoaded::Yes => decided(true, "set", None),
        KeepLoaded::No => decided(false, "set", None),
        KeepLoaded::Auto if !on_card => decided(false, "not_on_card", None),
        KeepLoaded::Auto => {
            let Some(resident) = resident_gib else { return decided(false, "unmeasured", None) };
            let Some(free) = free_gib else { return decided(false, "free_unknown", None) };
            let need = resident + kv_gib * f64::from(tracks.max(1)) + TRACKS_RESERVE_GIB + KEEP_HEADROOM_GIB;
            if need <= free { decided(true, "fits", Some(need)) } else { decided(false, "does_not_fit", Some(need)) }
        }
    }
}

impl KeepDecision {
    /// The line of the engine log a start writes.
    fn line(&self) -> String {
        let numbers = match (self.need_gib, self.free_gib) {
            (Some(need), Some(free)) => format!(": {need:.1} GB needed, {free:.1} GB free"),
            _ => String::new(),
        };
        let kept = if self.keep { "kept loaded" } else { "loaded per song" };
        format!("models {kept} ({}){numbers}", self.reason)
    }
}

/// Flash attention as Settings chooses it: `Auto` leaves it off only where it is known to go wrong.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum FlashAttention {
    #[default]
    Auto,
    On,
    Off,
}

impl EngineOptions {
    fn require_cuda(&self) -> anyhow::Result<&CudaLaunchGpu> {
        self.resolved_cuda_gpu.as_ref().context("This runtime needs CUDA; select Auto or an NVIDIA card in Engine Settings.")
    }

    fn validate_gpu(&self) -> Result<(), String> {
        use music_engine::yue_server::ComputeBackend;
        let identity = match &self.gpu {
            None => return Ok(()),
            Some(hardware::GpuChoice::LegacyIndex(_)) => return Err("Choose a graphics card by its stable identity.".into()),
            Some(hardware::GpuChoice::Uuid(identity)) => identity,
        };
        let valid = match self.backend {
            ComputeBackend::Cuda | ComputeBackend::Auto => hardware::valid_gpu_uuid(identity),
            ComputeBackend::Vulkan | ComputeBackend::Cpu => VulkanIdentity::parse(identity).is_some(),
            ComputeBackend::Hip => false,
        };
        if valid {
            Ok(())
        } else {
            Err("gpu must be a stable identity for the selected backend".into())
        }
    }

    /// Songs one request may draw, and the `--max-batch` the engine starts
    /// with. Each song reserves a KV set, so nothing is reserved unasked.
    /// The CUDA build the engine will compute on, and so the cuBLAS it needs:
    /// chosen outright, or left to ggml on an NVIDIA card one of the builds
    /// runs on. None on Vulkan and the processor.
    fn cuda_build(&self) -> Option<hardware::CudaBuild> {
        use music_engine::yue_server::ComputeBackend;
        match self.backend {
            ComputeBackend::Cuda | ComputeBackend::Auto => self.resolved_cuda_gpu.as_ref().and_then(|card| card.build),
            ComputeBackend::Hip | ComputeBackend::Vulkan | ComputeBackend::Cpu => None,
        }
    }

    /// Whether the engine will compute on Vulkan: chosen outright, or left to
    /// ggml on a machine whose card is not NVIDIA.
    fn uses_vulkan(&self) -> bool {
        use music_engine::yue_server::ComputeBackend;
        match self.backend {
            ComputeBackend::Vulkan => true,
            ComputeBackend::Auto => !cfg!(target_os = "macos") && self.cuda_build().is_none() && self.resolved_vulkan_gpu.is_some(),
            ComputeBackend::Cuda | ComputeBackend::Hip | ComputeBackend::Cpu => false,
        }
    }

    fn effective_max_batch(&self) -> u32 {
        self.max_batch.unwrap_or(1).max(1)
    }

    /// The devices a start tries, in order. A device chosen in Settings is
    /// the only one, whatever happens to it. On Windows, Auto uses the planned
    /// CUDA or Vulkan device. Elsewhere the single native build picks its own
    /// device. The processor is always last under Auto.
    fn device_chain(&self, failed: &[music_engine::yue_server::ComputeBackend]) -> Vec<music_engine::yue_server::ComputeBackend> {
        use music_engine::yue_server::ComputeBackend;
        if self.backend != ComputeBackend::Auto {
            return vec![self.backend];
        }
        #[cfg(not(windows))]
        let mut chain = if cfg!(target_os = "macos") || self.gpu.is_none() || self.cuda_build().is_some() || self.uses_vulkan() {
            vec![ComputeBackend::Auto]
        } else {
            Vec::new()
        };
        #[cfg(windows)]
        let mut chain = if self.cuda_build().is_some() {
            vec![ComputeBackend::Cuda]
        } else if self.uses_vulkan() {
            vec![ComputeBackend::Vulkan]
        } else {
            Vec::new()
        };
        chain.retain(|device| !failed.contains(device));
        chain.push(ComputeBackend::Cpu);
        chain
    }

    /// A Radeon card of 4 to 8 GB on Vulkan (an integrated Radeon reports less): its flash attention is several times
    /// slower than without it, and a step that long and a whole song's cache are where its driver gives the device up.
    /// Its flash attention stays off under Auto, and `nar_chunk` sizes the acoustic chunks to its memory.
    fn small_radeon(&self) -> bool {
        if let Some(card) = &self.resolved_vulkan_gpu {
            return card.vendor == 0x1002 && (3.5..=8.5).contains(&card.memory_gib());
        }
        let hardware = hardware::hardware();
        self.uses_vulkan()
            && !hardware.nvidia
            && hardware.total_vram_gb >= 3.5
            && hardware.total_vram_gb <= 8.5
            && hardware.gpu_name.as_deref().is_some_and(|name| name.contains("Radeon") || name.contains("AMD"))
    }

    /// The KV cache the engine starts with: the user's own value when set, floored at `MIN_MAX_SEQ`; otherwise the
    /// model's full context, which the engine allocates only as far as each song needs.
    fn capped_max_seq(user: Option<u32>) -> Option<u32> {
        user.map(|value| value.max(MIN_MAX_SEQ))
    }

    fn migrated(mut self) -> Self {
        if self.disable_flash_attention {
            self.flash_attention = FlashAttention::Off;
            self.disable_flash_attention = false;
        }
        if self.kv_q8 {
            self.kv_cache = KvCache::Q8;
            self.kv_q8 = false;
        }
        self
    }

    /// Why flash attention is off for this start, `None` when it is on.
    fn flash_attention_off_reason(&self) -> Option<&'static str> {
        match self.flash_attention {
            FlashAttention::On => None,
            FlashAttention::Off => Some("chosen in Settings"),
            FlashAttention::Auto if self.small_radeon() => Some("a Radeon of 8 GB or less on Vulkan"),
            FlashAttention::Auto => None,
        }
    }

    /// The longest acoustic chunk, in frames, that keeps a song inside a card of `card_gib` without flash attention:
    /// the acoustic half of the weights (all of them when kept loaded), the KV cache of `sets` at `max_seq` tokens and
    /// a reserve leave the room the chunk's attention scores grow into, `NAR_SCORES_GIB_PER_CELL` per frame and frame
    /// it attends to. `None` when the card holds every chunk the context makes.
    fn nar_chunk_for(card_gib: f64, backbone_bytes: u64, keep_loaded: bool, max_seq: u32, sets: u32) -> Option<u32> {
        const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
        let weights = backbone_bytes as f64 / GIB * if keep_loaded { 1.0 } else { 0.5 };
        let cache = f64::from(sets) * f64::from(max_seq) * KV_BYTES_PER_TOKEN / GIB;
        let room = card_gib - weights - cache - CARD_RESERVE_GIB;
        let prompt = NAR_PROMPT_TOKENS;
        let holds = ((f64::from(max_seq) - prompt - 3.0) / 2.0).max(0.0);
        let fits = if room > 0.0 { (-prompt + (prompt * prompt + 8.0 * room / NAR_SCORES_GIB_PER_CELL).sqrt()) / 4.0 } else { 0.0 };
        if fits >= holds {
            return None;
        }
        let stepped = (fits as u32 / NAR_CHUNK_STEP) * NAR_CHUNK_STEP;
        Some(stepped.max(NAR_CHUNK_MIN))
    }

    /// The most tracks of one request inside `free_gib`: the set's `resident_gib`, `kv_gib` of cache for each track
    /// and the reserve; one at least, never more than `wanted`.
    fn tracks_that_fit(free_gib: f64, resident_gib: f64, kv_gib: f64, wanted: u32) -> u32 {
        let wanted = wanted.max(1);
        if kv_gib <= 0.0 {
            return wanted;
        }
        let fits = ((free_gib - resident_gib - TRACKS_RESERVE_GIB) / kv_gib).floor().max(1.0);
        (fits as u32).min(wanted)
    }

    /// The memory available for tracks before the engine starts. Heap capacity is not an available-memory estimate.
    fn card_free_gib(&self) -> Option<f64> {
        if let Some(card) = self.resolved_cuda_gpu.as_ref().filter(|_| self.cuda_build().is_some()) {
            return card.free_mib.map(|mib| mib as f64 / 1024.0);
        }
        self.resolved_vulkan_gpu.as_ref()?.free_memory_bytes.map(|bytes| bytes as f64 / (1u64 << 30) as f64)
    }

    fn card_total_gib(&self) -> f64 {
        if let Some(card) = self.resolved_cuda_gpu.as_ref().filter(|_| self.cuda_build().is_some()) {
            return card.memory_mib as f64 / 1024.0;
        }
        if self.uses_vulkan() {
            return self.resolved_vulkan_gpu.as_ref().map_or(0.0, VulkanGpu::memory_gib);
        }
        if cfg!(target_os = "macos") { hardware::hardware().total_vram_gb } else { 0.0 }
    }

    /// The tracks of one request the card holds when fewer than `asked` do: the set, a KV cache for each track sized to
    /// a song of `seconds` and the reserve against `free_gib`, the card's memory free when the engine started. A
    /// track's cache holds at most `2 × frames + 3500` tokens (25 frames a second: the score, the prompt and the
    /// sound's codes, an upper bound of the runs at 120, 240 and 600 seconds) within the engine's `context`; a guided
    /// song (CFG above 1) keeps an unconditional cache beside it. `None` when as many as asked fit, or the set was not
    /// measured.
    fn tracks_for_request(&self, backbone: &std::path::Path, free_gib: f64, context: u32, seconds: f64, guided: bool, q8: bool, asked: u32) -> Option<u32> {
        const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
        let name = backbone.file_name()?.to_string_lossy().to_ascii_uppercase();
        let resident = SET_RESIDENT_GIB.iter().find(|(set, kept, _)| name.contains(set) && *kept == self.keeps()).map(|(_, _, gib)| *gib)?;
        let frames = (seconds.max(0.0) * 25.0).ceil();
        let tokens = (2.0 * frames + 3500.0).min(f64::from(context));
        let sets = if guided { 2.0 } else { 1.0 };
        // a Q8 cache is about half the F16 one
        let kv = tokens * KV_BYTES_PER_TOKEN / GIB * sets * if q8 { 0.5 } else { 1.0 };
        let asked = asked.max(1);
        let fits = Self::tracks_that_fit(free_gib, resident, kv, asked);
        (fits < asked).then_some(fits)
    }

    /// Which card and which weights a fitted KV cache belongs to: another card or another set starts again from
    /// the full context.
    fn fitted_key(&self, backbone: &std::path::Path) -> Option<String> {
        let file = backbone.file_name().map(|name| name.to_string_lossy()).unwrap_or_default();
        if let Some(card) = self.resolved_vulkan_gpu.as_ref().filter(|_| self.gpu.is_some()) {
            return Some(format!("{}|{file}", card.identity));
        }
        if self.backend == music_engine::yue_server::ComputeBackend::Vulkan && self.gpu.is_some() {
            let hardware::GpuChoice::Uuid(identity) = self.gpu.as_ref()? else { return None };
            let identity = VulkanIdentity::parse(identity)?;
            return Some(format!("{}|{file}", identity.canonical()));
        }
        let hardware = hardware::hardware();
        Some(format!("{}|{:.0}|{file}", hardware.gpu_name.as_deref().unwrap_or("none"), hardware.total_vram_gb))
    }

    /// The KV cache a start asks for: the value set in Settings, else the one fitted to this card and backbone,
    /// else none (the model's full context).
    fn effective_max_seq(&self, backbone: Option<&std::path::Path>) -> Option<u32> {
        Self::capped_max_seq(self.max_seq).or_else(|| self.fitted_max_seq.get(&self.fitted_key(backbone?)?).copied())
    }

    /// The next smaller KV cache after the card ran out of memory at `current` tokens; none below the floor.
    fn memory_step_below(current: u32) -> Option<u32> {
        [16384, 12288, MIN_MAX_SEQ].into_iter().find(|step| *step < current)
    }

    /// Options saved from a request: the fitted cache is the studio's own and no request sets it - it is carried
    /// over from what is saved, and only a cache entered by hand (or the reset) clears it.
    fn keeping_fitted(mut self, saved: &EngineOptions) -> Self {
        self.fitted_max_seq = if self.max_seq.is_some() { Default::default() } else { saved.fitted_max_seq.clone() };
        self
    }

    /// The `--nar-chunk` of this start: only without flash attention, on a card that keeps the work in its own memory.
    fn nar_chunk(&self, backbone: Option<&std::path::Path>) -> Option<u32> {
        self.flash_attention_off_reason()?;
        if self.cuda_build().is_none() && !self.uses_vulkan() {
            return None;
        }
        let backbone_bytes = fs::metadata(backbone?).ok()?.len();
        // the factor of two is the calibration of the runs without flash attention, not the LM-KV sets of a track
        let sets = 2 * self.effective_max_batch();
        let total_gib = self.card_total_gib();
        if self.resolved_vulkan_gpu.is_some() && total_gib == 0.0 {
            return None;
        }
        Self::nar_chunk_for(total_gib, backbone_bytes, self.keeps(), self.effective_max_seq(backbone).unwrap_or(MODEL_CONTEXT), sets)
    }

    /// Why a KV cache in Q8 does not apply to this start, `None` when it can: the engine reads it only through flash
    /// attention on a card, and it is measured on CUDA alone, not yet on Vulkan.
    fn kv_q8_off_reason(&self) -> Option<&'static str> {
        if self.backend == music_engine::yue_server::ComputeBackend::Hip { return Some("hip"); }
        if self.cuda_build().is_none() {
            return Some(if self.uses_vulkan() { "vulkan" } else { "processor" });
        }
        self.flash_attention_off_reason().map(|_| "flash_attention_off")
    }

    /// Whether this start keeps the models loaded: as chosen, or as `Auto` decided for it.
    fn keeps(&self) -> bool {
        match self.keep_loaded {
            KeepLoaded::Yes => true,
            KeepLoaded::No => false,
            KeepLoaded::Auto => self.auto_keeps,
        }
    }

    /// `Auto` of "keep models loaded" for a start, against `free_gib`, the card's memory free before the weights load:
    /// the set kept whole (`SET_RESIDENT_GIB`), a full-context cache for each track from Settings and the reserve.
    fn keep_choice(&self, backbone: Option<&std::path::Path>, on_card: bool, free_gib: Option<f64>) -> KeepDecision {
        const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
        let name = backbone.and_then(|backbone| backbone.file_name()).map(|name| name.to_string_lossy().to_ascii_uppercase()).unwrap_or_default();
        let resident = SET_RESIDENT_GIB.iter().find(|(set, kept, _)| name.contains(set) && *kept).map(|(_, _, gib)| *gib);
        let kv = f64::from(self.effective_max_seq(backbone).unwrap_or(MODEL_CONTEXT)) * KV_BYTES_PER_TOKEN / GIB;
        keep_decision(self.keep_loaded, on_card || self.resolved_vulkan_gpu.is_some(), resident, kv, self.effective_max_batch(), free_gib)
    }

    /// The KV cache of a start: Q8 or F16 as chosen, Q8 only on a card with flash attention; Auto, F16 while the set, a
    /// full-context cache for each track from Settings and the reserve fit `free_gib`, the card's memory free before
    /// the weights load, and Q8 when they do not. Auto stays F16 on a set or a card not measured.
    fn kv_cache_choice(&self, backbone: Option<&std::path::Path>, free_gib: Option<f64>) -> KvChoice {
        const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
        let choice = |q8: bool, reason: &'static str, need_gib: Option<f64>| KvChoice { q8, reason, need_gib, free_gib };
        if let Some(reason) = self.kv_q8_off_reason() {
            return choice(false, reason, None);
        }
        match self.kv_cache {
            KvCache::Q8 => choice(true, "set", None),
            KvCache::F16 => choice(false, "set", None),
            KvCache::Auto => {
                let name = backbone.and_then(|backbone| backbone.file_name()).map(|name| name.to_string_lossy().to_ascii_uppercase()).unwrap_or_default();
                let resident = SET_RESIDENT_GIB.iter().find(|(set, kept, _)| name.contains(set) && *kept == self.keeps()).map(|(_, _, gib)| *gib);
                let (Some(resident), Some(free)) = (resident, free_gib) else { return choice(false, "unmeasured", None) };
                let kv = f64::from(self.effective_max_seq(backbone).unwrap_or(MODEL_CONTEXT)) * KV_BYTES_PER_TOKEN / GIB;
                let need = resident + kv * f64::from(self.effective_max_batch()) + TRACKS_RESERVE_GIB;
                if need <= free { choice(false, "fits", Some(need)) } else { choice(true, "does_not_fit", Some(need)) }
            }
        }
    }

    /// The card's free memory a start weighs the cache against, in GiB.
    fn card_free_at_start(&self) -> Option<f64> {
        self.card_free_mib.map(|mib| mib as f64 / 1024.0)
    }

    fn to_engine(self, backbone: Option<&std::path::Path>) -> music_engine::yue_server::YueServerOptions {
        let nar_chunk = self.nar_chunk(backbone);
        let kv_q8 = self.kv_cache_choice(backbone, self.card_free_at_start()).q8;
        let fa_off = self.flash_attention_off_reason().is_some();
        let cuda = self.cuda_build();
        let cuda_gpu = self.resolved_cuda_gpu.as_ref().filter(|_| cuda.is_some());
        music_engine::yue_server::YueServerOptions {
            backend: self.backend,
            device: self.resolved_vulkan_gpu.as_ref().filter(|_| self.uses_vulkan()).map(|card| format!("Vulkan{}", card.index)),
            cuda_visible_device: cuda_gpu.map(|card| card.uuid.clone()),
            keep_loaded: self.keeps(),
            max_batch: Some(self.effective_max_batch()),
            max_seq: self.effective_max_seq(backbone),
            vae_core: self.vae_core,
            vae_halo: self.vae_halo,
            nar_chunk,
            nar_halo: Some(self.chunk_overlap_seconds.unwrap_or(CHUNK_OVERLAP_SECONDS) * SEMANTIC_FRAMES_PER_SECOND as u32).filter(|frames| *frames > 0),
            disable_flash_attention: fa_off,
            // On an AMD Radeon through Vulkan the hidden states leave the FP16
            // range and the song comes out as pure silence, which the engine's
            // MP3 path then crashes on; the engine's own clamp fixes it.
            clamp_fp16: self.clamp_fp16 || self.uses_vulkan() || (cuda.is_some()
                && cuda_gpu.map_or_else(hardware::accumulates_in_fp16, |card| card.compute < (8, 0))),
            kv_q8,
            cuda_folder: cuda.map(hardware::CudaBuild::folder),
            extra_args: self.extra_args,
        }
    }
}

/// The flags the studio passes itself to find the engine process, hand it the
/// chosen weights and reach it afterwards. An extra argument carrying one of
/// them would point the engine somewhere the studio does not look, and the
/// restart would report a start that never becomes healthy - so it is refused
/// while it is still a form field rather than a broken engine.
fn studio_owned_flag(arguments: &[String]) -> Option<&str> {
    const OWNED: [&str; 9] = ["--host", "--port", "--model", "--vae", "--vae-decoder", "--companion", "--transcriber", "--adapters", "--device"];
    arguments.iter().find_map(|argument| {
        let name = argument.split('=').next().unwrap_or(argument);
        OWNED.contains(&name).then_some(name)
    })
}

/// The custom engine executable as it will be stored: empty means the bundled
/// engine, and anything else has to be a file that exists already - a typo
/// would otherwise surface much later as an engine that mysteriously never
/// starts. A relative path is resolved now, against the folder the studio is
/// running from, because that folder is not guaranteed to be the same at the
/// next start.
fn validated_engine_bin(raw: Option<String>) -> Result<Option<String>, String> {
    let Some(path) = raw.map(|value| value.trim().to_string()).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let path = std::path::Path::new(&path);
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|current| current.join(path))
            .map_err(|error| format!("the engine executable cannot be resolved: {error}"))?
    };
    if !absolute.is_file() {
        return Err(format!("{} is not a file the studio can start", absolute.display()));
    }
    Ok(Some(absolute.to_string_lossy().into_owned()))
}

/// Where the optional writing assistant runs.
///
/// `None` is the default and a first-class state: the manual form is the
/// primary way to use this model, and on a modest card nobody wants a language
/// model competing for VRAM. Nothing is downloaded or started unless the user
/// picks a provider.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
struct AssistantConfig {
    provider: AssistantProvider,
    /// Base URL of an OpenAI-compatible server (llama.cpp, LM Studio, Ollama).
    local_base_url: Option<String>,
    local_model: Option<String>,
    openrouter_model: Option<String>,
    /// Id of a model downloaded through the assistant runtime, run as a
    /// sidecar by Studio itself.
    managed_model: Option<String>,
    /// A GGUF already on this machine, run by the same sidecar. Machines that
    /// already keep a Gemma around for another tool do not need a second copy.
    managed_path: Option<String>,
    /// How hard a reasoning model should think, in OpenRouter's own terms:
    /// minimal, low, medium, high, xhigh, max - or none.
    reasoning_effort: Option<String>,
    /// Which agent CLI answers; empty means the first one detected.
    cli_agent: Option<String>,
    /// Model override for that CLI; empty means its configured model.
    cli_model: Option<String>,
    /// Explicit executable for that CLI; empty means PATH.
    cli_path: Option<String>,
    /// The person's own rules for each task, put after the studio's guide.
    own_rules: assistant::OwnRules,
    /// Words and phrases the assistant must not write, one a line or comma-separated.
    avoid_words: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum AssistantProvider {
    #[default]
    None,
    Local,
    OpenRouter,
    /// A model Studio downloaded and runs itself with llama.cpp.
    Managed,
    /// The agent connected over MCP: the studio asks it what it would ask its
    /// own model, with the same instructions and answer schema.
    Agent,
    /// An agent CLI on this machine, run headless for one draft.
    Cli,
}

impl AssistantConfig {
    pub(crate) fn available(&self) -> bool {
        match self.provider {
            AssistantProvider::None => false,
            AssistantProvider::Agent => true,
            AssistantProvider::Local => {
                self.local_base_url.as_deref().is_some_and(|url| !url.trim().is_empty())
                    && self.local_model.as_deref().is_some_and(|model| !model.trim().is_empty())
            }
            AssistantProvider::OpenRouter => {
                self.openrouter_model.as_deref().is_some_and(|model| !model.trim().is_empty())
                    && credentials::openrouter_source().is_some()
            }
            // Availability is confirmed against the disk in `assistant_status`;
            // a model id alone only says one was chosen.
            AssistantProvider::Managed => {
                self.managed_model.as_deref().is_some_and(|model| !model.trim().is_empty())
                    || self.managed_path.as_deref().is_some_and(|path| !path.trim().is_empty())
            }
            // Install state is probed in `assistant_available`, not here.
            AssistantProvider::Cli => self.cli_agent.as_deref().is_none_or(|id| providers::cli_agent::find_kind(id.trim()).is_some()),
        }
    }
}

#[derive(Debug, Deserialize)]
struct ProxyImageRequest {
    url: String,
}

#[derive(Debug, Deserialize)]
struct OpenRouterSettingsRequest {
    /// `None` or an empty string clears the locally stored credential.
    api_key: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenRouterCompletionRequest {
    model_id: String,
    prompt: String,
}

#[derive(Debug, Deserialize)]
struct OpenRouterCoverRequest {
    model_id: String,
    prompt: String,
}

#[derive(Debug, Serialize)]
struct OpenRouterResponse {
    body: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    generation_id: Option<String>,
}

/// Runs the studio service until the process is asked to stop.
///
/// This is a library entry point on purpose: the desktop application hosts it
/// in-process, so a release is a single executable rather than a launcher that
/// has to start a second binary and keep it alive.
/// The packaged window uses this port for its loopback API.
pub const DEFAULT_STUDIO_PORT: u16 = 8791;
static STUDIO_PORT: std::sync::OnceLock<u16> = std::sync::OnceLock::new();

/// Standalone service entry point. Developers can run it on a separate port.
pub async fn serve() -> anyhow::Result<()> {
    serve_on_port(standalone_studio_port(env::var("YUE_STUDIO_PORT").ok().as_deref())).await
}

/// Hosts the service on the port selected by its caller.
pub async fn serve_on_port(port: u16) -> anyhow::Result<()> {
    if *STUDIO_PORT.get_or_init(|| port) != port {
        anyhow::bail!("this process already hosts the studio on port {}", listen_port());
    }
    let settings_path = studio_settings_path();
    let (persisted, gpu_reselect) = tokio::task::spawn_blocking({
        let path = settings_path.clone();
        move || load_studio_settings(&path, hardware::nvidia_cards)
    }).await??;
    let saved_engine_options = persisted.as_ref().map(|settings| settings.engine_options.clone().migrated()).unwrap_or_default();
    let gpu_plan = build_engine_gpu_cache(&saved_engine_options).await.map_err(anyhow::Error::msg)?;
    *ENGINE_GPU_CACHE.write().expect("GPU cache lock poisoned") = Some(gpu_plan);
    let (bind_to, network_keyed) = remote::start(persisted.as_ref().and_then(|settings| settings.network.clone()));
    let address = SocketAddr::from((bind_to, port));
    // Claim the port before starting background workers. A bind retry must not start another supervisor.
    let listener = tokio::net::TcpListener::bind(address).await
        .with_context(|| format!("listen on {address}"))?;
    // Minimal Linux installations (including AppImage hosts) can lack the system trust store.
    // Report that through the startup dialog before any background service constructs an HTTP client.
    #[cfg(target_os = "linux")]
    net::builder().build().context("initialize HTTPS: check that ca-certificates is installed and the system CA bundle is readable")?;
    music_core::process::runtime_libraries_from(engine_bundle_root());
    let _ = SERVICE_RUNTIME.set(tokio::runtime::Handle::current());
    match studio_data_root() {
        Some(root) => {
            studio_log::log_to_file(&root);
            let retired = root.clone();
            std::thread::spawn(move || crate::components::sweep_retired(&retired));
            std::thread::spawn(move || install_record::sweep_aside(&root));
            std::thread::spawn(export::sweep);
            if let Some(root) = studio_data_root() {
                std::thread::spawn(move || model_storage::sweep(&root));
            }
        }
        None => studio_log!("[ERROR] the studio has no data folder; its log goes to the console only"),
    }
    put_the_engine_folder_on_path();
    crate::components::load_downloaded();
    let proxy = persisted.as_ref().and_then(|settings| settings.proxy.clone()).unwrap_or_default();
    if let Err(error) = proxy.clone().validated() {
        eprintln!("[ERROR] the saved proxy cannot be used, requests go straight out until it is fixed in Settings: {error:#}");
    }
    net::set(proxy);
    let model_manager = ModelManager::from_environment()?;
    let community_downloads = Arc::new(downloads::Downloader::new(model_manager.models_directory().join("own")));
    let persisted_components = persisted
        .as_ref()
        .and_then(|settings| settings.selected_component_ids.clone())
        .filter(|ids| model_manager.picked_components_installed(ids));
    let (selected_profile_id, selected_component_ids) = match persisted_components {
        Some(ids) => match model_manager::profile_matching(&ids) {
            Some(profile) => (Some(profile.to_owned()), None),
            None => (None, Some(ids)),
        },
        None => (
            persisted
                .as_ref()
                .and_then(|settings| settings.selected_profile_id.clone())
                .or_else(|| Some(hardware::recommended_local_profile().into())),
            None,
        ),
    };
    let music_server = EngineClient::from_environment();
    let engine_log = engine_log::EngineLog::follow(music_server.http.clone(), music_server.url("/logs"));
    let acpp = Arc::new(acpp::Acpp::new(&studio_data_root().unwrap_or_else(|| std::path::PathBuf::from("."))));
    let state = AppState {
        configuration: Arc::new(RwLock::new(sanitize_persisted_configuration(
            persisted.as_ref().map(|settings| settings.configuration.clone()).unwrap_or_else(initial_configuration),
        ))),
        jobs: Arc::new(RwLock::new(HashMap::new())),
        checkpoint_listening: Arc::new(tokio::sync::Mutex::new(())),
        ace_runtime: Arc::default(),
        ace_cancellations: Arc::default(),
        minimax: Arc::default(),
        minimax_cancellations: Arc::default(),
        hotstep_cover: Arc::new(downloads::Downloader::new(studio_data_root().unwrap_or_else(|| PathBuf::from(".")).join("hotstep"))),
        hotstep_sa3_install: Arc::default(),
        hotstep_minimax_install: Arc::default(),
        hotstep_ace_install: Arc::default(),
        hotstep_yue_install: Arc::default(),
        hotstep_sa3_train_install: Arc::default(),
        audio_cpp_music_stops: Arc::default(),
        openrouter_music_stops: Arc::new(RwLock::new(HashMap::new())),
        music_server,
        engine_log,
        model_manager,
        cover_templates: Arc::new(RwLock::new(
            persisted
                .as_ref()
                .and_then(|settings| settings.cover_templates.clone())
                .filter(|templates| !templates.is_empty())
                .unwrap_or_else(cover_prompt::default_templates),
        )),
        cover_template_default: Arc::new(RwLock::new(
            persisted.as_ref().and_then(|settings| settings.cover_template_default.clone()),
        )),
        activity: Arc::new(RwLock::new(Vec::new())),
        cover_auto: Arc::new(RwLock::new(
            persisted.as_ref().and_then(|settings| settings.cover_auto).unwrap_or(false),
        )),
        file_tags_settings: Arc::new(RwLock::new(
            persisted.as_ref().and_then(|settings| settings.file_tags_settings).unwrap_or(true),
        )),
        cover_look: Arc::new(RwLock::new(
            persisted.as_ref().and_then(|settings| settings.cover_look.clone()).unwrap_or_default().checked(),
        )),
        cover_problem: Arc::new(RwLock::new(None)),
        cover_pinning: Arc::new(tokio::sync::Mutex::new(())),
        separation_config: Arc::new(RwLock::new(
            persisted.as_ref().and_then(|settings| settings.separation.clone()).unwrap_or_default(),
        )),
        tool_devices: Arc::new(RwLock::new(
            persisted.as_ref().and_then(|settings| settings.tool_devices.clone()).unwrap_or_default(),
        )),
        separator: Arc::new(separation::Separator::new(
            &studio_data_root().unwrap_or_else(|| std::path::PathBuf::from(".")),
        )),
        acpp: acpp.clone(),
        separation_run: Arc::new(RwLock::new(None)),
        separation_stop: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        memory_retries: Arc::new(RwLock::new(HashMap::new())),
        tracks_kept: Arc::new(RwLock::new(HashMap::new())),
        running_cache_fit: Arc::new(RwLock::new(CacheFit { max_seq: MODEL_CONTEXT, key: None })),
        running_vulkan_gpu: Arc::new(RwLock::new(None)),
        job_cache_fits: Arc::new(RwLock::new(HashMap::new())),
        kv_cache_running: Arc::new(RwLock::new(None)),
        keep_decision: Arc::new(RwLock::new(None)),
        engine_idle_since: Arc::new(std::sync::Mutex::new(None)),
        kv_q8_notice: Arc::new(RwLock::new(None)),
        kv_q8_told: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        memory_retry_lock: Arc::new(tokio::sync::Mutex::new(())),
        midi: Arc::new(midi::Transcriber::new(&studio_data_root().unwrap_or_else(|| std::path::PathBuf::from(".")), acpp.clone())),
        midi_run: Arc::new(RwLock::new(None)),
        midi_notes: Arc::new(RwLock::new(Vec::new())),
        midi_stop: Arc::new((std::sync::atomic::AtomicBool::new(false), tokio::sync::Notify::new())),
        restore_run: Arc::new(RwLock::new(None)),
        restore_stop: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        adapters: Arc::new(adapters::AdapterLibrary::new(
            &studio_data_root().unwrap_or_else(|| std::path::PathBuf::from(".")),
            PRIMARY_MUSIC_ENGINE_ID,
        )),
        processing_run: Arc::new(RwLock::new(None)),
        prepare: Arc::new(std::sync::Mutex::new(None)),
        prepare_cancel: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        prepare_train: Arc::new(std::sync::Mutex::new(None)),
        update_job: Arc::new(RwLock::new(None)),
        training: Arc::new(training::Training::new(
            &studio_data_root().unwrap_or_else(|| std::path::PathBuf::from(".")),
            PRIMARY_MUSIC_ENGINE_ID,
        )),
        selected_profile_id: Arc::new(RwLock::new(selected_profile_id)),
        selected_component_ids: Arc::new(RwLock::new(selected_component_ids)),
        own_backbone: Arc::new(RwLock::new(persisted.as_ref().and_then(|settings| settings.own_backbone.clone()))),
        community_downloads,
        rvc_quick: Arc::default(),
        rvc_auditions: Arc::default(),
        rvc_burn_downloads: Arc::new(rvc_burn_install::downloader(
            settings_path.parent().expect("settings file has a data directory"),
        )),
        native_music_setup: Arc::default(),
        native_music_downloads: Arc::new(native_music_runtime::downloader(
            settings_path.parent().expect("settings file has a data directory"),
        )),
        rvc_native_downloads: Arc::new(rvc_fast_install::downloader(
            settings_path.parent().expect("settings file has a data directory"),
        )),
        settings_path,
        openrouter_catalog: Arc::new(RwLock::new(OpenRouterCatalogState::default())),
        library: library::Library::open_default()?,
        engine: Arc::new(tokio::sync::Mutex::new(None)),
        engine_use: Arc::new(tokio::sync::RwLock::new(())),
        music_pair: Arc::default(),
        engine_paused: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        score_jobs: Arc::new(RwLock::new(std::collections::VecDeque::new())),
        engine_options: Arc::new(RwLock::new(saved_engine_options)),
        gpu_reselect: Arc::new(std::sync::atomic::AtomicBool::new(gpu_reselect)),
        engine_hip: engine_hip::Runtime::new(&studio_data_root().unwrap_or_else(|| PathBuf::from("."))),
        engine_runtime: Arc::new(engine_runtime::EngineRuntime::new(&engine_bundle_root(), &studio_data_root().unwrap_or_else(|| std::path::PathBuf::from(".")))),
        failed_devices: Arc::new(RwLock::new(Vec::new())),
        engine_start_error: Arc::new(RwLock::new(None)),
        active_device: Arc::new(RwLock::new(None)),
        assistant: Arc::new(RwLock::new(persisted.as_ref().map(|settings| settings.assistant.clone()).unwrap_or_default())),
        assistant_runtime: Arc::new(assistant_runtime::AssistantRuntime::new(
            &studio_data_root().unwrap_or_else(|| std::path::PathBuf::from(".")),
        )),
        lyrics_sync: Arc::new(lyrics_sync::LyricsSync::new(
            &studio_data_root().unwrap_or_else(|| std::path::PathBuf::from(".")),
        )),
        lyrics_sync_config: Arc::new(RwLock::new(
            persisted.as_ref().map(|settings| settings.lyrics_sync.clone().migrated()).unwrap_or_default(),
        )),
        hub: start_hub(),
    };
    let _ = ENGINE_AT_EXIT.set(state.engine.clone());
    processing::clear_workspace(state.library.media_dir());
    state.training.recover();
    if let Err(error) = state.rvc_quick.restore(update_data_root(&state)) {
        eprintln!("[ERROR] the vocal replacement queue was not restored: {error:#}");
    }
    if let Some(hub) = state.hub.clone() {
        state.training.on_run_ended(Box::new(move |ended, stopped| count_work_ended(&hub, "training", ended.as_ref().map(|_| ()).map_err(String::as_str), stopped)));
    }
    if network_keyed {
        if let Err(error) = persist_studio_settings(&state).await {
            eprintln!("[ERROR] the key made for access from the network was not saved and changes at the next start: {error:#}");
        }
    }
    state.lyrics_sync.set_cuda_libraries(vec![state.engine_runtime.library_dir(), engine_bundle_root()]);
    state.acpp.set_cuda13_libraries(state.engine_runtime.library_dir());
    state.lyrics_sync.set_acpp(state.acpp.clone());
    state.lyrics_sync.register_crisper();
    state.acpp.register(acpp_server::ModelEntry::htdemucs(acpp::HTDEMUCS, &state.separator.model_path()));
    state.acpp.register(restore::entry(&state.separator.restore_model_path()));
    for size in &midi::SIZES {
        state.acpp.register(if size.every_instrument() {
            acpp_server::ModelEntry::muscriptor(&acpp::muscriptor_id(size.id), &state.midi.model_dir(size))
        } else {
            midi::sung_entry(&state.midi.model_file(size))
        });
    }
    prepare::resume(&state);
    tokio::spawn(resume_unfinished_jobs(state.clone()));
    tokio::spawn(crate::components::watch());
    spawn_idle_eviction(state.clone());
    {
        let state = state.clone();
        tokio::spawn(async move {
            let mut every = tokio::time::interval(std::time::Duration::from_secs(6 * 3600));
            loop {
                every.tick().await;
                let state = state.clone();
                if let Err(error) = tokio::task::spawn_blocking(move || purge_old_trash(&state)).await {
                    eprintln!("[ERROR] the bin was not emptied of its old songs: {error}");
                }
            }
        });
    }
    {
        let state = state.clone();
        // all three read or rewrite the stored tracks in place, so one after the other
        tokio::spawn(async move {
            let library = state.library.clone();
            match tokio::task::spawn_blocking(move || library.remeasure_imported_mp3s()).await {
                Ok(Ok(0)) => {}
                Ok(Ok(fixed)) => eprintln!("[library] measured the length of {fixed} imported MP3s again"),
                Ok(Err(error)) => eprintln!("[library] the imported MP3s were not measured again: {error:#}"),
                Err(error) => eprintln!("[library] the imported MP3s were not measured again: {error}"),
            }
            tag_untagged_songs(state.clone()).await;
            pin_placeholders(state).await;
        });
    }
    if let Some(hub) = &state.hub {
        state.model_manager.report_to(hub.clone());
    }

    let app = Router::new()
        .route("/health", get(health))
        .route("/v1/capabilities", get(capabilities))
        .route("/v1/rvc/voices", get(rvc_voices::list))
        .route("/v1/rvc/apply", post(rvc_apply::apply))
        .route("/v1/seed-vc", get(seed_vc::status).post(seed_vc::apply))
        .route("/v1/seed-vc/install", post(seed_vc::install).delete(seed_vc::cancel_install))
        .route("/v1/rvc/preview", post(rvc_audition::preview))
        .route("/v1/rvc/preview/{id}/{side}", get(rvc_audition::audio))
        .route("/v1/rvc/selection", get(rvc_quick::selected).put(rvc_quick::select))
        .route("/v1/rvc/quick", get(list_quick_rvc).post(rvc_quick::start))
        .route("/v1/rvc/quick/{id}", get(rvc_quick::status).delete(rvc_quick::cancel))
        .route(
            "/v1/rvc/apply/setup",
            get(rvc_apply::setup).post(rvc_apply::install).delete(rvc_apply::cancel_install),
        )
        .route("/v1/rvc/voices/{id}", axum::routing::delete(rvc_voices::remove))
        .route("/v1/components", get(components::status))
        .route("/v1/components/refresh", post(components::refresh_now))
        .route("/v1/rvc/catalog", get(rvc_catalog::list))
        .route("/v1/rvc/catalog/sample/{id}", get(rvc_catalog::sample))
        .route("/v1/rvc/catalog/refresh", post(rvc_catalog::refresh))
        .route("/v1/rvc/catalog/install", post(rvc_catalog::install))
        .route("/v1/rvc/catalog/progress/{id}", get(rvc_catalog_progress::get))
        .route("/v1/rvc/native/runtime", get(rvc_fast_install::get).post(rvc_fast_install::start).delete(rvc_fast_install::cancel))
        .route("/v1/rvc/voices/import", post(rvc_voices::import).layer(DefaultBodyLimit::max(rvc_voices::UPLOAD_LIMIT)))
        .route("/v1/configuration", get(configuration).put(update_configuration))
        .route("/engine/options", get(engine_options).put(update_engine_options))
        .route("/engine/hip", get(engine_hip::get).post(engine_hip::install).delete(engine_hip::cancel))
        .route("/engine/options/fitted", axum::routing::delete(reset_fitted_max_seq))
        .route("/engine/pick-executable", post(pick_engine_executable))
        .route("/engine/restart", post(restart_local_engine))
        .route("/engine/pause", post(pause_local_engine))
        .route("/engine/resume", post(resume_local_engine))
        .route("/v1/music/native/{engine}/runtime", get(native_music_runtime::status).post(native_music_runtime::start).delete(native_music_runtime::cancel))
        .route("/v1/music/native/minimaxmusic-cpp/profiles", get(minimax_music_profiles))
        .route("/v1/music/native/acestep-cpp/profiles", get(ace_music_profiles))
        .route("/v1/music/native/{engine}/profiles/install", post(native_music_models::install).delete(native_music_models::cancel))
        .route("/v1/engine/logs", get(engine_logs))
        .route("/v1/diagnostics", get(diagnostics::get))
        .route("/v1/diagnostics/report", post(diagnostics::make_report))
        .route("/v1/problem/preview", post(problem::preview))
        .route("/v1/problem/report", post(problem::report))
        .route("/v1/diagnostics/report/reveal", post(diagnostics::reveal_report))
        .route("/v1/diagnostics/logs/reveal", post(diagnostics::reveal_logs))
        .route("/v1/diagnostics/player-audio", post(diagnostics::player_audio))
        .route("/v1/engine/progress", get(engine_progress))
        .route("/v1/system/resources", get(system_resources))
        .route("/v1/proxy/image", get(proxy_image))
        .route("/v1/openrouter/settings", get(openrouter_settings).put(update_openrouter_settings))
        .route("/v1/openrouter/logs", get(openrouter_logs))
        .route("/v1/files/save", post(saving::choose))
        .route("/v1/files/save/{id}", post(saving::write).layer(DefaultBodyLimit::disable()))
        .route("/v1/files/reveal", post(saving::reveal))
        .route("/v1/skins", get(skins::list).post(skins::add).layer(DefaultBodyLimit::max(skins::LIMIT)))
        .route("/v1/skins/file/{name}", get(skins::file))
        .route("/v1/network/proxy", get(read_proxy).put(update_proxy))
        .route("/v1/network/proxy/test", post(test_proxy))
        .route("/v1/assistant/status", get(assistant_status).put(update_assistant_settings))
        .route("/v1/assistant/local-models", get(assistant_local_models))
        .route("/v1/assistant/cli-agents", get(assistant_cli_agents))
        .route("/v1/assistant/local-key", post(set_local_server_key))
        .route("/v1/assistant/write", post(assistant_write))
        .route("/v1/assistant/write/stream", post(assistant_write_stream))
        .route("/v1/assistant/sections", post(assistant_sections))
        .route("/v1/assistant/runtime", get(assistant_runtime_status))
        .route("/v1/assistant/runtime/install", post(assistant_runtime_install))
        .route("/v1/assistant/runtime/cancel", post(cancel_assistant_download))
        .route("/v1/assistant/runtime/remove", post(assistant_runtime_remove))
        .route("/v1/assistant/runtime/start", post(assistant_runtime_start))
        .route("/v1/assistant/runtime/stop", post(assistant_runtime_stop))
        .route("/v1/karaoke/status", get(karaoke_status).put(update_karaoke_settings))
        .route("/v1/karaoke/install", post(karaoke_install))
        .route("/v1/karaoke/cancel", post(cancel_karaoke_download))
        .route("/v1/karaoke/remove", post(karaoke_remove))
        .route("/v1/library/songs/{id}/karaoke", post(create_song_karaoke).put(set_song_karaoke).delete(delete_song_karaoke))
        .route("/v1/openrouter/catalog", get(openrouter_catalog))
        .route("/v1/openrouter/catalog/refresh", post(refresh_openrouter_catalog))
        .route("/v1/openrouter/defaults", post(openrouter_defaults))
        .route("/v1/openrouter/transcriptions", post(create_openrouter_transcription))
        .route("/v1/lyrics/recognise", post(recognise_lyrics).layer(DefaultBodyLimit::max(LYRICS_RECOGNITION_BODY_LIMIT)))
        .route("/v1/openrouter/covers", post(create_openrouter_cover))
        .route("/editor", get(|| async { axum::response::Redirect::permanent("/editor/index.html") }))
        .route("/editor/{*path}", get(editor_asset))
        .route("/v1/separation/runtime", get(separation_assets))
        .route("/v1/separation/runtime/install", post(install_separation_asset))
        .route("/v1/separation/runtime/cancel", post(cancel_separation_download))
        .route("/v1/separation/status", get(separation_status))
        .route("/v1/separation/settings", get(read_separation_settings).put(write_separation_settings))
        .route("/v1/tools/devices", get(read_tool_devices))
        .route("/v1/mic", get(mic_state))
        .route("/v1/mic/start", post(mic_start).layer(axum::middleware::from_fn(require_host_mic_start)))
        .route("/v1/mic/stop", post(mic_stop))
        .route("/v1/tools/devices/{tool}", axum::routing::put(write_tool_device))
        .route("/v1/separation/install", post(install_separation_model))
        .route("/v1/separation/remove", post(remove_separation_model))
        .route("/v1/restore", get(restore_status))
        .route("/v1/restore/runtime", get(restore_runtime))
        .route("/v1/restore/install", post(install_restore))
        .route("/v1/restore/remove", post(remove_restore_model))
        .route("/v1/restore/cancel", post(cancel_restore))
        .route("/v1/restore/start", post(start_restore))
        .route("/v1/adapters", get(list_adapters))
        .route("/v1/adapters/import", post(import_adapter))
        .route("/v1/adapters/import-folder", post(import_adapter_folder))
        .route("/v1/adapters/cancel", post(cancel_adapter_download))
        .route("/v1/adapters/install", post(install_catalog_adapters))
        .route("/v1/adapters/hub", get(search_hub_adapters))
        .route("/v1/adapters/hub/files", get(list_hub_files))
        .route("/v1/adapters/hub/install", post(install_hub_adapters))
        .route("/v1/adapters/{id}", axum::routing::patch(update_adapter).delete(delete_adapter))
        .route("/v1/library/songs/{id}/process", post(start_processing))
        .route("/v1/library/songs/{id}/version", axum::routing::put(select_song_version))
        .route("/v1/library/songs/{id}/versions/{version}", axum::routing::delete(remove_song_version))
        .route("/v1/processing", get(read_processing))
        .route("/v1/processing/vst", get(read_vst))
        .route("/v1/processing/vst/scan", post(scan_vst))
        .route("/v1/processing/vst/editor", post(open_vst_editor))
        .route("/v1/processing/preview", get(processing_preview))
        .route("/v1/processing/keep", post(keep_processing))
        .route("/v1/processing/discard", post(discard_processing))
        .route("/v1/processing/reference", post(upload_processing_reference))
        .route("/v1/processing/reference/from-song", post(reference_from_song))
        .route("/v1/training", get(read_training))
        .route("/v1/training/pack/install", post(install_training_pack))
        .route("/v1/training/pack/cancel", post(cancel_training_pack))
        .route("/v1/training/datasets", post(create_training_dataset))
        // A dataset is gigabytes of lossless audio, far over the studio's usual body limit.
        .route("/v1/training/datasets/import", post(import_training_dataset).layer(DefaultBodyLimit::max(TRAINING_UPLOAD_LIMIT)))
        .route("/v1/training/datasets/{id}/reveal", post(reveal_training_dataset))
        .route("/v1/training/own-base/reveal", post(reveal_training_own_base))
        .route("/v1/training/datasets/{id}", get(read_training_dataset).patch(update_training_dataset).delete(delete_training_dataset))
        .route("/v1/training/datasets/{id}/songs", post(add_training_songs))
        .route("/v1/training/datasets/{id}/files", post(upload_training_files).layer(DefaultBodyLimit::max(TRAINING_UPLOAD_LIMIT)))
        .route("/v1/training/datasets/{id}/items/{item}", axum::routing::patch(update_training_item).delete(delete_training_item))
        .route("/v1/training/datasets/{id}/items/{item}/audio", get(training_item_audio))
        .route("/v1/training/datasets/{id}/items/{item}/describe", post(prepare::describe_dataset_item))
        .route("/v1/training/datasets/{id}/prepare", post(prepare::start))
        .route("/v1/lyrics/find", post(find_lyrics))
        .route("/v1/lyrics/syllables", post(lyric_syllables))
        // a clip of a long song is more than the router's 256 MB
        .route("/v1/videos", post(store_video).layer(DefaultBodyLimit::max(TRAINING_UPLOAD_LIMIT)))
        .route("/v1/writing/guide", get(writing_guide))
        .route("/v1/writing/examples", get(writing_examples))
        .route("/v1/library/songs/{id}/files", get(library_song_files))
        .route("/v1/midi", get(midi_status))
        .route("/v1/midi/runtime", get(midi_runtime))
        .route("/v1/training/pack/runtime", get(training_pack_runtime))
        .route("/v1/training/bases/{id}/install", post(install_training_base))
        .route("/v1/training/bases/cancel", post(cancel_training_base))
        .route("/v1/training/listen/runtime", get(listen_pack_runtime))
        .route("/v1/midi/notes", get(midi_live_notes))
        .route("/v1/midi/install", post(install_midi))
        .route("/v1/midi/remove", post(remove_midi_model))
        .route("/v1/midi/cancel", post(cancel_midi))
        .route("/v1/midi/transcribe", post(start_midi))
        .route("/v1/library/songs/{id}/midi", get(read_song_midi).put(write_song_midi).delete(delete_song_midi))
        .route("/v1/library/songs/{id}/midi/file", get(song_midi_file))
        .route("/v1/library/songs/{id}/midi/parts", get(song_midi::list))
        .route("/v1/library/songs/{id}/midi/parts/{part}", get(song_midi::file).post(song_midi::write))
        .route("/v1/training/datasets/{id}/items/{item}/files", get(dataset_song_files))
        .route("/v1/training/prepare/cancel", post(prepare::cancel))
        .route("/v1/training/datasets/{id}/take-as-is", post(prepare::take_as_is))
        .route("/v1/library/songs/{id}/describe-style", post(prepare::describe_song_style))
        .route("/v1/describe-style", post(prepare::describe_recording_style))
        .route("/v1/system/gpus", get(system_gpus))
        .route("/v1/network", get(remote::status).put(remote::change))
        .route("/v1/adapters/{id}/comfyui", get(export_adapter_comfyui).post(save_adapter_comfyui))
        .route("/v1/score/midi", post(score::api::midi))
        .route("/v1/score/instrumental", post(score::api::instrumental))
        .route("/v1/score/vocal-octave", post(score::api::vocal_octave))
        .route("/v1/score/chord-bed", post(score::api::chord_bed))
        .route("/v1/score/backing-tempo", post(analyze_backing_tempo))
        .route("/v1/score/backing-harmony", post(analyze_backing_harmony))
        .route("/v1/score/sections", post(match_score_sections))
        .route("/v1/score/from-midi", post(score::api::from_midi))
        .route("/v1/song/tokenize", post(song_tokenizer::tokenize))
        .route("/v1/music/prompt-check", post(native_music_jobs::check_prompt))
        .route("/v1/minimax/components", get(native_minimax::components))
        .route("/v1/score/mark", post(score::api::mark))
        .route("/v1/score/check", post(score::api::check))
        .route("/v1/score/fix", post(score::api::fix))
        .route("/v1/training/prepare/train-after", post(prepare::set_train_after))
        .route("/v1/training/listen/install", post(install_listen_pack))
        .route("/v1/training/listen/cancel", post(cancel_listen_pack))
        .route("/v1/training/runs", post(start_training))
        .route("/v1/training/rvc-burn", get(rvc_burn::status).post(rvc_burn::start))
        .route("/v1/training/rvc-burn/{id}/install", post(rvc_burn::install))
        .route("/v1/training/rvc-burn/setup", post(rvc_burn_install::start).delete(rvc_burn_install::cancel))
        .route("/v1/training/hotstep-sa3", get(hotstep_sa3_training::status).post(hotstep_sa3_training::start))
        .route("/v1/training/hotstep-sa3/install", post(hotstep_sa3_training::install))
        .route("/v1/training/hotstep-heartmula", get(hotstep_sa3_training::heartmula_status).post(hotstep_sa3_training::heartmula_start))
        .route("/v1/training/hotstep-heartmula/install", post(hotstep_sa3_training::heartmula_install))
        .route("/v1/training/runs/{id}/cancel", post(cancel_training))
        .route("/v1/training/runs/{id}/continue", post(continue_training))
        .route("/v1/training/runs/{id}", axum::routing::delete(delete_training_run))
        .route("/v1/training/runs/{id}/checkpoints/{step}/install", post(install_training_checkpoint))
        .route("/v1/training/runs/{id}/checkpoints/listen", post(checkpoint_listening::listen))
        .route("/v1/library/songs/{id}/stems", get(read_stems).post(start_separation).delete(cancel_separation))
        .route("/v1/library/songs/{id}/stems/{stem}", get(read_stem_audio))
        .route("/v1/library/songs/{id}/cover/auto", post(draw_cover_now))
        .route("/v1/activity", get(read_activity))
        .route("/v1/cover-templates", get(read_cover_templates).put(write_cover_templates))
        .route("/v1/library/file-tags", get(read_file_tags).put(write_file_tags))
        .route("/v1/storage", get(model_storage::status).put(model_storage::change))
        .route("/v1/storage/pick", post(model_storage::pick))
        .route("/v1/storage/cancel", post(model_storage::cancel))
        .route("/v1/exports", post(export::start))
        .route("/v1/exports/{id}", get(export::status).delete(export::forget))
        .route("/v1/exports/{id}/cancel", post(export::cancel))
        .route("/v1/exports/{id}/file", get(export::file))
        .route("/v1/exports/live", post(ableton_project::start))
        .route("/v1/exports/live/{id}", axum::routing::delete(ableton_project::forget))
        .route("/v1/exports/live/{id}/file", get(ableton_project::file))
        .route("/v1/exports/tracks", post(track_zip::start))
        .route("/v1/exports/tracks/{id}/file", get(track_zip::download))
        .route("/v1/cover-templates/render", post(render_cover_template))
        .route("/v1/openrouter/completions", post(create_openrouter_completion))
        .route("/v1/library/migration/sources", get(legacy_library::sources))
        .route("/v1/library/migration/import", post(legacy_library::import))
        .route("/v1/library/migration/preview", post(legacy_library::preview))
        .route("/v1/library/songs", get(library_songs).post(create_library_song))
        .route("/v1/library/import", post(import_library_audio))
        .route("/v1/library/songs/{id}/title", axum::routing::put(rename_library_song))
        .route("/v1/library/songs/{id}", get(library_song).put(update_library_song).delete(delete_library_song))
        .route("/v1/library/trash", get(library_trash).delete(empty_library_trash))
        .route("/v1/library/trash/{id}", axum::routing::delete(delete_trashed_song))
        .route("/v1/library/trash/{id}/restore", post(restore_library_song))
        .route("/v1/library/songs/{id}/liked", axum::routing::put(set_library_song_liked))
        .route("/v1/library/songs/{id}/rating", axum::routing::put(set_library_song_rating))
        .route("/v1/library/songs/{id}/note", axum::routing::put(set_library_song_note))
        .route("/v1/library/songs/{id}/lyrics", axum::routing::put(set_library_song_lyrics))
        .route("/v1/library/liked", get(library_liked))
        .route("/v1/journal", get(read_journal).post(write_journal).delete(clear_journal))
        .route("/v1/journal/{id}", axum::routing::delete(remove_journal_entry))
        .route("/v1/library/media/{song_id}", get(library_media))
        .route("/v1/library/songs/{id}/cover", get(library_cover).put(store_library_cover))
        .route("/v1/covers/look", get(read_cover_look).put(write_cover_look))
        .route("/v1/library/songs/{id}/cover/placeholder", get(placeholder_cover))
        .route("/v1/media/scenes", get(media_scenes))
        .route("/v1/media/photos", get(media_photos))
        .route("/v1/media/videos", get(media_videos))
        .route("/v1/library/songs/{id}/cover/photo", post(choose_cover_photo))
        .route("/v1/library/songs/{id}/cover/pattern", post(choose_cover_pattern))
        .route("/v1/library/playlists", get(library_playlists).post(create_library_playlist))
        .route("/v1/library/albums/order", axum::routing::put(reorder_library_albums))
        .route("/v1/library/playlists/{id}", get(library_playlist).put(update_library_playlist).delete(delete_library_playlist))
        .route("/v1/library/playlists/{id}/preferred-take", axum::routing::put(select_library_playlist_preferred_take))
        .route("/setup/status", get(setup_status))
        .route("/setup/catalog", get(setup_catalog))
        .route("/setup/download", post(setup_download))
        .route("/setup/remove", post(setup_remove))
        .route("/setup/adopt", post(setup_adopt))
        .route("/v1/open-data-directory", post(open_data_directory))
        .route("/setup/select", post(setup_select))
        .route("/setup/preset", post(setup_preset))
        .route("/setup/own-model", get(own_model_status).put(own_model_select))
        .route("/setup/own-model/reveal", post(own_model_reveal))
        .route("/setup/own-model/cancel", post(own_model_cancel))
        .route("/setup/own-model/discard", post(own_model_discard))
        .route("/setup/own-model/remove", post(own_model_remove))
        .route("/setup/kv-cache-notice/seen", post(kv_cache_notice_seen))
        .route("/setup/cancel", post(setup_cancel))
        .route("/setup/update", get(setup_update))
        .route("/setup/update/apply", post(setup_update_apply))
        .route("/setup/update/seen", post(setup_update_seen))
        .route("/v1/music/pair", get(music_pair::status).post(music_pair::select))
        .route("/v1/local-models/music", get(local_music_model_catalog))
        .route("/v1/music/jobs", post(create_music_job).get(list_active_music_jobs))
        .route("/v1/music/audio-cpp/models", get(audio_cpp_music::models))
        .route("/v1/tools/controlfoley/model", get(audio_cpp_music::controlfoley_model))
        .route("/v1/tools/sound-effects/model", get(audio_cpp_music::sound_effect_model))
        .route("/v1/music/audio-cpp/vevo2/model-directory", post(audio_cpp_vevo2::set_directory))
        .route("/v1/music/native/hotstep/profiles", get(hotstep_cover::profiles))
        .route("/v1/music/native/hotstep/install", post(hotstep_cover::install).delete(hotstep_cover::cancel_install))
        .route("/v1/music/native/hotstep/stable-audio-3/install", post(hotstep_sa3::install))
        .route("/v1/music/native/hotstep/heartmula/install", post(hotstep_heartmula::install))
        .route("/v1/music/native/hotstep/minimax-music3/install", post(hotstep_generation::install))
        .route("/v1/music/native/hotstep/ace-step-1.5/install", post(hotstep_generation::install_ace))
        .route("/v1/music/native/hotstep/yue2/install", post(hotstep_generation::install_yue))
        .route("/v1/music/audio-cpp/mulacover/runtime", post(audio_cpp_mulacover::install_runtime))
        .route("/v1/music/audio-cpp/models/install", post(audio_cpp_music::install).delete(audio_cpp_music::cancel_install))
        .route("/v1/music/replay", post(replay_music_job))
        .route("/v1/transcriptions", post(create_transcription))
        .route("/v1/transcriptions/{job_id}", get(score_job_status).post(cancel_score_job))
        .route("/v1/ace/plan", post(native_ace_jobs::plan))
        .route("/v1/ace/understand", post(native_ace_jobs::understand))
        .route("/v1/ace/dits", get(native_music_models::dits))
        .route("/v1/ace/dits/install", post(native_music_models::install_dit).delete(native_music_models::cancel_dit))
        .route("/v1/scores", post(compose_score))
        .route("/v1/scores/{job_id}", get(score_job_status).post(cancel_score_job))
        .route("/v1/music/jobs/ended", get(list_ended_music_jobs))
        .route("/v1/music/jobs/{job_id}/score-strength", post(make_again_at_score_strength))
        .route("/v1/music/jobs/{job_id}/again", post(make_again))
        .route(
            "/v1/music/jobs/{job_id}",
            get(music_job_status).post(cancel_music_job).delete(dismiss_music_job),
        )
        .merge(state.hub.as_ref().map(studio_hub_client::Hub::router).unwrap_or_default())
        .with_state(state.clone())
        // Covers and imported audio are megabytes, not kilobytes. The default
        // two-megabyte cap rejected a generated cover by dropping the
        // connection, which reaches the interface as "Failed to fetch".
        .layer(DefaultBodyLimit::max(256 * 1024 * 1024));
    // counted before the MCP tools take the router, so an agent's calls count as the features they use
    let app = match &state.hub {
        Some(hub) => hub.track(app),
        None => app,
    };
    // the MCP tools call the same routes, inside the process
    mcp::install(app.clone());
    let app = app
        // POST only: a GET is answered 405, as the stateless revision asks
        .route("/mcp", post(mcp::handle))
        .route("/mcp/status", get(mcp::status))
        .route("/mcp/window", get(mcp::window_events))
        .route("/mcp/window/result", post(mcp::window_result))
        .route("/mcp/window/focus", post(mcp::window_focus))
        .fallback(remote::interface)
        // inside the guard: a request it refused is nobody's use
        .layer(axum::middleware::from_fn(agent_use::track))
        .layer(axum::middleware::from_fn(remote::guard))
        // Everything here is live state or a local file: nothing is worth a
        // browser cache, and Chrome holds a second request for a URL until a
        // cacheable first one finishes - a song asked for twice waited 20 s.
        .layer(SetResponseHeaderLayer::if_not_present(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store")))
        .layer(remote::cors())
        .layer(TraceLayer::new_for_http());

    // The provider catalog is public and small; reading it once at startup
    // means the settings panel is right the first time it is opened, instead
    // of after the user presses a refresh button.
    // Start the engine as soon as a complete set is installed. It takes about
    // three seconds; making the user press a button for it - or worse, wait
    // without knowing what for - is the studio being lazy on their time.
    // The engine is supervised, not started once and forgotten. It used to be
    // launched a single time at startup, and only if a complete set of weights
    // was already on disk - so a first installation downloaded its models,
    // nothing started them, and the window waited on "loading the models into
    // memory" until the studio was restarted by hand. The same gap swallowed a
    // crashed engine. This watches instead: whenever a complete set is on disk
    // and nothing is answering on the engine port, it brings the engine up.
    {
        let state = state.clone();
        tokio::spawn(async move {
            let mut complained = false;
            // Whether the engine was up on the last look. Only a fall from up to
            // down is a crash worth a line; an engine that has never started is
            // a startup that is failing, and repeating "stopped answering" every
            // two seconds is what filled a whole log with one sentence.
            let mut was_running = false;
            // Bound retries for persistent startup failures regardless of backend.
            // A user-initiated /engine/restart remains independent of this loop.
            let mut start_backoff = engine_start_backoff::EngineStartBackoff::default();
            loop {
                let ready = state.model_manager.status(effective_install_target(&state).await).await.ready;
                // an engine inside a long step does not answer /health in time; while it is still a
                // running process with a job on it, it is at work, not gone
                let running = !engine_is_paused(&state)
                    && (state.music_server.health().await || engine_at_work(&state).await);
                // A changed runtime or model selection can resolve a prior failure.
                let retry_key = (
                    state.engine_options.read().await.clone(),
                    state.selected_profile_id.read().await.clone(),
                    state.selected_component_ids.read().await.clone(),
                    state.own_backbone.read().await.clone(),
                );
                start_backoff.observe(&retry_key);
                if running {
                    start_backoff.reset_failures();
                }
                // A preparation owns the card only while holding the lease. A trainer keeps it after submission.
                let card_available = state.engine_use.try_write().is_ok();
                if ready && !running && card_available && state.training.active_run().await.is_none() && !engine_is_paused(&state)
                    && start_backoff.allow(std::time::Instant::now())
                    && !state.music_server.health().await
                {
                    if was_running {
                        // It was answering and now it is not: the one line that
                        // explains a log which suddenly starts again from
                        // "Listening on". Written once, not once a cycle.
                        music_engine::yue_server::note_in_log("the engine stopped answering; restarting it");
                        // Under Auto a device is left for the session only when
                        // the log names a device failure: a silent exit (OOM, a
                        // kill, a slow start) is no fault of the device.
                        let auto = state.engine_options.read().await.backend == music_engine::yue_server::ComputeBackend::Auto;
                        let active = *state.active_device.read().await;
                        if let Some(device) = active.filter(|device| auto && *device != music_engine::yue_server::ComputeBackend::Cpu) {
                            let log = last_run_log().to_lowercase();
                            if describes_device_failure(&log) {
                                music_engine::yue_server::note_in_log(&format!("{} failed on this machine; leaving it for this session", device_name(device)));
                                state.failed_devices.write().await.push(device);
                            }
                        }
                    }
                    if let Some((_quiet, prepared)) = watchdog_lease_after_runtime(
                        &state.engine_use, prepare_watchdog_runtime(&state), engine_device_plan(&state),
                    ).await
                        && !engine_is_paused(&state)
                        && state.training.active_run().await.is_none()
                        && !state.music_server.health().await && !engine_at_work(&state).await
                        && state.model_manager.status(effective_install_target(&state).await).await.ready
                    {
                        let started = match prepared {
                            Ok(plan) => start_engine_again_with_runtime(&state, plan, None, false).await,
                            Err(error) => Err(error),
                        };
                        let retry = start_backoff.finish(std::time::Instant::now(), started.is_ok());
                        *state.engine_start_error.write().await = started.as_ref().err().cloned();
                        match retry {
                            engine_start_backoff::RetryOutcome::Success => {}
                            engine_start_backoff::RetryOutcome::Wait(delay) => {
                                music_engine::yue_server::note_in_log(&format!(
                                    "engine start failed; next automatic retry in {} seconds",
                                    delay.as_secs()
                                ));
                            }
                            engine_start_backoff::RetryOutcome::Suspended => {
                                music_engine::yue_server::note_in_log(
                                    "engine start failed repeatedly; it is now tried every five minutes, and at once when engine settings or the selected models change. Restart in Settings tries now."
                                );
                            }
                        }
                        // Said and counted once per failure, not once every few
                        // seconds: a card with too little memory would otherwise
                        // fill the log, and the hub would count the time it lay down.
                        if failure_is_new(&mut complained, started.is_ok()) && let Err(error) = &started {
                            eprintln!("the local engine did not start: {error}");
                            count_engine_failure(&state, error);
                        }
                    }
                }
                was_running = running;
                tokio::time::sleep(std::time::Duration::from_secs(if running { 5 } else { 2 })).await;
            }
        });
    }

    println!("music-server listening on http://{address}");
    let service = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(shutdown(state.clone()))
        .await;
    let acpp = state.acpp.clone();
    tokio::task::spawn_blocking(move || {
        acpp.stop_music();
        acpp_server::SERVERS.stop_all();
    }).await?;
    service?;
    Ok(())
}

async fn library_songs(State(library): State<library::Library>) -> Result<Json<Vec<Value>>, (StatusCode, Json<ApiError>)> {
    let songs = library.list_songs().map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    songs.iter().map(listed_song).collect::<Result<Vec<_>, _>>().map(Json).map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

/// A song as the library's list carries it: without the replay request and
/// the semantic stream, which only a re-render reads, from the song itself.
async fn list_quick_rvc(state: State<rvc_quick::QueueRead>) -> Result<Json<Vec<Value>>, rvc_quick::Failure> {
    let Json(jobs) = rvc_quick::list(state).await?;
    let mut rows = Vec::with_capacity(jobs.len());
    for job in jobs {
        let mut row = serde_json::to_value(job).map_err(rvc_quick::internal)?;
        if row["status"] == "failed" {
            let detail = row.get("detail").ok_or_else(|| rvc_quick::internal("Missing RVC job detail field"))?;
            row["error"] = detail.clone();
        }
        rows.push(row);
    }
    Ok(Json(rows))
}

fn listed_song(song: &library::Song) -> serde_json::Result<Value> {
    let mut value = serde_json::to_value(song)?;
    if let Some(fields) = value.as_object_mut() {
        fields.remove("replay_request");
        fields.remove("audio_codes");
        let replay = song.replay_request.as_ref().filter(|value| value.is_object());
        let ace_without_codes = song.engine_id == ace::ENGINE_ID && replay.is_some_and(|request| {
            request["task_type"].as_str().is_some_and(|task| task != "text2music")
                || [request["duration"].as_f64(), song.metadata["duration_seconds"].as_f64()]
                    .into_iter().flatten().any(|duration| duration > 0.0)
        });
        let replay_available = hotstep_generation::family_for_replay(song).is_some()
            || audio_cpp_music::supports_replay(song)
            || (kept(&song.replay_request) && (kept(&song.audio_codes) || ace_without_codes));
        fields.insert("replay_available".into(), Value::Bool(replay_available));
        let model_keys: &[&str] = match song.engine_id.as_str() {
            ace::ENGINE_ID => &["synth_model", "lm_model", "vae"],
            native_minimax::ENGINE_ID => &native_minimax::PROFILE_FILE_FIELDS,
            _ => &[],
        };
        let mut model_files = Vec::new();
        for key in model_keys {
            let saved = replay.and_then(|request| request[*key].as_str());
            if let Some(file) = saved.or_else(|| song.generation_settings[*key].as_str())
                .filter(|file| !file.trim().is_empty() && !model_files.contains(file))
            {
                model_files.push(file);
            }
        }
        if !model_files.is_empty() {
            fields.insert("replay_model_files".into(), serde_json::to_value(model_files)?);
        }
        if let Some(why) = song.replay_request.as_ref().and_then(cut_short) {
            fields.insert("cut_short".into(), Value::from(why));
        }
    }
    Ok(value)
}

/// Why a song the engine marked `truncated` stopped before its end: `length` when its frames reached the budget the
/// duration (or the request's own maximum) set, `memory` when the prompt and the score left the stream less room
/// than that. Songs from engines before the mark carry none.
fn cut_short(replay: &Value) -> Option<&'static str> {
    if replay.get("truncated").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let frames = replay.get("semantic_tokens").and_then(Value::as_str).map(|tokens| tokens.split(',').filter(|token| !token.trim().is_empty()).count() as u64)?;
    let duration = replay.get("duration").and_then(Value::as_f64).unwrap_or(CHECKPOINT_SONG_SECONDS);
    let ceiling = replay.get("semantic_sampling").and_then(|sampling| sampling.get("max_tokens")).and_then(Value::as_u64).unwrap_or((CHECKPOINT_SONG_SECONDS * SEMANTIC_FRAMES_PER_SECOND) as u64);
    let budget = ((duration * SEMANTIC_FRAMES_PER_SECOND).floor() as u64).min(ceiling);
    Some(if frames >= budget { "length" } else { "memory" })
}

fn kept(value: &Option<Value>) -> bool {
    value.as_ref().is_some_and(|value| !value.is_null() && value.as_str() != Some(""))
}

#[derive(Deserialize)]
struct LikeInput {
    liked: bool,
    liked_at: Option<String>,
    #[serde(default)]
    include_previous: bool,
    // Explicit null is an invalid precondition, not an opt-out.
    #[serde(flatten)]
    reaction_fields: serde_json::Map<String, Value>,
}

#[derive(Deserialize)]
struct NoteInput {
    note: String,
}

/// The person's own note on a song, kept with it and in its file's comment.
async fn set_library_song_note(State(state): State<AppState>, Path(id): Path<String>, Json(input): Json<NoteInput>) -> Result<Json<library::Song>, (StatusCode, Json<ApiError>)> {
    let song = state
        .library
        .set_song_note(&id, &input.note)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    tag_stored_song(&state, &id).await;
    Ok(Json(song))
}

#[derive(Deserialize)]
struct LyricsInput {
    lyrics: String,
}

/// The words of a song, written alone: the song is read and stored in one step, so a title or style saved at the same moment stays.
async fn set_library_song_lyrics(State(state): State<AppState>, Path(id): Path<String>, Json(input): Json<LyricsInput>) -> Result<Json<library::Song>, (StatusCode, Json<ApiError>)> {
    let (song, changed) = store_song_lyrics(&state.library, &id, &input.lyrics)?;
    after_song_edit(&state, &id, changed).await;
    Ok(Json(song))
}

/// The song with its new words, and whether they differ from the ones it had.
fn store_song_lyrics(library: &library::Library, id: &str, lyrics: &str) -> Result<(library::Song, bool), (StatusCode, Json<ApiError>)> {
    let before = library.get_song(id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?.map(|song| song.lyrics);
    let song = library
        .set_song_lyrics(id, lyrics)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| typed_coded_error(StatusCode::NOT_FOUND, "song_not_found", "Song not found"))?;
    let changed = before.as_deref() != Some(song.lyrics.as_str());
    Ok((song, changed))
}

/// The thumbs-up: set or take back, kept with the song.
async fn set_library_song_liked(
    State(library): State<library::Library>,
    Path(id): Path<String>,
    Json(input): Json<LikeInput>,
) -> Result<Response, Response> {
    let not_found = || api_error(StatusCode::NOT_FOUND, "Song not found".into()).into_response();
    let liked_at = input.liked_at.as_deref();
    if let Some(expected) = expected_song_reaction(input.reaction_fields.get("expected_reaction"))? {
        if !input.liked {
            return Err(typed_coded_error(StatusCode::BAD_REQUEST, "invalid_reaction", "Only liked reactions can be restored").into_response());
        }
        let rating = match input.reaction_fields.get("rating") {
            None | Some(Value::Null) => None,
            Some(value) => Some(rating_level(value).ok_or_else(invalid_rating)?),
        };
        let song = library.restore_song_reaction(&id, &expected, input.liked_at, rating)
            .map_err(reaction_edit_error)?.ok_or_else(not_found)?;
        return Ok(Json(song).into_response());
    }
    if liked_at.is_some_and(|stamp| stamp.parse::<u64>().is_err()) {
        return Err(typed_coded_error(StatusCode::BAD_REQUEST, "invalid_liked_at", "liked_at must be Unix epoch seconds").into_response());
    }
    let undoable_unlike = !input.liked && input.include_previous;
    let (song, previous_reaction) = library.set_song_liked_with_previous(&id, input.liked, liked_at, undoable_unlike)
        .map_err(reaction_edit_error)?.ok_or_else(not_found)?;
    if undoable_unlike {
        return Ok(Json(serde_json::json!({ "song": song, "previous_reaction": previous_reaction })).into_response());
    }
    Ok(Json(song).into_response())
}

fn rating_level(value: &Value) -> Option<u8> {
    let level = value.as_u64()?;
    (1..=5).contains(&level).then_some(level as u8)
}

fn invalid_rating() -> Response {
    typed_coded_error(StatusCode::BAD_REQUEST, "invalid_rating", "rating must be an integer from 1 to 5 or null").into_response()
}

fn expected_song_reaction(value: Option<&Value>) -> Result<Option<library::SongReaction>, Response> {
    let Some(value) = value else { return Ok(None) };
    let invalid = || typed_coded_error(StatusCode::BAD_REQUEST, "invalid_reaction", "Invalid expected reaction").into_response();
    let object = value.as_object().ok_or_else(invalid)?;
    if !["liked_at", "rating", "revision"].iter().all(|key| object.contains_key(*key)) {
        return Err(invalid());
    }
    let reaction = library::SongReaction::deserialize(value).map_err(|_| invalid())?;
    if reaction.rating.is_some_and(|level| !(1..=5).contains(&level)) {
        return Err(invalid());
    }
    Ok(Some(reaction))
}

fn reaction_edit_error(error: anyhow::Error) -> Response {
    if error.is::<library::InvalidReactionTimestamp>() {
        return typed_coded_error(StatusCode::BAD_REQUEST, "invalid_liked_at", error.to_string()).into_response();
    }
    if let Some(library::ReactionConflict(current_reaction)) = error.downcast_ref() {
        return (StatusCode::CONFLICT, Json(serde_json::json!({
            "error": error.to_string(),
            "code": "reaction_conflict",
            "current_reaction": current_reaction,
        }))).into_response();
    }
    api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
}

async fn set_library_song_rating(
    State(library): State<library::Library>,
    Path(id): Path<String>,
    input: Result<Json<Value>, axum::extract::rejection::JsonRejection>,
) -> Result<Json<library::Song>, Response> {
    let Json(body) = input.map_err(|_| invalid_rating())?;
    let rating = match body.get("rating") {
        Some(Value::Null) => None,
        Some(value) => Some(rating_level(value).ok_or_else(invalid_rating)?),
        None => return Err(invalid_rating()),
    };
    let expected = expected_song_reaction(body.get("expected_reaction"))?;
    library
        .set_song_rating_if_current(&id, rating, expected.as_ref())
        .map_err(reaction_edit_error)?
        .map(Json)
        .ok_or_else(|| typed_coded_error(StatusCode::NOT_FOUND, "song_not_found", "Song not found").into_response())
}

/// The liked songs, the latest like first.
async fn library_liked(State(library): State<library::Library>) -> Result<Json<Vec<library::Song>>, (StatusCode, Json<ApiError>)> {
    library.liked_songs().map(Json).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))
}

/// The journal's latest lines, the newest first: what agents changed and what
/// the studio told the person.
async fn read_journal(State(state): State<AppState>) -> Result<Json<Vec<library::JournalEntry>>, (StatusCode, Json<ApiError>)> {
    state.library.journal(library::JOURNAL_KEPT).map(Json).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))
}

/// A line for the journal: an agent's change as facts (the studio's MCP writes
/// those), or a message a window showed.
async fn write_journal(State(library): State<library::Library>, Json(entry): Json<library::JournalEntry>) -> Result<Json<library::JournalEntry>, (StatusCode, Json<ApiError>)> {
    let complete = match entry.source.as_str() {
        "agent" => !entry.verb.is_empty() && !entry.kind.is_empty(),
        "studio" => !entry.text.trim().is_empty(),
        _ => false,
    };
    if !complete {
        return Err(api_error(StatusCode::BAD_REQUEST, "a journal line is an agent's change (verb and kind) or a studio message (text)".into()));
    }
    library.note_journal(&entry).map(Json).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))
}

async fn clear_journal(State(state): State<AppState>) -> Result<StatusCode, (StatusCode, Json<ApiError>)> {
    state.library.clear_journal().map(|()| StatusCode::NO_CONTENT).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))
}

async fn remove_journal_entry(State(state): State<AppState>, Path(id): Path<i64>) -> Result<StatusCode, (StatusCode, Json<ApiError>)> {
    match state.library.remove_journal_entry(id) {
        Ok(true) => Ok(StatusCode::NO_CONTENT),
        Ok(false) => Err(api_error(StatusCode::NOT_FOUND, "no such journal line".into())),
        Err(error) => Err(api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string())),
    }
}
async fn library_song(State(library): State<library::Library>, Path(id): Path<String>) -> Result<Json<library::Song>, (StatusCode, Json<ApiError>)> {
    library.get_song(&id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .map(Json).ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))
}
/// Refuses new work on a song that is in the bin, by its name, until it is restored.
fn refuse_trashed(song: &library::Song) -> Result<(), (StatusCode, Json<ApiError>)> {
    if library::is_trashed(song) {
        return Err(typed_coded_error(StatusCode::CONFLICT, "song_trashed", trashed_song_message(song)));
    }
    Ok(())
}

fn trashed_song_message(song: &library::Song) -> String {
    format!("\"{}\" is in the library's bin; restore it in Library - Bin to work with it", song.title)
}

impl axum::extract::FromRef<AppState> for library::Library {
    fn from_ref(state: &AppState) -> Self {
        state.library.clone()
    }
}

impl axum::extract::FromRef<AppState> for Arc<RwLock<Option<processing::ProcessRun>>> {
    fn from_ref(state: &AppState) -> Self {
        state.processing_run.clone()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LibraryMediaQuery {
    audio_version: Option<String>,
}

async fn library_media(
    State(library): State<library::Library>,
    Path(song_id): Path<String>,
    Query(query): Query<LibraryMediaQuery>,
    request: Request,
) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    let song = library.get_song(&song_id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    // ServeFile opens the handle while preparing the response. Its body is read after this guard drops.
    let _open = tagging::audio_open_guard().await;
    let path = match query.audio_version.as_deref() {
        Some(version) => library.media_path_for_version(&song, version),
        None => library.media_path_for_song(&song),
    }.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song audio is not available in the studio media library".into()))?;
    Ok(serve_audio_file(&path, request).await)
}

/// A dataset song's recording, to listen to while its style is checked.
async fn training_item_audio(State(state): State<AppState>, Path((id, item)): Path<(String, String)>, request: Request) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    let path = state.training.item_audio(&id, &item).map_err(training_error)?;
    Ok(serve_audio_file(&path, request).await)
}

/// An audio file as `<audio>` needs it: byte ranges for seeking, streamed from
/// disk instead of read whole for every range.
async fn serve_audio_file(path: &std::path::Path, request: Request) -> axum::response::Response {
    ServeFile::new(path).oneshot(request).await.into_response()
}

#[derive(Debug, Deserialize)]
struct StoreCoverRequest {
    /// Raw base64 image bytes, without a data-URL prefix.
    image_base64: String,
    media_type: String,
}

/// Cover art is Studio-side metadata: a track keeps working without one, so a
/// missing cover is a 404 the UI answers with its generated placeholder art
/// rather than an error state.
#[derive(Debug, Deserialize)]
struct CoverTemplatesRequest {
    templates: Vec<cover_prompt::CoverTemplate>,
    /// Draw a cover as soon as a track finishes.
    #[serde(default)]
    auto: Option<bool>,
    /// Which of them a new cover starts from. `None` leaves it as it was.
    #[serde(default)]
    default_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RenderCoverPromptRequest {
    template: String,
    /// The track the prompt is for. Without it the placeholders have nothing
    /// to stand in for, which is only useful for previewing the wording.
    song_id: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    style: Option<String>,
    #[serde(default)]
    lyrics: Option<String>,
}


/// The waveform editor, carried inside the binary.
///
/// It is a static web application; embedding it keeps the promise that the
/// studio is one executable, and serving it over the studio's own port means
/// the browser can open it with the track already loaded.
static EDITOR: include_dir::Dir<'_> = include_dir::include_dir!("$CARGO_MANIFEST_DIR/../../app/public/editor");

async fn editor_asset(Path(path): Path<String>) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    let file = EDITOR
        .get_file(path.trim_start_matches('/'))
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, format!("the editor has no file {path}")))?;
    let media_type = match std::path::Path::new(&path).extension().and_then(|value| value.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("mp3") => "audio/mpeg",
        Some("mp4") => "video/mp4",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    };
    Ok(axum::response::Response::builder()
        .header(header::CONTENT_TYPE, media_type)
        .header(header::CONTENT_LENGTH, file.contents().len())
        .body(Body::from(file.contents().to_vec()))
        .expect("valid editor response"))
}

/// One separation in progress, as the interface sees it.
#[derive(Debug, Clone, Serialize)]
struct SeparationRun {
    song_id: String,
    /// queued (accepted, the separator not started), separating, done, stopped.
    stage: &'static str,
    /// Between 0 and 1.
    progress: f64,
    /// When the run began, in milliseconds since the Unix epoch.
    started_ms: u64,
    done: bool,
    error: Option<String>,
    /// Why the run failed or stopped: cancelled, separation_failed, stems_not_in_library.
    code: Option<&'static str>,
    stems: Vec<String>,
    /// Whether the graphics card did the work, once the run is over.
    used_gpu: Option<bool>,
    /// The library tracks the stems became.
    library_songs: Vec<String>,
}

impl SeparationRun {
    fn queued(song_id: &str) -> Self {
        Self { song_id: song_id.into(), stage: "queued", progress: 0.0, started_ms: unix_millis(), done: false, error: None, code: None, stems: vec![], used_gpu: None, library_songs: vec![] }
    }

    /// Records how the separator ended. `library` is what bringing the stems into the library answered.
    fn finish(&mut self, outcome: anyhow::Result<(Vec<String>, bool)>, library: Option<anyhow::Result<(Vec<String>, Option<String>)>>, stopped: bool) {
        self.done = true;
        match outcome {
            Ok((stems, ran_on_gpu)) => {
                self.stage = "done";
                self.progress = 1.0;
                self.used_gpu = Some(ran_on_gpu);
                match library {
                    Some(Ok((songs, problem))) => {
                        self.library_songs = songs;
                        if problem.is_some() {
                            self.code = Some("stems_not_in_library");
                        }
                        self.error = problem;
                    }
                    Some(Err(error)) => {
                        self.code = Some("stems_not_in_library");
                        self.error = Some(format!("the stems are separated but did not reach the library: {error:#}"));
                    }
                    None => {}
                }
                self.stems = stems;
            }
            Err(error) if stopped => {
                self.stage = "stopped";
                self.code = Some("cancelled");
                self.error = Some(format!("{error:#}"));
            }
            Err(error) => {
                self.stage = "done";
                self.code = Some("separation_failed");
                self.error = Some(format!("{error:#}"));
            }
        }
    }

    /// Whether a run for this song is in progress and can be stopped.
    fn stoppable(run: &Option<SeparationRun>, song_id: &str) -> bool {
        run.as_ref().is_some_and(|run| !run.done && run.song_id == song_id)
    }
}

/// What a track made by a tool says about where it came from: the track it
/// was made from, the tool, and the settings the tool ran with.
fn derivation(from: &library::Song, tool: &str, settings: Value) -> Value {
    serde_json::json!({ "from": from.id, "from_title": from.title, "tool": tool, "settings": settings })
}

/// The track a derived track was made from, and by which tool.
/// The style, words and title a track's unique pattern is drawn from: a stem's
/// are its song's, so it wears the same pattern.
fn unique_texts(state: &AppState, song: &library::Song) -> anyhow::Result<(String, String, String)> {
    if let Some((from, "stems")) = derived_from(song) {
        if let Some(parent) = state.library.get_song(from)? {
            return Ok((parent.caption, parent.lyrics, parent.title));
        }
    }
    Ok((song.caption.clone(), song.lyrics.clone(), song.title.clone()))
}

fn derived_from(song: &library::Song) -> Option<(&str, &str)> {
    let derived = song.metadata.get("derived")?;
    Some((derived.get("from")?.as_str()?, derived.get("tool")?.as_str()?))
}

/// Gives a track made by a tool the cover of the one it was made from: a
/// placeholder stays a placeholder, a photograph keeps where it came from.
fn cover_like(state: &AppState, from: &library::Song, to: &str) -> anyhow::Result<()> {
    copy_library_cover(&state.library, from, to)
}

fn copy_library_cover(library: &library::Library, from: &library::Song, to: &str) -> anyhow::Result<()> {
    if let Some((path, media_type)) = library.cover_path_for_song(from) {
        let image = std::fs::read(&path).with_context(|| format!("read the cover {}", path.display()))?;
        let source = from.metadata.get("cover_source").and_then(Value::as_str);
        match from.metadata.get("cover_placeholder").and_then(Value::as_str) {
            Some(look) => library.store_placeholder_cover(to, &image, &media_type, look, source)?,
            None => library.store_chosen_cover(to, &image, &media_type, source)?,
        };
    }
    Ok(())
}

/// Every stem of a song becomes a track of the library made from it: it
/// plays, goes to the tools, makes a clip or a cover like any track, and
/// wears the original's cover. Separating the song again replaces its stems
/// in the library instead of adding more: the new ones are in before the old
/// ones go, so a stem file held open by a player costs nothing but itself.
fn stems_into_library(library: &library::Library, song_id: &str, stems: &[String], model: &str) -> anyhow::Result<(Vec<String>, Option<String>)> {
    let original = library.get_song(song_id)?.ok_or_else(|| anyhow::anyhow!("the song {song_id} is gone"))?;
    let replaced: Vec<library::Song> = library
        .list_songs()?
        .into_iter()
        .filter(|old| {
            let stem = old.metadata.pointer("/derived/settings/stem").and_then(Value::as_str).unwrap_or_default();
            derived_from(old) == Some((song_id, "stems")) && stems.iter().any(|name| name == stem)
        })
        .collect();
    let mut added = Vec::new();
    for stem in stems {
        let audio = std::fs::read(library_stem_path(library, song_id, stem)).with_context(|| format!("read the {stem} stem"))?;
        let duration = library::audio_duration_seconds(&audio, "wav", None);
        let song = library.import_audio_song(library::AudioImportInput {
            title: format!("{} · {stem}", original.title),
            caption: original.caption.clone(),
            // the words belong to the voice, not to the drums
            lyrics: if stem == "vocals" { original.lyrics.clone() } else { String::new() },
            metadata: serde_json::json!({
                "derived": derivation(&original, "stems", serde_json::json!({ "stem": stem, "model": model })),
                "duration_seconds": duration,
            }),
            generation_settings: Value::Null,
            engine_id: "stems".into(),
            profile_id: None,
            source: "stems".into(),
            audio_extension: "wav".into(),
            audio,
        })?.song;
        copy_library_cover(library, &original, &song.id)?;
        added.push(song.id);
    }
    let kept = remove_replaced_tracks(library, &replaced)?;
    let problem = (!kept.is_empty()).then(|| format!("the new stems are in the library, but files of the old ones could not be removed: {}", kept.join("; ")));
    Ok((added, problem))
}

/// Where a song's stems live: beside the track, named after it.
fn stem_path(state: &AppState, song_id: &str, stem: &str) -> PathBuf {
    library_stem_path(&state.library, song_id, stem)
}

fn library_stem_path(library: &library::Library, song_id: &str, stem: &str) -> PathBuf {
    library.media_dir().join(format!("{song_id}-{stem}.wav"))
}

/// The stems a separator leaves.
fn engine_stems(engine: separation::Engine) -> &'static [&'static str] {
    match engine {
        separation::Engine::Htdemucs => &separation::STEMS,
        separation::Engine::Roformer => &separation::ROFORMER_STEMS,
    }
}

/// Whether Mel-Band RoFormer runs on the card: a runtime choice other than the processor, a build for the card - the
/// CUDA build its card and driver run (13 or 12), Vulkan on a card of another make - and for a CUDA build the engine's
/// CUDA libraries of that build in place (downloaded, or on the search path).
fn roformer_on_card(state: &AppState, runtime: lyrics_sync::OnnxFlavour) -> bool {
    if runtime == lyrics_sync::OnnxFlavour::Cpu {
        return false;
    }
    match separation::machine_roformer_build(true) {
        separation::RoformerBuild::Cpu => false,
        separation::RoformerBuild::Vulkan => true,
        separation::RoformerBuild::Cuda13 | separation::RoformerBuild::Cuda12 => {
            hardware::hardware().card_cuda.is_some_and(|cuda| state.engine_runtime.missing(Some(cuda)).is_empty())
        }
    }
}

/// Where BSRoformer.cpp's CUDA build takes the libraries it is linked to: the engine's cuBLAS folder, and the engine's
/// own folder, beside which CUDA 12's runtime ships.
fn roformer_library_sources(state: &AppState) -> Vec<std::path::PathBuf> {
    vec![state.engine_runtime.library_dir(), engine_bundle_root()]
}

/// Whether the separator chosen in Settings would run on the card under `runtime`: RoFormer by `roformer_on_card`,
/// HT-Demucs by the audio.cpp server build that choice takes.
async fn separator_on_card(state: &AppState, runtime: lyrics_sync::OnnxFlavour) -> bool {
    match state.separation_config.read().await.engine {
        separation::Engine::Roformer => roformer_on_card(state, runtime),
        separation::Engine::Htdemucs => separation_build(runtime).is_ok_and(acpp::on_card),
    }
}

/// The separator's files to download for its engine: HT-Demucs's model, or RoFormer's model and engine build.
fn roformer_set(gpu: bool) -> Vec<&'static downloads::Asset> {
    std::iter::once(separation::roformer_model()).chain(separation::Separator::roformer_engine(gpu)).collect()
}

fn stems_on_disk(state: &AppState, song_id: &str) -> Vec<String> {
    separation::STEMS
        .iter()
        .chain(separation::ROFORMER_STEMS.iter().filter(|stem| !separation::STEMS.contains(stem)))
        .filter(|stem| stem_path(state, song_id, stem).is_file())
        .map(|stem| (*stem).to_string())
        .collect()
}

/// The separator as an optional module: its files, and whichever download is
/// running. The same envelope the assistant and karaoke use, because the models
/// page lists all three the same way.
async fn separation_assets(State(state): State<AppState>) -> Json<Value> {
    let config = state.separation_config.read().await.clone();
    if config.engine == separation::Engine::Roformer {
        let gpu = roformer_on_card(&state, config.runtime);
        let set = roformer_set(gpu);
        let downloader = state.separator.downloader();
        let assets: Vec<Value> = set
            .iter()
            .map(|asset| serde_json::json!({ "id": asset.id, "label": asset.label, "bytes": asset.bytes, "note": asset.note, "installed": downloader.is_installed(asset) }))
            .collect();
        let bytes: u64 = set.iter().map(|asset| asset.bytes).sum();
        let installed_bytes: u64 = set.iter().filter(|asset| downloader.is_installed(asset)).map(|asset| asset.bytes).sum();
        return Json(serde_json::json!({
            "assets": assets,
            "settings": { "runtime": config.runtime, "engine": config.engine },
            // a platform without a BSRoformer.cpp build has no set to install
            "set": { "bytes": bytes, "installed_bytes": installed_bytes, "ready": set.len() > 1 && installed_bytes == bytes, "files": set.len() },
            "active_download": downloader.active_for("separation").await,
            "waiting_for_server": crate::chunked::waiting_for_server(),
        }));
    }
    let build = separation_build(config.runtime);
    let server: Vec<&'static downloads::Asset> = build.as_ref().map(|build| acpp::assets(*build)).unwrap_or_default();
    let model_installed = state.separator.is_installed();
    let mut assets = vec![serde_json::json!({
        "id": separation::model().id,
        "label": separation::model().label,
        "bytes": separation::model().bytes,
        "note": separation::model().note,
        "installed": model_installed,
    })];
    assets.extend(server.iter().map(|asset| {
        serde_json::json!({ "id": asset.id, "label": asset.label, "bytes": asset.bytes, "note": asset.note, "installed": state.acpp.downloader().is_installed(asset) })
    }));
    let server_progress = set_progress(state.acpp.downloader(), &server);
    let bytes = server_progress["bytes"].as_u64().unwrap_or(0) + separation::model().bytes;
    let installed_bytes = server_progress["installed_bytes"].as_u64().unwrap_or(0) + if model_installed { separation::model().bytes } else { 0 };
    // the model comes first and its finished record stays; the server downloading after it is the one to show
    Json(serde_json::json!({
        "assets": assets,
        "settings": { "runtime": config.runtime, "engine": config.engine },
        "set": {
            "bytes": bytes,
            "installed_bytes": installed_bytes,
            "ready": build.is_ok() && installed_bytes == bytes,
            "files": server.len() + 1,
        },
        "error": build.err().map(|error| error.to_string()),
        "active_download": separation_download_progress(
            state.separator.downloader().active_for("separation").await,
            acpp_download(&state, "separation").await,
        ),
        // Not an error and not a stall: the file server is asking us to wait.
        "waiting_for_server": crate::chunked::waiting_for_server(),
    }))
}

#[derive(Debug, Deserialize)]
struct InstallSeparationAssetRequest {
    asset_id: String,
}

/// Engine names install that engine with the saved device choice. Older
/// clients send a device instead, applying it to the currently chosen engine.
fn separation_install_choice(asset_id: &str, config: &separation::SeparationConfig) -> Option<(separation::Engine, lyrics_sync::OnnxFlavour)> {
    use lyrics_sync::OnnxFlavour;
    use separation::Engine;
    match asset_id {
        "selected" => Some((config.engine, config.runtime)),
        "htdemucs" => Some((Engine::Htdemucs, config.runtime)),
        "roformer" => Some((Engine::Roformer, config.runtime)),
        "auto" | "cuda" => Some((config.engine, OnnxFlavour::Auto)),
        "cpu" => Some((config.engine, OnnxFlavour::Cpu)),
        _ => None,
    }
}

/// The model finishes before the shared runtime starts. Its completed cell
/// must not hide the runtime's progress or the reason that installation failed.
fn separation_download_progress(
    model: Option<downloads::DownloadProgress>,
    runtime: Option<downloads::DownloadProgress>,
) -> Option<downloads::DownloadProgress> {
    if model.as_ref().is_some_and(|active| !active.done) { return model; }
    if runtime.as_ref().is_some_and(|active| !active.done) { return runtime; }
    if model.as_ref().is_some_and(|active| active.error.is_some()) { return model; }
    if runtime.as_ref().is_some_and(|active| active.error.is_some()) { return runtime; }
    runtime.or(model)
}

/// The audio.cpp build HT-Demucs separates on for the separation settings' device: the processor, the card (CUDA, or
/// Vulkan on a card of another make) or Auto.
fn separation_build(runtime: lyrics_sync::OnnxFlavour) -> anyhow::Result<acpp_server::asset::Build> {
    acpp::build_for_runtime(runtime)
}

/// Where a tool computes. A tool never set in the window keeps the setting it followed before it had one of its own:
/// the music engine's device for MIDI, sound effects and sound for video, the stems' device for the rest.
async fn tool_device_of(state: &AppState, tool: &str) -> tool_device::Device {
    let stems = tool_device::Device::from_runtime(state.separation_config.read().await.runtime);
    if tool == "stems" {
        return stems;
    }
    if tool == "recognise" {
        return tool_device::Device::from_runtime(state.lyrics_sync_config.read().await.runtime);
    }
    if let Some(device) = state.tool_devices.read().await.get(tool) {
        return *device;
    }
    match tool {
        "midi" | "effects" | "foley" => {
            if state.engine_options.read().await.backend == music_engine::yue_server::ComputeBackend::Cpu {
                tool_device::Device::Cpu
            } else {
                tool_device::Device::Auto
            }
        }
        _ => stems,
    }
}

/// The audio.cpp build a tool computes on now.
async fn tool_build(state: &AppState, tool: &str) -> anyhow::Result<acpp_server::asset::Build> {
    tool_device::build(tool, tool_device_of(state, tool).await)
}

/// The name of the build a tool computes on for a device. Recognition names transcribe.cpp's build while Parakeet
/// hears, audio.cpp's while Whisper does.
fn tool_build_name(tool: &str, device: tool_device::Device, whisper: bool) -> anyhow::Result<&'static str> {
    if tool == "recognise" && !whisper {
        return Ok(match lyrics_sync::parakeet_build(device.runtime())? {
            dub_tcpp::Build::Cuda => "CUDA 13",
            dub_tcpp::Build::Cuda12 => "CUDA 12",
            dub_tcpp::Build::Vulkan => "Vulkan",
            dub_tcpp::Build::Cpu => "cpu",
        });
    }
    tool_device::build(tool, device).map(tool_device::build_name)
}

/// Every tool's device, the build it becomes on this computer, and what the card is here.
async fn read_tool_devices(State(state): State<AppState>) -> Json<Value> {
    let whisper = karaoke_on_whisper(&*state.lyrics_sync_config.read().await);
    let mut tools = serde_json::Map::new();
    for tool in tool_device::TOOLS {
        let device = tool_device_of(&state, tool).await;
        let build = tool_build_name(tool, device, whisper);
        tools.insert(tool.into(), serde_json::json!({
            "device": device,
            "build": build.as_ref().ok(),
            "error": build.as_ref().err().map(|error| format!("{error:#}")),
            "auto": tool_build_name(tool, tool_device::Device::Auto, whisper).ok(),
            "card": tool_build_name(tool, tool_device::Device::Card, whisper).ok(),
        }));
    }
    Json(serde_json::json!({ "tools": tools }))
}

#[derive(Deserialize)]
struct ToolDeviceRequest {
    device: tool_device::Device,
}

/// Sets where one tool computes; stems write it into the separation settings, the others into their own.
async fn write_tool_device(
    State(state): State<AppState>,
    Path(tool): Path<String>,
    Json(request): Json<ToolDeviceRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if !tool_device::TOOLS.contains(&tool.as_str()) {
        return Err(api_error(StatusCode::NOT_FOUND, format!("unknown tool {tool}")));
    }
    tool_device::build(&tool, request.device).map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
    let previous = if tool == "stems" {
        tool_device::Previous::Runtime(std::mem::replace(&mut state.separation_config.write().await.runtime, request.device.runtime()))
    } else if tool == "recognise" {
        tool_device::Previous::Runtime(std::mem::replace(&mut state.lyrics_sync_config.write().await.runtime, request.device.runtime()))
    } else {
        tool_device::Previous::Own(state.tool_devices.write().await.insert(tool.clone(), request.device))
    };
    if let Err(error) = persist_studio_settings(&state).await {
        match previous {
            tool_device::Previous::Runtime(runtime) if tool == "stems" => state.separation_config.write().await.runtime = runtime,
            tool_device::Previous::Runtime(runtime) => state.lyrics_sync_config.write().await.runtime = runtime,
            tool_device::Previous::Own(device) => tool_device::put_back(&mut *state.tool_devices.write().await, &tool, device),
        }
        return Err(api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()));
    }
    Ok(read_tool_devices(State(state)).await)
}

/// Downloads what audio.cpp's server of `build` still lacks: the program and its libraries, and the CUDA libraries it
/// shares with the music engine through the engine runtime that downloads them (`shared_cuda`).
async fn install_acpp(state: &AppState, build: acpp_server::asset::Build, scope: &str) -> anyhow::Result<()> {
    state.acpp.downloader().clear_finished(scope).await;
    let request_id = state.acpp.downloader().reserve_attempt();
    install_acpp_for_attempt(state, build, scope, request_id).await
}

async fn install_acpp_for_attempt(
    state: &AppState, build: acpp_server::asset::Build, scope: &str, request_id: downloads::RequestId,
) -> anyhow::Result<()> {
    state.acpp.installs.run(build, scope, |request| async move {
        let cancelled = || request.cancelled();
        state.acpp.downloader().install_all_for_attempt(scope, request_id, &state.acpp.missing(build), Some(&cancelled)).await?;
        request.check_cancelled()?;
        if let Some(cuda) = shared_cuda(build) {
            state.engine_runtime.install_missing_with_cancel(Some(cuda), scope, Some(&cancelled)).await?;
        }
        request.check_cancelled()
    }, || async {
        if scope == "midi" {
            set_midi_stage(state, "waiting_for_runtime").await;
        }
    }).await
}

async fn acpp_download(state: &AppState, scope: &str) -> Option<downloads::DownloadProgress> {
    if let Some(owner) = state.acpp.installs.waiting_on(scope) {
        let shared = separation_download_progress(
            state.acpp.downloader().active_for(&owner).await,
            state.engine_runtime.downloader().active_for(&owner).await,
        );
        let (downloaded_bytes, total_bytes) = shared.filter(|progress| !progress.done)
            .map_or((0, 0), |progress| (progress.downloaded_bytes, progress.total_bytes));
        return Some(downloads::DownloadProgress {
            asset_id: "audio.cpp".into(),
            scope: Some(scope.into()),
            downloaded_bytes,
            total_bytes,
            done: false,
            error: None,
            manual_archive: None,
        });
    }
    let progress = separation_download_progress(
        state.acpp.downloader().active_for(scope).await,
        state.engine_runtime.downloader().active_for(scope).await,
    );
    if let Some(error) = state.acpp.installs.error_for(scope) {
        return Some(downloads::DownloadProgress {
            asset_id: "audio.cpp".into(),
            scope: Some(scope.into()),
            downloaded_bytes: progress.as_ref().map_or(0, |item| item.downloaded_bytes),
            total_bytes: progress.as_ref().map_or(0, |item| item.total_bytes),
            done: true,
            error: Some(error),
            manual_archive: progress.and_then(|item| item.manual_archive),
        });
    }
    progress
}

async fn cancel_acpp_download(state: &AppState, scope: &str) -> bool {
    state.acpp.installs.cancel(scope)
        | state.acpp.downloader().cancel_for(scope).await
        | state.engine_runtime.downloader().cancel_for(scope).await
}

/// The engine's CUDA build whose libraries audio.cpp's server of `build` loads: cuBLAS 13 on Windows for the CUDA 13
/// build; on Linux the CUDA runtime and cuBLAS of either CUDA build.
fn shared_cuda(build: acpp_server::asset::Build) -> Option<hardware::CudaBuild> {
    match build {
        acpp_server::asset::Build::Cuda13 => Some(hardware::CudaBuild::Cuda13),
        acpp_server::asset::Build::Cuda12 if cfg!(target_os = "linux") => Some(hardware::CudaBuild::Cuda12),
        _ => None,
    }
}

/// The bytes audio.cpp's server of `build` still needs, the CUDA libraries it shares with the engine among them.
fn acpp_missing_bytes(state: &AppState, build: acpp_server::asset::Build) -> u64 {
    let server: u64 = state.acpp.missing(build).iter().map(|asset| asset.bytes).sum();
    let shared: u64 = shared_cuda(build).map(|cuda| state.engine_runtime.missing(Some(cuda)).iter().map(|asset| asset.bytes).sum()).unwrap_or(0);
    server + shared
}

/// HT-Demucs can run on this device choice: its model and audio.cpp's server of that build.
fn htdemucs_installed(state: &AppState, runtime: lyrics_sync::OnnxFlavour) -> bool {
    state.separator.is_installed() && separation_build(runtime).is_ok_and(|build| state.acpp.installed(build))
}

/// Stops a download. What arrived stays on disk: pressing this again later
/// carries on from the last finished piece rather than starting the file over.
///
/// Two panels can be downloading at once, and until this existed the only way
/// to stop one of them was to close the studio.
async fn cancel_separation_download(State(state): State<AppState>) -> Json<Value> {
    state.separator.downloader().cancel_for("separation").await;
    cancel_acpp_download(&state, "separation").await;
    Json(serde_json::json!({ "cancelled": true }))
}

async fn cancel_karaoke_download(State(state): State<AppState>) -> Json<Value> {
    state.lyrics_sync.downloader().cancel_for("karaoke").await;
    cancel_acpp_download(&state, "karaoke").await;
    Json(serde_json::json!({ "cancelled": true }))
}

/// Frees the disk an assistant takes: the model, the runtime and any half of
/// either. Every other capability could be removed from its panel; this one
/// could only be added.
async fn assistant_runtime_remove(
    State(state): State<AppState>,
    Json(request): Json<AssistantAssetRequest>,
) -> Result<Json<assistant_runtime::RuntimeStatus>, (StatusCode, Json<ApiError>)> {
    // "managed" from the panel means the whole thing: whichever llama.cpp build
    // is on disk, and the model that was chosen with it.
    let ids: Vec<String> = if request.asset_id == "managed" || request.asset_id == "cuda" || request.asset_id == "cpu" {
        let chosen = state.assistant.read().await.managed_model.clone();
        ["llama-cuda", "llama-cuda-runtime", "llama-cuda12", "llama-cuda12-runtime", "llama-vulkan", "llama-cpu"].iter().filter(|id| assistant_runtime::asset(id).is_some()).map(|id| id.to_string()).chain(chosen).collect()
    } else {
        vec![request.asset_id.clone()]
    };
    for id in &ids {
        state
            .assistant_runtime
            .remove(id)
            .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    }
    {
        let mut assistant = state.assistant.write().await;
        assistant.managed_model = None;
    }
    let _ = persist_studio_settings(&state).await;
    Ok(Json(state.assistant_runtime.status().await))
}

async fn cancel_assistant_download(State(state): State<AppState>) -> Json<Value> {
    state.assistant_runtime.cancel();
    Json(serde_json::json!({ "cancelled": true }))
}

async fn install_separation_asset(
    State(state): State<AppState>,
    Json(request): Json<InstallSeparationAssetRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    // "card" means whatever is still missing for the graphics card, one after
    // another: asking someone to press four buttons in the right order is not a
    // setup, it is a quiz.
    // The separator as one thing: its model, the runtime that loads it, and -
    // for the card - the CUDA provider. Six rows of file names asked the user
    // to work out which of them belong together.
    let config = state.separation_config.read().await.clone();
    let choice = separation_install_choice(&request.asset_id, &config);
    if let Some((separation::Engine::Roformer, wanted)) = choice {
        let gpu = roformer_on_card(&state, wanted);
        let set = roformer_set(gpu);
        if set.len() < 2 {
            return Err(api_error(StatusCode::BAD_REQUEST, "Mel-Band RoFormer has no build for this platform; HT-Demucs separates here".into()));
        }
        let separator = state.separator.clone();
        let libraries = roformer_library_sources(&state);
        tokio::spawn(async move {
            let downloader = separator.downloader();
            let request_id = downloader.reserve_attempt();
            match downloader.install_all_for_attempt("separation", request_id, &set, None).await {
                Ok(()) if gpu => {
                    if let Err(error) = separator.link_cuda_libraries(&libraries) {
                        eprintln!("[ERROR] BSRoformer.cpp has no cuBLAS beside it: {error:#}");
                        downloader.fail_attempt("separation", request_id, format!("BSRoformer.cpp has no cuBLAS beside it: {error:#}"));
                    }
                }
                Ok(()) => {}
                Err(error) => eprintln!("[ERROR] Mel-Band RoFormer could not be installed: {error:#}"),
            }
        });
        return Ok(Json(serde_json::json!({ "started": true })));
    }
    let htdemucs = match (choice, request.asset_id.as_str()) {
        (Some((separation::Engine::Htdemucs, wanted)), _) => Some(wanted),
        (_, "card") => Some(lyrics_sync::OnnxFlavour::Cuda),
        _ => None,
    };
    if let Some(wanted) = htdemucs {
        let build = separation_build(wanted).map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
        let background = state.clone();
        tokio::spawn(async move {
            if let Err(error) = background.separator.downloader().install_all("separation", &[separation::model()]).await {
                eprintln!("[ERROR] the separator model could not be installed: {error:#}");
                return;
            }
            if let Err(error) = install_acpp(&background, build, "separation").await {
                eprintln!("[ERROR] audio.cpp's server could not be installed for the separator: {error:#}");
            }
        });
        return Ok(Json(serde_json::json!({ "started": true })));
    }
    // Anything in the catalogue may be installed by name; listing the ids here
    // by hand is how cuFFT ended up silently rejected.
    // `install` starts a background task and returns immediately; its Result
    // says whether the download was accepted at all. Discarding it inside a
    // spawn - which is what this did - meant a refusal ("another download is
    // already running") was thrown away while the endpoint answered
    // "started: true". The button then did nothing, twice, silently, with a
    // successful reply, and no amount of error handling in the interface could
    // have shown it.
    if request.asset_id == separation::model().id {
        state
            .separator
            .downloader()
            .install("separation", separation::model())
            .await
            .map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?;
    } else if let Some(asset) = [acpp_server::asset::Build::Cuda13, acpp_server::asset::Build::Cuda12, acpp_server::asset::Build::Vulkan, acpp_server::asset::Build::Cpu, acpp_server::asset::Build::Metal]
        .into_iter()
        .flat_map(acpp::assets)
        .find(|asset| asset.id == request.asset_id)
    {
        state.acpp.downloader().install("separation", asset).await.map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?;
    } else {
        return Err(api_error(StatusCode::BAD_REQUEST, format!("unknown asset {}", request.asset_id)));
    }
    Ok(Json(serde_json::json!({ "started": true })))
}

async fn read_separation_settings(State(state): State<AppState>) -> Json<separation::SeparationConfig> {
    Json(state.separation_config.read().await.clone())
}

async fn write_separation_settings(
    State(state): State<AppState>,
    Json(config): Json<separation::SeparationConfig>,
) -> Result<Json<separation::SeparationConfig>, (StatusCode, Json<ApiError>)> {
    // A run that writes nothing is a run nobody wanted; an empty choice means
    // everything, which is also what the studio starts with.
    let offered = engine_stems(config.engine);
    let stems: Vec<String> = config.stems.iter().filter(|stem| offered.contains(&stem.as_str())).cloned().collect();
    let stems = if stems.is_empty() { offered.iter().map(|stem| (*stem).to_string()).collect() } else { stems };
    let stored = separation::SeparationConfig { runtime: config.runtime, stems, engine: config.engine };
    *state.separation_config.write().await = stored.clone();
    persist_studio_settings(&state)
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(Json(stored))
}

async fn separation_status(State(state): State<AppState>) -> Json<Value> {
    let config = state.separation_config.read().await.clone();
    let engine = config.engine;
    let (model, server_installed, runtime_missing_bytes, card, card_installed, card_missing_bytes) = match engine {
        separation::Engine::Htdemucs => {
            let gpu = separation_build(lyrics_sync::OnnxFlavour::Cuda).ok().filter(|build| acpp::on_card(*build));
            let card = gpu.map(|build| match build.backend() {
                acpp_server::Backend::Cuda => "cuda",
                acpp_server::Backend::Vulkan => "vulkan",
                _ => "metal",
            });
            let selected = separation_build(config.runtime).ok();
            (separation::model(), selected.is_some_and(|build| state.acpp.installed(build)),
                selected.map_or(0, |build| acpp_missing_bytes(&state, build)), card, gpu.is_some_and(|build| state.acpp.installed(build)), gpu.map_or(0, |build| acpp_missing_bytes(&state, build)))
        }
        separation::Engine::Roformer => {
            use separation::RoformerBuild;
            let build = separation::machine_roformer_build(true);
            let card = match build {
                RoformerBuild::Cuda12 | RoformerBuild::Cuda13 => Some("cuda"),
                RoformerBuild::Vulkan => Some("vulkan"),
                RoformerBuild::Cpu if cfg!(all(target_os = "macos", target_arch = "aarch64")) => Some("metal"),
                RoformerBuild::Cpu => None,
            };
            let available = card.is_some() && separation::roformer_asset(build).is_some();
            let missing = separation::roformer_asset(build).filter(|asset| !state.separator.downloader().is_installed(asset)).map_or(0, |asset| asset.bytes);
            let shared: u64 = match build {
                RoformerBuild::Cuda12 | RoformerBuild::Cuda13 => state.engine_runtime.missing(hardware::hardware().card_cuda).iter().map(|asset| asset.bytes).sum(),
                _ => 0,
            };
            let gpu = roformer_on_card(&state, config.runtime);
            let selected_bytes = separation::Separator::roformer_engine(gpu).filter(|asset| !state.separator.downloader().is_installed(asset)).map_or(0, |asset| asset.bytes);
            (separation::roformer_model(), state.separator.roformer_runtime_installed(gpu), selected_bytes,
                card.filter(|_| available), available && shared == 0 && state.separator.roformer_runtime_installed(true),
                if available { missing + shared } else { 0 })
        }
    };
    let model_installed = state.separator.downloader().is_installed(model);
    Json(serde_json::json!({
        "model": {
            "id": model.id,
            "label": model.label,
            "bytes": model.bytes,
            "note": model.note,
            "installed": model_installed,
        },
        "runtime_installed": server_installed,
        "card": card,
        "card_runtime_installed": card_installed,
        "card_missing_bytes": card_missing_bytes,
        "missing_bytes": runtime_missing_bytes + if model_installed { 0 } else { model.bytes },
        "ready": model_installed && server_installed,
        "engines": {
            "htdemucs": { "ready": htdemucs_installed(&state, config.runtime) },
            "roformer": { "ready": state.separator.roformer_installed(roformer_on_card(&state, config.runtime)) }
        },
        "engine": engine,
        "stems": engine_stems(engine),
        // Either downloader may be the busy one: the model has its own, audio.cpp's server comes through its own.
        "download": separation_download_progress(
            state.separator.downloader().active_for("separation").await,
            acpp_download(&state, "separation").await,
        ),
        "settings": config,
        "run": with_elapsed(serde_json::to_value(state.separation_run.read().await.clone()).unwrap_or(Value::Null)),
    }))
}

/// Fetches the separation model. Nothing here downloads on its own; this is the
/// button, and it also brings the runtime if karaoke has not already.
async fn install_separation_model(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    install_separation_asset(State(state), Json(InstallSeparationAssetRequest { asset_id: "selected".into() })).await
}

/// The adapter page: the parts of the model an adapter can change, the
/// installed adapters with what the engine found in each, the catalogue, and
/// the download in progress. The engine is asked only when it is already up;
/// a stopped engine leaves the slots the studio remembered.
async fn list_adapters(State(state): State<AppState>) -> Json<Value> {
    let slot_ids: Vec<&str> = music_engine::yue_server::ADAPTER_SLOTS.iter().map(|slot| slot.id).collect();
    let views = match tokio::time::timeout(std::time::Duration::from_secs(3), state.music_server.props()).await {
        Ok(Ok(props)) => Some(adapters::engine_views(&props, &slot_ids)),
        _ => None,
    };
    let mut installed = state.adapters.installed(views.as_ref());
    if installed.iter().any(|entry| matches!(&entry.meta.origin, adapters::Origin::Trained { training_base: Some(_), .. }))
        && let Ok((backbone, companion)) = selected_yue_base_fingerprints(&state).await
    {
        for entry in &mut installed {
            if let adapters::Origin::Trained { training_base: Some(base), .. } = &entry.meta.origin {
                entry.training_base_matches = Some(base.matching_backbone(&backbone) && base.companion_sha256 == companion);
            }
        }
    }
    Json(serde_json::json!({
        "slots": music_engine::yue_server::ADAPTER_SLOTS,
        "installed": installed,
        "catalog": state.adapters.offered(),
        // one size of the model: nothing for an adapter to be the wrong size for
        "model": Value::Null,
        "engine_checked": views.is_some(),
        "download": state.adapters.downloader().active_for(adapters::SCOPE).await,
        "installing": state.adapters.installing(),
    }))
}

#[derive(Debug, Deserialize)]
struct InstallAdaptersRequest {
    /// Catalogue entries to fetch as one download.
    ids: Vec<String>,
}

async fn install_catalog_adapters(
    State(state): State<AppState>,
    Json(input): Json<InstallAdaptersRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    state.adapters.begin_install(&input.ids).map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?;
    Ok(Json(serde_json::json!({ "started": true })))
}

#[derive(Debug, Deserialize)]
struct HubQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    repo: String,
}

async fn search_hub_adapters(State(state): State<AppState>, Query(query): Query<HubQuery>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let found = state.adapters.hub_search(&net::client(), &query.q).await.map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("{error:#}")))?;
    Ok(Json(serde_json::json!({ "repos": found })))
}

/// The weight files of a repository; `repo` may be an id or any link into it,
/// and a link to one file comes back with that file named.
async fn list_hub_files(State(state): State<AppState>, Query(query): Query<HubQuery>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let (repo, file) = adapters::hub_reference(&query.repo)
        .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "that is not a Hugging Face repository or file link".into()))?;
    let listing = state.adapters.hub_files(&net::client(), &repo).await.map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("{error:#}")))?;
    Ok(Json(serde_json::json!({ "listing": listing, "file": file })))
}

#[derive(Debug, Deserialize)]
struct InstallHubRequest {
    repo: String,
    paths: Vec<String>,
}

async fn install_hub_adapters(State(state): State<AppState>, Json(input): Json<InstallHubRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    state
        .adapters
        .begin_hub_install(&net::client(), &input.repo, &input.paths)
        .await
        .map_err(|error| api_error(StatusCode::CONFLICT, format!("{error:#}")))?;
    Ok(Json(serde_json::json!({ "started": true })))
}

async fn cancel_adapter_download(State(state): State<AppState>) -> Json<Value> {
    state.adapters.downloader().cancel();
    Json(serde_json::json!({ "cancelled": true }))
}

/// Stores uploaded adapter files: one or more `.safetensors`, and the
/// `adapter_config.json` or `lora.json` that came with them.
async fn import_adapter(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<adapters::AdapterMeta>), (StatusCode, Json<ApiError>)> {
    let mut name = String::new();
    let mut files = Vec::new();
    while let Some(field) = multipart.next_field().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read adapter form: {e}")))? {
        match (field.name().unwrap_or_default().to_owned(), field.file_name().map(str::to_owned)) {
            (key, Some(file)) if key == "files" => {
                let bytes = field.bytes().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read {file}: {e}")))?;
                files.push((file, bytes.to_vec()));
            }
            (key, _) if key == "name" => {
                name = field.text().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read adapter name: {e}")))?;
            }
            _ => {}
        }
    }
    if name.trim().is_empty() {
        name = files
            .iter()
            .find(|(file, _)| file.ends_with(".safetensors"))
            .and_then(|(file, _)| std::path::Path::new(file).file_stem().and_then(|stem| stem.to_str()).map(str::to_owned))
            .unwrap_or_else(|| "Adapter".into());
    }
    let meta = state
        .adapters
        .import(&name, files, adapters::Origin::Imported)
        .map_err(|e| api_error(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok((StatusCode::CREATED, Json(meta)))
}

/// Takes LoRAs from a folder the user keeps them in for every program - ComfyUI's, a trainer's -
/// without copying them: a folder the window picks, or the one an agent names.
async fn import_adapter_folder(State(state): State<AppState>, body: axum::body::Bytes) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let named = serde_json::from_slice::<Value>(&body).ok().and_then(|value| value.get("path").and_then(Value::as_str).map(std::path::PathBuf::from));
    let picked = match named {
        Some(folder) => Some(folder),
        None => tokio::task::spawn_blocking(|| rfd::FileDialog::new().set_title("Folder with LoRA").pick_folder())
            .await
            .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?,
    };
    let Some(folder) = picked else {
        return Ok(Json(serde_json::json!({ "picked": false, "imported": [] })));
    };
    if !folder.is_dir() {
        return Err(api_error(StatusCode::BAD_REQUEST, format!("{} is not a folder", folder.display())));
    }
    let library = state.adapters.clone();
    let searched = folder.clone();
    let imported = tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<Value>> {
        let mut imported = Vec::new();
        for (name, files) in adapters::found_in(&searched, 2) {
            if let Some(meta) = library.imported_from(&files) {
                imported.push(serde_json::json!({ "id": meta.id, "name": name, "copied": false, "already": true }));
                continue;
            }
            let (meta, copied) = library.import_linked(&name, &files, adapters::Origin::Imported)?;
            imported.push(serde_json::json!({ "id": meta.id, "name": name, "copied": copied }));
        }
        Ok(imported)
    })
    .await
    .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
    .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
    Ok(Json(serde_json::json!({ "picked": true, "folder": folder.display().to_string(), "imported": imported })))
}

#[derive(Debug, Deserialize)]
struct SyllablesRequest {
    lyrics: String,
}

/// Each sung line of the lyrics with the syllables the score lays it out by: new words of the same
/// count keep a score's melody, a line of another count moves it.
async fn lyric_syllables(Json(request): Json<SyllablesRequest>) -> Json<Value> {
    let lines: Vec<Value> = request
        .lyrics
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !(line.starts_with('[') && line.ends_with(']')))
        .map(|line| serde_json::json!({ "line": line, "syllables": score::phrasing::syllables(line) }))
        .collect();
    Json(serde_json::json!({ "lines": lines }))
}

async fn update_adapter(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(patch): Json<adapters::Patch>,
) -> Result<Json<adapters::AdapterMeta>, (StatusCode, Json<ApiError>)> {
    state.adapters.update(&id, patch).map(Json).map_err(|e| api_error(StatusCode::NOT_FOUND, e.to_string()))
}

async fn delete_adapter(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode, (StatusCode, Json<ApiError>)> {
    state.adapters.remove(&id).map_err(|e| api_error(StatusCode::NOT_FOUND, e.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}

/// Starts processing a track into a preview. One run at a time: the stages are
/// quick, and a second request would only race the first for the preview.
async fn start_processing(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(request): Json<processing::ProcessRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if request.stages().is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "choose at least one kind of processing".into()));
    }
    let song = state
        .library
        .get_song(&id)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    refuse_trashed(&song)?;
    let source = state
        .library
        .media_path_for_song(&song)
        .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "this track has no stored audio".into()))?;
    if let Some(region) = request.region {
        region.validate().map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    }
    let media = state.library.media_dir().to_path_buf();
    let reference = match &request.master {
        None => None,
        Some(processing::MasterSource::Song { song_id }) => {
            let reference_song = state
                .library
                .get_song(song_id)
                .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
                .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "the reference track is not in the library".into()))?;
            refuse_trashed(&reference_song)?;
            Some(
                state
                    .library
                    .media_path_for_song(&reference_song)
                    .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "the reference track has no stored audio".into()))?,
            )
        }
        Some(processing::MasterSource::Upload { upload_id }) => Some(
            processing::workspace_file(&media, upload_id)
                .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "the uploaded reference is gone; upload it again".into()))?,
        ),
    };

    let run_id = uuid::Uuid::now_v7().simple().to_string();
    {
        // checked and claimed under one lock, so two requests cannot both start
        let mut current = state.processing_run.write().await;
        if current.as_ref().is_some_and(|run| !run.done) {
            return Err(api_error(StatusCode::CONFLICT, "a track is already being processed".into()));
        }
        // a new run replaces the last preview nobody kept; its reference stays
        // when this run masters to the same upload
        if let Some(previous) = current.take() {
            let keep = reference.clone();
            for file in previous.leftovers(&media).into_iter().filter(|file| Some(file) != keep.as_ref()) {
                let _ = std::fs::remove_file(file);
            }
        }
        *current = Some(processing::ProcessRun {
            id: run_id.clone(),
            song_id: id.clone(),
            stages: request.stages(),
            stage: None,
            done: false,
            error: None,
            preview: None,
            preview_ready: false,
            request: request.clone(),
        });
    }

    let background = state.clone();
    tokio::task::spawn_blocking(move || {
        let handle = tokio::runtime::Handle::current();
        let current = |run: &Option<processing::ProcessRun>| run.as_ref().is_some_and(|run| run.id == run_id);
        let outcome = (|| -> anyhow::Result<std::path::PathBuf> {
            let vst = studio_data_root().and_then(|root| vst::VstHost::locate(&root));
            let folder = processing::workspace(&media);
            std::fs::create_dir_all(&folder)?;
            let extension = if request.region.is_some() { "wav" } else { "flac" };
            let path = folder.join(format!("{id}-{}.{extension}", &run_id[run_id.len() - 8..]));
            if let Err(error) = processing::render_preview(&source, &path, reference.as_deref(), &request, vst.as_ref(), |stage| {
                let state = background.clone();
                let run_id = run_id.clone();
                handle.spawn(async move {
                    if let Some(run) = state.processing_run.write().await.as_mut().filter(|run| run.id == run_id) {
                        run.stage = Some(stage);
                    }
                });
            }) {
                let _ = std::fs::remove_file(&path);
                return Err(error);
            }
            Ok(path)
        })();
        handle.block_on(async {
            let mut guard = background.processing_run.write().await;
            if !current(&guard) {
                // discarded while it worked: nothing will ever ask for the preview
                if let Ok(path) = &outcome {
                    let _ = std::fs::remove_file(path);
                }
                return;
            }
            let run = guard.as_mut().expect("checked above");
            run.done = true;
            match outcome {
                Ok(path) => {
                    run.preview = path.file_name().and_then(|name| name.to_str()).map(str::to_owned);
                    run.preview_ready = run.preview.is_some();
                }
                Err(error) => run.error = Some(format!("{error:#}")),
            }
        });
    });
    Ok(Json(serde_json::json!({ "started": true })))
}

/// The VST host and the plugins its last scan found; `available` is false
/// when the host did not ship with this build.
async fn read_vst() -> Json<Value> {
    let host = studio_data_root().and_then(|root| vst::VstHost::locate(&root));
    Json(serde_json::json!({ "available": host.is_some(), "plugins": host.and_then(|host| host.plugins()) }))
}

async fn scan_vst() -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let host = studio_data_root()
        .and_then(|root| vst::VstHost::locate(&root))
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "the VST host is not installed with this studio".into()))?;
    let plugins = tokio::task::spawn_blocking(move || host.scan())
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("{error:#}")))?;
    Ok(Json(serde_json::json!({ "available": true, "plugins": plugins })))
}

#[derive(Debug, Deserialize)]
struct VstEditorRequest {
    path: String,
    #[serde(default)]
    state_id: Option<String>,
}

/// Opens a plugin's window; the settings save into the slot's state when it closes.
async fn open_vst_editor(Json(input): Json<VstEditorRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let host = studio_data_root()
        .and_then(|root| vst::VstHost::locate(&root))
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "the VST host is not installed with this studio".into()))?;
    let state_id = host.open_editor(&input.path, input.state_id).map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
    Ok(Json(serde_json::json!({ "state_id": state_id })))
}

async fn read_processing(State(state): State<AppState>) -> Json<Value> {
    Json(serde_json::json!({ "run": state.processing_run.read().await.clone() }))
}

async fn processing_preview(State(state): State<AppState>, request: Request) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    let name = state.processing_run.read().await.as_ref().and_then(|run| run.preview.clone());
    let path = name
        .and_then(|name| processing::workspace_file(state.library.media_dir(), &name))
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "there is no processed preview".into()))?;
    Ok(serve_audio_file(&path, request).await)
}

#[derive(Debug, Deserialize)]
struct KeepProcessingRequest {
    /// What the processing is called on the new track; its stages when left out.
    #[serde(default)]
    label: String,
}

/// Keeps the preview as a version of its track, playing from now on.
async fn keep_processing(
    State(library): State<library::Library>,
    State(processing_run): State<Arc<RwLock<Option<processing::ProcessRun>>>>,
    Json(input): Json<KeepProcessingRequest>,
) -> Result<Json<library::Song>, (StatusCode, Json<ApiError>)> {
    let run = processing_run.read().await.clone().filter(|run| run.preview_ready);
    let run = run.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "there is no processed preview to keep".into()))?;
    let media = library.media_dir().to_path_buf();
    let preview = run
        .preview
        .as_deref()
        .and_then(|name| processing::workspace_file(&media, name))
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "the preview file is gone".into()))?;
    let extension = preview.extension().and_then(|extension| extension.to_str()).unwrap_or("flac").to_owned();
    let filename = format!("{}-v{}-{}.{extension}", run.song_id, run.id, run.stages.join("-"));
    let stored = media.join(&filename);
    std::fs::rename(&preview, &stored).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("store the version: {error}")))?;
    let reference_title = match &run.request.master {
        Some(processing::MasterSource::Song { song_id }) => library.get_song(song_id).ok().flatten().map(|song| song.title),
        _ => None,
    };
    let settings = processing::settings_record(&run.request, reference_title.as_deref());
    // the result is a track of its own, made from the one it processed
    let recorded = (|| -> anyhow::Result<library::Song> {
        let original = library.get_song(&run.song_id)?.ok_or_else(|| anyhow::anyhow!("Song not found"))?;
        let audio = std::fs::read(&stored).with_context(|| format!("read {}", stored.display()))?;
        let label = if input.label.trim().is_empty() { run.stages.join(" + ") } else { input.label.trim().to_string() };
        let mut settings = settings;
        settings["label"] = Value::from(label.clone());
        let song = library.create_song(library::SongInput {
            title: format!("{} · {label}", original.title),
            audio_path: Some(stored.display().to_string()),
            caption: original.caption.clone(),
            lyrics: original.lyrics.clone(),
            metadata: serde_json::json!({
                "derived": derivation(&original, "processing", settings),
                "duration_seconds": library::audio_duration_seconds(&audio, &extension, None),
            }),
            generation_settings: Value::Null,
            engine_id: "processing".into(),
            profile_id: None,
            replay_request: None,
            audio_codes: None,
            source: "processing".into(),
        })?;
        // The library has committed the audio path. Artwork is optional from this point on.
        if let Err(error) = copy_library_cover(&library, &original, &song.id) {
            eprintln!("[WARN] processing: saved version {} without copying the cover from {}: {error:#}", song.id, original.id);
        }
        Ok(song)
    })()
    .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")));
    let song = match recorded {
        Ok(song) => song,
        Err(problem) => {
            // the preview goes back where it was, so the run can still be kept or discarded
            if let Err(error) = std::fs::rename(&stored, &preview) {
                eprintln!("[ERROR] processing: return {} to the workspace: {error}", stored.display());
            }
            return Err(problem);
        }
    };
    let mut current = processing_run.write().await;
    if current.as_ref().is_some_and(|now| now.id == run.id) {
        for file in current.take().map(|run| run.leftovers(&media)).unwrap_or_default() {
            let _ = std::fs::remove_file(file);
        }
    }
    Ok(Json(song))
}

/// Forgets the run, finished or not. A worker still going sees it is no longer
/// current and removes its own output.
async fn discard_processing(State(state): State<AppState>) -> Json<Value> {
    if let Some(run) = state.processing_run.write().await.take() {
        for file in run.leftovers(state.library.media_dir()) {
            let _ = std::fs::remove_file(file);
        }
    }
    Json(serde_json::json!({ "discarded": true }))
}

/// Stores a reference recording for mastering. It waits in the processing
/// folder, not the library: a reference is a tool, not a song.
async fn upload_processing_reference(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    while let Some(field) = multipart.next_field().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read the upload: {e}")))? {
        if field.name() != Some("audio") {
            continue;
        }
        let original = field.file_name().unwrap_or("reference").to_owned();
        let extension = std::path::Path::new(&original)
            .extension()
            .and_then(|value| value.to_str())
            .map(str::to_ascii_lowercase)
            .filter(|value| audio_pcm::reads_audio(value))
            .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, format!("the reference must be audio the studio reads: {}", audio_pcm::AUDIO_EXTENSIONS.join(", "))))?;
        let bytes = field.bytes().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read the upload: {e}")))?;
        let folder = processing::workspace(state.library.media_dir());
        std::fs::create_dir_all(&folder).map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let upload_id = format!("reference-{}.{extension}", uuid::Uuid::now_v7().simple());
        std::fs::write(folder.join(&upload_id), &bytes).map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        return Ok(Json(serde_json::json!({ "upload_id": upload_id, "name": original })));
    }
    Err(api_error(StatusCode::BAD_REQUEST, "no audio part in the upload".into()))
}

#[derive(Debug, Deserialize)]
struct ReferenceFromSong {
    song_id: String,
    /// The piece the person chose, in seconds of the song; the most sounding 25 seconds when absent.
    start: Option<f64>,
    end: Option<f64>,
}

/// A voice sample taken from a library song: its vocal stem when it has one, else the song itself, held to the piece
/// the person chose or its most sounding 25 seconds; the answer is the upload a voice conversion takes, the piece taken
/// and the length of the whole.
async fn reference_from_song(State(state): State<AppState>, Json(request): Json<ReferenceFromSong>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let song = state.library.get_song(&request.song_id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, format!("Song {} not found", request.song_id)))?;
    refuse_trashed(&song)?;
    let vocals = stem_path(&state, &song.id, "vocals");
    let (source, from) = if vocals.is_file() {
        (vocals, "vocals")
    } else {
        let media = state.library.media_path_for_song(&song).filter(|path| path.is_file())
            .ok_or_else(|| api_error(StatusCode::CONFLICT, "The song's audio is unavailable.".into()))?;
        (media, "track")
    };
    let folder = processing::workspace(state.library.media_dir());
    let upload_id = format!("reference-{}.wav", uuid::Uuid::now_v7().simple());
    let target = folder.join(&upload_id);
    let (asked_start, asked_end) = (request.start, request.end);
    let (start, end, total) = tokio::task::spawn_blocking(move || -> anyhow::Result<(f64, f64, f64)> {
        std::fs::create_dir_all(&folder)?;
        let whole = audio_pcm::decode_stereo(&source)?;
        let rate = f64::from(whole.rate);
        let total = whole.frames() as f64 / rate;
        let (first, last) = match (asked_start, asked_end) {
            (Some(start), Some(end)) if end > start => {
                let first = ((start.max(0.0) * rate) as usize).min(whole.frames());
                let last = ((end.min(start + seed_vc::LONGEST_SAMPLE) * rate) as usize).clamp(first, whole.frames());
                (first, last)
            }
            _ => {
                let first = seed_vc::loudest_start(&whole, seed_vc::LONGEST_SAMPLE);
                (first, (first + (seed_vc::LONGEST_SAMPLE * rate) as usize).min(whole.frames()))
            }
        };
        anyhow::ensure!(last > first, "The chosen piece of the song is empty.");
        let sample = audio_post::Stereo::new(whole.left[first..last].to_vec(), whole.right[first..last].to_vec(), whole.rate);
        std::fs::write(&target, audio_pcm::wav_f32_bytes(&sample)?)?;
        Ok((first as f64 / rate, last as f64 / rate, total))
    })
    .await
    .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
    .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
    Ok(Json(serde_json::json!({
        "upload_id": upload_id, "name": song.title, "from": from,
        "start": start, "end": end, "seconds": end - start, "total_seconds": total,
    })))
}

#[derive(Debug, Deserialize)]
struct SelectVersionRequest {
    /// `original`, or the id of one of the track's versions.
    version: String,
}

async fn select_song_version(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(input): Json<SelectVersionRequest>,
) -> Result<Json<library::Song>, (StatusCode, Json<ApiError>)> {
    let song = state
        .library
        .select_song_version(&id, &input.version)
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    tag_stored_song(&state, &id).await;
    Ok(Json(song))
}

async fn remove_song_version(
    State(state): State<AppState>,
    Path((id, version)): Path<(String, String)>,
) -> Result<Json<library::Song>, (StatusCode, Json<ApiError>)> {
    let (song, file) = state
        .library
        .remove_song_version(&id, &version)
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    if let Some(file) = file {
        if let Err(error) = std::fs::remove_file(&file) {
            eprintln!("[ERROR] remove version {version} of {id}: {error}");
        }
    }
    Ok(Json(song))
}

/// The studio's separator, handed to training for the vocals lyric timing
/// and lyric recognition are measured on.
struct StudioSeparator {
    model: PathBuf,
    acpp: Arc<acpp::Acpp>,
    /// audio.cpp's build the separation settings chose.
    build: acpp_server::asset::Build,
}

impl training::VocalSeparator for StudioSeparator {
    fn separate(&self, mix: &std::path::Path, out: &std::path::Path) -> anyhow::Result<()> {
        let audio = audio_pcm::decode_stereo_44k(mix)?;
        let separated = separation::separate_htdemucs(&self.acpp, &self.model, &audio, self.build, &|| false)?;
        let vocals = separated.stems.into_iter().find(|stem| stem.name == "vocals").context("the separator returned no vocals")?;
        separation::write_wav_stereo(out, &vocals.samples)
    }
}

/// Mel-Band RoFormer for the vocals training measures on, when it is the chosen separator.
struct RoformerVocals {
    separator: Arc<separation::Separator>,
    gpu: bool,
}

impl training::VocalSeparator for RoformerVocals {
    fn separate(&self, mix: &std::path::Path, out: &std::path::Path) -> anyhow::Result<()> {
        let audio = audio_pcm::decode_stereo_44k(mix)?;
        let (vocals, _) = self.separator.separate_roformer(&audio, self.gpu)?;
        separation::write_wav_stereo(out, &vocals)
    }
}

/// The separator when its model and a runtime are on disk. The training page
/// and the models page ask this on every read, so it only looks at the files:
/// a runtime bound here would be the processor build whenever that lands
/// before the card's libraries, and it stays bound until the studio restarts.
async fn vocal_separator(state: &AppState) -> Option<Arc<dyn training::VocalSeparator>> {
    let config = state.separation_config.read().await.clone();
    if config.engine == separation::Engine::Roformer {
        let gpu = roformer_on_card(state, config.runtime);
        return state.separator.roformer_installed(gpu).then(|| Arc::new(RoformerVocals { separator: state.separator.clone(), gpu }) as Arc<dyn training::VocalSeparator>);
    }
    if !htdemucs_installed(state, config.runtime) {
        return None;
    }
    let build = separation_build(config.runtime).ok()?;
    Some(Arc::new(StudioSeparator { model: state.separator.model_path(), acpp: state.acpp.clone(), build }))
}

/// Everything the separator still lacks, through the same downloaders the
/// separator's own panel uses: HT-Demucs's model and audio.cpp's server of the build its device setting runs.
async fn install_training_separator(state: &AppState, scope: &str) {
    let wanted = state.separation_config.read().await.runtime;
    let build = match separation_build(wanted) {
        Ok(build) => build,
        Err(error) => {
            eprintln!("[ERROR] the separator cannot be installed: {error:#}");
            return;
        }
    };
    let separator = state.separator.clone();
    if !separator.is_installed() {
        if let Err(error) = separator.downloader().install_all(scope, &[separation::model()]).await {
            eprintln!("[ERROR] the separator model could not be installed: {error:#}");
            return;
        }
    }
    if let Err(error) = install_acpp(state, build, scope).await {
        eprintln!("[ERROR] audio.cpp's server could not be installed for the separator: {error:#}");
    }
}

/// What one upload of songs to a dataset may weigh.
const TRAINING_UPLOAD_LIMIT: usize = 16 * 1024 * 1024 * 1024;

fn training_error(error: anyhow::Error) -> (StatusCode, Json<ApiError>) {
    api_error(StatusCode::BAD_REQUEST, format!("{error:#}"))
}

/// The training page: what is installed, the datasets, the runs, and what the
/// run in progress is doing.
async fn read_training(State(state): State<AppState>) -> Json<Value> {
    let training = &state.training;
    let active = training.active_run().await;
    let runs: Vec<Value> = training
        .runs()
        .into_iter()
        .map(|run| {
            let checkpoints = training.checkpoints(&run.id);
            let mut value = serde_json::to_value(&run).unwrap_or(Value::Null);
            if run.engine == rvc_burn::STAGE {
                if run.rvc_voice_id.as_deref().is_some_and(|id| {
                    rvc_voices::read_voice(&update_data_root(&state).join("rvc/voices"), id).is_none()
                }) {
                    value["rvc_voice_id"] = Value::Null;
                }
                value["rvc_checkpoint_ready"] = serde_json::json!(training.rvc_burn_checkpoint(&run.id).is_ok() && run.status != training::RunStatus::Running);
                value["rvc_best_checkpoint"] = serde_json::json!(training.rvc_burn_best(&run.id));
            }
            value["checkpoints"] = serde_json::json!(checkpoints.iter().map(|checkpoint| checkpoint.step).collect::<Vec<_>>());
            // where "train further" starts, or why it cannot; a run going now has neither
            if run.status != training::RunStatus::Running {
                match training.resume_point(&run.id) {
                    Ok((step, _)) => value["resume_step"] = serde_json::json!(step),
                    Err(reason) => value["resume_refused"] = serde_json::json!(reason),
                }
            }
            let going = active.as_deref() == Some(run.id.as_str());
            if going || run.status == training::RunStatus::Failed {
                let (log, device) = training.log_view(&run.id, 12);
                value["log"] = serde_json::json!(log);
                if going {
                    value["device"] = serde_json::json!(device);
                    value["step_stage"] = serde_json::json!(training.step_stage());
                    value["f32_path"] = serde_json::json!(training.f32_path());
                }
            }
            value
        })
        .collect();
    let (pack, separator_ready) = training_pack_files(&state).await;
    let (listen_pack, listen_ready, listen_download) = listen_pack_status(&state).await;
    Json(serde_json::json!({
        "pack": pack,
        "pack_ready": training.pack_ready() && !trainer_runtime_missing(&state),
        "trainer_weights_ready": training.weights_ready() && !trainer_runtime_missing(&state),
        "training_shared_weights_ready": training.shared_weights_ready() && !trainer_runtime_missing(&state),
        "trainers": training.trainer_choices().await,
        "training_bases": training.base_choices(),
        "training_own_base_folder": training.own_bases_directory(),
        "training_base_download": training_pack_download(&state, training::BASE_SCOPE).await,
        "separator_ready": separator_ready,
        "recipe_defaults": training::Recipe::default(),
        "recipe_fields": music_engine::yue_train::recipe_fields(),
        "min_vram_gb": music_engine::yue_train::MIN_VRAM_GB,
        "card_trains": trainer_card_refusal().is_none(),
        "card_needs": trainer_card_needs(),
        "trainer_driver": hardware::CUDA13_DRIVER,
        "trainer_cuda": trainer_cuda_build(),
        "item_style": "style",
        "download": training_pack_download(&state, training::SCOPE).await,
        "listen": {
            "pack": listen_pack,
            "ready": listen_ready,
            "download": listen_download,
        },
        "prepare": state.prepare.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone(),
        "datasets": training.datasets(),
        "runs": runs,
        "active": active,
    }))
}


/// The training pack's files as the training page lists them: the trainer's
/// own, the cuBLAS its CUDA backend loads, and the vocal separator a recipe's
/// lyric timing needs. Says whether the separator is ready too.
async fn training_pack_files(state: &AppState) -> (Vec<Value>, bool) {
    let separator_ready = vocal_separator(state).await.is_some();
    let mut pack = state.training.pack_status();
    if let Some(build) = trainer_cuda_build() {
        if build == hardware::CudaBuild::Cuda12 {
            let asset = training::cuda12_backend();
            pack.push(serde_json::json!({
                "id": asset.id, "label": asset.label, "bytes": asset.bytes,
                "installed": state.training.downloader().is_installed(asset),
            }));
        }
        let cublas = engine_runtime::cublas_asset(build);
        pack.push(serde_json::json!({
            "id": cublas.id,
            "label": cublas.label,
            "bytes": cublas.bytes,
            "installed": !trainer_cublas_missing(state),
        }));
    }
    pack.push(serde_json::json!({
        "id": "vocal-separator",
        "label": separation::model().label,
        "bytes": separation::model().bytes,
        "installed": separator_ready,
    }));
    (pack, separator_ready)
}

/// The training pack's download in progress: its own, the trainer's cuBLAS,
/// or the separator's, whose files come through their own downloaders.
async fn training_pack_download(state: &AppState, scope: &str) -> Option<downloads::DownloadProgress> {
    let separator_download = separation_download_progress(
        state.separator.downloader().active_for(scope).await,
        acpp_download(state, scope).await,
    );
    let cublas_download = state.engine_runtime.downloader().active_for(scope).await;
    match state.training.downloader().active_for(scope).await {
        Some(active) if !active.done => Some(active),
        other => match cublas_download {
            Some(active) if !active.done || active.error.is_some() => Some(active),
            _ => separator_download.or(other),
        },
    }
}

/// A pack as the models page lists an optional part: every file a runtime
/// row, how much of the whole is on disk, and its download.
fn pack_runtime(mut files: Vec<Value>, ready: bool, active_download: Option<downloads::DownloadProgress>) -> Value {
    let bytes: u64 = files.iter().map(|file| file["bytes"].as_u64().unwrap_or(0)).sum();
    let installed_bytes: u64 = files.iter().filter(|file| file["installed"].as_bool() == Some(true)).map(|file| file["bytes"].as_u64().unwrap_or(0)).sum();
    for file in &mut files {
        file["kind"] = "runtime".into();
        file["note"] = "".into();
    }
    let count = files.len();
    serde_json::json!({
        "assets": files,
        "set": { "bytes": bytes, "installed_bytes": installed_bytes, "ready": ready, "files": count },
        "active_download": active_download,
    })
}

/// The training pack on the models page, with what the reference there says:
/// the video memory a run needs and whether this card trains at all.
async fn training_pack_runtime(State(state): State<AppState>) -> Json<Value> {
    let (pack, separator_ready) = training_pack_files(&state).await;
    let mut body = pack_runtime(pack, state.training.pack_ready() && separator_ready && !trainer_runtime_missing(&state), training_pack_download(&state, training::SCOPE).await);
    body["min_vram_gb"] = music_engine::yue_train::MIN_VRAM_GB.into();
    body["card_trains"] = trainer_card_refusal().is_none().into();
    body["card_needs"] = trainer_card_needs().into();
    body["trainer_cuda"] = serde_json::json!(trainer_cuda_build());
    Json(body)
}

/// The listening pack on the models page.
async fn listen_pack_runtime(State(state): State<AppState>) -> Json<Value> {
    let (files, ready, download) = listen_pack_status(&state).await;
    Json(pack_runtime(files, ready, download))
}

/// The listening files, their ONNX Runtime, and cuBLAS when preparation needs it.
async fn listen_pack_status(state: &AppState) -> (Vec<Value>, bool, Option<downloads::DownloadProgress>) {
    let mut files = state.training.listen_status();
    if let Some(runtime) = lyrics_sync::asset("onnxruntime") {
        files.push(serde_json::json!({ "id": runtime.id, "label": runtime.label, "bytes": runtime.bytes, "installed": state.lyrics_sync.onnxruntime_library().is_some() }));
    }
    let relevant = |download: &downloads::DownloadProgress| {
        !download.done || download.error.as_deref().is_some_and(|error| error != "cancelled")
    };
    let pack = state.training.downloader().active_for(training::LISTEN_SCOPE).await.filter(relevant);
    let runtime = state.lyrics_sync.downloader().active_for(training::LISTEN_SCOPE).await.filter(relevant);
    let captioner = captioner_listen_download(state).await;
    if captioner.is_some() {
        let build = hardware::CudaBuild::Cuda13;
        let missing = state.engine_runtime.missing(Some(build));
        files.extend(engine_runtime::cuda_assets(build).into_iter().map(|asset| serde_json::json!({
            "id": asset.id, "label": asset.label, "bytes": asset.bytes,
            "installed": !missing.iter().any(|item| item.id == asset.id),
        })));
    }
    let download = separation_download_progress(captioner, separation_download_progress(pack, runtime));
    let ready = files.iter().all(|file| file["installed"].as_bool() == Some(true)) && download.is_none();
    (files, ready, download)
}

async fn captioner_listen_download(state: &AppState) -> Option<downloads::DownloadProgress> {
    let download = state.engine_runtime.downloader().active_for(training::LISTEN_SCOPE).await;
    download.filter(|download| captioner_install_unresolved(download, || state.engine_runtime.is_ready(Some(hardware::CudaBuild::Cuda13))))
}

fn captioner_install_unresolved(download: &downloads::DownloadProgress, runtime_ready: impl FnOnce() -> bool) -> bool {
    !download.done || (download.error.as_deref().is_some_and(|error| error != "cancelled") && !runtime_ready())
}

async fn midi_runtime(State(state): State<AppState>) -> Json<Value> {
    let build = tool_build(&state, "midi").await;
    let server: Vec<&'static downloads::Asset> = build.as_ref().map(|build| acpp::assets(*build)).unwrap_or_default();
    let mut assets: Vec<Value> = server
        .iter()
        .map(|asset| serde_json::json!({ "id": asset.id, "label": asset.label, "bytes": asset.bytes, "note": asset.note, "installed": state.acpp.downloader().is_installed(asset), "kind": "runtime" }))
        .collect();
    assets.extend(midi::SIZES.iter().map(|size| {
        serde_json::json!({
            "id": size.id,
            "label": if size.every_instrument() { format!("MuScriptor {} · {}", size.id, size.params) } else { format!("ROSVOT · {}", size.params) },
            "bytes": size.bytes,
            "note": "",
            "installed": state.midi.model_installed(size),
            "kind": "model",
        })
    }));
    let installed_size = midi::SIZES.iter().rev().find(|size| state.midi.model_installed(size));
    let server_progress = set_progress(state.acpp.downloader(), &server);
    let server_installed = build.as_ref().is_ok_and(|build| state.midi.server_installed(*build));
    Json(serde_json::json!({
        "assets": assets,
        "set": {
            "bytes": server_progress["bytes"],
            "installed_bytes": server_progress["installed_bytes"],
            "ready": server_installed && installed_size.is_some(),
            "files": server.len(),
        },
        "error": build.err().map(|error| error.to_string()),
        "active_download": separation_download_progress(state.midi.downloader().active().await, acpp_download(&state, "midi").await),
        "chosen_model": preferred_midi_size(&state),
    }))
}

async fn install_training_base(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if let Some(refusal) = trainer_card_refusal() {
        return Err(api_error(StatusCode::CONFLICT, refusal));
    }
    state.training.validate_base_install(&id).map_err(training_error)?;
    let background = state.clone();
    tokio::spawn(async move {
        if let Err(error) = background.training.install_base(&id).await {
            eprintln!("[ERROR] training base: {error:#}");
            return;
        }
        finish_training_install(&background, training::BASE_SCOPE).await;
    });
    Ok(Json(serde_json::json!({ "started": true })))
}

async fn cancel_training_base(State(state): State<AppState>) -> Json<Value> {
    let scope = training::BASE_SCOPE;
    let stopped = state.training.downloader().cancel_for(scope).await
        | state.engine_runtime.downloader().cancel_for(scope).await
        | state.separator.downloader().cancel_for(scope).await
        | cancel_acpp_download(&state, scope).await;
    Json(serde_json::json!({ "cancelled": stopped }))
}

async fn install_training_pack(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    // gigabytes of training files are no use to a machine that cannot train
    if let Some(refusal) = trainer_card_refusal() {
        return Err(api_error(StatusCode::CONFLICT, refusal));
    }
    let background = state.clone();
    tokio::spawn(async move {
        if let Err(error) = background.training.install_pack().await {
            eprintln!("[ERROR] training pack: {error:#}");
            return;
        }
        finish_training_install(&background, training::SCOPE).await;
    });
    Ok(Json(serde_json::json!({ "started": true })))
}

async fn finish_training_install(state: &AppState, scope: &str) {
    let build = trainer_cuda_build();
    if build == Some(hardware::CudaBuild::Cuda12)
        && let Err(error) = state.training.downloader().install_all(scope, &[training::cuda12_backend()]).await
    {
        eprintln!("[ERROR] HOT-Step CUDA 12 backend: {error:#}");
        return;
    }
    if let Err(error) = state.engine_runtime.install_missing_for(build, scope).await {
        eprintln!("[ERROR] cuBLAS for the trainer: {error:#}");
        return;
    }
    install_training_separator(state, scope).await;
}

/// The optional listening pack, and the ONNX Runtime its tempo model runs
/// on when nothing else has brought it yet. A failure is the pack's download
/// failing, shown where its progress is.
async fn install_listen_pack(State(state): State<AppState>) -> Json<Value> {
    let background = state.clone();
    tokio::spawn(async move {
        if let Err(error) = background.training.install_listen().await {
            eprintln!("[ERROR] listening pack: {error:#}");
            return;
        }
        if background.lyrics_sync.onnxruntime_library().is_none() {
            let runtime: Vec<&'static lyrics_sync::Asset> = lyrics_sync::asset("onnxruntime").into_iter().collect();
            let downloader = background.lyrics_sync.downloader();
            let request_id = downloader.reserve_attempt();
            if let Err(error) = downloader.install_all_for_attempt(training::LISTEN_SCOPE, request_id, &runtime, None).await {
                eprintln!("[ERROR] ONNX Runtime for the listening pack: {error:#}");
                downloader.fail_attempt(training::LISTEN_SCOPE, request_id, format!("ONNX Runtime: {error:#}"));
                return;
            }
        }
        if captioner_listen_download(&background).await.is_some_and(|download| download.done)
            && let Err(error) = background.engine_runtime.install_missing_for(Some(hardware::CudaBuild::Cuda13), training::LISTEN_SCOPE).await
        {
            eprintln!("[ERROR] cuBLAS for the listening pack: {error:#}");
        }
    });
    Json(serde_json::json!({ "started": true }))
}

async fn cancel_training_pack(State(state): State<AppState>) -> Json<Value> {
    let stopped = state.training.downloader().cancel_for(training::SCOPE).await
        | state.separator.downloader().cancel_for(training::SCOPE).await
        | cancel_acpp_download(&state, training::SCOPE).await;
    Json(serde_json::json!({ "cancelled": stopped }))
}

async fn cancel_listen_pack(State(state): State<AppState>) -> Json<Value> {
    let stopped = state.training.downloader().cancel_for(training::LISTEN_SCOPE).await
        | state.lyrics_sync.downloader().cancel_for(training::LISTEN_SCOPE).await
        | state.engine_runtime.downloader().cancel_for(training::LISTEN_SCOPE).await;
    Json(serde_json::json!({ "cancelled": stopped }))
}

#[derive(Debug, Deserialize)]
struct DatasetInput {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    trigger: Option<String>,
}

async fn create_training_dataset(State(state): State<AppState>, Json(input): Json<DatasetInput>) -> Result<Json<training::Dataset>, (StatusCode, Json<ApiError>)> {
    state.training.create_dataset(input.name.as_deref().unwrap_or_default(), input.trigger.as_deref().unwrap_or_default()).map(Json).map_err(training_error)
}

/// Takes a dataset folder uploaded from another studio: its dataset.json and
/// the audio beside it.
/// A folder of uploaded files, removed however the request ends.
struct UploadFolder(std::path::PathBuf);

impl UploadFolder {
    fn new() -> Result<Self, (StatusCode, Json<ApiError>)> {
        let folder = std::env::temp_dir().join(format!("training-upload-{}", uuid::Uuid::now_v7().simple()));
        std::fs::create_dir_all(&folder).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
        Ok(Self(folder))
    }
}

impl Drop for UploadFolder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Writes one uploaded file to disk as it arrives, so a dataset of several
/// gigabytes never sits in memory.
async fn save_upload(mut field: axum::extract::multipart::Field<'_>, path: &std::path::Path) -> Result<(), (StatusCode, Json<ApiError>)> {
    use tokio::io::AsyncWriteExt;
    let name = field.file_name().unwrap_or_default().to_owned();
    let mut file = tokio::fs::File::create(path).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    while let Some(chunk) = field.chunk().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read {name}: {e}")))? {
        file.write_all(&chunk).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    }
    file.flush().await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(())
}

async fn import_training_dataset(State(state): State<AppState>, mut multipart: Multipart) -> Result<Json<training::Dataset>, (StatusCode, Json<ApiError>)> {
    let folder = UploadFolder::new()?;
    let mut manifest = None;
    let mut files = Vec::new();
    while let Some(field) = multipart.next_field().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read the upload: {e}")))? {
        let Some(name) = field.file_name().map(str::to_owned) else { continue };
        let base = name.rsplit(['/', '\\']).next().unwrap_or_default().to_owned();
        if base == "dataset.json" {
            let bytes = field.bytes().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read {name}: {e}")))?;
            manifest = Some(bytes.to_vec());
        } else if base.to_ascii_lowercase().ends_with(".wav") {
            let path = folder.0.join(format!("{}.wav", files.len()));
            save_upload(field, &path).await?;
            files.push((base, path));
        }
    }
    let manifest = manifest.ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "the folder has no dataset.json".into()))?;
    let training = state.training.clone();
    let outcome = tokio::task::spawn_blocking(move || training.import_dataset(&manifest, &files)).await;
    drop(folder);
    outcome.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?.map(Json).map_err(training_error)
}

/// Opens a dataset's folder in the file manager, to copy it to another studio.
async fn reveal_training_dataset(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let folder = state.training.dataset_folder(&id).map_err(training_error)?;
    #[cfg(windows)]
    let opened = music_engine::process_group::detach_from_group(&mut std::process::Command::new("explorer.exe")).arg(&folder).spawn();
    #[cfg(target_os = "macos")]
    let opened = std::process::Command::new("open").arg(&folder).spawn();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let opened = music_engine::process_group::detach_from_group(&mut dub_core::proc::host_command("xdg-open")).arg(&folder).spawn();
    opened.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(Json(serde_json::json!({ "opened": folder.display().to_string() })))
}

/// Opens the folder of the person's own training bases in the file manager, made first when it is not there yet.
async fn reveal_training_own_base(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let folder = state.training.ensure_own_bases_directory().map_err(training_error)?;
    #[cfg(windows)]
    let opened = music_engine::process_group::detach_from_group(&mut std::process::Command::new("explorer.exe")).arg(&folder).spawn();
    #[cfg(target_os = "macos")]
    let opened = std::process::Command::new("open").arg(&folder).spawn();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let opened = music_engine::process_group::detach_from_group(&mut dub_core::proc::host_command("xdg-open")).arg(&folder).spawn();
    opened.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(Json(serde_json::json!({ "opened": folder.display().to_string() })))
}

#[derive(Deserialize)]
struct ReadTrainingDataset {
    song_id: Option<String>,
    page: Option<usize>,
    page_size: Option<usize>,
    detailed: Option<bool>,
}

async fn read_training_dataset(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<ReadTrainingDataset>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let dataset = state.training.dataset(&id).map_err(training_error)?;
    training_dataset_view(dataset, query).map(Json).map_err(training_error)
}

fn training_dataset_view(mut dataset: training::Dataset, query: ReadTrainingDataset) -> anyhow::Result<Value> {
    if let Some(song_id) = query.song_id {
        let item = dataset.items.into_iter().find(|item| item.id == song_id)
            .ok_or_else(|| anyhow::anyhow!("No song {song_id} in the dataset."))?;
        return Ok(serde_json::to_value(item)?);
    }
    if query.page.is_none() && query.page_size.is_none() {
        return Ok(serde_json::to_value(dataset)?);
    }
    let page = query.page.unwrap_or(1).max(1);
    let page_size = query.page_size.unwrap_or(25).clamp(1, 100);
    let total = dataset.items.len();
    let offset = (page - 1).saturating_mul(page_size);
    let items = std::mem::take(&mut dataset.items).into_iter().skip(offset).take(page_size)
        .map(|item| {
            if query.detailed == Some(true) {
                serde_json::to_value(item)
            } else {
                Ok(serde_json::json!({
                    "id": item.id, "title": item.title, "artist": item.artist, "seconds": item.seconds,
                    "instrumental": item.instrumental, "lyrics_state": item.lyrics_state, "style_state": item.style_state,
                }))
            }
        }).collect::<Result<Vec<_>, _>>()?;
    let mut response = serde_json::to_value(dataset)?;
    response["items"] = serde_json::Value::Array(items);
    response["page"] = serde_json::json!(page);
    response["page_size"] = serde_json::json!(page_size);
    response["total"] = serde_json::json!(total);
    response["has_more"] = serde_json::json!(offset.saturating_add(page_size) < total);
    Ok(response)
}

#[cfg(test)]
#[test]
fn training_dataset_pages_keep_legacy_reads_and_offer_short_rows() {
    let dataset: training::Dataset = serde_json::from_value(serde_json::json!({
        "id": "set", "name": "Set", "created_at": "0",
        "items": (1..=28).map(|i| serde_json::json!({
            "id": i.to_string(), "title": format!("Track {i}"), "seconds": 12.0, "file": format!("{i}.wav"),
            "lyrics": "Original lyrics", "lyrics_state": "done", "style_state": "done",
        })).collect::<Vec<_>>()
    })).unwrap();
    let read = |args: Value| training_dataset_view(dataset.clone(), serde_json::from_value(args).unwrap()).unwrap();
    assert_eq!(read(serde_json::json!({}))["items"].as_array().unwrap().len(), 28);
    let first = read(serde_json::json!({"page": 1}));
    assert_eq!(first["items"].as_array().unwrap().len(), 25);
    assert_eq!(first["has_more"], true);
    let last = read(serde_json::json!({"page": 2}));
    assert_eq!(last["total"], 28);
    assert_eq!(last["items"][0]["id"], "26");
    assert_eq!(last["items"].as_array().unwrap().len(), 3);
    assert_eq!(last["has_more"], false);
    assert!(last["items"][0].get("lyrics").is_none());
    assert_eq!(read(serde_json::json!({"page": 2, "detailed": true}))["items"][0]["lyrics"], "Original lyrics");
    assert_eq!(read(serde_json::json!({"song_id": "26", "page": 1}))["lyrics"], "Original lyrics");
}

async fn update_training_dataset(State(state): State<AppState>, Path(id): Path<String>, Json(input): Json<DatasetInput>) -> Result<Json<training::Dataset>, (StatusCode, Json<ApiError>)> {
    state.training.update_dataset(&id, input.name, input.trigger).map(Json).map_err(training_error)
}

async fn delete_training_dataset(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode, (StatusCode, Json<ApiError>)> {
    if state.training.dataset_in_use(&id).await {
        return Err(api_error(StatusCode::CONFLICT, "a LoRA is training on this dataset; change it once the run ends".into()));
    }
    state.training.remove_dataset(&id).map_err(training_error)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct DatasetSongs {
    song_ids: Vec<String>,
}

/// Adds library songs with their style and lyrics; decoding and resampling is
/// real work, so it runs off the request threads.
async fn add_training_songs(State(state): State<AppState>, Path(id): Path<String>, Json(input): Json<DatasetSongs>) -> Result<Json<training::Dataset>, (StatusCode, Json<ApiError>)> {
    let mut sources = Vec::new();
    for song_id in &input.song_ids {
        let song = state
            .library
            .get_song(song_id)
            .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
            .ok_or_else(|| api_error(StatusCode::NOT_FOUND, format!("song {song_id} is not in the library")))?;
        refuse_trashed(&song)?;
        let audio = state.library.media_path_for_song(&song).ok_or_else(|| api_error(StatusCode::BAD_REQUEST, format!("{} has no stored audio", song.title)))?;
        sources.push((audio, song.title, song.caption, song.lyrics, song.id));
    }
    let training = state.training.clone();
    tokio::task::spawn_blocking(move || {
        let mut dataset = training.dataset(&id)?;
        for (audio, title, style, lyrics, song_id) in sources {
            dataset = training.add_item(&id, &audio, &title, "", &style, &lyrics, lyrics.trim().is_empty(), &format!("song:{song_id}"))?;
        }
        Ok::<_, anyhow::Error>(dataset)
    })
    .await
    .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
    .map(Json)
    .map_err(training_error)
}

/// Adds audio files from the user's disk; a same-named `.txt` or `.lrc` part
/// is taken as that song's lyrics.
async fn upload_training_files(State(state): State<AppState>, Path(id): Path<String>, mut multipart: Multipart) -> Result<Json<training::Dataset>, (StatusCode, Json<ApiError>)> {
    let folder = UploadFolder::new()?;
    let mut audio = Vec::new();
    let mut texts = std::collections::HashMap::new();
    let mut cues: Vec<(String, Option<String>, Vec<training::CueTrack>)> = Vec::new();
    while let Some(field) = multipart.next_field().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read the upload: {e}")))? {
        // the page sends the path inside what was dropped; its folders name the artist
        let Some(relative) = field.file_name().map(|name| name.replace('\\', "/")) else { continue };
        let name = relative.rsplit('/').next().filter(|name| !name.is_empty()).unwrap_or("song").to_owned();
        let lower = name.to_lowercase();
        let stem = std::path::Path::new(&name).file_stem().and_then(|stem| stem.to_str()).unwrap_or(&name).to_owned();
        if lower.ends_with(".txt") || lower.ends_with(".lrc") {
            let bytes = field.bytes().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read {name}: {e}")))?;
            texts.insert(stem, legacy_text::decode(&bytes));
        } else if lower.ends_with(".cue") {
            let bytes = field.bytes().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read {name}: {e}")))?;
            let (file, tracks) = training::cue_sheet(&bytes);
            cues.push((stem, file, tracks));
        } else if std::path::Path::new(&lower).extension().and_then(|extension| extension.to_str()).is_some_and(audio_pcm::reads_audio) {
            let path = folder.0.join(format!("{}-{name}", audio.len()));
            save_upload(field, &path).await?;
            audio.push((path, stem, name, relative));
        }
    }
    if audio.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, format!("no audio in the upload: {}", audio_pcm::AUDIO_EXTENSIONS.join(", "))));
    }
    let training = state.training.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        let mut dataset = training.dataset(&id)?;
        for (path, stem, name, relative) in audio {
            // an album in one file comes with the cue sheet that cuts it
            let sheet = cues.iter().find(|(cue_stem, file, tracks)| tracks.len() > 1 && (file.as_deref() == Some(name.as_str()) || *cue_stem == stem));
            if let Some((_, _, tracks)) = sheet {
                let album_artist = audio_pcm::tags(&path).artist;
                dataset = training.add_album(&id, &path, tracks, &album_artist, &format!("file:{relative}"))?;
                continue;
            }
            // a text beside the file, else the lyrics the file carries in its own tags
            let lyrics = texts
                .get(&stem)
                .map(|text| training::plain_lyrics(text))
                .filter(|text| !text.trim().is_empty())
                .unwrap_or_else(|| training::plain_lyrics(&audio_pcm::tags(&path).lyrics));
            let (artist, title) = training::identify(&path, &relative);
            dataset = training.add_item(&id, &path, &title, &artist, "", &lyrics, false, &format!("file:{relative}"))?;
        }
        Ok::<_, anyhow::Error>(dataset)
    })
    .await;
    drop(folder);
    outcome.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?.map(Json).map_err(training_error)
}

async fn update_training_item(
    State(state): State<AppState>,
    Path((id, item)): Path<(String, String)>,
    Json(patch): Json<training::ItemPatch>,
) -> Result<Json<training::Dataset>, (StatusCode, Json<ApiError>)> {
    state.training.edit_item(&id, &item, patch).map(Json).map_err(training_error)
}

async fn delete_training_item(State(state): State<AppState>, Path((id, item)): Path<(String, String)>) -> Result<Json<training::Dataset>, (StatusCode, Json<ApiError>)> {
    if state.training.dataset_in_use(&id).await {
        return Err(api_error(StatusCode::CONFLICT, "a LoRA is training on this dataset; change it once the run ends".into()));
    }
    state.training.remove_item(&id, &item).map(Json).map_err(training_error)
}

#[derive(Debug, Deserialize)]
struct StartTraining {
    dataset_id: String,
    #[serde(default)]
    name: String,
    recipe: training::Recipe,
    #[serde(default)]
    trainer_id: Option<String>,
    #[serde(default)]
    base_id: Option<String>,
}

/// Starts a run. It wants the whole card: refused while a song renders, and
/// the writing assistant is let go first.
async fn start_training(State(state): State<AppState>, Json(input): Json<StartTraining>) -> Result<Json<training::Run>, (StatusCode, Json<ApiError>)> {
    card_free_for_training(&state).await.map_err(|reason| api_error(StatusCode::CONFLICT, reason))?;
    start_training_run(&state, &input.dataset_id, &input.name, input.recipe, input.trainer_id.as_deref(), input.base_id.as_deref())
        .await
        .map(Json)
        .map_err(|error| api_error(StatusCode::CONFLICT, error))
}

/// A run of `dataset`, refused while a song renders or where the trainer
/// could not compute on the card.
async fn start_training_run(state: &AppState, dataset: &str, name: &str, recipe: training::Recipe, trainer_id: Option<&str>, base_id: Option<&str>) -> Result<training::Run, String> {
    trainer_ready(state)?;
    let _exclusive = state.engine_use.try_write().map_err(|_| "the engine is in use; start training once it is idle".to_owned())?;
    no_song_rendering(state).await?;
    let models = if base_id.is_some_and(training::Training::own_base_id) {
        if state.own_backbone.read().await.is_none() {
            return Err("Select the paired custom YuE2 generation GGUF in Settings before training.".into());
        }
        selected_engine_models(state).await?
    } else {
        set_engine_models(state).await?
    };
    state
        .training
        .start(Some(engine_bundle_root()), models.backbone, models.companion, vocal_separator(state).await, dataset, name, recipe, trainer_id, base_id, card_hooks(state).await)
        .await
        .map_err(|error| format!("{error:#}"))
}

/// Frees the card for a run and gives it back after: the assistant is stopped,
/// and an engine kept loaded between songs is stopped and started again.
async fn card_hooks(state: &AppState) -> training::CardHooks {
    let keep_loaded = models_kept(state).await;
    let (take_state, back_state) = (state.clone(), state.clone());
    training::CardHooks {
        take: Box::new(move || {
            Box::pin(async move {
                free_the_card_for_the_engine(&take_state).await;
                if keep_loaded {
                    let _restart = take_state.engine_use.write().await;
                    if let Some(engine) = take_state.engine.lock().await.as_mut() {
                        if let Err(error) = tokio::task::block_in_place(|| engine.stop(std::time::Duration::from_secs(10))) {
                            eprintln!("[ERROR] stopping the engine for training: {error}");
                        }
                    }
                }
            })
        }),
        give_back: Box::new(move || {
            Box::pin(async move {
                if keep_loaded {
                    let _restart = back_state.engine_use.write().await;
                    if let Err(error) = restart_engine(&back_state).await {
                        eprintln!("[ERROR] starting the engine after training: {error}");
                    }
                }
            })
        }),
    }
}

/// Refuses work that needs the graphics card while a LoRA trains on it.
/// A song holds the card while it renders; training waits for it.
async fn no_song_rendering(state: &AppState) -> Result<(), String> {
    let rendering = state.jobs.read().await.values().any(|job| matches!(job.status, MusicJobStatus::Queued | MusicJobStatus::Running));
    if rendering {
        return Err("a song is being made; train once it is done".into());
    }
    if score_at_work(state).await {
        return Err("a score is being written; wait for it or cancel it first".into());
    }
    Ok(())
}

/// What keeps the user from starting a training run or training one further:
/// a machine the trainer does not run on, songs being prepared, or a song
/// being made.
async fn card_free_for_training(state: &AppState) -> Result<(), String> {
    trainer_ready(state)?;
    let preparing = state.prepare.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref().is_some_and(|job| !job.finished);
    if preparing {
        return Err("songs are being prepared; train once that is done".into());
    }
    no_song_rendering(state).await
}

/// The Windows HOT-Step trainer has separate CUDA modules from the same pin.
fn trainer_build_for(card: Option<hardware::CudaBuild>, compute: Option<(u32, u32)>, windows: bool) -> Option<hardware::CudaBuild> {
    match card {
        Some(hardware::CudaBuild::Cuda13) => card,
        Some(hardware::CudaBuild::Cuda12) if windows && matches!(compute, Some((7, 5..) | (8..=9, _) | (12, 0))) => card,
        _ => None,
    }
}

fn trainer_cuda_build() -> Option<hardware::CudaBuild> {
    let detected = hardware::hardware();
    trainer_build_for(detected.card_cuda, detected.compute_capability, cfg!(windows))
}

fn trainer_card_refusal() -> Option<String> {
    if trainer_cuda_build().is_some() {
        return None;
    }
    match hardware::hardware().card_cuda {
        Some(hardware::CudaBuild::Cuda12) if cfg!(windows) => Some("the HOT-Step trainer needs Turing (compute 7.5) or newer".into()),
        Some(hardware::CudaBuild::Cuda12) => Some(format!(
            "training needs NVIDIA driver {} or newer: the trainer is a CUDA 13 build, and this card or its driver runs CUDA 12 only",
            hardware::CUDA13_DRIVER
        )),
        _ => Some(TRAINING_NEEDS_CUDA.into()),
    }
}

fn trainer_card_needs() -> Option<&'static str> {
    if trainer_cuda_build().is_some() {
        return None;
    }
    match hardware::hardware().card_cuda {
        Some(hardware::CudaBuild::Cuda12) if cfg!(windows) => Some("architecture"),
        Some(hardware::CudaBuild::Cuda12) => Some("driver"),
        _ => Some("nvidia"),
    }
}

fn trainer_cublas_missing(state: &AppState) -> bool {
    cfg!(windows) && !state.engine_runtime.missing(trainer_cuda_build()).is_empty()
}

fn trainer_runtime_missing(state: &AppState) -> bool {
    trainer_cublas_missing(state) || (trainer_cuda_build() == Some(hardware::CudaBuild::Cuda12)
        && !state.training.downloader().is_installed(training::cuda12_backend()))
}

/// Refuses a run the trainer could not compute on the card.
fn trainer_ready(state: &AppState) -> Result<(), String> {
    if let Some(refusal) = trainer_card_refusal() {
        return Err(refusal);
    }
    if trainer_runtime_missing(state) {
        return Err("the training runtime is not downloaded yet; download the training pack".into());
    }
    Ok(())
}

const TRAINING_NEEDS_CUDA: &str = "training runs on an NVIDIA card with CUDA only, and this machine has none";

#[test]
fn hotstep_trainer_uses_cuda12_on_eligible_windows_cards_only() {
    use hardware::CudaBuild::{Cuda12, Cuda13};
    assert_eq!(trainer_build_for(hardware::cuda_build((8, 9), 566), Some((8, 9)), true), Some(Cuda12));
    assert_eq!(trainer_build_for(Some(Cuda12), Some((7, 5)), true), Some(Cuda12));
    assert_eq!(trainer_build_for(Some(Cuda12), Some((7, 0)), true), None);
    assert_eq!(trainer_build_for(Some(Cuda12), Some((12, 1)), true), None);
    assert_eq!(trainer_build_for(Some(Cuda12), Some((8, 9)), false), None);
    assert_eq!(trainer_build_for(hardware::cuda_build((8, 9), 590), Some((8, 9)), true), Some(Cuda13));
    assert_eq!(trainer_build_for(None, None, true), None);
}

async fn card_free_of_training(state: &AppState, what: &str) -> Result<(), (StatusCode, Json<ApiError>)> {
    if state.training.active_run().await.is_some() {
        return Err(card_busy_training(what));
    }
    evict_kept_models(state, &format!("to {what}")).await;
    Ok(())
}

fn card_busy_training(what: &str) -> (StatusCode, Json<ApiError>) {
    typed_coded_error(StatusCode::CONFLICT, "card_busy_training", format!("a LoRA is training on the card; {what} once it finishes"))
}

#[derive(Deserialize)]
struct ContinueTraining {
    /// The steps the run is to reach in all.
    steps: u32,
}

/// Trains a finished or stopped run further from its latest checkpoint.
async fn continue_training(State(state): State<AppState>, Path(id): Path<String>, Json(input): Json<ContinueTraining>) -> Result<Json<training::Run>, (StatusCode, Json<ApiError>)> {
    let _exclusive = state.engine_use.try_write().map_err(|_| api_error(StatusCode::CONFLICT, "the engine is in use; continue training once it is idle".into()))?;
    card_free_for_training(&state).await.map_err(|reason| api_error(StatusCode::CONFLICT, reason))?;
    let companion = set_engine_models(&state).await.map_err(|reason| api_error(StatusCode::CONFLICT, reason))?.companion;
    state
        .training
        .continue_run(Some(engine_bundle_root()), companion, &id, input.steps, card_hooks(&state).await)
        .await
        .map(Json)
        .map_err(|error| api_error(StatusCode::CONFLICT, format!("{error:#}")))
}

async fn cancel_training(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    state.training.cancel(&id).await.map_err(training_error)?;
    Ok(Json(serde_json::json!({ "cancelled": true })))
}

async fn delete_training_run(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode, (StatusCode, Json<ApiError>)> {
    state.training.remove_run(&id).await.map_err(training_error)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct InstallCheckpoint {
    #[serde(default)]
    name: Option<String>,
}

/// Adds a checkpoint to the adapter library, where the create page finds it.
async fn install_training_checkpoint(
    State(state): State<AppState>,
    Path((id, step)): Path<(String, u32)>,
    Json(input): Json<InstallCheckpoint>,
) -> Result<Json<adapters::AdapterMeta>, (StatusCode, Json<ApiError>)> {
    let run = state.training.run(&id).map_err(training_error)?;
    let checkpoint = state
        .training
        .checkpoints(&id)
        .into_iter()
        .find(|checkpoint| checkpoint.step == step)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, format!("the run has no checkpoint at step {step}")))?;
    let name = input.name.filter(|name| !name.trim().is_empty()).unwrap_or_else(|| format!("{} · {step}", run.name));
    let trigger = Some(run.trigger.clone());
    let meta = state
        .adapters
        .import_trained(&name, trigger, None, &checkpoint.files, adapters::Origin::Trained { run: id.clone(), step, training_base: run.training_base.clone() })
        .map_err(training_error)?;
    state.training.mark_installed(&id, step).map_err(training_error)?;
    Ok(Json(meta))
}

async fn read_stems(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let songs = state.library.list_songs().map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    let in_library: Vec<Value> = songs
        .iter()
        .filter(|song| derived_from(song) == Some((id.as_str(), "stems")))
        .map(|song| serde_json::json!({ "stem": song.metadata.pointer("/derived/settings/stem"), "song_id": song.id, "title": song.title }))
        .collect();
    Ok(Json(serde_json::json!({
        "song_id": id,
        "stems": stems_on_disk(&state, &id),
        "library_songs": in_library,
        "run": with_elapsed(serde_json::to_value(state.separation_run.read().await.clone()).unwrap_or(Value::Null)),
    })))
}

async fn read_stem_audio(
    State(state): State<AppState>,
    Path((id, stem)): Path<(String, String)>,
    request: Request,
) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    if !separation::STEMS.contains(&stem.as_str()) && !separation::ROFORMER_STEMS.contains(&stem.as_str()) {
        return Err(api_error(StatusCode::BAD_REQUEST, format!("unknown stem {stem}")));
    }
    let path = stem_path(&state, &id, &stem);
    let exists = tokio::fs::try_exists(&path)
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("read stem audio: {error}")))?;
    if !exists {
        return Err(api_error(StatusCode::NOT_FOUND, "this track has no such stem yet".into()));
    }
    Ok(serve_audio_file(&path, request).await)
}

/// Runs the selected separator and writes the requested stems.
#[allow(clippy::too_many_arguments)]
fn separate_song_audio(
    state: &AppState, song_id: &str, audio_path: &std::path::Path, engine: separation::Engine,
    runtime: lyrics_sync::OnnxFlavour, roformer_gpu: bool, wanted: &[String], cancelled: &(impl Fn() -> bool + Sync),
) -> anyhow::Result<(Vec<String>, bool)> {
    anyhow::ensure!(!cancelled(), "Separation cancelled.");
    let audio = audio_pcm::decode_stereo_44k(audio_path)?;
    if engine == separation::Engine::Roformer {
        let (vocals, instrumental) = state.separator.separate_roformer(&audio, roformer_gpu)?;
        anyhow::ensure!(!cancelled(), "Separation cancelled.");
        let mut written = Vec::new();
        for (name, samples) in [("vocals", vocals), ("instrumental", instrumental)] {
            if wanted.iter().any(|stem| stem == name) {
                separation::write_wav_stereo(&stem_path(state, song_id, name), &samples)?;
                written.push(name.to_string());
            }
        }
        return Ok((written, roformer_gpu));
    }
    let separated = separation::separate_htdemucs(&state.acpp, &state.separator.model_path(), &audio, separation_build(runtime)?, cancelled)?;
    anyhow::ensure!(!cancelled(), "Separation cancelled.");
    let mut written = Vec::new();
    let ran_on_gpu = separated.used_gpu;
    for stem in separated.stems {
        if !wanted.iter().any(|name| name == stem.name) {
            continue;
        }
        let path = stem_path(state, song_id, stem.name);
        separation::write_wav_stereo(&path, &stem.samples)?;
        written.push(stem.name.to_string());
    }
    Ok((written, ran_on_gpu))
}

#[derive(Deserialize)]
struct SeparateTrackRequest {
    engine: Option<separation::Engine>,
}

/// Separates one track into stems, optionally choosing an engine for this run.
async fn start_separation(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Option<Json<SeparateTrackRequest>>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let song = state
        .library
        .get_song(&id)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    refuse_trashed(&song)?;
    // a stem is a part of a song already: the song it came from is what is separated
    if song.metadata["derived"]["tool"].as_str() == Some("stems") {
        return Err(api_error(StatusCode::CONFLICT, "this track is a stem, a part of a song already; separate the song it came from".into()));
    }
    card_free_of_training(&state, "separate tracks").await?;
    let separation_guard = state.rvc_quick.separation.clone().try_lock_owned().map_err(|_| {
        api_error(StatusCode::CONFLICT, "a track is already being separated".into())
    })?;
    if state.separation_run.read().await.as_ref().is_some_and(|run| !run.done) {
        return Err(api_error(StatusCode::CONFLICT, "a track is already being separated".into()));
    }
    let mut config = state.separation_config.read().await.clone();
    if let Some(engine) = request.and_then(|Json(request)| request.engine) {
        config.engine = engine;
        config.stems = engine_stems(engine).iter().map(|stem| (*stem).into()).collect();
    }
    let wanted_runtime = config.runtime;
    let engine = config.engine;
    // audio.cpp's server of the chosen device is HT-Demucs's; Mel-Band RoFormer runs its own engine
    let build = separation_build(wanted_runtime);
    if engine == separation::Engine::Htdemucs {
        if let Err(error) = &build {
            return Err(api_error(StatusCode::BAD_REQUEST, format!("{error:#}")));
        }
    }
    let roformer_gpu = roformer_on_card(&state, wanted_runtime);
    if engine == separation::Engine::Roformer && !state.separator.roformer_installed(roformer_gpu) {
        return Err(api_error(StatusCode::BAD_REQUEST, "Mel-Band RoFormer is not installed yet: Settings - Models - Stems".into()));
    }
    if engine == separation::Engine::Htdemucs && !htdemucs_installed(&state, wanted_runtime) {
        return Err(api_error(StatusCode::BAD_REQUEST, "HT-Demucs is not installed yet: Settings - Models - Stems".into()));
    }
    let audio_path = state
        .library
        .media_path_for_song(&song)
        .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "this track has no stored audio".into()))?;

    {
        let mut run = state.separation_run.write().await;
        if run.as_ref().is_some_and(|run| !run.done) {
            return Err(api_error(StatusCode::CONFLICT, "a track is already being separated".into()));
        }
        state.separation_stop.store(false, std::sync::atomic::Ordering::Relaxed);
        *run = Some(SeparationRun::queued(&id));
    }

    let wanted = config.stems.clone();
    let background = state.clone();
    let song_id = id.clone();
    tokio::task::spawn_blocking(move || {
        let stop = || background.separation_stop.load(std::sync::atomic::Ordering::Relaxed);
        if let Some(run) = background.separation_run.blocking_write().as_mut() {
            run.stage = "separating";
        }
        let outcome = separate_song_audio(&background, &song_id, &audio_path, engine, wanted_runtime, roformer_gpu, &wanted, &stop);
        let stopped = stop();
        let _guard = separation_guard;
        // still on this thread: the stems are hundreds of megabytes to copy
        let model = if engine == separation::Engine::Roformer { "Mel-Band RoFormer" } else { "HT-Demucs" };
        let library = outcome.as_ref().ok().map(|(stems, _)| stems_into_library(&background.library, &song_id, stems, model));

        let handle = tokio::runtime::Handle::current();
        handle.spawn(async move {
            match &outcome {
                Ok(_) => work_ended(&background, "stems", Ok(()), false),
                Err(error) => work_ended(&background, "stems", Err(&format!("{error:#}")), stopped),
            }
            if let Some(run) = background.separation_run.write().await.as_mut() {
                run.finish(outcome, library, stopped);
            }
        });
    });

    Ok(Json(serde_json::json!({ "started": true, "song_id": id })))
}

/// Stops the separation of this song at work.
async fn cancel_separation(State(control): State<SeparationControl>, Path(id): Path<String>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if !SeparationRun::stoppable(&*control.run.read().await, &id) {
        return Err(typed_coded_error(StatusCode::CONFLICT, "no_separation_running", "this song is not being separated"));
    }
    control.stop.store(true, std::sync::atomic::Ordering::Relaxed);
    Ok(Json(serde_json::json!({ "cancelled": true, "song_id": id })))
}

/// The two things a stop of the separation reads and sets.
#[derive(Clone)]
struct SeparationControl {
    run: Arc<RwLock<Option<SeparationRun>>>,
    stop: Arc<std::sync::atomic::AtomicBool>,
}

impl axum::extract::FromRef<AppState> for SeparationControl {
    fn from_ref(state: &AppState) -> Self {
        Self { run: state.separation_run.clone(), stop: state.separation_stop.clone() }
    }
}


/// One restoration with Apollo, at work or the last one, as the interface sees it.
#[derive(Debug, Clone, Serialize)]
struct RestoreRun {
    /// The library track restored; none for a recording from this computer.
    song_id: Option<String>,
    title: String,
    /// restoring, done, stopped
    stage: &'static str,
    /// When the run began, in milliseconds since the Unix epoch.
    started_ms: u64,
    done: bool,
    error: Option<String>,
    /// Whether the graphics card did the work, once the run is over.
    used_gpu: Option<bool>,
    /// The library track the restored audio became.
    library_song: Option<String>,
}

/// What is restored: a library track, or a recording on this computer (`sent` when it came with the request and is
/// the studio's to remove).
enum RestoreSource {
    Song(library::Song, PathBuf),
    File { title: String, path: PathBuf, sent: bool },
}

impl RestoreSource {
    fn audio(&self) -> &std::path::Path {
        match self {
            RestoreSource::Song(_, path) | RestoreSource::File { path, .. } => path,
        }
    }
}

#[derive(Debug, Deserialize)]
struct RestoreRequest {
    /// A library track: the restored one goes into the library beside it.
    #[serde(default)]
    song_id: Option<String>,
    /// Or an audio file on this computer.
    #[serde(default)]
    path: Option<String>,
    /// Or a recording sent with the request, as the window sends a chosen file.
    #[serde(default)]
    audio_base64: Option<String>,
    #[serde(default)]
    audio_format: Option<String>,
    #[serde(default)]
    audio_name: Option<String>,
}

/// The download Apollo's restoration waits for: the model comes first and its finished record stays; the server
/// downloading after it is the one to show.
async fn restore_download(state: &AppState) -> Option<downloads::DownloadProgress> {
    match (state.separator.downloader().active_for("restore").await, acpp_download(&state, "restore").await) {
        (Some(model), Some(server)) if model.done && !server.done => Some(server),
        (model, server) => model.or(server),
    }
}

/// The microphones, the level the recording hears, how long it has run and whether it reached its limit.
async fn mic_state() -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    tokio::task::spawn_blocking(|| {
        let devices = mic::input_devices();
        let status = mic::status().map_err(|error| mic_refusal(StatusCode::INTERNAL_SERVER_ERROR, error.code, error.detail))?;
        let recording = status.elapsed.is_some();
        let mut response = serde_json::json!({
            "devices": devices,
            "recording": recording,
            "seconds": status.elapsed.map(|since| since.as_secs_f64()),
            "level": if recording { mic::level() } else { 0.0 },
            "full": status.full,
        });
        if let Some(error) = status.error {
            response["code"] = Value::from(error.code);
            response["error"] = Value::from(error.detail);
        }
        Ok(Json(response))
    }).await.map_err(|error| mic_refusal(StatusCode::INTERNAL_SERVER_ERROR, "unavailable", error.to_string()))?
}

/// A refusal of the microphone: a code the window words in the person's language, and the system's words.
fn mic_refusal(status: StatusCode, code: &str, detail: impl Into<String>) -> (StatusCode, Json<Value>) {
    coded_error(status, code, detail)
}

/// The longest take the microphone records when the window names none, and the most it may name.
const MIC_LIMIT_SECONDS: f64 = 600.0;

#[derive(Deserialize, Default)]
struct MicStart {
    device: Option<String>,
    /// Seconds after which the take keeps what it has; at most ten minutes.
    limit_seconds: Option<f64>,
    min_seconds: Option<f64>,
}

impl MicStart {
    fn lock_take_minimum() -> Result<std::sync::MutexGuard<'static, Option<f64>>, (StatusCode, Json<Value>)> {
        // Keep the minimum and the shared WAV paired with the recorder across start and stop.
        static TAKE_MINIMUM: std::sync::Mutex<Option<f64>> = std::sync::Mutex::new(None);
        TAKE_MINIMUM.lock().map_err(|error| mic_refusal(StatusCode::INTERNAL_SERVER_ERROR, "unavailable", error.to_string()))
    }

    fn record(self, path: &std::path::Path) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
        let device = self.device.filter(|device| !device.trim().is_empty());
        let limit = Some(self.limit_seconds.unwrap_or(MIC_LIMIT_SECONDS).clamp(1.0, MIC_LIMIT_SECONDS));
        let mut take_minimum = Self::lock_take_minimum()?;
        mic::start(path, device, limit)
            .map_err(|refusal| mic_refusal(StatusCode::CONFLICT, refusal.code, refusal.detail))?;
        *take_minimum = self.min_seconds;
        Ok(Json(serde_json::json!({ "recording": true, "limit_seconds": limit })))
    }
}

fn mic_take_path(library: &library::Library) -> PathBuf {
    library.media_dir().join(format!("recording-{}.wav", uuid::Uuid::now_v7()))
}

async fn require_host_mic_start(
    request: Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let headers = request.headers();
    if headers.contains_key(mcp::AGENT_HEADER) {
        return mic_refusal(StatusCode::FORBIDDEN, "person_only", "The microphone is the person's: only their button turns it on.").into_response();
    }
    // The network guard also treats a loopback reverse proxy as remote when it forwards any of these headers.
    let forwarded = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip", "cf-connecting-ip"];
    let loopback = request.extensions().get::<ConnectInfo<SocketAddr>>().is_some_and(|ConnectInfo(peer)| peer.ip().is_loopback());
    if !loopback || forwarded.iter().any(|name| headers.contains_key(*name)) {
        return mic_refusal(StatusCode::FORBIDDEN, "mic_host_only", "The microphone can only be started on the studio's own computer.").into_response();
    }
    next.run(request).await
}

/// Starts recording from the microphone on the host computer.
async fn mic_start(State(state): State<AppState>, body: Option<Json<MicStart>>) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let body = body.map(|Json(body)| body).unwrap_or_default();
    let path = mic_take_path(&state.library);
    tokio::task::spawn_blocking(move || body.record(&path))
        .await
        .map_err(|error| mic_refusal(StatusCode::INTERNAL_SERVER_ERROR, "unavailable", error.to_string()))?
}

#[derive(Deserialize, Default)]
struct MicStop {
    /// The library song's name, in the person's language, given by the place that records.
    title: Option<String>,
    /// Drops the take: a cancelled countdown, or a take to record again.
    #[serde(default)]
    discard: bool,
    /// A take shorter than this is dropped with `too_short`.
    min_seconds: Option<f64>,
}

/// Stops recording and keeps the take as a library song, which every tool takes from there.
async fn mic_stop(State(state): State<AppState>, headers: axum::http::HeaderMap, body: Option<Json<MicStop>>) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    if headers.contains_key(mcp::AGENT_HEADER) {
        return Err(mic_refusal(StatusCode::FORBIDDEN, "person_only", "The microphone is the person's: only their button turns it off."));
    }
    let body = body.map(|Json(body)| body).unwrap_or_default();
    tokio::task::spawn_blocking(move || body.finish(&state.library))
        .await
        .map_err(|error| mic_refusal(StatusCode::INTERNAL_SERVER_ERROR, "unavailable", error.to_string()))?
}

impl MicStop {
    fn finish(self, library: &library::Library) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
        let mut take_minimum = MicStart::lock_take_minimum()?;
        let path = mic::stop().map_err(|error| {
            let status = if error.code == "not_recording" { StatusCode::CONFLICT } else { StatusCode::INTERNAL_SERVER_ERROR };
            mic_refusal(status, error.code, error.detail)
        })?;
        let started_minimum = take_minimum.take();
        if self.discard {
            let _ = std::fs::remove_file(&path);
            return Ok(Json(serde_json::json!({ "discarded": true })));
        }
        let (peak, seconds) = mic::measure(&path).map_err(|error| mic_refusal(StatusCode::INTERNAL_SERVER_ERROR, "unavailable", error))?;
        if peak < mic::SILENT_PEAK {
            let _ = std::fs::remove_file(&path);
            return Err(mic_refusal(StatusCode::BAD_REQUEST, "silent", "The recording is silent: the microphone is muted or closed to the studio in the system's privacy settings."));
        }
        if let Some(minimum) = started_minimum.or(self.min_seconds).filter(|minimum| seconds < *minimum) {
            let _ = std::fs::remove_file(&path);
            let (status, Json(mut refusal)) = mic_refusal(StatusCode::BAD_REQUEST, "too_short", format!("The recording is {seconds:.1} s, shorter than the {minimum:.0} s needed."));
            refusal["min_seconds"] = Value::from(minimum);
            return Err((status, Json(refusal)));
        }
        let import_failed = |error: anyhow::Error| coded_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "recording_import_failed",
            format!("Could not import the recording: {error:#}. The WAV was kept at {}.", path.display()),
        );
        let audio = std::fs::read(&path).context("read the finalized WAV").map_err(&import_failed)?;
        let title = self.title.map(|title| title.trim().to_string()).filter(|title| !title.is_empty()).unwrap_or_else(|| "Voice recording".into());
        let song = library.import_audio_song(library::AudioImportInput {
            title,
            caption: String::new(),
            lyrics: String::new(),
            metadata: serde_json::json!({ "duration_seconds": seconds, "recorded": true }),
            generation_settings: Value::Null,
            engine_id: "mic".into(),
            profile_id: None,
            source: "mic".into(),
            audio_extension: "wav".into(),
            audio,
        }).map_err(import_failed)?.song;
        if let Err(error) = std::fs::remove_file(&path) {
            studio_log!("[ERROR] could not remove imported recording {}: {error}", path.display());
        }
        Ok(Json(serde_json::json!({ "song_id": song.id, "title": song.title, "seconds": seconds, "peak": peak })))
    }
}

/// Restoring after compression: the model, the server it runs in (the restoration's device), what is still to
/// download, the download and the run.
async fn restore_status(State(state): State<AppState>) -> Json<Value> {
    let build = tool_build(&state, "restore").await;
    let model_installed = state.separator.restore_installed();
    let server_installed = build.as_ref().is_ok_and(|build| state.acpp.installed(*build));
    let missing_bytes = (if model_installed { 0 } else { restore::model().bytes }) + build.as_ref().map(|build| acpp_missing_bytes(&state, *build)).unwrap_or(0);
    Json(serde_json::json!({
        "model": {
            "id": restore::model().id,
            "label": restore::model().label,
            "bytes": restore::model().bytes,
            "note": restore::model().note,
            "installed": model_installed,
        },
        "runtime_installed": server_installed,
        "ready": model_installed && server_installed,
        "missing_bytes": missing_bytes,
        "error": build.err().map(|error| error.to_string()),
        "download": restore_download(&state).await,
        "run": state.restore_run.read().await.clone(),
    }))
}

/// Restoring after compression on the models page: audio.cpp's server of the restoration's device and Apollo's weights.
async fn restore_runtime(State(state): State<AppState>) -> Json<Value> {
    let build = tool_build(&state, "restore").await;
    let server: Vec<&'static downloads::Asset> = build.as_ref().map(|build| acpp::assets(*build)).unwrap_or_default();
    let mut assets: Vec<Value> = server
        .iter()
        .map(|asset| serde_json::json!({ "id": asset.id, "label": asset.label, "bytes": asset.bytes, "note": asset.note, "installed": state.acpp.downloader().is_installed(asset), "kind": "runtime" }))
        .collect();
    let model_installed = state.separator.restore_installed();
    assets.push(serde_json::json!({ "id": restore::model().id, "label": restore::model().label, "bytes": restore::model().bytes, "note": restore::model().note, "installed": model_installed, "kind": "model" }));
    let server_progress = set_progress(state.acpp.downloader(), &server);
    let server_installed = build.as_ref().is_ok_and(|build| state.acpp.installed(*build));
    Json(serde_json::json!({
        "assets": assets,
        "set": {
            "bytes": server_progress["bytes"],
            "installed_bytes": server_progress["installed_bytes"],
            "ready": server_installed && model_installed,
            "files": server.len(),
        },
        "error": build.err().map(|error| error.to_string()),
        "active_download": restore_download(&state).await,
        "chosen_model": restore::model().id,
    }))
}

/// Downloads Apollo and audio.cpp's server of the restoration's device, whichever is missing.
async fn install_restore(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let build = tool_build(&state, "restore").await.map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
    let model: Vec<&'static downloads::Asset> = if state.separator.restore_installed() { Vec::new() } else { vec![restore::model()] };
    if model.is_empty() && state.acpp.installed(build) {
        return Ok(Json(serde_json::json!({ "installed": true })));
    }
    let background = state.clone();
    tokio::spawn(async move {
        if let Err(error) = background.separator.downloader().install_all("restore", &model).await {
            studio_log!("[ERROR] Apollo could not be downloaded: {error:#}");
            return;
        }
        if let Err(error) = install_acpp(&background, build, "restore").await {
            studio_log!("[ERROR] audio.cpp's server could not be installed for Apollo: {error:#}");
        }
    });
    Ok(Json(serde_json::json!({ "started": true })))
}

/// Deletes Apollo's weights; the restored tracks stay in the library.
async fn remove_restore_model(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if state.restore_run.read().await.as_ref().is_some_and(|run| !run.done) {
        return Err(api_error(StatusCode::CONFLICT, "a track is being restored".into()));
    }
    let freed = state.separator.downloader().remove(restore::model()).map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?;
    Ok(Json(serde_json::json!({ "freed_bytes": freed })))
}

/// Stops the restoration at work, or the download for it.
async fn cancel_restore(State(state): State<AppState>) -> Json<Value> {
    state.restore_stop.store(true, std::sync::atomic::Ordering::Relaxed);
    state.separator.downloader().cancel_for("restore").await;
    cancel_acpp_download(&state, "restore").await;
    Json(serde_json::json!({ "cancelled": true }))
}

/// Restores a library track or a recording with Apollo, in the background: the result becomes a new library track
/// beside it. Restoring a track again replaces the track its last restoration made.
async fn start_restore(State(state): State<AppState>, Json(request): Json<RestoreRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    card_free_of_training(&state, "restore tracks").await?;
    // held from the check to the start, so a second request in between finds this one running
    let mut slot = state.restore_run.write().await;
    if slot.as_ref().is_some_and(|run| !run.done) {
        return Err(api_error(StatusCode::CONFLICT, "a track is already being restored".into()));
    }
    let build = tool_build(&state, "restore").await.map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
    if let Some(why) = restore::not_ready(state.separator.restore_installed(), state.acpp.installed(build)) {
        return Err(api_error(StatusCode::BAD_REQUEST, why.into()));
    }
    let named = |value: Option<String>| value.map(|value| value.trim().to_string()).filter(|value| !value.is_empty());
    let source = match (named(request.song_id), named(request.path), request.audio_base64) {
        (Some(id), _, _) => {
            let song = state.library.get_song(&id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?.ok_or_else(|| api_error(StatusCode::NOT_FOUND, format!("Song {id} not found")))?;
            refuse_trashed(&song)?;
            if derived_from(&song).is_some_and(|(_, tool)| tool == "restore") {
                return Err(api_error(StatusCode::CONFLICT, "this track is restored already; restore the track it came from".into()));
            }
            let audio = state.library.media_path_for_song(&song).ok_or_else(|| api_error(StatusCode::BAD_REQUEST, format!("{} has no stored audio", song.title)))?;
            RestoreSource::Song(song, audio)
        }
        (None, Some(path), _) => {
            let path = PathBuf::from(path);
            if !path.is_file() {
                return Err(api_error(StatusCode::BAD_REQUEST, format!("no audio file at {}", path.display())));
            }
            let title = path.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
            RestoreSource::File { title, path, sent: false }
        }
        (None, None, Some(encoded)) => {
            use base64::Engine as _;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("the recording is not base64: {error}")))?;
            let extension: String = request.audio_format.as_deref().unwrap_or("wav").chars().filter(char::is_ascii_alphanumeric).take(8).collect();
            let path = std::env::temp_dir().join(format!("yue2-restore-{}.{}", uuid::Uuid::now_v7().simple(), if extension.is_empty() { "wav" } else { &extension }));
            std::fs::write(&path, bytes).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("could not keep the recording: {error}")))?;
            let name = named(request.audio_name).unwrap_or_else(|| "recording".into());
            let title = std::path::Path::new(&name).file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or(name);
            RestoreSource::File { title, path, sent: true }
        }
        _ => return Err(api_error(StatusCode::BAD_REQUEST, "song_id, path or audio_base64 is required".into())),
    };
    let (song_id, title) = match &source {
        RestoreSource::Song(song, _) => (Some(song.id.clone()), song.title.clone()),
        RestoreSource::File { title, .. } => (None, title.clone()),
    };
    state.restore_stop.store(false, std::sync::atomic::Ordering::Relaxed);
    *slot = Some(RestoreRun { song_id: song_id.clone(), title, stage: "restoring", started_ms: unix_millis(), done: false, error: None, used_gpu: None, library_song: None });
    drop(slot);

    let background = state.clone();
    let model = state.separator.restore_model_path();
    let acpp = state.acpp.clone();
    tokio::task::spawn_blocking(move || {
        let stop = || background.restore_stop.load(std::sync::atomic::Ordering::Relaxed);
        let outcome = restore_track(&background, &acpp, build, &model, &source, &stop);
        if let RestoreSource::File { path, sent: true, .. } = &source {
            if let Err(error) = std::fs::remove_file(path) {
                studio_log!("[ERROR] could not remove the recording {}: {error}", path.display());
            }
        }
        let stopped = stop();
        let handle = tokio::runtime::Handle::current();
        handle.spawn(async move {
            match &outcome {
                Ok(_) => work_ended(&background, "restore", Ok(()), false),
                Err(error) => work_ended(&background, "restore", Err(&format!("{error:#}")), stopped),
            }
            if let Some(run) = background.restore_run.write().await.as_mut() {
                run.done = true;
                match outcome {
                    Ok((song, problem)) => {
                        run.stage = "done";
                        run.used_gpu = Some(acpp::on_card(build));
                        run.library_song = Some(song);
                        run.error = problem;
                    }
                    Err(_) if stopped => run.stage = "stopped",
                    Err(error) => run.error = Some(format!("{error:#}")),
                }
            }
        });
    });

    Ok(Json(serde_json::json!({ "started": true, "song_id": song_id })))
}

/// Restores `source` with Apollo on audio.cpp's server of `build`: the audio goes to it as a 44.1 kHz WAV in its own
/// channels, and what comes back goes into the library. The new track's id, and what could not be cleaned up.
fn restore_track(
    state: &AppState,
    acpp: &acpp::Acpp,
    build: acpp_server::asset::Build,
    model: &std::path::Path,
    source: &RestoreSource,
    stop: &(dyn Fn() -> bool + Sync),
) -> anyhow::Result<(String, Option<String>)> {
    let planes = audio_pcm::decode_44k(source.audio())?;
    let channels = u16::try_from(planes.len()).context("too many channels")?;
    let work = tempfile::tempdir()?;
    let input = work.path().join("input.wav");
    audio_pcm::write_wav_planes_f32(&input, restore::SAMPLE_RATE, &planes)?;
    drop(planes);
    let restored = restore::restore(&input, channels, |request| acpp::run(acpp, build, restore::entry(model), request, stop))?;
    let output = work.path().join("restored.wav");
    audio_pcm::write_wav24_interleaved(&output, restore::SAMPLE_RATE, restored.channels, &restored.samples)?;
    let audio = std::fs::read(&output).with_context(|| format!("read {}", output.display()))?;
    restored_into_library(state, source, audio)
}

/// The restored audio as a library track: a track's restoration wears its title marked, its words and its cover, and
/// replaces the one its last restoration made; a recording's is a new track named after the file.
fn restored_into_library(state: &AppState, source: &RestoreSource, audio: Vec<u8>) -> anyhow::Result<(String, Option<String>)> {
    let duration = library::audio_duration_seconds(&audio, "wav", None);
    let settings = serde_json::json!({ "model": restore::model().label });
    let (title, caption, lyrics, derived) = match source {
        RestoreSource::Song(original, _) => (restore::restored_title(&original.title), original.caption.clone(), original.lyrics.clone(), derivation(original, "restore", settings)),
        RestoreSource::File { title, .. } => (restore::restored_title(title), String::new(), String::new(), serde_json::json!({ "from_file": title, "tool": "restore", "settings": settings })),
    };
    let song = state
        .library
        .import_audio_song(library::AudioImportInput {
            title,
            caption,
            lyrics,
            metadata: serde_json::json!({ "derived": derived, "duration_seconds": duration }),
            generation_settings: Value::Null,
            engine_id: "restore".into(),
            profile_id: None,
            source: "restore".into(),
            audio_extension: "wav".into(),
            audio,
        })?
        .song;
    let RestoreSource::Song(original, _) = source else {
        return Ok((song.id, None));
    };
    cover_like(state, original, &song.id)?;
    let replaced: Vec<library::Song> = state.library.list_songs()?.into_iter().filter(|old| old.id != song.id && derived_from(old) == Some((original.id.as_str(), "restore"))).collect();
    let kept = remove_replaced_tracks(&state.library, &replaced)?;
    let problem = (!kept.is_empty()).then(|| format!("the restored track is in the library, but files of the earlier one could not be removed: {}", kept.join("; ")));
    Ok((song.id, problem))
}


/// Draws a cover for a finished track, if the studio was told to.
///
/// The same pieces the cover window uses: the default template, filled in from
/// this track, and the image model chosen on the provider page. Nothing happens
/// without a key, without a model, or when the user turned this off - and a
/// failure is written to the log rather than shown as a broken track.
/// Draws the cover for one track now, and says what went wrong if it did not.
async fn draw_cover_now(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if let Some(song) = state.library.get_song(&id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")))? {
        refuse_trashed(&song)?;
    }
    match draw_cover(&state, &id).await {
        Ok(()) => {
            work_ended(&state, "cover", Ok(()), false);
            Ok(Json(serde_json::json!({ "drawn": true })))
        }
        Err(error) => {
            work_ended(&state, "cover", Err(&format!("{error:#}")), false);
            Err(api_error(StatusCode::BAD_GATEWAY, error.to_string()))
        }
    }
}


/// Times the lyrics of a finished track, if karaoke is switched on.
///
/// The switch said "on" and nothing happened: the timings were only ever made
/// by the button in the track menu. A track arrives with its words already
/// known, so this is the moment to time them.

/// One background piece of work on a finished track.
#[derive(Debug, Clone, Serialize)]
struct Activity {
    song_id: String,
    title: String,
    /// "cover" or "karaoke".
    kind: &'static str,
    /// "running", "done" or "failed".
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
}

/// Notes what is happening, keeping only the recent past.
async fn note_activity(
    activity: &RwLock<Vec<Activity>>,
    song_id: &str,
    title: &str,
    kind: &'static str,
    phase: &'static str,
    detail: Option<String>,
    code: Option<&'static str>,
) {
    let mut activity = activity.write().await;
    if let Some(existing) = activity.iter_mut().find(|entry| entry.song_id == song_id && entry.kind == kind) {
        existing.state = phase;
        existing.detail = detail;
        existing.code = code;
        existing.title = title.to_string();
    } else {
        activity.push(Activity {
            song_id: song_id.to_string(),
            title: title.to_string(),
            kind,
            state: phase,
            detail,
            code,
        });
    }
    let overflow = activity.len().saturating_sub(20);
    if overflow > 0 {
        activity.drain(..overflow);
    }
}

/// A piece of work other than a song, finished, for the hub's counters (CONTRACT, Counters): `<kind>_done`,
/// `<kind>_cancelled`, or `<kind>_failed` with its reason.
fn work_ended(state: &AppState, kind: &str, ended: Result<(), &str>, cancelled: bool) {
    if let Some(hub) = &state.hub {
        count_work_ended(hub, kind, ended, cancelled);
    }
}

fn count_work_ended(hub: &studio_hub_client::Hub, kind: &str, ended: Result<(), &str>, cancelled: bool) {
    match ended {
        Ok(()) => hub.count(&format!("{kind}_done"), 1),
        Err(_) if cancelled => hub.count(&format!("{kind}_cancelled"), 1),
        Err(reason) => {
            hub.count(&format!("{kind}_failed"), 1);
            hub.failed(kind, reason);
        }
    }
}

async fn read_activity(State(state): State<AppState>) -> Json<Value> {
    Json(serde_json::json!({ "activity": state.activity.read().await.clone() }))
}

/// Downloads whatever the chosen local recogniser is missing, then waits for it.
///
/// Choosing Parakeet or Whisper in the settings is the instruction to use it;
/// making the user then find a download button for it is a second instruction
/// nobody asked for. The first track that needs timings fetches the model and
/// carries on.
async fn ensure_local_recogniser(state: &AppState, config: &lyrics_sync::LyricsSyncConfig, song_id: &str) -> anyhow::Result<()> {
    let title = state.library.get_song(song_id).ok().flatten().map(|song| song.title).unwrap_or_default();
    ensure_local_recogniser_named(state, config, song_id, &title).await
}

/// The same for a recording that is not a song of the library: the activity
/// strip names it by `title`.
async fn ensure_local_recogniser_named(state: &AppState, config: &lyrics_sync::LyricsSyncConfig, song_id: &str, title: &str) -> anyhow::Result<()> {
    let ready = |state: &AppState| match config.provider {
        lyrics_sync::AsrProvider::Parakeet => state.lyrics_sync.parakeet_ready(config.runtime, config.whisper_model.as_deref()),
        lyrics_sync::AsrProvider::Whisper => {
            state.lyrics_sync.crisper_ready(config.runtime)
        }
        _ => true,
    };
    if ready(state) {
        return Ok(());
    }
    note_activity(&state.activity, song_id, title, "karaoke", "running", Some("karaoke.downloading".into()), None).await;
    let outcome = async {
        // CrisperWhisper runs in audio.cpp's server, which the tools share.
        if config.provider == lyrics_sync::AsrProvider::Whisper {
            let build = acpp::build_for_runtime(config.runtime)?;
            if !state.acpp.installed(build) {
                install_acpp(state, build, "karaoke").await.context("download audio.cpp for CrisperWhisper")?;
            }
        }
        let assets = match config.provider {
            lyrics_sync::AsrProvider::Parakeet => karaoke_set("parakeet", config.runtime, config.whisper_model.as_deref())?,
            lyrics_sync::AsrProvider::Whisper => karaoke_set("whisper", config.runtime, config.whisper_model.as_deref())?,
            _ => Vec::new(),
        };
        let downloader = state.lyrics_sync.downloader();
        let install = downloader.install_all("karaoke", &assets);
        tokio::pin!(install);
        let mut progress_tick = tokio::time::interval(std::time::Duration::from_millis(700));
        loop {
            tokio::select! {
                result = &mut install => break result?,
                _ = progress_tick.tick() => {
                    if let Some(progress) = downloader.active_for("karaoke").await.filter(|progress| !progress.done) {
                        let percent = (progress.downloaded_bytes * 100).checked_div(progress.total_bytes).unwrap_or(0).min(100);
                        note_activity(&state.activity, song_id, title, "karaoke", "running", Some(format!("karaoke.downloading {percent}%")), None).await;
                    }
                }
            }
        }
        anyhow::ensure!(ready(state), KARAOKE_MODEL_MISSING);
        Ok(())
    }.await;
    match &outcome {
        Ok(()) => note_activity(&state.activity, song_id, title, "karaoke", "done", None, None).await,
        Err(error) => {
            eprintln!("could not fetch the karaoke recogniser: {error:#}");
            note_activity(&state.activity, song_id, title, "karaoke", "failed", Some(format!("{error:#}")), Some(KARAOKE_MODEL_MISSING)).await;
        }
    }
    outcome
}

async fn time_lyrics_for(state: AppState, song_id: String) {
    let config = state.lyrics_sync_config.read().await.clone();
    if !config.enabled || config.provider == lyrics_sync::AsrProvider::None {
        return;
    }
    // The cloud recogniser is the one case that cannot be fixed from here: a key
    // is the user's to add, and announcing a failure they cannot act on is
    // noise. A local recogniser is different - if its model is not on disk yet,
    // choosing it is the instruction to fetch it, so the first use downloads it
    // and then does the work.
    if config.provider == lyrics_sync::AsrProvider::OpenRouter && credentials::openrouter_api_key().is_none() {
        return;
    }
    if ensure_local_recogniser(&state, &config, &song_id).await.is_err() {
        return;
    }
    let Ok(Some(song)) = state.library.get_song(&song_id) else { return };
    // An instrumental has section markers and no words. Timing it means asking
    // the recogniser to find lyrics that were never sung.
    if !auto_title::has_sung_lines(&song.lyrics) {
        return;
    }
    let Some(audio) = state.library.media_path_for_song(&song) else { return };
    let audio = audio.display().to_string();

    note_activity(&state.activity, &song_id, &song.title, "karaoke", "running", None, None).await;
    let words = karaoke_words(&state, &config, std::path::PathBuf::from(&audio), None).await;
    let words = match words {
        Ok(words) => words,
        Err(error) => {
            eprintln!("no karaoke for {song_id}: {error}");
            note_activity(&state.activity, &song_id, &song.title, "karaoke", "failed", Some(format!("{error:#}")), nothing_heard_code(&error)).await;
            return;
        }
    };
    let lines = lyrics_sync::align_lyrics_words(&words, &song.lyrics);
    if lines.is_empty() {
        let reason = KARAOKE_NO_MATCH;
        eprintln!("no karaoke for {song_id}: {reason}");
        note_activity(&state.activity, &song_id, &song.title, "karaoke", "failed", Some(reason.to_string()), Some(reason)).await;
        return;
    }
    match state.library.set_song_lrc(&song_id, &lyrics_sync::enhanced_lrc(&lines)) {
        Ok(_) => note_activity(&state.activity, &song_id, &song.title, "karaoke", "done", None, None).await,
        Err(error) => {
            eprintln!("could not store karaoke for {song_id}: {error}");
            note_activity(&state.activity, &song_id, &song.title, "karaoke", "failed", Some(format!("{error:#}")), Some(LRC_SAVE_FAILED)).await;
        }
    }
}

async fn draw_cover_for(state: AppState, song_id: String) {
    if !*state.cover_auto.read().await {
        return;
    }
    // Drawing a cover needs a cloud key. Without one there is nothing to try,
    // and announcing a failure the user cannot act on is noise: the track keeps
    // the placeholder artwork the library already shows.
    if credentials::openrouter_api_key().is_none() {
        return;
    }
    let title = state.library.get_song(&song_id).ok().flatten().map(|song| song.title).unwrap_or_default();
    note_activity(&state.activity, &song_id, &title, "cover", "running", None, None).await;
    match draw_cover(&state, &song_id).await {
        Ok(()) => {
            work_ended(&state, "cover", Ok(()), false);
            note_activity(&state.activity, &song_id, &title, "cover", "done", None, None).await
        }
        Err(error) => {
            work_ended(&state, "cover", Err(&format!("{error:#}")), false);
            eprintln!("no cover for {song_id}: {error}");
            note_activity(&state.activity, &song_id, &title, "cover", "failed", Some(format!("{error:#}")), None).await;
        }
    }
}

/// The work itself, with its reasons kept rather than printed.
async fn draw_cover(state: &AppState, song_id: &str) -> anyhow::Result<()> {
    use anyhow::Context as _;
    let song = state
        .library
        .get_song(song_id)?
        .context("the track is not in the library")?;
    if song.metadata.get("cover_filename").is_some() {
        return Ok(());
    }
    let model = {
        let configuration = state.configuration.read().await;
        configuration
            .selections
            .iter()
            .find(|selection| selection.capability == Capability::CoverArt)
            .filter(|selection| selection.mode == ExecutionMode::OpenRouter)
            .and_then(|selection| selection.cloud_model.clone())
            .filter(|model| !model.trim().is_empty())
    };
    let catalog = catalog_for(state).await.map_err(|error| anyhow::anyhow!(error))?;
    let model = match model {
        Some(model) => model,
        None => providers::openrouter::suggested_model(&catalog, Capability::CoverArt)
            .context("no image model is chosen for covers")?,
    };
    let templates = state.cover_templates.read().await.clone();
    let default_id = state.cover_template_default.read().await.clone();
    let template = templates
        .iter()
        .find(|entry| Some(&entry.id) == default_id.as_ref())
        .or_else(|| templates.first())
        .map(|entry| entry.template.clone())
        .context("there are no cover templates")?;
    let facts = cover_prompt::TrackFacts {
        title: song.title.clone(),
        style: song.caption.clone(),
        lyrics: song.lyrics.clone(),
        duration_seconds: song.metadata.get("duration_seconds").and_then(Value::as_f64).unwrap_or(0.0),
    };
    let prompt = match song.metadata.get("cover_prompt").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty()) {
        Some(written) => written.to_string(),
        None => cover_prompt::render(&template, &facts),
    };
    let request = providers::openrouter::request_for(&catalog, Capability::CoverArt, &model, &prompt)?;
    let answered = execute_openrouter_json(request).await.map_err(|error| anyhow::anyhow!(error))?;
    let first = answered
        .body
        .get("data")
        .and_then(|data| data.get(0))
        .context("the model returned no image")?;
    let image = first
        .get("b64_json")
        .and_then(Value::as_str)
        .context("the model returned no image")?;
    // The answer states its own format, and it is not always PNG.
    let media_type = first.get("media_type").and_then(Value::as_str).unwrap_or("image/png").to_string();
    use base64::{engine::general_purpose::STANDARD, Engine};
    let bytes = STANDARD.decode(image.trim()).context("the image was not valid base64")?;
    state.library.store_song_cover(song_id, &bytes, &media_type)?;
    tag_stored_song(state, song_id).await;
    Ok(())
}

async fn read_cover_templates(State(state): State<AppState>) -> Json<Value> {
    Json(serde_json::json!({
        "auto": *state.cover_auto.read().await,
        "templates": state.cover_templates.read().await.clone(),
        "default_id": state.cover_template_default.read().await.clone(),
        "placeholders": ["title", "style", "lyrics", "excerpt", "duration"],
    }))
}

async fn write_cover_templates(
    State(state): State<AppState>,
    Json(request): Json<CoverTemplatesRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let templates = if request.templates.is_empty() { cover_prompt::default_templates() } else { request.templates };
    *state.cover_templates.write().await = templates.clone();
    // A default that names a template nobody kept is worse than none.
    let default_id = request
        .default_id
        .filter(|id| !id.trim().is_empty() && templates.iter().any(|entry| entry.id == *id));
    *state.cover_template_default.write().await = default_id.clone();
    if let Some(auto) = request.auto {
        *state.cover_auto.write().await = auto;
    }
    persist_studio_settings(&state)
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(Json(serde_json::json!({
        "templates": templates,
        "default_id": default_id,
        "auto": *state.cover_auto.read().await,
    })))
}

#[derive(Deserialize)]
struct FileTagsRequest {
    settings: bool,
}

/// Whether the tracks' files carry their note, style and generation settings.
async fn read_file_tags(State(state): State<AppState>) -> Json<Value> {
    Json(serde_json::json!({ "settings": *state.file_tags_settings.read().await }))
}

/// Turns the note, style and settings in the tracks' files on or off; every stored track is tagged again.
async fn write_file_tags(State(state): State<AppState>, Json(request): Json<FileTagsRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let changed = std::mem::replace(&mut *state.file_tags_settings.write().await, request.settings) != request.settings;
    persist_studio_settings(&state)
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    if changed {
        let state = state.clone();
        tokio::spawn(async move {
            match state.library.list_songs() {
                Ok(songs) => {
                    for song in songs {
                        tag_stored_song(&state, &song.id).await;
                    }
                }
                Err(error) => eprintln!("[ERROR] the library did not list its tracks for tagging: {error:#}"),
            }
        });
    }
    Ok(Json(serde_json::json!({ "settings": request.settings })))
}

/// The prompt a template turns into for one track, exactly as it would be sent.
async fn render_cover_template(
    State(state): State<AppState>,
    Json(request): Json<RenderCoverPromptRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let mut facts = cover_prompt::TrackFacts {
        title: request.title.unwrap_or_default(),
        style: request.style.unwrap_or_default(),
        lyrics: request.lyrics.unwrap_or_default(),
        duration_seconds: 0.0,
    };
    if let Some(song_id) = request.song_id.as_deref().filter(|value| !value.trim().is_empty()) {
        let song = state
            .library
            .get_song(song_id)
            .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
            .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
        facts.title = song.title.clone();
        facts.style = song.caption.clone();
        facts.lyrics = song.lyrics.clone();
        facts.duration_seconds = song
            .metadata
            .get("duration_seconds")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
    }
    Ok(Json(serde_json::json!({ "prompt": cover_prompt::render(&request.template, &facts) })))
}

async fn library_cover(State(state): State<AppState>, Path(id): Path<String>) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    let song = state.library.get_song(&id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    let (path, media_type) = state.library.cover_path_for_song(&song).ok_or_else(|| api_error(StatusCode::NOT_FOUND, "This song has no stored cover image".into()))?;
    let bytes = tokio::fs::read(&path).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("read cover: {error}")))?;
    Ok(axum::response::Response::builder()
        .header(header::CONTENT_TYPE, media_type)
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::CACHE_CONTROL, "no-cache")
        .body(Body::from(bytes))
        .expect("valid cover response"))
}


/// Writes tags onto a stored track from what the library knows about it; its
/// note, style and settings only while the studio is set to write them.
///
/// Called after a track is stored, after its cover or note changes, after it is
/// renamed, once at start for tracks stored before the studio tagged anything
/// and for every track when the setting changes.
/// Failure is logged and never fails the request: an untagged track still
/// plays, a lost one does not.
async fn tag_stored_song(state: &AppState, song_id: &str) {
    // Read the current library values only when this writer can use the file.
    static TAGGING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let writer = TAGGING.lock().await;
    let Ok(Some(song)) = state.library.get_song(song_id) else { return };
    // `audio_path` is a full path, not a filename: resolve it the way playback
    // does, or tagging silently skips every track.
    let Some(audio_path) = state.library.media_path_for_song(&song) else { return };
    if !tagging::taggable(&audio_path) {
        return;
    }
    let cover_file = state.library.cover_path_for_song(&song).map(|(path, media_type)| (path, media_type.to_string()));
    let own = *state.file_tags_settings.read().await;
    let text = |value: &str| Some(value.trim().to_string()).filter(|value| !value.is_empty());
    let tags = tagging::TrackTags {
        title: song.title.clone(),
        album: "YuE2 Studio".to_string(),
        // The engine is the performer here; the studio is the label.
        artist: music_adapter_artist(&song.engine_id, &song.generation_settings).unwrap_or_else(|| match song.engine_id.as_str() {
            "openrouter" => song.generation_settings.get("model").and_then(Value::as_str)
                .filter(|id| !id.is_empty()).unwrap_or("OpenRouter"),
            "acestep-cpp" => "ACE-Step",
            "minimaxmusic-cpp" => "MiniMax Music 3",
            _ => "YuE2",
        }).to_string(),
        genre: tagging::genre_from_caption(&song.caption),
        lyrics: Some(song.lyrics.clone()).filter(|value| !value.trim().is_empty()),
        bpm: tagging::bpm_from_caption(&song.caption),
        cover: None,
        comment: own.then(|| song.metadata.get("note").and_then(Value::as_str).and_then(text)).flatten(),
        style: own.then(|| text(&song.caption)).flatten(),
        settings: own.then(|| tagging::settings_json(PROGRAM_ID, &song.engine_id, &song.generation_settings)).flatten(),
    };
    let shown = audio_path.display().to_string();
    // Reading the cover and rewriting the file are blocking file work.
    let library = state.library.clone();
    let song_id = song_id.to_owned();
    let written = tokio::task::spawn_blocking(move || {
        // The rewrite can outlive the HTTP request that started it.
        let _writer = writer;
        // Two takes can point at one recording. Their individual titles, lyrics
        // and covers belong in the library until each has a file of its own.
        if library.audio_has_other_owner(&song_id, &audio_path)? {
            return Ok(());
        }
        let cover = cover_file.and_then(|(path, media_type)| std::fs::read(path).ok().map(|bytes| (media_type, bytes)));
        tagging::write_tags(&audio_path, &tagging::TrackTags { cover, ..tags })
    })
    .await;
    match written {
        Ok(Ok(())) => {}
        Ok(Err(error)) => eprintln!("could not tag {shown}: {error}"),
        Err(error) => eprintln!("could not tag {shown}: the tagging task stopped: {error}"),
    }
}

/// These engines host several models, so the saved model takes precedence over the runtime name.
fn music_adapter_artist<'a>(engine: &str, settings: &'a Value) -> Option<&'a str> {
    let fallback = match engine {
        audio_cpp_music::ENGINE => "audio.cpp",
        hotstep_cover::ENGINE => "HOT-Step",
        _ => return None,
    };
    let text = |value: &'a Value| value.as_str().map(str::trim).filter(|name| !name.is_empty());
    let family = text(&settings["family"]);
    let model = text(&settings["model"]).map(|name| audio_cpp_music::family_name(name).unwrap_or(name));
    let source_model = text(&settings["music_source"]["model"]);
    Some(model
        .or_else(|| family.and_then(audio_cpp_music::family_name))
        .or_else(|| source_model.and_then(audio_cpp_music::family_name))
        .or(family)
        .unwrap_or(fallback))
}

/// Tracks stored before the studio tagged anything carry no tag, and a download
/// of one lands in a player as an untitled file; tracks stored before it wrote
/// their style carry none while the studio is set to write it. Each is tagged
/// once, in the background, when the service starts. Serving a track never writes to it.
async fn tag_untagged_songs(state: AppState) {
    let songs = match state.library.list_songs() {
        Ok(songs) => songs,
        Err(error) => {
            eprintln!("[ERROR] the library did not list its tracks for tagging: {error:#}");
            return;
        }
    };
    let own = *state.file_tags_settings.read().await;
    for song in songs {
        let Some(path) = state.library.media_path_for_song(&song) else { continue };
        if !tagging::taggable(&path) {
            continue;
        }
        let wants_style = own && song.source != "audio_import" && !song.caption.trim().is_empty();
        // reads the tag, not the audio
        let behind = matches!(
            tokio::task::spawn_blocking(move || Ok::<bool, anyhow::Error>(!tagging::is_tagged(&path)? || (wants_style && !tagging::carries_style(&path)?))).await,
            Ok(Ok(true))
        );
        if behind {
            tag_stored_song(&state, &song.id).await;
        }
    }
}

#[derive(Debug, Deserialize)]
struct CoverLookRequest {
    #[serde(default)]
    photo: Option<bool>,
    #[serde(default)]
    pattern: Option<String>,
    #[serde(default)]
    unique: Option<bool>,
    #[serde(default)]
    keep: Option<bool>,
}

async fn cover_look_reply(state: &AppState) -> Value {
    let look = state.cover_look.read().await.clone();
    serde_json::json!({
        "photo": look.photo,
        "pattern": look.pattern,
        "unique": look.unique,
        "keep": look.keep,
        "patterns": cover_art::PATTERNS,
        "problem": state.cover_problem.read().await.clone(),
    })
}

async fn read_cover_look(State(state): State<AppState>) -> Json<Value> {
    Json(cover_look_reply(&state).await)
}

/// A new look is written into the tracks that wear the old one, in the
/// background: the answer does not wait for a pass over the whole library.
async fn write_cover_look(
    State(state): State<AppState>,
    Json(request): Json<CoverLookRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if let Some(pattern) = request.pattern.as_deref().filter(|pattern| !cover_art::PATTERNS.contains(pattern)) {
        return Err(api_error(StatusCode::BAD_REQUEST, format!("there is no cover pattern '{pattern}'")));
    }
    {
        let mut look = state.cover_look.write().await;
        if let Some(photo) = request.photo {
            look.photo = photo;
        }
        if let Some(pattern) = request.pattern {
            look.pattern = pattern;
        }
        if let Some(unique) = request.unique {
            look.unique = unique;
        }
        if let Some(keep) = request.keep {
            look.keep = keep;
        }
    }
    persist_studio_settings(&state)
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    // the placeholders drawn for the old look are never shown again
    let drawn = state.library.media_dir().join("cover-placeholders");
    match tokio::fs::remove_dir_all(&drawn).await {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => eprintln!("[ERROR] the old placeholders in {} stay: {error}", drawn.display()),
    }
    tokio::spawn(pin_placeholders(state.clone()));
    Ok(Json(cover_look_reply(&state).await))
}

/// The photograph a track's style calls up, picked by its seed: the same one
/// every time, the next one along for each further variant.
async fn photo_for(style: &str, seed: &str, variant: u64) -> anyhow::Result<Option<(Vec<u8>, cover_art::Photo)>> {
    let client = net::client();
    let photos = cover_art::photos_for(&client, style).await?;
    let Some(photo) = cover_art::chosen(&photos, seed, variant).cloned() else { return Ok(None) };
    let image = cover_art::download(&client, &photo.image).await?;
    Ok(Some((image, photo)))
}

/// The picture a track without a cover of its own wears in a look: its
/// photograph, or its pattern when the look is a pattern or no photograph
/// could be had. Why a photograph could not be had waits in Settings, and the
/// track tries again on the next pass, its placeholder not being the look's.
async fn placeholder_image(
    state: &AppState,
    song: &library::Song,
    look: &cover_art::CoverLook,
) -> anyhow::Result<(Vec<u8>, &'static str, String, Option<String>)> {
    let seed = cover_art::cover_seed(song);
    if look.photo && !cover_art::photos_resting() {
        match photo_for(&song.caption, &seed, 0).await {
            Ok(Some((image, photo))) => {
                cover_art::photo_failed(false);
                *state.cover_problem.write().await = None;
                return Ok((image, "image/jpeg", look.label(), Some(photo.page)));
            }
            Ok(None) => {}
            Err(error) => {
                cover_art::photo_failed(true);
                eprintln!("[ERROR] no photo for {}: {error:#}", song.id);
                *state.cover_problem.write().await = Some(format!("{error:#}"));
            }
        }
    }
    if look.unique {
        let (style, lyrics, title) = unique_texts(state, song)?;
        let label = cover_art::Unique::label(&look.pattern, &style, &lyrics, &title);
        let unique = cover_art::unique(&look.pattern, &style, &lyrics, &title);
        let image = tokio::task::spawn_blocking(move || unique.png(cover_art::KEPT_SIZE)).await.context("the pattern drawing stopped")??;
        return Ok((image, "image/png", label, None));
    }
    let pattern = look.pattern.clone();
    let label = format!("pattern:{pattern}");
    let image = tokio::task::spawn_blocking(move || cover_art::pattern_png(&pattern, &seed, cover_art::KEPT_SIZE))
        .await
        .context("the pattern drawing stopped")??;
    Ok((image, "image/png", label, None))
}

/// Writes the look's placeholder into a track without a cover of its own, or
/// takes it back out when keeping is off. Says whether the track changed.
async fn pin_placeholder(state: &AppState, song_id: &str) -> anyhow::Result<bool> {
    let Some(song) = state.library.get_song(song_id)? else { return Ok(false) };
    let pinned = song.metadata.get("cover_placeholder").and_then(Value::as_str).map(str::to_owned);
    if song.metadata.get("cover_filename").is_some() && pinned.is_none() {
        return Ok(false);
    }
    let look = state.cover_look.read().await.clone();
    if !look.keep {
        let removed = state.library.remove_placeholder_cover(song_id)?.is_some();
        if removed {
            tag_stored_song(state, song_id).await;
        }
        return Ok(removed);
    }
    let wanted = if !look.photo && look.unique {
        let (style, lyrics, title) = unique_texts(state, &song)?;
        cover_art::Unique::label(&look.pattern, &style, &lyrics, &title)
    } else {
        look.label()
    };
    if pinned.as_deref() == Some(wanted.as_str()) {
        return Ok(false);
    }
    // a stem wears its song's cover: it takes the song's, drawn for the song first
    if let Some((from, "stems")) = derived_from(&song) {
        if let Some(parent) = state.library.get_song(from)? {
            if parent.metadata.get("cover_filename").is_none() {
                return Box::pin(pin_placeholder(state, from)).await;
            }
            cover_like(state, &parent, song_id)?;
            tag_stored_song(state, song_id).await;
            return Ok(true);
        }
    }
    let (image, media_type, label, source) = placeholder_image(state, &song, &look).await?;
    if pinned.as_deref() == Some(label.as_str()) {
        return Ok(false);
    }
    state.library.store_placeholder_cover(song_id, &image, media_type, &label, source.as_deref())?;
    tag_stored_song(state, song_id).await;
    Ok(true)
}

/// Brings every track in line with the look: a placeholder written into each
/// track without a cover of its own, or taken out of all when keeping is off.
/// Tracks that wore their pattern while Commons rested try for a photograph
/// again once the rest is over.
async fn pin_placeholders(state: AppState) {
    loop {
        pin_pass(&state).await;
        if !(state.cover_look.read().await.photo && cover_art::photos_resting()) {
            return;
        }
        tokio::time::sleep(cover_art::PHOTO_REST).await;
    }
}

/// One pass over the library. Songs go first, so their stems take the covers from them.
async fn pin_pass(state: &AppState) {
    let _pass = state.cover_pinning.lock().await;
    let songs = match state.library.list_songs() {
        Ok(songs) => songs,
        Err(error) => {
            eprintln!("[ERROR] the library did not list its tracks for their covers: {error:#}");
            return;
        }
    };
    let (stems, songs): (Vec<_>, Vec<_>) =
        songs.into_iter().partition(|song| derived_from(song).is_some_and(|(_, tool)| tool == "stems"));
    for song in songs.into_iter().chain(stems) {
        if let Err(error) = pin_placeholder(state, &song.id).await {
            eprintln!("[ERROR] no placeholder cover for {}: {error:#}", song.id);
        }
    }
}

/// The placeholder a track shows while it has no cover of its own and keeping
/// is off: drawn once per look and kept beside the library.
async fn placeholder_cover(State(state): State<AppState>, Path(id): Path<String>) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    let song = state
        .library
        .get_song(&id)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    let look = state.cover_look.read().await.clone();
    let folder = state.library.media_dir().join("cover-placeholders");
    // the seed can come from metadata an agent edits, so it never names a path
    let name: String = cover_art::cover_seed(&song)
        .chars()
        .map(|character| if character.is_ascii_alphanumeric() || character == '-' { character } else { '_' })
        .collect();
    let named = |label: &str, extension: &str| folder.join(format!("{name}-{}.{extension}", label.replace(':', "-")));
    let kept = [("jpg", "image/jpeg"), ("png", "image/png")]
        .into_iter()
        .map(|(extension, media_type)| (named(&look.label(), extension), media_type))
        .find(|(path, _)| path.is_file());
    let (bytes, media_type) = match kept {
        Some((path, media_type)) => (
            tokio::fs::read(&path).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("read the placeholder: {error}")))?,
            media_type,
        ),
        None => {
            let (image, media_type, label, _) = placeholder_image(&state, &song, &look)
                .await
                .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")))?;
            let extension = if media_type == "image/png" { "png" } else { "jpg" };
            if let Err(error) = std::fs::create_dir_all(&folder).and_then(|()| std::fs::write(named(&label, extension), &image)) {
                eprintln!("[ERROR] the placeholder of {id} was drawn but not kept: {error}");
            }
            (image, media_type)
        }
    };
    Ok(axum::response::Response::builder()
        .header(header::CONTENT_TYPE, media_type)
        .header(header::CONTENT_LENGTH, bytes.len())
        .body(Body::from(bytes))
        .expect("valid placeholder response"))
}

#[derive(Debug, Deserialize)]
struct MediaSearch {
    #[serde(default)]
    q: String,
    #[serde(default)]
    from: usize,
}

#[derive(Debug, Deserialize)]
struct MediaStyle {
    #[serde(default)]
    style: String,
}

/// The scenes a style calls up: what the picture search starts from.
async fn media_scenes(Query(query): Query<MediaStyle>) -> Json<Value> {
    Json(serde_json::json!({ "scenes": cover_art::scenes(&query.style) }))
}

/// CC0 photographs from Commons for a search, twenty-four at a time.
async fn media_photos(Query(query): Query<MediaSearch>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let wanted = query.q.trim();
    if wanted.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "say what to look for".into()));
    }
    let photos = cover_art::photos_of(&net::client(), wanted)
        .await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("{error:#}")))?;
    let shown: Vec<cover_art::Photo> = photos.iter().skip(query.from).take(24).cloned().collect();
    Ok(Json(serde_json::json!({ "photos": shown, "from": query.from, "total": photos.len() })))
}

/// Clips from Commons free of copyright for a search, twenty-four at a time.
async fn media_videos(Query(query): Query<MediaSearch>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let wanted = query.q.trim();
    if wanted.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "say what to look for".into()));
    }
    let clips = cover_art::clips_of(&net::client(), wanted)
        .await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("{error:#}")))?;
    let shown: Vec<cover_art::Clip> = clips.iter().skip(query.from).take(24).cloned().collect();
    Ok(Json(serde_json::json!({ "videos": shown, "from": query.from, "total": clips.len() })))
}

#[derive(Debug, Deserialize)]
struct ChosenCoverPhoto {
    image: String,
    #[serde(default)]
    page: Option<String>,
}

/// A photograph chosen in the cover dialog becomes the track's own cover.
async fn choose_cover_photo(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(request): Json<ChosenCoverPhoto>,
) -> Result<Json<library::Song>, (StatusCode, Json<ApiError>)> {
    let image = cover_art::download(&net::client(), &request.image)
        .await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("{error:#}")))?;
    let song = state
        .library
        .store_chosen_cover(&id, &image, "image/jpeg", request.page.as_deref().filter(|page| page.starts_with(cover_art::COMMONS_PAGES)))
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    tag_stored_song(&state, &id).await;
    Ok(Json(song))
}

#[derive(Debug, Deserialize)]
struct ChosenCoverPattern {
    pattern: String,
    seed: String,
}

/// A pattern chosen in the cover dialog becomes the track's own cover.
async fn choose_cover_pattern(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(request): Json<ChosenCoverPattern>,
) -> Result<Json<library::Song>, (StatusCode, Json<ApiError>)> {
    if !cover_art::PATTERNS.contains(&request.pattern.as_str()) {
        return Err(api_error(StatusCode::BAD_REQUEST, format!("there is no cover pattern '{}'", request.pattern)));
    }
    let image = tokio::task::spawn_blocking(move || cover_art::pattern_png(&request.pattern, &request.seed, cover_art::KEPT_SIZE))
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("the pattern drawing stopped: {error}")))?
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")))?;
    let song = state
        .library
        .store_chosen_cover(&id, &image, "image/png", None)
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    tag_stored_song(&state, &id).await;
    Ok(Json(song))
}

async fn store_library_cover(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(request): Json<StoreCoverRequest>,
) -> Result<Json<library::Song>, (StatusCode, Json<ApiError>)> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let image = STANDARD
        .decode(request.image_base64.trim())
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("cover image is not valid base64: {error}")))?;
    let song = state
        .library
        .store_song_cover(&id, &image, &request.media_type)
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    // The cover belongs in the file too, not only beside it.
    tag_stored_song(&state, &id).await;
    Ok(Json(song))
}

async fn create_library_song(State(state):State<AppState>,Json(input):Json<library::SongInput>)->Result<(StatusCode,Json<library::Song>),(StatusCode,Json<ApiError>)>{state.library.create_song(input).map(|s|(StatusCode::CREATED,Json(s))).map_err(|e|api_error(StatusCode::BAD_REQUEST,e.to_string()))}
async fn import_library_audio(State(state): State<AppState>, mut multipart: Multipart) -> Result<(StatusCode, Json<library::Song>), (StatusCode, Json<ApiError>)> {
    let mut title = None; let mut caption = String::new(); let mut lyrics = String::new(); let mut audio = None; let mut filename = None;
    while let Some(field) = multipart.next_field().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read import form: {e}")))? {
        let name = field.name().unwrap_or_default().to_owned();
        if name == "audio" { filename = field.file_name().map(str::to_owned); audio = Some(field.bytes().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read audio upload: {e}")))?.to_vec()); }
        else { let value = field.text().await.map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("read import field: {e}")))?; match name.as_str() { "title" => title = Some(value), "caption" => caption = value, "lyrics" => lyrics = value, _ => {} } }
    }
    let filename = filename.ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "audio file is required".into()))?;
    let mut extension = std::path::Path::new(&filename).extension().and_then(|value| value.to_str()).unwrap_or_default().to_ascii_lowercase();
    let mut audio = audio.ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "audio file is required".into()))?;
    if !audio_pcm::reads_audio(&extension) {
        return Err(api_error(StatusCode::BAD_REQUEST, format!("{filename} is not audio the studio reads: {}", audio_pcm::AUDIO_EXTENSIONS.join(", "))));
    }
    // the player plays MP3, FLAC, Ogg, AAC and plain WAV: anything else is kept as FLAC, losslessly
    if !audio_pcm::plays_in_window(&extension, &audio) {
        let decoded = audio_pcm::decode_stereo_bytes(audio, &extension).map_err(|e| api_error(StatusCode::BAD_REQUEST, format!("decode {filename}: {e:#}")))?;
        audio = audio_post::encode::flac(&decoded).map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("keep {filename} as FLAC: {e:#}")))?;
        extension = "flac".into();
    }
    // What the form leaves out comes from the file's own tags: any file's title and words, and
    // from a track a studio made its style, the person's note and what it was made with.
    let tags = tagging::read_tags(&audio);
    let title = title.filter(|value| !value.trim().is_empty()).or(tags.title).unwrap_or_else(|| std::path::Path::new(&filename).file_stem().and_then(|value| value.to_str()).unwrap_or("Imported audio").to_owned());
    if lyrics.trim().is_empty() { lyrics = tags.lyrics.unwrap_or_default(); }
    let ours = tags.style.is_some() || tags.settings.is_some();
    if caption.trim().is_empty() { caption = tags.style.unwrap_or_default(); }
    let duration = library::audio_duration_seconds(&audio, &extension.to_ascii_lowercase(), None);
    let mut metadata = serde_json::json!({"imported_filename": filename, "duration_seconds": duration});
    if let Some(note) = tags.comment.filter(|_| ours) { metadata["note"] = Value::String(note); }
    // the settings fill the form only in the studio that made them
    let settings = tags.settings.filter(|document| document["app"].as_str() == Some(PROGRAM_ID));
    let generation_settings = settings.map(|document| document["settings"].clone()).unwrap_or(Value::Null);
    let song = state.library.import_audio_song(library::AudioImportInput { title, caption, lyrics, metadata, generation_settings, engine_id: "imported-audio".into(), profile_id: None, source: "audio_import".into(), audio_extension: extension, audio }).map_err(|e| api_error(StatusCode::BAD_REQUEST, e.to_string()))?.song;
    Ok((StatusCode::CREATED, Json(song)))
}
async fn update_library_song(State(state):State<AppState>,Path(id):Path<String>,Json(input):Json<library::SongInput>)->Result<Json<library::Song>,(StatusCode,Json<ApiError>)>{
    let before = state.library.get_song(&id).ok().flatten().map(|song| (song.caption, song.lyrics, song.title));
    let song = state.library.update_song(&id,input).map_err(|e|api_error(StatusCode::BAD_REQUEST,e.to_string()))?.ok_or_else(||api_error(StatusCode::NOT_FOUND,"Song not found".into()))?;
    let texts_changed = before.as_ref() != Some(&(song.caption.clone(), song.lyrics.clone(), song.title.clone()));
    after_song_edit(&state, &id, texts_changed).await;
    Ok(Json(song))
}

#[derive(Deserialize)]
struct SongTitle { title: String }

async fn rename_library_song(State(state): State<AppState>, Path(id): Path<String>, Json(input): Json<SongTitle>) -> Result<Json<library::Song>, (StatusCode, Json<ApiError>)> {
    let title = input.title.trim();
    if title.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Song title is empty".into()));
    }
    let song = state.library.rename_song(&id, title)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    after_song_edit(&state, &id, true).await;
    Ok(Json(song))
}

async fn after_song_edit(state: &AppState, id: &str, texts_changed: bool) {
    // A rename is a title change, and the file carries the title.
    tag_stored_song(state, id).await;
    // a unique pattern is drawn from the style and the words: a new one of either draws it again, the stems' too
    if texts_changed && state.cover_look.read().await.unique {
        let state = state.clone();
        let id = id.to_owned();
        tokio::spawn(async move {
            let stems: Vec<String> = state.library.list_songs().map(|songs| songs.into_iter().filter(|song| derived_from(song) == Some((id.as_str(), "stems"))).map(|song| song.id).collect()).unwrap_or_default();
            for song_id in std::iter::once(id.clone()).chain(stems) {
                if let Err(error) = pin_placeholder(&state, &song_id).await {
                    eprintln!("[ERROR] could not draw the unique pattern of {song_id} again: {error:#}");
                }
            }
        });
    }
}
/// The delete confirmation includes this song and its stems. Other versions
/// keep their own places in the library even when their source is trashed.
async fn delete_library_song(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let internal = |e: anyhow::Error| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    let song = state.library.get_song(&id).map_err(internal)?.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    if library::is_trashed(&song) {
        return Ok(Json(serde_json::json!({ "deleted": true, "trashed": true, "with": 0, "moved_ids": [] })));
    }
    let made_from: Vec<String> = state
        .library
        .list_songs()
        .map_err(internal)?
        .into_iter()
        .filter(|other| derived_from(other) == Some((id.as_str(), "stems")))
        .map(|other| other.id)
        .collect();
    state.library.set_song_trashed(&id, true, None).map_err(internal)?;
    for other in &made_from {
        state.library.set_song_trashed(other, true, Some(&id)).map_err(internal)?;
    }
    let moved_ids: Vec<_> = std::iter::once(&id).chain(&made_from).collect();
    Ok(Json(serde_json::json!({ "deleted": true, "trashed": true, "with": made_from.len(), "moved_ids": moved_ids })))
}

/// How long the bin keeps a song before it goes for good.
const TRASH_DAYS: u64 = 30;

/// The songs in the bin, each with the songs that went there with it.
async fn library_trash(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let internal = |e: anyhow::Error| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    let trashed = state.library.trashed_songs().map_err(internal)?;
    let mut songs = Vec::new();
    for song in trashed.iter().filter(|song| library::trashed_with(song).is_none()) {
        let mut listed = listed_song(song).map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let with = trashed.iter().filter(|other| library::trashed_with(other) == Some(song.id.as_str())).count();
        listed["trashed_at"] = Value::from(library::trashed_at(song));
        listed["gone_at"] = Value::from(library::trashed_at(song) + TRASH_DAYS * 86_400);
        listed["with"] = Value::from(with);
        songs.push(listed);
    }
    Ok(Json(serde_json::json!({ "songs": songs, "days": TRASH_DAYS })))
}

/// Takes a song out of the bin with the songs that went there with it.
async fn restore_library_song(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let internal = |e: anyhow::Error| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    let song = state.library.get_song(&id).map_err(internal)?.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    if !library::is_trashed(&song) {
        return Err(api_error(StatusCode::CONFLICT, "the song is not in the bin".into()));
    }
    let with: Vec<String> = state
        .library
        .trashed_songs()
        .map_err(internal)?
        .into_iter()
        .filter(|other| library::trashed_with(other) == Some(id.as_str()))
        .map(|other| other.id)
        .collect();
    state.library.set_song_trashed(&id, false, None).map_err(internal)?;
    for other in &with {
        state.library.set_song_trashed(other, false, None).map_err(internal)?;
    }
    Ok(Json(serde_json::json!({ "restored": true, "with": with.len() })))
}

/// Deletes a song of the bin for good, with the songs that went there with it.
async fn delete_trashed_song(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let song = state
        .library
        .get_song(&id)
        .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    if !library::is_trashed(&song) {
        return Err(api_error(StatusCode::CONFLICT, "only a song in the bin is deleted for good".into()));
    }
    delete_for_good(&state, &id).map_err(|e| api_error(StatusCode::CONFLICT, format!("{e:#}")))?;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

/// Empties the bin; a song whose files the system's recycle bin does not take stays, and is named.
async fn empty_library_trash(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let ids: Vec<String> = state
        .library
        .trashed_songs()
        .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?
        .into_iter()
        .filter(|song| library::trashed_with(song).is_none())
        .map(|song| song.id)
        .collect();
    let mut deleted = 0;
    let mut stayed = Vec::new();
    for id in &ids {
        match delete_for_good(&state, id) {
            Ok(()) => deleted += 1,
            Err(error) => stayed.push(format!("{error:#}")),
        }
    }
    if !stayed.is_empty() {
        return Err(api_error(StatusCode::CONFLICT, stayed.join("\n")));
    }
    Ok(Json(serde_json::json!({ "deleted": deleted })))
}

/// Deletes the songs of the bin older than `TRASH_DAYS` for good.
fn purge_old_trash(state: &AppState) {
    // a song the recycle bin keeps refusing is reported once, not every six hours
    static REPORTED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_secs());
    let songs = match state.library.trashed_songs() {
        Ok(songs) => songs,
        Err(error) => {
            eprintln!("[ERROR] the bin could not be read to empty its old songs: {error:#}");
            return;
        }
    };
    for song in songs.iter().filter(|song| library::trashed_with(song).is_none() && library::trashed_at(song) + TRASH_DAYS * 86_400 <= now) {
        match delete_for_good(state, &song.id) {
            Ok(()) => eprintln!("{} left the bin after {TRASH_DAYS} days", song.id),
            Err(error) => {
                let mut reported = REPORTED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                if !reported.contains(&song.id) {
                    reported.push(song.id.clone());
                    eprintln!("[ERROR] {} could not leave the bin: {error:#}", song.id);
                }
            }
        }
    }
}

/// Removes a song of the bin and the songs that went there with it from the
/// library, their files sent to the system's recycle bin first.
fn delete_for_good(state: &AppState, id: &str) -> anyhow::Result<()> {
    delete_songs_for_good(&state.library, id, |song| song_files(&state.library, song), |path| trash::delete(path).map_err(|error| error.to_string()))
}

/// A file the recycle bin does not take (a Linux desktop without one, a
/// network drive) keeps the songs in the studio's bin and is named, with the
/// files the recycle bin did take before it, which are restored from there.
fn delete_songs_for_good(
    library: &library::Library,
    id: &str,
    files: impl Fn(&library::Song) -> Vec<std::path::PathBuf>,
    recycle: impl Fn(&std::path::Path) -> Result<(), String>,
) -> anyhow::Result<()> {
    library.purge_trashed_group(id, |songs, keep| {
        song_midi::with_own_midi_write(|| recycle_unshared_files(songs, keep, files, recycle))
    })
}

fn remove_replaced_tracks(library: &library::Library, replaced: &[library::Song]) -> anyhow::Result<Vec<String>> {
    if replaced.is_empty() {
        return Ok(Vec::new());
    }
    let mut kept = Vec::new();
    library.delete_replaced_songs(replaced, |songs, survivors| song_midi::with_own_midi_write(|| {
        for path in unshared_song_files(songs, survivors, |song| song_files(library, song))? {
            if midi_sidecar_still_in_use(&path) {
                continue;
            }
            if let Err(error) = std::fs::remove_file(&path) {
                kept.push(format!("{}: {error}", path.display()));
            }
        }
        Ok(())
    }))?;
    Ok(kept)
}

fn recycle_unshared_files(
    songs: &[library::Song],
    keep: &[library::Song],
    files: impl Fn(&library::Song) -> Vec<PathBuf>,
    recycle: impl Fn(&std::path::Path) -> Result<(), String>,
) -> anyhow::Result<()> {
    let (mut recycled, mut refused) = (Vec::new(), Vec::new());
    for path in unshared_song_files(songs, keep, files)? {
        if midi_sidecar_still_in_use(&path) {
            continue;
        }
        match recycle(&path) {
            Ok(()) => recycled.push(plain_path(&path)),
            Err(error) => refused.push(format!("{}: {error}", plain_path(&path))),
        }
    }
    if !refused.is_empty() {
        let taken = if recycled.is_empty() { "none of its files went there".to_string() } else { format!("these are in the system's recycle bin already and come back from there: {}", recycled.join("; ")) };
        anyhow::bail!("the system's recycle bin did not take these files, so the song stays in the studio's bin: {}; {taken}", refused.join("; "));
    }
    Ok(())
}

fn unshared_song_files(
    songs: &[library::Song],
    keep: &[library::Song],
    files: impl Fn(&library::Song) -> Vec<PathBuf>,
) -> anyhow::Result<Vec<PathBuf>> {
    // A surviving record can reference the same media, even while it is in the bin.
    let mut protected: std::collections::HashSet<_> = keep.iter().flat_map(&files)
        .filter(|path| path.exists())
        .map(|path| path.canonicalize())
        .collect::<std::io::Result<_>>()?;
    let mut unshared = Vec::new();
    for song in songs {
        for path in files(song).into_iter().filter(|path| path.exists()) {
            if !protected.insert(path.canonicalize()?) {
                continue;
            }
            unshared.push(path);
        }
    }
    Ok(unshared)
}

/// The files in the media folder that belong to one song: its audio, its
/// stems and its cover. Anything outside the media folder is not ours to remove.
fn song_files(library: &library::Library, song: &library::Song) -> Vec<PathBuf> {
    let media = library.media_dir();
    let id = &song.id;
    let mut files: Vec<PathBuf> = separation::STEMS.iter().chain(["instrumental"].iter())
        .map(|stem| media.join(format!("{id}-{stem}.wav"))).collect();
    if let Some(audio) = library.media_path_for_song(song) {
        files.push(audio);
    }
    // a processed track owns its original and every version besides the one playing
    if let Some(original) = song.metadata.get("original_audio_path").and_then(Value::as_str).and_then(|path| library.resolve_media(path)) {
        files.push(original);
    }
    for version in song.metadata.get("audio_versions").and_then(Value::as_array).into_iter().flatten() {
        if let Some(file) = version.get("file").and_then(Value::as_str) {
            files.push(media.join(file));
        }
    }
    let midi = media.join(format!("{id}.mid"));
    files.push(midi_sidecar(&midi));
    files.push(midi);
    if let Some(latent) = library.media_file(&format!("{id}.latent")) {
        files.push(latent);
    }
    if let Some((cover, _)) = library.cover_path_for_song(song) {
        files.push(cover);
    }
    files.retain(|path| in_media_folder(media, path));
    files.sort();
    files.dedup();
    files
}

/// Whether a file sits directly in the media folder, however either path is
/// written: the library resolves its paths to `\\?\F:\…` while the folder
/// is kept as `F:\…`, and comparing them as written removed nothing.
fn in_media_folder(media: &std::path::Path, path: &std::path::Path) -> bool {
    let (Ok(root), Ok(file)) = (media.canonicalize(), path.canonicalize()) else { return false };
    file.is_file() && file.parent() == Some(root.as_path())
}
#[derive(Debug, Deserialize)]
struct AlbumOrderInput { ids: Vec<String> }

/// Reordering an album changes display order, not album membership or songs.
async fn reorder_library_albums(
 State(state):State<AppState>, Json(input):Json<AlbumOrderInput>
)->Result<Json<Vec<library::Playlist>>,(StatusCode,Json<ApiError>)>{
 state.library.reorder_albums(&input.ids).map(Json)
  .map_err(|error|api_error(StatusCode::CONFLICT,error.to_string()))
}
async fn library_playlists(State(state):State<AppState>)->Result<Json<Vec<library::Playlist>>,(StatusCode,Json<ApiError>)>{state.library.list_playlists().map(Json).map_err(|e|api_error(StatusCode::INTERNAL_SERVER_ERROR,e.to_string()))}
async fn create_library_playlist(State(state):State<AppState>,Json(input):Json<library::PlaylistInput>)->Result<(StatusCode,Json<library::Playlist>),(StatusCode,Json<ApiError>)>{state.library.create_playlist(input).map(|p|(StatusCode::CREATED,Json(p))).map_err(|e|api_error(StatusCode::BAD_REQUEST,e.to_string()))}
async fn library_playlist(State(state):State<AppState>,Path(id):Path<String>)->Result<Json<library::Playlist>,(StatusCode,Json<ApiError>)>{state.library.get_playlist(&id).map_err(|e|api_error(StatusCode::INTERNAL_SERVER_ERROR,e.to_string()))?.map(Json).ok_or_else(||api_error(StatusCode::NOT_FOUND,"Playlist not found".into()))}

#[derive(Deserialize)]
struct PreferredTakeRequest {
    song_id: String,
}

/// A fixed vocabulary keeps imported engine names and voice metadata out of Hub.
fn preferred_take_counter(engine: &str, metadata: &Value) -> Option<&'static str> {
    match engine {
        model_manager::ENGINE_ID => Some("take_preferred_yue2"),
        ace::ENGINE_ID => Some("take_preferred_ace"),
        native_minimax::ENGINE_ID => Some("take_preferred_minimax"),
        audio_cpp_music::ENGINE => Some("take_preferred_audio_cpp"),
        "hotstep" => Some("take_preferred_hotstep"),
        "openrouter" => Some("take_preferred_openrouter"),
        "rvc" => match metadata.pointer("/derived/settings/effective_backend")?.as_str()? {
            "audio.cpp" => Some("take_preferred_rvc_audio_cpp"),
            "vocal-fast-rs" => Some("take_preferred_rvc_fast"),
            _ => None,
        },
        _ => None,
    }
}

#[cfg(test)]
#[test]
fn a_refused_openrouter_request_says_what_to_do() {
    let credits = openrouter_failure(reqwest::StatusCode::PAYMENT_REQUIRED, "google/gemini", r#"{"error":{"message":"Insufficient credits"}}"#).to_string();
    assert!(credits.contains("no credits left") && credits.ends_with("OpenRouter: Insufficient credits"), "{credits}");
    let key = openrouter_failure(reqwest::StatusCode::UNAUTHORIZED, "google/gemini", "").to_string();
    assert_eq!(key, "OpenRouter did not accept the API key. Check it in Settings, Providers.");
    let gone = openrouter_failure(reqwest::StatusCode::NOT_FOUND, "old/model", "not json").to_string();
    assert!(gone.contains("no longer offers old/model"), "{gone}");
    assert!(!gone.contains("for url"));
}

#[cfg(test)]
#[test]
fn preferred_take_uses_only_known_effective_backends() {
    let metadata = serde_json::json!({"derived":{"settings":{
        "voice_name":"private voice", "requested_backend":"auto", "effective_backend":"vocal-fast-rs"
    }}});
    assert_eq!(preferred_take_counter("rvc", &metadata), Some("take_preferred_rvc_fast"));
    assert_eq!(preferred_take_counter("rvc", &Value::Null), None);
    assert_eq!(preferred_take_counter("user-supplied-name", &metadata), None);
    assert_eq!(preferred_take_counter("openrouter", &Value::Null), Some("take_preferred_openrouter"));
}

async fn select_library_playlist_preferred_take(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(input): Json<PreferredTakeRequest>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    match state.library.select_preferred_take(&id, &input.song_id)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
    {
        library::PreferredTakeSelection::Selected(selection) => {
            if selection.changed {
                if let (Some(hub), Some(counter)) = (
                    state.hub.as_ref().filter(|hub| hub.telemetry_on()),
                    preferred_take_counter(&selection.song.engine_id, &selection.song.metadata),
                ) {
                    let hub = hub.for_scheduled_report();
                    if let Err(error) = tokio::task::spawn_blocking(move || hub.count(counter, 1)).await {
                        studio_log!("[Hub] Could not record preferred take: {error}");
                    }
                }
            }
            Ok(Json(serde_json::json!({
                "preferred_song_id": selection.song.id, "changed": selection.changed,
            })))
        }
        library::PreferredTakeSelection::PlaylistNotFound => Err(api_error(StatusCode::NOT_FOUND, "Playlist not found".into())),
        library::PreferredTakeSelection::NotPlayableMember => Err(api_error(StatusCode::BAD_REQUEST, "The preferred take must be a playable song in this playlist.".into())),
    }
}
async fn update_library_playlist(State(state):State<AppState>,Path(id):Path<String>,Json(input):Json<library::PlaylistInput>)->Result<Json<library::Playlist>,(StatusCode,Json<ApiError>)>{state.library.update_playlist(&id,input).map_err(|e|api_error(StatusCode::BAD_REQUEST,e.to_string()))?.map(Json).ok_or_else(||api_error(StatusCode::NOT_FOUND,"Playlist not found".into()))}
async fn delete_library_playlist(State(state):State<AppState>,Path(id):Path<String>)->Result<StatusCode,(StatusCode,Json<ApiError>)>{if state.library.delete_playlist(&id).map_err(|e|api_error(StatusCode::INTERNAL_SERVER_ERROR,e.to_string()))?{Ok(StatusCode::NO_CONTENT)}else{Err(api_error(StatusCode::NOT_FOUND,"Playlist not found".into()))}}

/// The proxy settings, and why the saved address cannot be used when it cannot:
/// requests then go straight out, and Settings says so.
async fn read_proxy() -> Json<Value> {
    let settings = net::current();
    let mut value = serde_json::to_value(&settings).unwrap_or(Value::Null);
    value["problem"] = serde_json::json!(settings.validated().err().map(|error| format!("{error:#}")));
    Json(value)
}

/// Takes effect at once for the studio's own requests; the window's browser
/// takes it at the next start.
async fn update_proxy(
    State(state): State<AppState>,
    Json(settings): Json<net::ProxySettings>,
) -> Result<Json<net::ProxySettings>, (StatusCode, Json<ApiError>)> {
    let settings = settings.validated().map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
    net::set(settings.clone());
    persist_studio_settings(&state)
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("the proxy is in use but was not saved: {error:#}")))?;
    Ok(Json(settings))
}

async fn test_proxy(Json(settings): Json<net::ProxySettings>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    net::test(settings).await.map(Json).map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))
}

async fn shutdown(state: AppState) {
    let _ = tokio::signal::ctrl_c().await;
    for stop in state.audio_cpp_music_stops.read().await.values() {
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    let engine_ready = !engine_is_paused(&state) && state.music_server.health().await;
    // Which program is actually answering here, and whether it can start an
    // engine at all. A second copy of the studio - a development build, say -
    // takes this port and the window then waits forever on an engine that
    // copy has no bundle for. Saying whose service this is turns a hang into
    // a sentence.
    let executable = std::env::current_exe().ok().map(|path| path.display().to_string());
    let location = engine_location(state.engine_options.read().await.clone(), None);
    let engine_available = location.configured_executable.is_some() || location.bundle_root.is_dir();
    Json(serde_json::json!({
        "status": "ok",
        "runtime": "native",
        "service_executable": executable,
        "engine_bundle_present": engine_available,
        "music_engine": {
            "id": PRIMARY_MUSIC_ENGINE_ID,
            "base_url": state.music_server.base_url,
            "reachable": engine_ready,
        }
    }))
}

async fn configuration(State(state): State<AppState>) -> Json<StudioConfiguration> {
    Json(state.configuration.read().await.clone())
}

async fn update_configuration(
    State(state): State<AppState>,
    Json(update): Json<StudioConfiguration>,
) -> Json<StudioConfiguration> {
    // A page that changes one capability sends one selection. Storing the
    // request verbatim then erased every other choice - which is how a studio
    // with a downloaded engine started answering "the local music engine is not
    // configured" after the assistant was pointed at a local model.
    let mut changed = Vec::new();
    let mut stored = state.configuration.write().await;
    for selection in update.selections {
        match stored.selections.iter_mut().find(|existing| existing.capability == selection.capability) {
            Some(existing) => {
                if existing.mode != selection.mode || existing.local_engine != selection.local_engine || existing.cloud_model != selection.cloud_model {
                    changed.push(selection.capability);
                }
                *existing = selection;
            }
            None => {
                changed.push(selection.capability);
                stored.selections.push(selection);
            }
        }
    }

    // The choice has to reach the code that does the work, or the button is
    // decoration. Speech-to-text is done by the karaoke stack, and the writing
    // assistant has its own provider; both follow this page now.
    // A page saves every role at once, each as it last read it: replaying an unchanged one would undo a choice made elsewhere since.
    for selection in stored.selections.iter().filter(|selection| changed.contains(&selection.capability)) {
        match selection.capability {
            Capability::SpeechToText => {
                let mut sync = state.lyrics_sync_config.write().await;
                let installed_parakeet = state.lyrics_sync.installed_parakeet(sync.runtime);
                sync.provider = match selection.mode {
                    ExecutionMode::OpenRouter => lyrics_sync::AsrProvider::OpenRouter,
                    ExecutionMode::Local => match selection.local_engine.as_deref() {
                        Some("whisper") => lyrics_sync::AsrProvider::Whisper,
                        Some("parakeet") => lyrics_sync::AsrProvider::Parakeet,
                        _ if installed_parakeet.is_some() => lyrics_sync::AsrProvider::Parakeet,
                        _ if state.lyrics_sync.crisper_model_ready() => lyrics_sync::AsrProvider::Whisper,
                        _ => sync.provider,
                    },
                };
                // picked because some Parakeet is there: the one named must be that one
                if sync.provider == lyrics_sync::AsrProvider::Parakeet && selection.local_engine.is_none() && !state.lyrics_sync.parakeet_ready(sync.runtime, sync.whisper_model.as_deref()) {
                    sync.whisper_model = installed_parakeet.map(String::from);
                }
                if selection.mode == ExecutionMode::OpenRouter {
                    sync.openrouter_model = selection.cloud_model.clone();
                }
            }
            Capability::PromptEnhancement => {
                let mut assistant = state.assistant.write().await;
                match selection.mode {
                    ExecutionMode::OpenRouter => {
                        assistant.provider = AssistantProvider::OpenRouter;
                        if let Some(model) = selection.cloud_model.clone() {
                            assistant.openrouter_model = Some(model);
                        }
                    }
                    ExecutionMode::Local if matches!(assistant.provider, AssistantProvider::Agent | AssistantProvider::Cli) => {}
                    ExecutionMode::Local => {
                        // Whichever local shape is set up: a managed model the
                        // studio downloaded, or a server the user runs.
                        assistant.provider = if assistant.managed_model.is_some() || assistant.managed_path.is_some() {
                            AssistantProvider::Managed
                        } else {
                            AssistantProvider::Local
                        };
                    }
                }
            }
            _ => {}
        }
    }

    let configuration = stored.clone();
    drop(stored);
    let _ = persist_studio_settings(&state).await;
    Json(configuration)
}

async fn engine_options(State(state): State<AppState>) -> Json<Value> {
    let mut options = state.engine_options.read().await.clone();
    if let Ok(plan) = cached_engine_gpu() {
        options.resolved_cuda_gpu = plan.resolved_cuda_gpu;
        options.resolved_vulkan_gpu = plan.resolved_vulkan_gpu;
    }
    // Which executable a start takes, said here rather than only in the
    // engine log: the environment when it is pinned, the saved path, the
    // bundled engine - and what is running now, so "did my change apply?"
    // has an answer on the page itself.
    let from_environment = env::var_os("YUE_ENGINE_BIN");
    let mut executable = from_environment
        .clone()
        .map(|path| path.to_string_lossy().into_owned())
        .or_else(|| options.engine_bin.clone().filter(|path| !path.trim().is_empty()));
    let executable_source = if options.backend == music_engine::yue_server::ComputeBackend::Hip {
        executable = state.engine_hip.selected_path(false).await.ok().map(|path| path.display().to_string());
        "managed_hip"
    } else if from_environment.is_some() {
        "environment"
    } else if executable.is_some() {
        "settings"
    } else {
        "bundled"
    };
    // a start holds the engine for as long as it takes (a download, the weights): the page is answered now
    let (running, starting, launched) = match state.engine.try_lock() {
        // canonicalised paths carry the verbatim prefix, which the saved path and the environment do not
        Ok(mut engine) => {
            let launched = engine.as_mut().and_then(|engine| engine.process_alive().then(|| engine.config().options.clone()));
            let executable = engine.as_ref().map(|engine| music_engine::yue_server::strip_verbatim(&engine.config().executable).display().to_string());
            (executable, false, launched)
        }
        Err(_) => (None, true, None),
    };
    let running_gpu_name = if let Some(launch) = &launched {
        if let Some(uuid) = &launch.cuda_visible_device {
            let name = ENGINE_GPU_CACHE.read().expect("GPU cache lock poisoned").as_ref()
                .and_then(|cache| cache.cuda_inventory.as_ref().ok())
                .and_then(|cards| cards.iter().find(|card| uuid.eq_ignore_ascii_case(&card.uuid)))
                .map_or_else(|| uuid.clone(), |card| card.name.clone());
            Some(name)
        } else {
            state.running_vulkan_gpu.read().await.as_ref().map(|card| card.name.clone())
        }
    } else {
        None
    };
    // A cache fitted after running out of memory is what an empty field stands for, so it is never "pending".
    let backbone = selected_engine_models(&state).await.ok().map(|models| models.backbone);
    let fitted = backbone.as_deref().and_then(|backbone| options.fitted_max_seq.get(&options.fitted_key(backbone)?).copied());
    let saved_max_seq = options.effective_max_seq(backbone.as_deref()).unwrap_or(MODEL_CONTEXT);
    // What the running engine was started with, so the page says what is in effect, not only what is saved.
    let keep = state.keep_decision.read().await.clone();
    let in_effect = launched.map(|launched| {
        serde_json::json!({
            "max_seq": launched.max_seq.unwrap_or(MODEL_CONTEXT),
            "max_seq_reason": match (options.max_seq, launched.max_seq) {
                (Some(_), _) => "set",
                (None, None) => "full",
                (None, running) if running == fitted => "fitted",
                // fitted when this engine started and reset since: the next start takes the saved value
                (None, Some(_)) => "fitted_before",
            },
            "flash_attention": !launched.disable_flash_attention,
            "nar_chunk_seconds": launched.nar_chunk.map(|frames| (f64::from(frames) / SEMANTIC_FRAMES_PER_SECOND).round() as u64),
            "kv_q8": launched.kv_q8,
            "keep_loaded": launched.keep_loaded,
            "keep_loaded_reason": keep.as_ref().map(|decision| decision.reason),
            "keep_loaded_need_gb": keep.as_ref().and_then(|decision| decision.need_gib),
            "keep_loaded_free_gb": keep.as_ref().and_then(|decision| decision.free_gib),
        })
    });
    // the type of KV cache the running engine took, and why: Auto's choice comes with the GiB it weighed
    let kv_cache_now = *state.kv_cache_running.read().await;
    Json(serde_json::json!({
        "options": options,
        "platform": std::env::consts::OS,
        "gpu_reselect": state.gpu_reselect.load(std::sync::atomic::Ordering::Relaxed),
        "running_gpu_name": running_gpu_name,
        "audio_cpp_keep_loaded": state.acpp.music_keep().map(|decision| serde_json::json!({
            "keep_loaded": decision.keep,
            "keep_loaded_reason": decision.reason,
            "keep_loaded_need_gb": decision.need_gib,
            "keep_loaded_free_gb": decision.free_gib,
        })),
        "in_effect": in_effect,
        "saved_max_seq": saved_max_seq,
        "effective_max_batch": options.effective_max_batch(),
        // why a KV cache in Q8 does not apply on this machine: "processor" or "flash_attention_off"
        "kv_q8_off_reason": options.kv_q8_off_reason(),
        "kv_cache_now": kv_cache_now,
        "restart_required_to_apply": true,
        "executable": executable,
        "executable_source": executable_source,
        "running_executable": running,
        "engine_starting": starting,
    }))
}

/// Stores the launch flags and restarts the engine if it is running, because
/// upstream reads them once at startup.
async fn update_engine_options(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    use hardware::GpuChoice;
    use music_engine::yue_server::ComputeBackend;
    let mut request = serde_json::from_value::<EngineOptions>(body)
        .map_err(|error| api_error(StatusCode::UNPROCESSABLE_ENTITY, error.to_string()))?.migrated();
    if request.backend == ComputeBackend::Hip {
        state.engine_hip.verified_executable().await.map_err(|error| api_error(StatusCode::CONFLICT, error))?;
    }
    request.validate_gpu().map_err(|error| api_error(StatusCode::BAD_REQUEST, error))?;
    if request.max_batch.is_some_and(|value| value == 0 || value > 8) {
        return Err(api_error(StatusCode::BAD_REQUEST, "max_batch must be between 1 and 8".into()));
    }
    if request.max_seq.is_some_and(|value| !(MIN_MAX_SEQ..=24576).contains(&value)) {
        return Err(api_error(StatusCode::BAD_REQUEST, format!("max_seq must be between {MIN_MAX_SEQ} and 24576")));
    }
    if request.vae_core.is_some_and(|value| !(64..=4096).contains(&value)) {
        return Err(api_error(StatusCode::BAD_REQUEST, "vae_core must be between 64 and 4096".into()));
    }
    if request.vae_halo.is_some_and(|value| value > 256) {
        return Err(api_error(StatusCode::BAD_REQUEST, "vae_halo must be at most 256".into()));
    }
    if request.chunk_overlap_seconds.is_some_and(|value| value > CHUNK_OVERLAP_MAX_SECONDS) {
        return Err(api_error(StatusCode::BAD_REQUEST, format!("chunk_overlap_seconds must be at most {CHUNK_OVERLAP_MAX_SECONDS}")));
    }
    // A line the engine could not be started with is refused here, while the
    // form can still say so, rather than at the restart that would fail.
    let extra = music_engine::yue_server::split_extra_args(&request.extra_args).map_err(|reason| api_error(StatusCode::BAD_REQUEST, reason))?;
    if let Some(flag) = studio_owned_flag(&extra) {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            format!("{flag} is passed to the engine by the studio itself, so it can be found and asked for a song; it cannot be added here"),
        ));
    }
    // And a custom engine that is not on disk yet would only be noticed at a
    // restart that fails; the path is stored the way it will be read.
    request.engine_bin = validated_engine_bin(request.engine_bin.clone()).map_err(|reason| api_error(StatusCode::BAD_REQUEST, reason))?;
    if let Some(GpuChoice::Uuid(identity)) = &mut request.gpu {
        if request.backend == ComputeBackend::Vulkan || identity.starts_with("vulkan:") {
            *identity = VulkanIdentity::parse(identity).expect("Vulkan identity was validated").canonical();
        }
    }
    let changed = write_studio_settings(&state, None, Some(&mut request)).await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("the settings could not be saved: {error}")))?;

    let restarted = changed && restart_idle_engine(&state).await.map_err(|error| api_error(StatusCode::SERVICE_UNAVAILABLE, error))?;
    Ok(Json(serde_json::json!({
        "options": request,
        "effective_max_batch": request.effective_max_batch(),
        "engine_restarted": restarted,
    })))
}

/// Forgets the KV cache fitted to this card and model set after it ran out of memory, so the next start takes the
/// model's full context again; the engine is restarted with it when it is running.
async fn reset_fitted_max_seq(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let models = selected_engine_models(&state).await.map_err(|error| api_error(StatusCode::CONFLICT, error))?;
    let removed = {
        let mut options = state.engine_options.write().await;
        options.fitted_key(&models.backbone).and_then(|key| options.fitted_max_seq.remove(&key)).is_some()
    };
    persist_studio_settings(&state).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("the settings could not be saved: {error}")))?;
    let restarted = removed && restart_idle_engine(&state).await.map_err(|error| api_error(StatusCode::SERVICE_UNAVAILABLE, error))?;
    Ok(Json(serde_json::json!({ "reset": removed, "engine_restarted": restarted })))
}

/// Saved settings apply at the next launch if the engine already has work.
async fn restart_idle_engine(state: &AppState) -> Result<bool, String> {
    if engine_at_work(state).await { return Ok(false); }
    let _restart = state.engine_use.write().await;
    // A submitter may have handed a song to the engine while we waited.
    if engine_is_paused(state) || engine_at_work(state).await || !state.music_server.health().await { return Ok(false); }
    restart_engine(state).await?;
    Ok(true)
}

const ENGINE_PAUSED_MESSAGE: &str = "The local YuE2 engine is paused. Resume it before starting a new task.";

fn engine_is_paused(state: &AppState) -> bool {
    state.engine_paused.load(std::sync::atomic::Ordering::Acquire)
}

async fn pause_local_engine(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let busy = || api_error(StatusCode::CONFLICT, "Finish or cancel the current song or score before pausing the engine.".into());
    let _exclusive = state.engine_use.try_write().map_err(|_| busy())?;
    if state.jobs.read().await.values().any(song_in_engine) {
        return Err(busy());
    }
    if !engine_is_paused(&state) {
        let mut engine = state.engine.lock().await;
        if let Some(engine) = engine.as_mut() {
            tokio::task::block_in_place(|| engine.stop(std::time::Duration::from_secs(10)))
                .map_err(|error| api_error(StatusCode::SERVICE_UNAVAILABLE, error.to_string()))?;
        } else if state.music_server.health().await {
            return Err(api_error(StatusCode::CONFLICT, "The local engine is managed outside Studio and cannot be paused here.".into()));
        }
        state.engine_paused.store(true, std::sync::atomic::Ordering::Release);
        music_engine::yue_server::note_in_log("the local YuE2 engine was paused on request");
    }
    Ok(Json(serde_json::json!({ "engine_paused": true })))
}

async fn resume_local_engine(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let _exclusive = state.engine_use.try_write()
        .map_err(|_| api_error(StatusCode::CONFLICT, "The engine is busy. Resume it when the current task finishes.".into()))?;
    if engine_is_paused(&state) {
        state.engine_paused.store(false, std::sync::atomic::Ordering::Release);
        if let Err(error) = restart_engine(&state).await {
            state.engine_paused.store(true, std::sync::atomic::Ordering::Release);
            return Err(api_error(StatusCode::SERVICE_UNAVAILABLE, error));
        }
        music_engine::yue_server::note_in_log("the local YuE2 engine was resumed on request");
    }
    Ok(Json(serde_json::json!({ "engine_paused": false })))
}

async fn restart_local_engine(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let _restart = state.engine_use.write().await;
    if engine_is_paused(&state) {
        return Err(api_error(StatusCode::CONFLICT, ENGINE_PAUSED_MESSAGE.into()));
    }
    // The button waits for a score's result. A song it ends is named in the log.
    if engine_at_work(&state).await {
        music_engine::yue_server::note_in_log(&format!("{RESTARTED_UNDER_A_SONG}; that song is lost"));
    }
    restart_engine(&state).await.map_err(|error| api_error(StatusCode::SERVICE_UNAVAILABLE, error))?;
    Ok(Json(serde_json::json!({ "engine_id": PRIMARY_MUSIC_ENGINE_ID, "restarted": true })))
}

/// Opens the native file picker for an engine executable. The window is a
/// browser and cannot open one itself, so the studio picks on its behalf and
/// hands the path back; nothing changes until the user saves the options, the
/// same as every other field on that page.
async fn pick_engine_executable() -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let picked = tokio::task::spawn_blocking(|| {
        let mut dialog = rfd::FileDialog::new().set_title("The engine executable to run instead of the bundled one".to_string());
        // An extension filter would hide a Linux build, which has none.
        #[cfg(windows)]
        {
            dialog = dialog.add_filter("Engine executable", &["exe"]);
        }
        dialog.pick_file()
    })
    .await
    .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(Json(serde_json::json!({
        "picked": picked.is_some(),
        "path": picked.map(|path| path.to_string_lossy().into_owned()),
    })))
}

/// A job is running and the engine the studio started is still a running process.
async fn engine_at_work(state: &AppState) -> bool {
    let working = state.jobs.read().await.values().any(song_in_engine);
    (working || score_at_work(state).await) && state.engine.lock().await.as_mut().is_some_and(|engine| engine.process_alive())
}

/// Stops the local engine and assistant under the caller's exclusive engine-use lock.
/// Returns whether the caller should restore the engine afterwards.
async fn stop_engine_and_assistant(state: &AppState) -> Result<bool, String> {
    let was_running = {
        let mut supervisor = state.engine.lock().await;
        match supervisor.as_mut() {
            Some(engine) => tokio::task::block_in_place(|| engine.stop(std::time::Duration::from_secs(10)))
                .map_err(|error| format!("could not stop the local engine: {error:#}"))?
                .was_running,
            None => false,
        }
    };
    state.assistant_runtime.stop().await;
    Ok(was_running)
}

/// Starts the engine again with the saved options; an engine that does not start is counted for the hub by a reason
/// that names no path on the computer.
async fn restart_engine(state: &AppState) -> Result<(), String> {
    if engine_is_paused(state) { return Ok(()); }
    *state.engine_start_error.write().await = None;
    let started = start_engine_again(state).await;
    *state.engine_start_error.write().await = started.as_ref().err().cloned();
    if let Err(error) = &started {
        count_engine_failure(state, error);
    }
    started
}

fn count_engine_failure(state: &AppState, error: &str) {
    if let Some(hub) = &state.hub {
        hub.count("engine_failed", 1);
        hub.failed("engine", &engine_failure_code(error));
    }
}

/// Whether the watchdog's start that just ended is a failure not yet said: the first of a run of failed starts is,
/// the ones after it are not until a start succeeds.
fn failure_is_new(complained: &mut bool, started: bool) -> bool {
    if started {
        *complained = false;
        return false;
    }
    !std::mem::replace(complained, true)
}

/// What an engine that did not start died of, for the hub: the exit code and Windows' record of the fault when there
/// is one, else the kind of failure - never a path, so one cause is one row.
fn engine_failure_code(error: &str) -> String {
    let error = engine_error_summary(error);
    if let Some(at) = error.find("exited during startup with status") {
        let rest = &error[at + "exited during startup with status".len()..];
        let exit = rest.split(';').next().unwrap_or_default().trim().trim_start_matches("exit code:").trim();
        let fault = rest.split_once("; ").map(|(_, fault)| format!("; {fault}")).unwrap_or_default();
        return format!("exited during startup {exit}{fault}");
    }
    ENGINE_FAILURES.iter().find(|(marker, ..)| error.contains(marker)).map(|(_, kind, _)| kind.to_string()).unwrap_or_else(|| "other".into())
}

/// The marker in an engine's startup error, the hub's name for that kind of failure and the code the window
/// translates into words and an action.
const ENGINE_FAILURES: [(&str, &str, &str); 12] = [
    ("Install the missing libraries for this YuE2 device", "runtime libraries missing", "yue2_runtime_missing"),
    ("stopped producing output", "engine start stalled", "engine_start_stalled"),
    ("did not finish starting within", "engine start over the time cap", "engine_start_cap"),
    ("did not pass GET /health", "no answer before the startup timeout", "engine_no_answer"),
    ("CUDA backend", "CUDA backend missing", "cuda_backend_missing"),
    ("runtime libraries could not be installed", "runtime libraries not installed", "runtime_libraries_failed"),
    ("has no device", "device not present", "device_missing"),
    ("runs neither CUDA build", "CUDA not supported by the card or driver", "cuda_unsupported"),
    ("still answering on the engine port", "engine port busy", "engine_port_busy"),
    ("runtime was not found", "engine runtime not found", "engine_runtime_missing"),
    ("no model set is selected", "no model set selected", "model_set_not_selected"),
    ("graphics card chosen in Settings", "chosen card not present", "chosen_card_missing"),
];

fn engine_error_summary(error: &str) -> &str {
    error.split_once("; last line: ")
        .filter(|(summary, _)| summary.contains("did not pass GET /health"))
        .map_or(error, |(summary, _)| summary)
}

/// The window's code for an engine that did not start.
pub(crate) fn engine_error_code(error: &str) -> &'static str {
    let error = engine_error_summary(error);
    if error.contains("exited during startup with status") {
        return "engine_exited";
    }
    ENGINE_FAILURES.iter().find(|(marker, ..)| error.contains(marker)).map_or("engine_failed", |(.., code)| code)
}

async fn start_engine_again(state: &AppState) -> Result<(), String> {
    start_engine_again_with(state, None).await
}

async fn start_engine_again_with(
    state: &AppState,
    transition: Option<&(dyn Fn(music_pair::Stage) -> bool + Sync)>,
) -> Result<(), String> {
    refresh_engine_gpu_cache(state).await?;
    let plan = engine_device_plan(state).await?;
    start_engine_again_with_runtime(state, plan, transition, transition.is_none()).await
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct EngineDevicePlan {
    options: EngineOptions,
    chain: Vec<music_engine::yue_server::ComputeBackend>,
}

impl EngineDevicePlan {
    fn runtime_cuda(&self) -> Option<hardware::CudaBuild> {
        use music_engine::yue_server::ComputeBackend;
        match self.chain.first() {
            Some(ComputeBackend::Cuda | ComputeBackend::Auto) => self.options.cuda_build(),
            _ => None,
        }
    }

    fn runtime_ready(&self, installed: impl FnOnce(Option<hardware::CudaBuild>) -> bool) -> bool {
        self.options.backend == music_engine::yue_server::ComputeBackend::Hip || installed(self.runtime_cuda())
    }
}

async fn engine_device_plan(state: &AppState) -> Result<EngineDevicePlan, String> {
    let saved = state.engine_options.read().await;
    let mut options = saved.clone();
    let plan = cached_engine_gpu()?;
    options.resolved_cuda_gpu = plan.resolved_cuda_gpu;
    options.resolved_vulkan_gpu = plan.resolved_vulkan_gpu;
    drop(saved);
    let chain = options.device_chain(&state.failed_devices.read().await);
    Ok(EngineDevicePlan { options, chain })
}

async fn watchdog_lease_after_runtime<'a>(
    engine_use: &'a RwLock<()>,
    prepare: impl std::future::Future<Output = (Result<EngineDevicePlan, String>, Result<(), String>)>,
    current_plan: impl std::future::Future<Output = Result<EngineDevicePlan, String>>,
) -> Option<(tokio::sync::RwLockWriteGuard<'a, ()>, Result<EngineDevicePlan, String>)> {
    let (prepared, runtime) = prepare.await;
    let lease = engine_use.try_write().ok()?;
    if prepared != current_plan.await {
        return None;
    }
    Some((lease, runtime.and(prepared)))
}

async fn prepare_watchdog_runtime(state: &AppState) -> (Result<EngineDevicePlan, String>, Result<(), String>) {
    if let Err(error) = refresh_engine_gpu_cache(state).await {
        return (Err(error), Ok(()));
    }
    let plan = engine_device_plan(state).await;
    let runtime = async {
        if let Ok(plan) = &plan {
            for &backend in &plan.chain {
                let attempt = EngineOptions { backend, ..plan.options.clone() };
                ensure_engine_start_runtime(state, &attempt, true).await?;
            }
        }
        Ok(())
    }.await;
    (plan, runtime)
}

async fn ensure_engine_start_runtime(state: &AppState, options: &EngineOptions, may_install: bool) -> Result<(), String> {
    let cuda = options.cuda_build();
    if options.backend == music_engine::yue_server::ComputeBackend::Hip || state.engine_runtime.is_ready(cuda) {
        return Ok(());
    }
    if !may_install {
        return Err("Install the missing libraries for this YuE2 device first.".into());
    }
    state.engine_runtime.install_missing(cuda).await
        .map_err(|error| format!("the engine's runtime libraries could not be installed: {error}"))
}

async fn start_engine_again_with_runtime(
    state: &AppState,
    plan: EngineDevicePlan,
    transition: Option<&(dyn Fn(music_pair::Stage) -> bool + Sync)>,
    may_install_runtime: bool,
) -> Result<(), String> {
    use music_engine::yue_server::ComputeBackend;
    let report = |stage| {
        if transition.is_some_and(|update| !update(stage)) {
            Err("Music pair selection was superseded.".to_string())
        } else {
            Ok(())
        }
    };
    let EngineDevicePlan { options, chain } = plan;
    let hip_executable = if options.backend == ComputeBackend::Hip {
        Some(state.engine_hip.verified_executable().await?)
    } else {
        None
    };
    let mut supervisor = state.engine.lock().await;
    let owned = supervisor.is_some();
    if let Some(engine) = supervisor.as_mut() {
        report(music_pair::Stage::Unloading)?;
        tokio::task::block_in_place(|| engine.stop(std::time::Duration::from_secs(10)))
            .map_err(|error| format!("stopping the local engine failed: {error}"))?;
    }
    // The port has to answer to nothing before a start can mean the new
    // options: a start reuses whatever is already healthy there, so a process
    // that outlived its stop would keep running with the old flags while the
    // restart claimed to have applied new ones.
    if owned {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while state.music_server.health().await && std::time::Instant::now() < deadline {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        if state.music_server.health().await {
            return Err("something is still answering on the engine port after the engine was stopped; the new options cannot be applied until it is gone".into());
        }
    }
    // Launch flags are read once at engine startup. If something this service
    // does not own is still listening, starting again would silently reuse it
    // and the new flags would never take effect — report that instead of
    // claiming a restart that did not happen.
    if !owned && state.music_server.health().await {
        return Err(
            "An engine that this application did not start is already running on the engine port.              Close it and try again, otherwise the new options cannot be applied."
                .into(),
        );
    }
    // Nothing can start until the libraries the engine binary imports are on
    // disk: Windows resolves them before the process runs, so a missing cuBLAS
    // is not a slow start, it is no start at all. This is the path the studio
    // actually takes on launch, so the fetch belongs here rather than only in
    // the endpoint nothing calls.
    report(music_pair::Stage::StartingEngine)?;
    let mut last_error = String::new();
    for (index, device) in chain.iter().copied().enumerate() {
        let mut attempt = EngineOptions { backend: device, ..options.clone() };
        let cuda = attempt.cuda_build();
        ensure_engine_start_runtime(state, &attempt, may_install_runtime).await?;
        // The engine needs the device during initialization. Free it before
        // starting, then generation loads any remaining weights on demand.
        free_the_card_for_the_engine(state).await;
        if !attempt.uses_vulkan() {
            attempt.resolved_vulkan_gpu = None;
        }
        let models = selected_engine_models(state).await?;
        let backbone = models.backbone.clone();
        if attempt.max_seq.is_none() {
            if let Some(fitted) = attempt.effective_max_seq(Some(&backbone)) {
                music_engine::yue_server::note_in_log(&format!("KV cache {fitted}, fitted after the card ran out of memory on a song"));
            }
        }
        // what the card has free before the weights load: Auto weighs the cache against it, and each request's tracks
        // are fitted to it (`tracks_for_request`)
        let free_gib = attempt.card_free_gib();
        attempt.card_free_mib = free_gib.map(|gib| (gib * 1024.0) as u64);
        // whether the models stay between songs is decided first: what the set keeps on the card depends on it
        let keep = attempt.keep_choice(Some(&backbone), cuda.is_some(), attempt.card_free_at_start());
        attempt.auto_keeps = keep.keep;
        music_engine::yue_server::note_in_log(&keep.line());
        EVICT_FAILED.store(false, std::sync::atomic::Ordering::SeqCst);
        let kv = attempt.kv_cache_choice(Some(&backbone), attempt.card_free_at_start());
        music_engine::yue_server::note_in_log(&kv_cache_line(&kv, attempt.effective_max_batch(), attempt.effective_max_seq(Some(&backbone)).unwrap_or(MODEL_CONTEXT)));
        if let Some(reason) = attempt.flash_attention_off_reason() {
            let chunk = match attempt.nar_chunk(Some(&backbone)) {
                Some(frames) => format!("; acoustic chunks of {frames} frames for the card's memory"),
                None => String::new(),
            };
            music_engine::yue_server::note_in_log(&format!("flash-attention off on {}: {reason}{chunk}", device_name(device)));
        }
        let mut location = engine_location(attempt.clone(), Some(&backbone));
        if let Some(binary) = &hip_executable {
            location.configured_executable = Some(binary.clone());
        }
        let config = location.resolve(models)
            .map_err(|error| format!("the local engine runtime was not found: {error}"))?;
        let mut engine = music_engine::yue_server::YueServerSupervisor::new(config).map_err(|error| error.to_string())?;
        const YUE_STARTUP_WAIT: music_engine::yue_server::StartupWait = music_engine::yue_server::StartupWait {
            stall: std::time::Duration::from_secs(120),
            cap: std::time::Duration::from_secs(15 * 60),
        };
        report(music_pair::Stage::LoadingModel)?;
        match tokio::task::block_in_place(|| engine.ensure_started(YUE_STARTUP_WAIT)) {
            Ok(_) => {
                report(music_pair::Stage::LoadingModel)?;
                *state.running_cache_fit.write().await = CacheFit {
                    max_seq: engine.config().options.max_seq.unwrap_or(MODEL_CONTEXT),
                    key: attempt.fitted_key(&backbone),
                };
                *state.running_vulkan_gpu.write().await = attempt.resolved_vulkan_gpu;
                *state.kv_cache_running.write().await = Some(kv);
                *state.keep_decision.write().await = Some(keep.clone());
                // a new engine holds nothing until its first song ends
                *state.engine_idle_since.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = None;
                if kv.q8 && kv.reason == "does_not_fit" && !state.kv_q8_told.swap(true, std::sync::atomic::Ordering::Relaxed) {
                    *state.kv_q8_notice.write().await = Some(kv);
                }
                *supervisor = Some(engine);
                *state.active_device.write().await = Some(device);
                if let (Some(hub), Some(name)) = (&state.hub, hub_device(device)) {
                    hub.computes_on(name);
                }
                if options.backend == ComputeBackend::Auto {
                    music_engine::yue_server::note_in_log(&format!("computing on {}", device_name(device)));
                }
                return Ok(());
            }
            Err(error) => {
                let run = last_run_log();
                // why a CUDA backend that loaded has no device: an old driver, mostly
                let cuda = run.lines().find_map(|line| line.split_once("failed to initialize CUDA: ").map(|(_, why)| format!(" CUDA said: {}.", why.trim())));
                last_error = match absent_device(&run) {
                    Some((name, available)) => format!(
                        "The engine has no device {name} on this computer; it sees {available}.{} Choose Auto in Settings, Engine, or one of those devices.",
                        cuda.unwrap_or_default()
                    ),
                    None => format!("the local engine did not start: {error}"),
                };
                // Only Auto moves on, and never past a card that ran out of
                // memory: Vulkan has no more of it, and the reason is shown.
                let next = chain.get(index + 1).copied();
                let (moves_on, leaves_the_device) = after_a_failed_start(&run.to_lowercase());
                match next {
                    Some(next) if options.backend == ComputeBackend::Auto && moves_on => {
                        music_engine::yue_server::note_in_log(&format!(
                            "{} did not start ({error}); trying {}",
                            device_name(device),
                            device_name(next)
                        ));
                        if leaves_the_device {
                            music_engine::yue_server::note_in_log(&format!("{} failed on this machine; leaving it for this session", device_name(device)));
                            state.failed_devices.write().await.push(device);
                        }
                    }
                    _ => return Err(last_error),
                }
            }
        }
    }
    Err(last_error)
}

struct EngineGpuCache {
    cuda_inventory: Result<hardware::Cards, String>,
    vulkan_inventory: Result<Vec<VulkanGpu>, String>,
    resolved: Result<EngineOptions, String>,
    tools: Result<EngineOptions, String>,
}

impl EngineGpuCache {
    fn resolve(
        backend: music_engine::yue_server::ComputeBackend,
        gpu: Option<hardware::GpuChoice>,
        cuda_inventory: Result<hardware::Cards, String>,
        vulkan_inventory: Result<Vec<VulkanGpu>, String>,
        query: impl FnOnce(Option<&str>, &str) -> Result<String, String>,
    ) -> Self {
        use music_engine::yue_server::ComputeBackend::{Auto, Cpu, Vulkan};

        let tool_backend = match (backend, &gpu) {
            (Cpu, Some(hardware::GpuChoice::Uuid(identity))) if identity.starts_with("vulkan:") => Vulkan,
            (Cpu, _) => Auto,
            _ => backend,
        };
        let tools = resolve_engine_device(tool_backend, gpu.clone(), &cuda_inventory, &vulkan_inventory, query);
        let resolved = if backend == Cpu {
            let music = EngineOptions { backend, gpu, ..Default::default() };
            music.validate_gpu().map(|()| music)
        } else {
            tools.clone()
        };
        Self { cuda_inventory, vulkan_inventory, resolved, tools }
    }
}

static ENGINE_GPU_CACHE: std::sync::RwLock<Option<EngineGpuCache>> = std::sync::RwLock::new(None);

/// Plans and readers of a spawned command's device choice, for the tests of every spawn site.
#[cfg(test)]
pub(crate) mod gpu_plan_fixtures {
    use super::{CudaLaunchGpu, EngineOptions, VulkanGpu};
    use std::ffi::OsStr;

    pub const UUID: &str = "GPU-00000000-0000-0000-0000-000000000002";

    pub fn cuda(compute: (u32, u32), build: Option<crate::hardware::CudaBuild>) -> EngineOptions {
        EngineOptions {
            resolved_cuda_gpu: Some(CudaLaunchGpu {
                uuid: UUID.into(), name: "NVIDIA".into(), compute, driver: 590, build, memory_mib: 8192, free_mib: None,
            }),
            ..Default::default()
        }
    }

    pub fn vulkan() -> EngineOptions {
        EngineOptions {
            resolved_vulkan_gpu: Some(VulkanGpu {
                index: 1, identity: "vulkan:1002:Radeon".into(), vendor: 0x1002, name: "Radeon".into(), memory_bytes: 8 << 30, free_memory_bytes: None,
            }),
            ..Default::default()
        }
    }

    pub fn args(command: &std::process::Command) -> Vec<String> {
        command.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect()
    }

    pub fn env<'a>(command: &'a std::process::Command, key: &str) -> Option<&'a OsStr> {
        command.get_envs().find(|(name, _)| *name == OsStr::new(key)).and_then(|(_, value)| value)
    }
}

fn cached_engine_gpu() -> Result<EngineOptions, String> {
    ENGINE_GPU_CACHE.read().expect("GPU cache lock poisoned").as_ref()
        .ok_or("GPU plan has not been initialized")?.resolved.clone()
}

fn cached_tool_gpu() -> Result<EngineOptions, String> {
    ENGINE_GPU_CACHE.read().expect("GPU cache lock poisoned").as_ref()
        .ok_or("GPU plan has not been initialized")?.tools.clone()
}

async fn build_engine_gpu_cache(options: &EngineOptions) -> Result<EngineGpuCache, String> {
    let (backend, gpu) = (options.backend, options.gpu.clone());
    tokio::task::spawn_blocking(move || {
        static INHERITED_MASK: std::sync::OnceLock<Option<std::ffi::OsString>> = std::sync::OnceLock::new();
        let mask = INHERITED_MASK.get_or_init(|| env::var_os("CUDA_VISIBLE_DEVICES"));
        let cuda_inventory = visible_cuda_cards(hardware::ask_nvidia_smi_for_cards(), mask.as_deref(), cuda_driver_visible_uuids);
        let vulkan_inventory = vulkan_gpu_inventory();
        EngineGpuCache::resolve(backend, gpu, cuda_inventory, vulkan_inventory, query_nvidia_gpu)
    }).await.map_err(|error| format!("could not compute the GPU plan: {error}"))
}

async fn refresh_engine_gpu_cache(state: &AppState) -> Result<(), String> {
    let saved = state.engine_options.read().await;
    let plan = build_engine_gpu_cache(&saved).await?;
    *ENGINE_GPU_CACHE.write().expect("GPU cache lock poisoned") = Some(plan);
    Ok(())
}

fn visible_cuda_cards(
    cards: Option<hardware::Cards>, mask: Option<&std::ffi::OsStr>,
    driver_uuids: impl FnOnce() -> anyhow::Result<Vec<String>>,
) -> Result<hardware::Cards, String> {
    let cards = cards.ok_or_else(|| "nvidia-smi did not report a complete NVIDIA GPU inventory".to_owned())?;
    let Some(mask) = mask else {
        if cards.len() < 2 {
            return Ok(cards);
        }
        let order = driver_uuids().map_err(|error| format!("could not read the CUDA device order: {error:#}"))?;
        return order.iter().map(|uuid| cards.iter().find(|card| uuid.eq_ignore_ascii_case(&card.uuid))
            .cloned().ok_or_else(|| format!("CUDA device {uuid} is not in the NVIDIA inventory"))).collect();
    };
    let unreadable = || format!("CUDA_VISIBLE_DEVICES ({}) cannot be resolved to NVIDIA GPUs", mask.to_string_lossy());
    let mask = mask.to_str().ok_or_else(unreadable)?;
    let entries: Vec<_> = mask.split(',').collect();
    let driver_order = if entries.iter().any(|entry| entry.parse::<u32>().is_ok()) {
        let order = driver_uuids().map_err(|error| format!("{}: {error:#}", unreadable()))?;
        if order.len() != entries.len() {
            return Err(unreadable());
        }
        order
    } else {
        Vec::new()
    };
    entries.into_iter().enumerate().map(|(position, entry)| {
        let mut matches = cards.iter().filter(|card| match driver_order.get(position) {
            Some(uuid) if entry.parse::<u32>().is_ok() => uuid.eq_ignore_ascii_case(&card.uuid),
            uuid => entry.len() > 4 && entry.starts_with("GPU-")
                && card.uuid.to_ascii_lowercase().starts_with(&entry.to_ascii_lowercase())
                && uuid.is_none_or(|uuid| uuid.eq_ignore_ascii_case(&card.uuid)),
        });
        match (matches.next(), matches.next()) {
            (Some(card), None) => Ok(card.clone()),
            _ => Err(unreadable()),
        }
    }).collect()
}

fn resolve_engine_device(
    backend: music_engine::yue_server::ComputeBackend,
    gpu: Option<hardware::GpuChoice>,
    cuda_inventory: &Result<hardware::Cards, String>,
    vulkan_inventory: &Result<Vec<VulkanGpu>, String>,
    query: impl FnOnce(Option<&str>, &str) -> Result<String, String>,
) -> Result<EngineOptions, String> {
    use music_engine::yue_server::ComputeBackend::{Auto, Cuda, Vulkan};
    let mut plan = EngineOptions { backend, gpu, ..Default::default() };
    plan.validate_gpu()?;
    let chosen = match plan.gpu.as_ref() {
        Some(hardware::GpuChoice::Uuid(uuid)) => Some(uuid.as_str()),
        _ => None,
    };
    if matches!(backend, Auto | Cuda) && !cfg!(target_os = "macos") {
        let card = match cuda_inventory {
            Ok(cards) => match chosen {
                Some(uuid) => Some(cards.iter().find(|card| uuid.eq_ignore_ascii_case(&card.uuid))
                    .ok_or_else(|| format!("The graphics card chosen in Settings ({uuid}) is missing or outside CUDA_VISIBLE_DEVICES; choose a visible card or Auto."))?),
                None => cards.first(),
            },
            Err(error) if backend == Cuda => return Err(format!("CUDA is unavailable: {error}. Update the NVIDIA driver or choose Vulkan in Settings.")),
            Err(_) => None,
        };
        if let Some(card) = card {
            let result = CudaLaunchGpu::resolve(card, query)
                .and_then(|gpu| gpu.build.map(|_| gpu).ok_or_else(|| format!("{} runs neither packaged CUDA build", card.name)));
            match result {
                Ok(gpu) => plan.resolved_cuda_gpu = Some(gpu),
                Err(error) if backend == Cuda => return Err(format!("CUDA is unavailable: {error}. Update the NVIDIA driver or choose Vulkan in Settings.")),
                Err(error) => music_engine::yue_server::note_in_log(&format!("CUDA unavailable ({error}); using the next Auto backend")),
            }
        } else if backend == Cuda {
            return Err("CUDA is unavailable: no visible NVIDIA GPU. Update the NVIDIA driver or choose Vulkan in Settings.".into());
        }
    }
    if backend == Vulkan {
        let inventory = vulkan_inventory.as_ref().map_err(Clone::clone)?;
        plan.resolved_vulkan_gpu = Some(match chosen {
            Some(identity) => find_vulkan_gpu(inventory, identity)?,
            None => inventory.iter().find(|card| card.index == 0).ok_or("Vulkan0 is not in the Vulkan inventory")?,
        }.clone());
    } else if let Some(cuda) = &plan.resolved_cuda_gpu {
        plan.resolved_vulkan_gpu = vulkan_inventory.as_ref().ok().and_then(|cards| find_vulkan_gpu(cards, &cuda.uuid).ok()).cloned();
    } else if backend == Auto && !cfg!(target_os = "macos") {
        plan.resolved_vulkan_gpu = match chosen {
            Some(identity) => vulkan_inventory.as_ref().ok().and_then(|cards| find_vulkan_gpu(cards, identity).ok()).cloned(),
            None => vulkan_inventory.as_ref().ok().and_then(|cards| cards.iter().find(|card| card.index == 0)).cloned(),
        };
    }
    Ok(plan)
}

/// The device's name as the settings show it.
fn device_name(device: music_engine::yue_server::ComputeBackend) -> &'static str {
    use music_engine::yue_server::ComputeBackend;
    match device {
        ComputeBackend::Auto => "Auto",
        ComputeBackend::Cuda => "CUDA",
        ComputeBackend::Hip => "HIP (ROCm)",
        ComputeBackend::Vulkan => "Vulkan",
        ComputeBackend::Cpu => "the processor",
    }
}

/// The device as the hub's report names backends; none for a choice that is not a device.
fn hub_device(device: music_engine::yue_server::ComputeBackend) -> Option<&'static str> {
    use music_engine::yue_server::ComputeBackend;
    match device {
        ComputeBackend::Auto => None,
        ComputeBackend::Cuda => Some("cuda"),
        ComputeBackend::Hip => Some("hip"),
        ComputeBackend::Vulkan => Some("vulkan"),
        ComputeBackend::Cpu => Some("cpu"),
    }
}

/// The engine log since the last start, where the reason a run ended is.
fn last_run_log() -> String {
    let tail = music_engine::yue_server::startup_log_tail(400);
    let start = tail.iter().rposition(|line| line.contains("---- starting")).unwrap_or(0);
    tail[start..].join("\n")
}

/// The device the engine was told to use and did not find, with the devices
/// it lists instead: `--device CUDA0 not found. Available: Vulkan0 CPU`.
fn absent_device(log: &str) -> Option<(String, String)> {
    log.lines().rev().find_map(|line| {
        let (_, rest) = line.split_once("--device ")?;
        let (name, available) = rest.split_once(" not found. Available:")?;
        Some((name.trim().to_string(), available.trim().replace(' ', ", ")))
    })
}

/// The engine log of the run before the current one: after a restart, the
/// run that ended is where the reason is.
fn previous_run_log() -> String {
    previous_run(&music_engine::yue_server::startup_log_tail(4000))
}

/// The lines before the current run's start: a run with LoRA songs writes
/// hundreds of lines, so the tail may have lost where that run began, never
/// where the current one did.
fn previous_run(tail: &[String]) -> String {
    let starts: Vec<usize> = tail.iter().enumerate().filter(|(_, line)| line.contains("---- starting")).map(|(index, _)| index).collect();
    match starts.as_slice() {
        [.., before, last] => tail[*before..*last].join("\n"),
        [last] => tail[..*last].join("\n"),
        [] => tail.join("\n"),
    }
}

/// What the studio writes into the engine's log when the person restarts the engine under a song: the song lost
/// with that engine was stopped by them, and is told and counted so.
const RESTARTED_UNDER_A_SONG: &str = "the engine was restarted from the window while a song was being made";

/// Why a song was lost with an engine that restarted during it, from the log
/// of the run that ended.
fn lost_job_reason(log: &str) -> SongError {
    let lowered = log.to_lowercase();
    if lowered.contains(RESTARTED_UNDER_A_SONG) {
        SongError::LostRestarted
    } else if describes_exhausted_memory(&lowered) {
        SongError::LostVram
    } else if describes_exhausted_ram(&lowered) {
        SongError::LostRam
    } else if describes_device_failure(&lowered) {
        // the card, its compute capability, the driver and the build tell a missing architecture from an old driver
        let card = if lowered.contains("cuda error") { hardware::describe_card(&hardware::hardware()) } else { None };
        SongError::LostDevice(device_error_line(log).map(|error| match card {
            Some(card) => format!("{error} on {card}"),
            None => error,
        }))
    } else if lowered.contains("cannot bind") {
        SongError::LostPort {
            port: music_engine::yue_server::engine_port(),
            set: music_engine::yue_server::engine_port_is_set(),
            note: music_engine::yue_server::engine_port_note().map(str::to_string),
        }
    } else if let Some(exit) = engine_exit(log) {
        SongError::LostExited { exit, line: last_engine_line(log) }
    } else {
        last_engine_line(log).map_or(SongError::Lost, SongError::LostAtLine)
    }
}

/// The exit code of the engine that ended, as the supervisor noted it in the
/// log when it found the process gone: `... had already exited: exit code: 0xc000001d (0xc000001d)`.
fn engine_exit(log: &str) -> Option<String> {
    let line = log.lines().rev().find(|line| line.contains("had already exited:") || line.contains("had exited:"))?;
    let code = line.rsplit_once("(0x")?.1.trim_end_matches(')').trim().to_lowercase();
    (!code.is_empty() && code.chars().all(|c| c.is_ascii_hexdigit())).then(|| format!("0x{code}"))
}

/// The last thing the engine wrote before it went: a process the driver ends says nothing, and the stage it was
/// in is all there is to tell a long kernel cut short from a crash at the start.
fn last_engine_line(log: &str) -> Option<String> {
    log.lines()
        .map(str::trim)
        .rfind(|line| line.starts_with('[') && !line.starts_with("[studio]"))
        .map(|line| line.chars().take(90).collect())
}

/// The engine's own words for a device failure: which CUDA or Vulkan error it was is what tells a driver
/// timeout from a bad kernel, for the person and for the statistics alike.
fn device_error_line(log: &str) -> Option<String> {
    const MARKERS: [&str; 5] = ["cuda error:", "devicelost", "device lost", "ggml_vulkan: error", "vk::"];
    log.lines()
        .map(str::trim)
        .find(|line| {
            let lowered = line.to_lowercase();
            MARKERS.iter().any(|marker| lowered.contains(marker))
        })
        .map(|line| line.chars().take(140).collect())
}


/// What Auto does after a device did not start, from the lowercased log of
/// that start: whether it tries the next device, and whether it leaves this
/// one for the rest of the session. Only a failure the log names as the
/// device's leaves it: a slow start or an exit without a reason is tried
/// again at the next start.
fn after_a_failed_start(log: &str) -> (bool, bool) {
    let out_of_memory = describes_exhausted_memory(log) || describes_exhausted_ram(log);
    (!out_of_memory, describes_device_failure(log))
}

/// Whether a lowercased engine log says the compute device itself failed -
/// a CUDA or Vulkan error, a device lost, the engine's self-test - as opposed
/// to running out of memory, which another device would not cure.
fn describes_device_failure(log: &str) -> bool {
    if describes_exhausted_memory(log) || describes_exhausted_ram(log) {
        return false;
    }
    [
        "cuda error",
        "no kernel image",
        "unsupported toolchain",
        "ggml_cuda_compute_forward",
        "fatal: self-test",
        "_cuda_backend=",
        "devicelost",
        "device lost",
        "vk::",
        "ggml_vulkan: error",
    ]
    .iter()
    .any(|marker| log.contains(marker))
}

/// Where the packaged or developer-built `yue-server` lives. Every value is
/// an explicit override or a documented default; nothing is downloaded here.
fn engine_bundle_root() -> PathBuf {
    env::var_os("YUE_ENGINE_ROOT")
        .map(PathBuf::from)
        .or_else(|| env::var_os("YUE_ENGINE_BIN").map(PathBuf::from).and_then(|path| path.parent().map(std::path::Path::to_path_buf)))
        .or_else(|| std::env::current_exe().ok().and_then(|path| path.parent().map(|parent| parent.join("resources").join("yue2-cpp"))).map(|beside| {
            // In a macOS app bundle the executable is Contents/MacOS/<name> and
            // bundled resources are in Contents/Resources.
            let in_bundle = beside.ancestors().nth(3).map(|contents| contents.join("Resources").join("resources").join("yue2-cpp"));
            // A Linux package puts the executable in usr/bin and the resources
            // in usr/lib/<product name>, the AppImage under its own usr.
            let in_package = beside.ancestors().nth(3).map(|usr| usr.join("lib").join("YuE2 Studio").join("resources").join("yue2-cpp"));
            match (in_bundle, in_package) {
                (Some(path), _) if cfg!(target_os = "macos") && path.is_dir() => path,
                (_, Some(path)) if cfg!(target_os = "linux") && !beside.is_dir() && path.is_dir() => path,
                _ => beside,
            }
        }))
        .unwrap_or_else(|| PathBuf::from("resources/yue2-cpp"))
}

/// `folder` first on a PATH, once: a folder already on it moves to the front.
fn path_with_first(folder: &std::path::Path, existing: &std::ffi::OsStr) -> Option<std::ffi::OsString> {
    let rest = env::split_paths(existing).filter(|entry| entry != folder);
    env::join_paths(std::iter::once(folder.to_path_buf()).chain(rest)).ok()
}

/// The engine's folder goes first on this process's PATH at start. The Visual
/// C++ runtime ships there, and every program the studio runs - the engine,
/// llama-server, the HOT-Step tools, BSRoformer, Whisper - and ONNX Runtime
/// inside it find it through the PATH they inherit.
fn put_the_engine_folder_on_path() {
    #[cfg(windows)]
    {
        let folder = engine_bundle_root();
        let existing = env::var_os("PATH").unwrap_or_default();
        match path_with_first(&folder, &existing) {
            Some(path) => unsafe { env::set_var("PATH", path) },
            None => eprintln!("[ERROR] {} cannot go on PATH; the Visual C++ runtime beside the engine is not found through it", folder.display()),
        }
    }
}

/// Whether the running engine keeps its models loaded.
async fn models_kept(state: &AppState) -> bool {
    state.keep_decision.read().await.as_ref().is_some_and(|decision| decision.keep)
}

async fn evict_kept_models(state: &AppState, before: &str) {
    state.acpp.evict_idle_card_music();
    evict_native_kept_models(state, before).await;
}

async fn evict_native_kept_models(state: &AppState, before: &str) {
    let holds = state.engine_idle_since.lock().unwrap_or_else(std::sync::PoisonError::into_inner).is_some();
    if !holds || !models_kept(state).await || !state.music_server.health().await {
        return;
    }
    match state.music_server.evict().await {
        Ok(freed) => {
            *state.engine_idle_since.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = None;
            music_engine::yue_server::note_in_log(&format!("models unloaded {before}: {freed:.0} MB freed"))
        }
        // said once a start: an engine built before /evict answers every ask the same way
        Err(error) if !EVICT_FAILED.swap(true, std::sync::atomic::Ordering::SeqCst) => {
            studio_log!("[ERROR] the engine did not unload its models {before}, and kept models stay on the card until it restarts: {error:#}")
        }
        Err(_) => {}
    }
}

/// An unload the running engine refused: it is not asked to say so again until the next start.
static EVICT_FAILED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Seconds without a song after which models kept loaded are unloaded; `YUE_KEEP_IDLE_SECS` shortens it for a check.
fn keep_idle_limit() -> std::time::Duration {
    let seconds = env::var("YUE_KEEP_IDLE_SECS").ok().and_then(|value| value.trim().parse().ok()).unwrap_or(600);
    std::time::Duration::from_secs(seconds)
}

/// Unloads models kept loaded once the engine has done nothing for `keep_idle_limit` since its last song, once per
/// idle spell; before an engine's first song nothing is loaded and nothing is unloaded.
fn spawn_idle_eviction(state: AppState) {
    tokio::spawn(async move {
        let mut evicted_for: Option<std::time::Instant> = None;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            let since = *state.engine_idle_since.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            if !idle_unload_due(since, evicted_for, keep_idle_limit()) || another_job_under_way(&state, "").await {
                continue;
            }
            evict_kept_models(&state, &format!("after {} s without a song", keep_idle_limit().as_secs())).await;
            evicted_for = since;
        }
    });
}

/// Whether kept models are due to go: a song has ended (`since`), `limit` has passed since, and this idle spell has
/// not been unloaded yet.
fn idle_unload_due(since: Option<std::time::Instant>, evicted_for: Option<std::time::Instant>, limit: std::time::Duration) -> bool {
    since.is_some_and(|since| evicted_for != Some(since) && since.elapsed() >= limit)
}

fn engine_location(options: EngineOptions, backbone: Option<&std::path::Path>) -> music_engine::yue_server::YueServerLocation {
    music_engine::yue_server::YueServerLocation {
        bundle_root: engine_bundle_root(),
        // The environment still wins, so a developer build needs no settings: a
        // saved path is what is left when nothing is pinned from outside.
        configured_executable: env::var_os("YUE_ENGINE_BIN")
            .map(PathBuf::from)
            .or_else(|| options.engine_bin.as_ref().map(|path| path.trim()).filter(|path| !path.is_empty()).map(PathBuf::from)),
        host: env::var("YUE_ENGINE_HOST").ok(),
        port: Some(music_engine::yue_server::engine_port()),
        options: options.to_engine(backbone),
    }
}

/// Whether Settings has the work on the processor: the studio's other models on the card follow that choice too.
pub(crate) async fn processor_chosen(state: &AppState) -> bool {
    state.engine_options.read().await.backend == music_engine::yue_server::ComputeBackend::Cpu
}

/// The weights the engine runs, as paths it can open: the selected set's, with the person's own backbone in place of
/// the set's when one is chosen. A chosen file that is gone stops the start by its name.
async fn selected_engine_models(state: &AppState) -> Result<music_engine::yue_server::YueModelFiles, String> {
    let mut models = set_engine_models(state).await?;
    if let Some(name) = state.own_backbone.read().await.clone() {
        let folder = own_models_folder(state);
        let file = folder.join(&name);
        if !file.is_file() {
            return Err(format!(
                "your own model {name} is not in {}: put it back, or choose Do not use under Your own YuE2 model in Settings - Models",
                folder.display()
            ));
        }
        models.backbone = file;
    }
    Ok(models)
}

async fn compatible_training_adapters(state: &AppState, adapters: &[AdapterUse]) -> Result<(), String> {
    let stamped: Vec<_> = adapters.iter()
        .filter(|adapter| adapter.scales.values().any(|scale| *scale != 0.0))
        .filter_map(|adapter| state.adapters.training_base(&adapter.id).map(|base| (adapter.id.clone(), base)))
        .collect();
    if stamped.is_empty() {
        return Ok(());
    }
    let (backbone, companion) = selected_yue_base_fingerprints(state).await?;
    for (id, base) in stamped {
        if !base.matching_backbone(&backbone) || base.companion_sha256 != companion {
            return Err(format!("LoRA {id} needs its matching YuE2 base ({}) and decoder companion.", base.id));
        }
    }
    Ok(())
}

async fn selected_yue_base_fingerprints(state: &AppState) -> Result<(String, String), String> {
    let models = selected_engine_models(state).await?;
    tokio::task::spawn_blocking(move || {
        Ok::<_, anyhow::Error>((
            training::generation_model_sha(&models.backbone)?,
            training::generation_model_sha(&models.companion)?,
        ))
    }).await.map_err(|error| error.to_string())?.map_err(|error| format!("{error:#}"))
}

/// The weights the selected set resolves to, as paths the engine can open. Training and dataset preparation run on
/// these, whatever own model the songs use.
async fn set_engine_models(state: &AppState) -> Result<music_engine::yue_server::YueModelFiles, String> {
    let selected_component_ids = state.selected_component_ids.read().await.clone();
    let selected_profile_id = state.selected_profile_id.read().await.clone();
    let files = match (selected_component_ids, selected_profile_id) {
        (Some(ids), _) => state.model_manager.installed_component_files(&ids),
        (None, Some(profile_id)) => state.model_manager.installed_profile_files(&profile_id),
        (None, None) => return Err("no model set is selected; choose one in Settings - Models".into()),
    }
    .map_err(|error| error.to_string())?;
    let root = state.model_manager.models_directory();
    let adapters = state.adapters.root().to_path_buf();
    fs::create_dir_all(&adapters).map_err(|error| format!("create the adapter folder {}: {error}", adapters.display()))?;
    Ok(music_engine::yue_server::YueModelFiles {
        backbone: root.join(&files.backbone),
        vae: root.join(&files.vae),
        vae_decoder: files.vae_decoder.map(|name| root.join(name)),
        transcriber: files.transcriber.map(|name| root.join(name)),
        adapters: Some(adapters),
        companion: root.join(&files.companion),
    })
}

/// The folder of the person's own YuE2 weights, `models/yue2-cpp/own`: any GGUF there can stand in for the set's
/// backbone. The studio neither downloads nor checks these files.
fn own_models_folder(state: &AppState) -> PathBuf {
    state.model_manager.models_directory().join("own")
}

/// The GGUF files of `folder` by name with their sizes, in name order; none when the folder is not there.
fn own_model_files(folder: &std::path::Path) -> Vec<(String, u64)> {
    let mut files: Vec<(String, u64)> = fs::read_dir(folder)
        .map(|entries| {
            entries
                .flatten()
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file() || kind.is_symlink()))
                .filter_map(|entry| {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    let gguf = std::path::Path::new(&name).extension().is_some_and(|extension| extension.eq_ignore_ascii_case("gguf"));
                    gguf.then(|| (name, entry.metadata().map(|meta| meta.len()).unwrap_or(0)))
                })
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    files
}

/// yue-server takes its weights at launch, so a different selection only takes
/// effect through a restart. A running engine this studio owns is restarted
/// when the files it serves are not the ones now selected; an engine that is
/// not running is left to the supervisor loop.
async fn reload_engine_if_models_changed(state: &AppState) {
    if engine_serves_selection(state).await != Some(false) {
        return;
    }
    let _restart = state.engine_use.write().await;
    wait_for_sent_songs(state).await;
    // two changes made together ask for this at once: the second finds the engine already on the selection
    if engine_serves_selection(state).await != Some(false) {
        return;
    }
    music_engine::yue_server::note_in_log("the selected model set changed; restarting the engine on it");
    if let Err(error) = restart_engine(state).await {
        eprintln!("the engine did not restart on the new model set: {error}");
    }
}

/// Whether the running engine serves the files now selected; none when no engine runs or the selection cannot be
/// read.
async fn engine_serves_selection(state: &AppState) -> Option<bool> {
    let current = {
        let supervisor = state.engine.lock().await;
        supervisor.as_ref().map(|engine| engine.config().models.clone())
    }?;
    selection_matches_files(state, &current).await
}

async fn selection_matches_files(state: &AppState, current: &music_engine::yue_server::YueModelFiles) -> Option<bool> {
    let wanted = selected_engine_models(state).await.ok()?;
    let same = |a: &std::path::Path, b: &std::path::Path| {
        fs::canonicalize(a).ok().zip(fs::canonicalize(b).ok()).is_some_and(|(a, b)| a == b)
    };
    let same_or_none = |a: &Option<PathBuf>, b: &Option<PathBuf>| match (a, b) {
        (Some(a), Some(b)) => same(a, b),
        (None, None) => true,
        _ => false,
    };
    Some(
        same(&current.backbone, &wanted.backbone)
            && same(&current.companion, &wanted.companion)
            && same(&current.vae, &wanted.vae)
            && same_or_none(&current.vae_decoder, &wanted.vae_decoder)
            && same_or_none(&current.transcriber, &wanted.transcriber)
            && same_or_none(&current.adapters, &wanted.adapters),
    )
}

fn song_in_engine(job: &MusicJob) -> bool {
    matches!(job.dispatch, MusicJobDispatch::Local) && matches!(job.status, MusicJobStatus::Queued | MusicJobStatus::Running)
}

/// Waits until the studio has taken every song it sent the engine: a restart
/// empties the engine's job table, its queue and the results not yet fetched.
/// An engine that is gone has nothing left to finish; one inside a long step
/// answers late but is still at work.
async fn wait_for_sent_songs(state: &AppState) {
    loop {
        let in_flight = state.jobs.read().await.values().any(song_in_engine);
        let alive = state.music_server.health().await || state.engine.lock().await.as_mut().is_some_and(|engine| engine.process_alive());
        if !in_flight || !alive {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
}

async fn openrouter_catalog(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    // Fetch it if this process has not yet: an empty answer here made every
    // capability read "no model in the refreshed catalog", which is a lie -
    // the catalog had simply never been read.
    let catalog = catalog_for(&state).await.map_err(|error| api_error(StatusCode::BAD_GATEWAY, error))?;
    let refreshed_at = state.openrouter_catalog.read().await.refreshed_at.clone();
    // What the studio would pick for each capability if the user picks
    // nothing. The panel shows these as the selection, so adding a key is
    // enough to start rather than the beginning of a shopping trip.
    let suggested = serde_json::json!({
        "speech_to_text": providers::openrouter::suggested_model(&catalog, Capability::SpeechToText),
        "prompt_enhancement": providers::openrouter::suggested_model(&catalog, Capability::PromptEnhancement),
        "cover_art": providers::openrouter::suggested_model(&catalog, Capability::CoverArt),
    });
    Ok(Json(serde_json::json!({
        "models": catalog.models,
        "refreshed_at": refreshed_at,
        "suggested": suggested,
    })))
}

async fn openrouter_defaults(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let cached = state.openrouter_catalog.read().await.catalog.clone();
    let catalog = cached.or_else(load_cached_catalog).ok_or_else(|| {
        (StatusCode::CONFLICT, Json(serde_json::json!({
            "code": "openrouter_catalog_missing",
            "error": "Refresh the OpenRouter catalog before filling model defaults",
        })))
    })?;
    let changed = {
        // Configuration writes acquire this guard before updating their live provider settings.
        let mut configuration = state.configuration.write().await;
        let mut karaoke = state.lyrics_sync_config.write().await;
        let mut assistant = state.assistant.write().await;
        fill_openrouter_defaults(&catalog, &mut configuration, &mut karaoke, &mut assistant)
    };
    if !changed.is_empty() {
        persist_studio_settings(&state).await.map_err(|error| {
            (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": error.to_string() })))
        })?;
    }
    Ok(Json(serde_json::json!({ "changed": changed })))
}

fn fill_openrouter_defaults(
    catalog: &providers::openrouter::CapabilityCatalog,
    configuration: &mut StudioConfiguration,
    karaoke: &mut lyrics_sync::LyricsSyncConfig,
    assistant: &mut AssistantConfig,
) -> Vec<Capability> {
    let mut changed = Vec::new();
    let empty = |model: &Option<String>| model.as_deref().is_none_or(|value| value.trim().is_empty());
    let suggested = |capability| providers::openrouter::suggested_model(catalog, capability);

    if karaoke.provider == lyrics_sync::AsrProvider::OpenRouter && empty(&karaoke.openrouter_model) {
        if let Some(model) = suggested(Capability::SpeechToText) {
            karaoke.openrouter_model = Some(model);
            changed.push(Capability::SpeechToText);
        }
    }
    if assistant.provider == AssistantProvider::OpenRouter && empty(&assistant.openrouter_model) {
        let selection = configuration.selections.iter_mut()
            .find(|selection| selection.capability == Capability::PromptEnhancement);
        if selection.as_ref().is_none_or(|selection| empty(&selection.cloud_model)) {
            if let Some(model) = suggested(Capability::PromptEnhancement) {
                if let Some(selection) = selection.filter(|selection| selection.mode == ExecutionMode::OpenRouter) {
                    selection.cloud_model = Some(model.clone());
                }
                assistant.openrouter_model = Some(model);
                changed.push(Capability::PromptEnhancement);
            }
        }
    }
    if let Some(cover) = configuration.selections.iter_mut()
        .find(|selection| selection.capability == Capability::CoverArt)
        .filter(|selection| selection.mode == ExecutionMode::OpenRouter && empty(&selection.cloud_model))
    {
        if let Some(model) = suggested(Capability::CoverArt) {
            cover.cloud_model = Some(model);
            changed.push(Capability::CoverArt);
        }
    }
    changed
}

/// Where the provider catalog is kept between runs.
fn openrouter_catalog_path() -> Option<PathBuf> {
    // Version 1 stored derived capabilities before music generation was recognized.
    studio_data_root().map(|root| root.join("openrouter-catalog-v2.json"))
}

/// Reads the catalog saved by the last refresh. Nothing here touches the
/// network: the studio refreshes when a key is connected and when the user
/// asks, and lives off this file the rest of the time.
fn load_cached_catalog() -> Option<providers::openrouter::CapabilityCatalog> {
    let path = openrouter_catalog_path()?;
    let body = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&body).ok()
}

fn save_cached_catalog(catalog: &providers::openrouter::CapabilityCatalog) {
    let Some(path) = openrouter_catalog_path() else { return };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(body) = serde_json::to_string(catalog) {
        let _ = std::fs::write(path, body);
    }
}

/// The capability catalog, fetched if this process has not got it yet.
///
/// The catalog lives in memory, so it is empty after every restart. Telling
/// the user to "refresh the catalog" at the moment they press a button is
/// asking them to do the program's job - and the refresh button lives on
/// another screen entirely.
/// The catalogue, and a fresh one when the model asked about is not in it.
///
/// The record is what the request is built from - the model's own parameters,
/// the efforts it accepts - so a catalogue that predates the model would have
/// the studio guessing about a model OpenRouter can describe exactly.
async fn catalog_describing(state: &AppState, model: &str) -> Result<providers::openrouter::CapabilityCatalog, String> {
    let catalog = catalog_for(state).await?;
    if model.is_empty() || catalog.models.iter().any(|entry| entry.id == model) {
        return Ok(catalog);
    }
    {
        let mut cached = state.openrouter_catalog.write().await;
        cached.catalog = None;
    }
    catalog_for(state).await
}

async fn catalog_for(state: &AppState) -> Result<providers::openrouter::CapabilityCatalog, String> {
    if let Some(catalog) = state.openrouter_catalog.read().await.catalog.clone() {
        return Ok(catalog);
    }
    // The last refresh, read from disk. A restart should not cost a request.
    if let Some(catalog) = load_cached_catalog() {
        let mut cached = state.openrouter_catalog.write().await;
        cached.catalog = Some(catalog.clone());
        return Ok(catalog);
    }
    let client = net::client();
    let fetch = |path: &'static str| {
        let client = client.clone();
        async move {
            client
                .get(openrouter_music_endpoint(path, "").0)
                .send()
                .await?
                .error_for_status()?
                .text()
                .await
        }
    };
    let general = fetch(providers::openrouter::MODELS_PATH)
        .await
        .map_err(|error| format!("OpenRouter catalog request failed: {error}"))?;
    let transcription = fetch(providers::openrouter::TRANSCRIPTION_MODELS_PATH).await.unwrap_or_default();
    let images = fetch(providers::openrouter::IMAGE_MODELS_PATH).await.unwrap_or_default();
    let parsed = providers::openrouter::CapabilityCatalog::parse_merged(&general, &[&transcription, &images])
    .map_err(|error| format!("OpenRouter catalog parse failed: {error}"))?;
    save_cached_catalog(&parsed);
    let mut cached = state.openrouter_catalog.write().await;
    cached.catalog = Some(parsed.clone());
    cached.refreshed_at = Some(chrono_like_timestamp());
    Ok(parsed)
}

async fn refresh_openrouter_catalog(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let client = net::client();
    let fetch = |path: &'static str| {
        let client = client.clone();
        async move {
            client
                .get(openrouter_music_endpoint(path, "").0)
                .send()
                .await?
                .error_for_status()?
                .text()
                .await
        }
    };
    let general = fetch(providers::openrouter::MODELS_PATH)
        .await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("OpenRouter catalog request failed: {error}")))?;
    // The recognisers live behind their own filter; without this second call
    // the catalog contains no model that can return timings.
    let transcription = fetch(providers::openrouter::TRANSCRIPTION_MODELS_PATH).await.unwrap_or_default();
    let images = fetch(providers::openrouter::IMAGE_MODELS_PATH).await.unwrap_or_default();
    let parsed = providers::openrouter::CapabilityCatalog::parse_merged(&general, &[&transcription, &images])
    .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("OpenRouter catalog parse failed: {error}")))?;
    let refreshed_at = chrono_like_timestamp();
    let models = parsed.models.clone();
    save_cached_catalog(&parsed);
    let mut cached = state.openrouter_catalog.write().await;
    cached.catalog = Some(parsed);
    cached.refreshed_at = Some(refreshed_at.clone());
    Ok(Json(serde_json::json!({ "models": models, "refreshed_at": refreshed_at })))
}

/// What a refused OpenRouter request means for the person: the key, the account, the model or OpenRouter's own words.
fn openrouter_failure(status: reqwest::StatusCode, model: &str, body: &str) -> anyhow::Error {
    let said = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|body| body.pointer("/error/message").and_then(Value::as_str).map(str::to_owned))
        .filter(|message| !message.trim().is_empty());
    let meaning = match status.as_u16() {
        401 | 403 => "OpenRouter did not accept the API key. Check it in Settings, Providers.".to_owned(),
        402 => "The OpenRouter account has no credits left for this request. Add credits on openrouter.ai or choose a free model.".to_owned(),
        404 => format!("OpenRouter no longer offers {model}. Choose another model in Settings, Providers."),
        429 => "OpenRouter is limiting requests right now. Try again in a minute.".to_owned(),
        code if code >= 500 => format!("OpenRouter could not answer (error {code}). Try again later."),
        code => format!("OpenRouter refused the request (error {code})."),
    };
    match said {
        Some(said) => anyhow::anyhow!("{meaning} OpenRouter: {said}"),
        None => anyhow::anyhow!("{meaning}"),
    }
}

/// Sends an already catalog-validated OpenRouter JSON request. The frontend
/// supplies a model selection and input data, never an API key or endpoint.
async fn execute_openrouter_json(
    request: providers::openrouter::OpenRouterRequest,
) -> anyhow::Result<OpenRouterResponse> {
    let authenticated = providers::openrouter::authenticated_request_for(request)?;
    // Every cloud request passes through here, so this is where they are all
    // written down: which model, how long, and what came back when it was not
    // a success.
    let what = authenticated.request.path.trim_matches('/');
    let model = authenticated
        .request
        .body
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("?")
        .to_string();
    request_log::asked(what, &model, authenticated.request.body.to_string().chars().count());
    let started = std::time::Instant::now();
    let client = net::client();
    let response = net::send_cloud(|| {
        client
            .post(format!("{}{}", providers::openrouter::API_BASE_URL, authenticated.request.path))
            .bearer_auth(&authenticated.api_key)
            .json(&authenticated.request.body)
    })
    .await
    .inspect_err(|error| request_log::failed(what, &model, &format!("{error:#}")))?;
    let status = response.status();
    let response = match response.error_for_status_ref() {
        Ok(_) => response,
        Err(error) => {
            let text = response.text().await.unwrap_or_default();
            request_log::answered(what, &model, status.as_u16(), started.elapsed().as_secs_f64(), text.chars().count());
            request_log::unusable(what, &model, &error.to_string(), &text);
            return Err(openrouter_failure(status, &model, &text));
        }
    };
    let generation_id = response
        .headers()
        .get("X-Generation-Id")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let body = response.json::<Value>().await?;
    request_log::answered(what, &model, status.as_u16(), started.elapsed().as_secs_f64(), body.to_string().chars().count());
    Ok(OpenRouterResponse { body, generation_id })
}

async fn create_openrouter_transcription(
    State(state): State<AppState>,
    Json(input): Json<OpenRouterTranscriptionRequest>,
) -> Result<Json<OpenRouterResponse>, (StatusCode, Json<ApiError>)> {
    let catalog = catalog_for(&state)
        .await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, error))?;
    let request = providers::openrouter::stt_request_for(
        &catalog,
        &input.model_id,
        providers::openrouter::Base64AudioInput {
            timestamps: false,
            data: &input.audio_base64,
            format: &input.audio_format,
            language: input.language.as_deref(),
        },
    )
    .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    execute_openrouter_json(request)
        .await
        .map(Json)
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("OpenRouter transcription failed: {error}")))
}

async fn create_openrouter_cover(
    State(state): State<AppState>,
    Json(input): Json<OpenRouterCoverRequest>,
) -> Result<Json<OpenRouterResponse>, (StatusCode, Json<ApiError>)> {
    let catalog = catalog_for(&state)
        .await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, error))?;
    let request = providers::openrouter::request_for(
        &catalog,
        Capability::CoverArt,
        &input.model_id,
        &input.prompt,
    )
    .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    execute_openrouter_json(request)
        .await
        .map(Json)
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("OpenRouter cover generation failed: {error}")))
}

/// Text assistance (caption and lyric drafting). The model must declare the
/// prompt-enhancement capability in the refreshed catalog, so the studio can
/// never send this to an image or audio-only endpoint.
async fn create_openrouter_completion(
    State(state): State<AppState>,
    Json(input): Json<OpenRouterCompletionRequest>,
) -> Result<Json<OpenRouterResponse>, (StatusCode, Json<ApiError>)> {
    let catalog = catalog_for(&state)
        .await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, error))?;
    let request = providers::openrouter::request_for(
        &catalog,
        Capability::PromptEnhancement,
        &input.model_id,
        &input.prompt,
    )
    .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    execute_openrouter_json(request)
        .await
        .map(Json)
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("OpenRouter completion failed: {error}")))
}

/// The active service port, used by diagnostics and requests back to this service.
fn listen_port() -> u16 {
    STUDIO_PORT.get().copied().unwrap_or_else(|| standalone_studio_port(env::var("YUE_STUDIO_PORT").ok().as_deref()))
}

fn standalone_studio_port(configured: Option<&str>) -> u16 {
    configured.and_then(|value| value.parse().ok()).unwrap_or(DEFAULT_STUDIO_PORT)
}

fn chrono_like_timestamp() -> String { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|value| value.as_secs().to_string()).unwrap_or_default() }

fn studio_settings_path() -> PathBuf {
    env::var_os("YUE_STUDIO_SETTINGS_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(default_studio_settings_path)
}

fn default_studio_settings_path() -> PathBuf {
    studio_data_root()
        .unwrap_or_else(|| env::temp_dir().join("yue2-studio"))
        .join("studio-settings.json")
}

/// Single per-user directory for every piece of Studio runtime data: settings,
/// library, media and locally stored provider credentials.
static STUDIO_VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// The studio's own version, set by the desktop shell before the service
/// starts; a service run on its own is a development build of its crate.
pub fn set_studio_version(version: String) {
    let _ = STUDIO_VERSION.set(version);
}

static ENGINE_AT_EXIT: std::sync::OnceLock<Arc<tokio::sync::Mutex<Option<music_engine::yue_server::YueServerSupervisor>>>> = std::sync::OnceLock::new();

/// Stops the engine the service started, for the desktop shell right before the process exits: an exit runs no
/// destructors, and on macOS nothing else ends a child with its parent.
pub fn stop_engine() {
    let Some(engine) = ENGINE_AT_EXIT.get() else { return };
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    let mut supervisor = loop {
        match engine.try_lock() {
            Ok(supervisor) => break supervisor,
            Err(_) if std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(50)),
            Err(_) => {
                eprintln!("[ERROR] the engine was not stopped at exit: a restart held it for three seconds");
                return;
            }
        }
    };
    if let Some(running) = supervisor.as_mut() {
        if let Err(error) = running.stop(std::time::Duration::from_secs(2)) {
            eprintln!("[ERROR] the engine was not stopped at exit: {error:#}");
        }
    }
}

/// The runtime the service runs on, for the shell's questions asked from a thread of its own.
static SERVICE_RUNTIME: std::sync::OnceLock<tokio::runtime::Handle> = std::sync::OnceLock::new();

/// How long ago an agent last used the studio - over MCP or its API, anything but the studio's
/// own window - for the desktop shell, which stops a studio it started for an agent once nobody
/// uses it. None while no agent has called since the service started.
pub fn agent_quiet_for() -> Option<std::time::Duration> {
    agent_use::quiet_for()
}

/// What the service in this process is still doing - songs, covers and karaoke, stems, MIDI,
/// processing, restoring, a dataset's preparation, training, a download - for the desktop
/// shell's idle stop. None when it could not say within `wait`, which is never idle. A studio
/// whose service runs elsewhere, or failed to start, has nothing of its own at work. Asked from
/// a thread of the shell's own: blocking on the service's runtime from inside it would panic.
pub fn work_in_progress(wait: std::time::Duration) -> Option<Vec<&'static str>> {
    let Some(runtime) = SERVICE_RUNTIME.get() else { return Some(Vec::new()) };
    runtime.block_on(async { tokio::time::timeout(wait, mcp::at_work()).await.ok().flatten() })
}

pub(crate) fn studio_version() -> &'static str {
    STUDIO_VERSION.get().map(String::as_str).unwrap_or(env!("CARGO_PKG_VERSION"))
}

/// The card as the hub's report names it: its make, memory class and backend, and an NVIDIA card's compute capability
/// - the same one the CUDA build is chosen by - for the speed of each set by card generation.
fn hub_gpu(vendor: &str, vram_gb: f64, backend: &str, compute: Option<(u32, u32)>) -> studio_hub_client::Gpu {
    studio_hub_client::Gpu {
        vendor: vendor.into(),
        vram_gb: studio_hub_client::Gpu::vram_bucket((vram_gb * 1_073_741_824.0) as u64),
        backend: backend.into(),
        compute: compute.filter(|_| vendor == "nvidia").and_then(|(major, minor)| studio_hub_client::Gpu::compute_capability(major, minor)),
        active: None,
    }
}

/// Studio Hub for this studio: statistics only after the start screen showed its checkbox, news through the
/// studio's own proxy setting. A state file that cannot be read leaves the studio without it, said once.
fn start_hub() -> Option<studio_hub_client::Hub> {
    let machine = hardware::hardware();
    let name = machine.gpu_name.clone().unwrap_or_default().to_ascii_lowercase();
    let vendor = if machine.nvidia {
        "nvidia"
    } else if name.contains("amd") || name.contains("radeon") {
        "amd"
    } else if name.contains("intel") {
        "intel"
    } else if name.contains("apple") {
        "apple"
    } else if name.is_empty() {
        "none"
    } else {
        "other"
    };
    let backend = if machine.cuda.is_some() {
        "cuda"
    } else if cfg!(target_os = "macos") {
        "metal"
    } else if machine.gpu_name.is_some() {
        "vulkan"
    } else {
        "cpu"
    };
    let os_label = format!(
        "{} {}",
        sysinfo::System::name().unwrap_or_else(|_| std::env::consts::OS.to_string()),
        sysinfo::System::os_version().unwrap_or_default()
    )
    .to_ascii_lowercase();
    let config = studio_hub_client::HubConfig {
        app: PROGRAM_ID.into(),
        version: studio_version().to_string(),
        data_dir: studio_data_root().unwrap_or_else(|| PathBuf::from(".")),
        http: net::client(),
        os_label,
        gpu: hub_gpu(vendor, machine.total_vram_gb, backend, machine.compute_capability),
        ui_lang: "en".into(),
        urls: Vec::new(),
    };
    match studio_hub_client::Hub::new(config) {
        Ok(hub) => {
            hub.spawn();
            Some(hub)
        }
        Err(error) => {
            eprintln!("[ERROR] Studio Hub is off for this run, its state file cannot be read: {error}");
            None
        }
    }
}

pub fn studio_data_root() -> Option<PathBuf> {
    if let Some(root) = env::var_os("YUE_STUDIO_DATA_ROOT") {
        return Some(PathBuf::from(root));
    }

    #[cfg(windows)]
    {
        if let Some(root) = env::var_os("LOCALAPPDATA").or_else(|| env::var_os("APPDATA")) {
            return Some(PathBuf::from(root).join("YuE2 Studio"));
        }
    }

    #[cfg(not(windows))]
    {
        if let Some(root) = env::var_os("XDG_DATA_HOME") {
            return Some(PathBuf::from(root).join("yue2-studio"));
        }
        if let Some(home) = env::var_os("HOME") {
            return Some(PathBuf::from(home).join(".local/share/yue2-studio"));
        }
    }

    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CudaLaunchGpu {
    uuid: String,
    name: String,
    compute: (u32, u32),
    driver: u32,
    build: Option<hardware::CudaBuild>,
    memory_mib: u64,
    free_mib: Option<u64>,
}

impl CudaLaunchGpu {
    fn resolve(card: &hardware::NvidiaCard, query: impl FnOnce(Option<&str>, &str) -> Result<String, String>) -> Result<Self, String> {
        let identity = &card.uuid;
        let row = query(Some(identity), "uuid,compute_cap,driver_version,memory.total,memory.free")?;
        let invalid = || format!("nvidia-smi did not report a CUDA UUID, compute capability, driver and memory for {identity}");
        let mut fields = row.lines().next().ok_or_else(invalid)?.split(',').map(str::trim);
        let uuid = fields.next().filter(|value| hardware::valid_gpu_uuid(value)).ok_or_else(invalid)?;
        if !uuid.eq_ignore_ascii_case(identity) {
            return Err(format!("nvidia-smi reported {uuid} instead of the CUDA launch device {identity}"));
        }
        let compute = fields.next().ok_or_else(invalid)?;
        if matches!(compute.trim_matches(['[', ']']), "N/A" | "Not Supported") {
            return Err(format!("nvidia-smi: compute_cap is not supported for {uuid}"));
        }
        let (major, minor) = compute.split_once('.').ok_or_else(invalid)?;
        let compute = (major.parse().map_err(|_| invalid())?, minor.parse().map_err(|_| invalid())?);
        let driver = fields.next().and_then(|value| value.split('.').next()).and_then(|value| value.parse().ok()).ok_or_else(invalid)?;
        let memory_mib = fields.next().and_then(|value| value.parse().ok()).ok_or_else(invalid)?;
        let free_mib = fields.next().and_then(|value| value.parse().ok());
        let build = hardware::engine_cuda(Some((compute, driver)));
        Ok(Self { uuid: uuid.to_owned(), name: card.name.clone(), compute, driver, build, memory_mib, free_mib })
    }
}

fn query_nvidia_gpu(identity: Option<&str>, fields: &str) -> Result<String, String> {
    let mut command = dub_core::proc::host_command("nvidia-smi");
    if let Some(identity) = identity {
        command.args(["-i", identity]);
    }
    let output = command.arg(format!("--query-gpu={fields}")).arg("--format=csv,noheader,nounits")
        .output().map_err(|error| format!("could not run nvidia-smi: {error}"))?;
    if !output.status.success() {
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("nvidia-smi failed ({}): {} {}", output.status, stderr.trim(), stdout.trim()).trim_end().to_owned());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct VulkanGpu {
    index: u32,
    identity: String,
    vendor: u32,
    name: String,
    memory_bytes: u64,
    free_memory_bytes: Option<u64>,
}

impl VulkanGpu {
    fn memory_gib(&self) -> f64 {
        self.memory_bytes as f64 / (1u64 << 30) as f64
    }
}

#[derive(PartialEq, Eq)]
enum VulkanIdentity<'a> {
    Uuid(uuid::Uuid),
    VendorName(u32, &'a str),
}

impl<'a> VulkanIdentity<'a> {
    fn parse(identity: &'a str) -> Option<Self> {
        if let Some(cuda_uuid) = identity.strip_prefix("GPU-") {
            return uuid::Uuid::parse_str(cuda_uuid).ok().map(Self::Uuid);
        }
        let value = identity.strip_prefix("vulkan:")?;
        if let Ok(uuid) = uuid::Uuid::parse_str(value) {
            return Some(Self::Uuid(uuid));
        }
        let (vendor, name) = value.split_once(':')?;
        let vendor = u32::from_str_radix(vendor, 16).ok()?;
        (!name.trim().is_empty()).then_some(Self::VendorName(vendor, name))
    }

    fn canonical(&self) -> String {
        match self {
            Self::Uuid(uuid) => format!("vulkan:{uuid}"),
            Self::VendorName(vendor, name) => format!("vulkan:{vendor:04x}:{name}"),
        }
    }
}

fn nvidia_identity_at_index(cards: Option<&[hardware::NvidiaCard]>, index: u32) -> Result<&str, String> {
    let cards = cards.ok_or_else(|| format!("nvidia-smi did not answer; the saved or requested NVIDIA GPU index {index} could not be resolved"))?;
    let mut matches = cards.iter().filter(|card| card.index == index);
    match (matches.next(), matches.next()) {
        (Some(card), None) if hardware::valid_gpu_uuid(&card.uuid) => Ok(&card.uuid),
        _ => Err(format!("NVIDIA GPU index {index} is missing or ambiguous in the device inventory")),
    }
}

fn find_vulkan_gpu<'a>(cards: &'a [VulkanGpu], identity: &str) -> Result<&'a VulkanGpu, String> {
    let identity_value = VulkanIdentity::parse(identity).ok_or_else(|| format!("invalid Vulkan GPU identity: {identity}"))?;
    let mut matches = cards.iter().filter(|card| VulkanIdentity::parse(&card.identity).as_ref() == Some(&identity_value));
    match (matches.next(), matches.next()) {
        (Some(card), None) => Ok(card),
        _ => Err(format!("the graphics card chosen in Settings - Local engine ({identity}) is missing or ambiguous in the Vulkan inventory")),
    }
}

#[cfg(any(windows, target_os = "linux"))]
fn vulkan_gpu_inventory() -> Result<Vec<VulkanGpu>, String> {
    vulkan_devices::inventory().map_err(|error| format!("could not enumerate Vulkan GPUs: {error:#}"))
}

#[cfg(any(windows, target_os = "linux"))]
fn cuda_driver_visible_uuids() -> anyhow::Result<Vec<String>> {
    vulkan_devices::cuda_visible_uuids()
}

#[cfg(not(any(windows, target_os = "linux")))]
fn cuda_driver_visible_uuids() -> anyhow::Result<Vec<String>> {
    anyhow::bail!("CUDA enumeration is unavailable on this platform")
}

#[cfg(not(any(windows, target_os = "linux")))]
fn vulkan_gpu_inventory() -> Result<Vec<VulkanGpu>, String> {
    Err("Vulkan GPU discovery is not supported on this platform".into())
}

#[cfg(any(windows, target_os = "linux"))]
mod vulkan_devices {
    use super::VulkanGpu;
    use anyhow::{Context, Result, ensure};
    use std::ffi::{CStr, c_char, c_void};
    use std::ptr::null;

    type Handle = *mut c_void;
    type Destroy = unsafe extern "system" fn(Handle, *const c_void);

    #[repr(C)]
    struct ApplicationInfo {
        kind: u32,
        next: *const c_void,
        application_name: *const c_char,
        application_version: u32,
        engine_name: *const c_char,
        engine_version: u32,
        api_version: u32,
    }

    #[repr(C)]
    struct InstanceInfo {
        kind: u32,
        next: *const c_void,
        flags: u32,
        application: *const ApplicationInfo,
        layer_count: u32,
        layers: *const *const c_char,
        extension_count: u32,
        extensions: *const *const c_char,
    }

    #[repr(C)]
    struct IdProperties {
        kind: u32,
        next: *mut c_void,
        device_uuid: [u8; 16],
        driver_uuid: [u8; 16],
        luid: [u8; 8],
        node_mask: u32,
        luid_valid: u32,
    }

    #[repr(C)]
    struct Properties {
        kind: u32,
        next: *mut IdProperties,
        // VkPhysicalDeviceProperties contains 64-bit fields and fits in 1024 bytes.
        data: [u64; 128],
    }

    #[repr(C)]
    struct PropertyPrefix {
        api_version: u32,
        driver_version: u32,
        vendor: u32,
        device: u32,
        device_type: u32,
        name: [u8; 256],
    }

    #[repr(C)]
    struct MemoryHeap {
        size: u64,
        flags: u32,
    }

    #[repr(C)]
    struct MemoryProperties {
        memory_type_count: u32,
        memory_types: [[u32; 2]; 32],
        memory_heap_count: u32,
        memory_heaps: [MemoryHeap; 16],
    }

    #[repr(C)]
    struct MemoryProperties2 {
        kind: u32,
        next: *mut MemoryBudget,
        memory: MemoryProperties,
    }

    #[repr(C)]
    struct MemoryBudget {
        kind: u32,
        next: *mut c_void,
        heap_budget: [u64; 16],
        heap_usage: [u64; 16],
    }

    #[repr(C)]
    #[derive(Clone)]
    struct ExtensionProperties {
        name: [u8; 256],
        spec_version: u32,
    }

    struct Instance(Handle, Destroy);

    impl Drop for Instance {
        fn drop(&mut self) {
            unsafe { (self.1)(self.0, null()) };
        }
    }

    #[cfg(target_os = "linux")]
    type Library = libloading::Library;

    #[cfg(windows)]
    struct Library(windows_sys::Win32::Foundation::HMODULE);

    #[cfg(windows)]
    impl Library {
        unsafe fn new(library: &str) -> Result<Self> {
            use windows_sys::Win32::System::LibraryLoader::{LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW};
            let name: Vec<_> = library.encode_utf16().chain([0]).collect();
            let module = unsafe { LoadLibraryExW(name.as_ptr(), std::ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32) };
            if module.is_null() {
                return Err(std::io::Error::last_os_error()).with_context(|| format!("load {library}"));
            }
            Ok(Self(module))
        }

        unsafe fn get<T: Copy>(&self, name: &[u8]) -> Result<Box<T>> {
            use windows_sys::Win32::System::LibraryLoader::GetProcAddress;
            let address = unsafe { GetProcAddress(self.0, name.as_ptr()) }.context("resolve GPU driver entry point")?;
            Ok(Box::new(unsafe { std::mem::transmute_copy(&address) }))
        }
    }

    #[cfg(windows)]
    impl Drop for Library {
        fn drop(&mut self) {
            unsafe { windows_sys::Win32::Foundation::FreeLibrary(self.0) };
        }
    }

    pub(super) fn cuda_visible_uuids() -> Result<Vec<String>> {
        // CUDA ordinals follow the driver's order, not the NVML indices printed by nvidia-smi.
        unsafe {
            let library = Library::new(if cfg!(windows) { "nvcuda.dll" } else { "libcuda.so.1" })?;
            let init = *library.get::<unsafe extern "system" fn(u32) -> i32>(b"cuInit\0")?;
            let count_devices = *library.get::<unsafe extern "system" fn(*mut i32) -> i32>(b"cuDeviceGetCount\0")?;
            let device_for_ordinal = *library.get::<unsafe extern "system" fn(*mut i32, i32) -> i32>(b"cuDeviceGet\0")?;
            let device_uuid = *library.get::<unsafe extern "system" fn(*mut [u8; 16], i32) -> i32>(b"cuDeviceGetUuid\0")?;
            let status = init(0);
            ensure!(status == 0, "cuInit returned {status}");
            let mut count = 0;
            let status = count_devices(&mut count);
            ensure!(status == 0, "cuDeviceGetCount returned {status}");
            (0..count).map(|ordinal| {
                let mut device = 0;
                let status = device_for_ordinal(&mut device, ordinal);
                ensure!(status == 0, "cuDeviceGet returned {status} for CUDA ordinal {ordinal}");
                let mut uuid = [0; 16];
                let status = device_uuid(&mut uuid, device);
                ensure!(status == 0, "cuDeviceGetUuid returned {status} for CUDA ordinal {ordinal}");
                Ok(format!("GPU-{}", uuid::Uuid::from_bytes(uuid)))
            }).collect()
        }
    }

    pub(super) fn inventory() -> Result<Vec<VulkanGpu>> {
        // The loader writes Vulkan's C layouts; the instance is destroyed before unloading the entry points.
        unsafe {
            let library = Library::new(if cfg!(windows) { "vulkan-1.dll" } else { "libvulkan.so.1" })?;
            let create = *library.get::<unsafe extern "system" fn(*const InstanceInfo, *const c_void, *mut Handle) -> i32>(b"vkCreateInstance\0")?;
            let destroy = *library.get::<Destroy>(b"vkDestroyInstance\0")?;
            let enumerate = *library.get::<unsafe extern "system" fn(Handle, *mut u32, *mut Handle) -> i32>(b"vkEnumeratePhysicalDevices\0")?;
            let properties = *library.get::<unsafe extern "system" fn(Handle, *mut Properties)>(b"vkGetPhysicalDeviceProperties2\0")?;
            let memory_properties = *library.get::<unsafe extern "system" fn(Handle, *mut MemoryProperties2)>(b"vkGetPhysicalDeviceMemoryProperties2\0")?;
            let enumerate_extensions = *library.get::<unsafe extern "system" fn(Handle, *const c_char, *mut u32, *mut ExtensionProperties) -> i32>(b"vkEnumerateDeviceExtensionProperties\0")?;
            let application = ApplicationInfo {
                kind: 0, next: null(), application_name: null(), application_version: 0,
                engine_name: null(), engine_version: 0, api_version: (1 << 22) | (1 << 12),
            };
            let info = InstanceInfo {
                kind: 1, next: null(), flags: 0, application: &application,
                layer_count: 0, layers: null(), extension_count: 0, extensions: null(),
            };
            let mut handle = std::ptr::null_mut();
            let status = create(&info, null(), &mut handle);
            ensure!(status == 0, "vkCreateInstance returned {status}");
            let instance = Instance(handle, destroy);
            let mut count = 0;
            let status = enumerate(instance.0, &mut count, std::ptr::null_mut());
            ensure!(status == 0, "vkEnumeratePhysicalDevices returned {status}");
            if count == 0 {
                return Ok(Vec::new());
            }
            let mut devices = vec![std::ptr::null_mut(); count as usize];
            let status = enumerate(instance.0, &mut count, devices.as_mut_ptr());
            ensure!(status == 0, "vkEnumeratePhysicalDevices returned {status}");
            devices.truncate(count as usize);

            let visible = match std::env::var("GGML_VK_VISIBLE_DEVICES") {
                Ok(indices) => Some(indices.split(',').map(|index| index.trim().parse::<usize>())
                    .collect::<Result<Vec<_>, _>>().context("invalid GGML_VK_VISIBLE_DEVICES")?),
                Err(std::env::VarError::NotPresent) => None,
                Err(error) => return Err(error).context("read GGML_VK_VISIBLE_DEVICES"),
            };
            let filter_software = visible.is_none();
            let mut cards = Vec::new();
            for raw_index in visible.unwrap_or_else(|| (0..devices.len()).collect()) {
                let device = *devices.get(raw_index).context("GGML_VK_VISIBLE_DEVICES index is out of range")?;
                let mut id: IdProperties = std::mem::zeroed();
                id.kind = 1_000_071_004; // VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_ID_PROPERTIES
                let mut props = Properties { kind: 1_000_059_001, next: &mut id, data: [0; 128] };
                properties(device, &mut props);
                let data = &*props.data.as_ptr().cast::<PropertyPrefix>();
                if filter_software && data.device_type == 4 { // VK_PHYSICAL_DEVICE_TYPE_CPU
                    continue;
                }
                let vendor = data.vendor;
                let name = CStr::from_bytes_until_nul(&data.name)?.to_string_lossy().into_owned();
                let identity = if id.device_uuid != [0; 16] {
                    format!("vulkan:{}", uuid::Uuid::from_bytes(id.device_uuid))
                } else {
                    format!("vulkan:{vendor:04x}:{name}")
                };
                let mut extension_count = 0;
                let status = enumerate_extensions(device, null(), &mut extension_count, std::ptr::null_mut());
                ensure!(status == 0, "vkEnumerateDeviceExtensionProperties returned {status}");
                let mut extensions = vec![ExtensionProperties { name: [0; 256], spec_version: 0 }; extension_count as usize];
                let status = enumerate_extensions(device, null(), &mut extension_count, extensions.as_mut_ptr());
                ensure!(status == 0, "vkEnumerateDeviceExtensionProperties returned {status}");
                let has_budget = extensions[..extension_count as usize].iter().any(|extension| {
                    CStr::from_bytes_until_nul(&extension.name).is_ok_and(|name| name == c"VK_EXT_memory_budget")
                });
                let mut budget = MemoryBudget { kind: 1_000_237_000, next: std::ptr::null_mut(), heap_budget: [0; 16], heap_usage: [0; 16] };
                let mut memory = MemoryProperties2 {
                    kind: 1_000_059_006,
                    next: if has_budget { &mut budget } else { std::ptr::null_mut() },
                    memory: std::mem::zeroed(),
                };
                memory_properties(device, &mut memory);
                let heaps = memory.memory.memory_heaps.get(..memory.memory.memory_heap_count as usize).context("invalid Vulkan memory heap count")?;
                let memory_bytes = heaps.iter().filter(|heap| heap.flags & 1 != 0).map(|heap| heap.size).sum(); // VK_MEMORY_HEAP_DEVICE_LOCAL_BIT
                // Free space on separate heaps is not interchangeable for a single allocation.
                let free_memory_bytes = heaps.iter().enumerate()
                    .filter(|(index, heap)| heap.flags & 1 != 0 && budget.heap_budget[*index] > 0)
                    .map(|(index, heap)| budget.heap_budget[index].min(heap.size).saturating_sub(budget.heap_usage[index]))
                    .max();
                cards.push(VulkanGpu { index: cards.len() as u32, identity, vendor, name, memory_bytes, free_memory_bytes });
            }
            Ok(cards)
        }
    }
}

#[derive(Deserialize)]
struct SystemGpuQuery {
    backend: Option<music_engine::yue_server::ComputeBackend>,
}

impl SystemGpuQuery {
    fn inventory_backend(&self, saved_backend: music_engine::yue_server::ComputeBackend, cpu_uses_vulkan: bool) -> music_engine::yue_server::ComputeBackend {
        use music_engine::yue_server::ComputeBackend;
        match self.backend.unwrap_or(saved_backend) {
            ComputeBackend::Vulkan => ComputeBackend::Vulkan,
            ComputeBackend::Cpu if cpu_uses_vulkan => ComputeBackend::Vulkan,
            _ => ComputeBackend::Cuda,
        }
    }
}

/// The cards the selected backend can use, and which one the studio runs on.
async fn system_gpus(State(state): State<AppState>, Query(query): Query<SystemGpuQuery>) -> Json<Value> {
    use music_engine::yue_server::ComputeBackend;
    let (saved_backend, chosen) = {
        let options = state.engine_options.read().await;
        (options.backend, options.gpu.clone())
    };
    let vulkan_choice = matches!(&chosen, Some(hardware::GpuChoice::Uuid(identity)) if identity.starts_with("vulkan:"));
    let cpu_uses_vulkan = if saved_backend == ComputeBackend::Cpu && chosen.is_some() {
        vulkan_choice
    } else {
        let cache = ENGINE_GPU_CACHE.read().expect("GPU cache lock poisoned");
        cache.as_ref().is_some_and(|cache| !cache.cuda_inventory.as_ref().is_ok_and(|cards| !cards.is_empty()))
    };
    let backend = query.inventory_backend(saved_backend, cpu_uses_vulkan);
    let tool_choice = saved_backend == ComputeBackend::Cpu;
    if backend == ComputeBackend::Vulkan {
        let chosen = chosen.as_ref().filter(|_| saved_backend == backend || (tool_choice && vulkan_choice));
        let (running, process_alive) = match state.engine.try_lock() {
            Ok(mut supervisor) => {
                let alive = supervisor.as_mut().is_some_and(|engine| engine.process_alive());
                (state.running_vulkan_gpu.read().await.clone(), alive)
            }
            Err(_) => (None, false),
        };
        let cache = ENGINE_GPU_CACHE.read().expect("GPU cache lock poisoned");
        let Some(cache) = cache.as_ref() else { return Json(serde_json::json!({"discovery_error": "GPU plan has not been initialized"})) };
        let plan = if tool_choice { &cache.tools } else { &cache.resolved };
        return Json(system_vulkan_gpu_status(cache, plan, chosen, running.as_ref(), process_alive));
    }
    let chosen = chosen.as_ref().filter(|_| saved_backend != ComputeBackend::Vulkan && !vulkan_choice);
    let running = state.engine.try_lock().ok().and_then(|mut supervisor| {
        let engine = supervisor.as_mut()?;
        engine.process_alive().then(|| engine.config().options.clone())
    });
    let cache = ENGINE_GPU_CACHE.read().expect("GPU cache lock poisoned");
    let Some(cache) = cache.as_ref() else { return Json(serde_json::json!({"discovery_error": "GPU plan has not been initialized"})) };
    Json(system_gpu_status(cache, chosen, running.as_ref()))
}

fn system_vulkan_gpu_status(
    cache: &EngineGpuCache,
    plan: &Result<EngineOptions, String>,
    chosen: Option<&hardware::GpuChoice>,
    running: Option<&VulkanGpu>,
    process_alive: bool,
) -> Value {
    let running = running.filter(|_| process_alive);
    let (cards, discovery_error) = match cache.vulkan_inventory.as_deref().map_err(String::as_str) {
        Ok(cards) => (cards, None),
        Err(error) => (&[][..], Some(error)),
    };
    let choices: Vec<_> = cards.iter().filter(|card| find_vulkan_gpu(cards, &card.identity).is_ok())
        .map(|card| serde_json::json!({
            "index": card.index,
            "uuid": card.identity,
            "name": card.name,
            "memory_gb": card.memory_gib(),
        })).collect();
    let chosen_card = chosen.and_then(|_| plan.as_ref().ok()?.resolved_vulkan_gpu.as_ref());
    let chosen_uuid = chosen_card.map(|card| card.identity.as_str()).or_else(|| match chosen {
        Some(hardware::GpuChoice::Uuid(identity)) => Some(identity),
        _ => None,
    });
    serde_json::json!({
        "cards": choices,
        "chosen": chosen_card.map(|card| card.index),
        "running": running.map(|card| card.index),
        "chosen_uuid": chosen_uuid,
        "running_uuid": running.map(|card| &card.identity),
        "running_name": running.map(|card| &card.name),
        "chosen_missing": chosen.and_then(|_| plan.as_ref().err()),
        "discovery_error": discovery_error,
    })
}

fn system_gpu_status(
    cache: &EngineGpuCache,
    chosen: Option<&hardware::GpuChoice>,
    launched: Option<&music_engine::yue_server::YueServerOptions>,
) -> Value {
    let cards = cache.cuda_inventory.as_deref().ok();
    let chosen = match chosen {
        Some(hardware::GpuChoice::Uuid(uuid)) => Some(uuid.as_str()),
        _ => None,
    };
    let plan = if cache.resolved.as_ref().is_ok_and(|options| options.backend == music_engine::yue_server::ComputeBackend::Cpu) {
        &cache.tools
    } else {
        &cache.resolved
    };
    let running = launched.and_then(|options| options.cuda_visible_device.as_deref());
    let lookup = |uuid: &str| cards?.iter().find(|card| uuid.eq_ignore_ascii_case(&card.uuid));

    serde_json::json!({
        "cards": cards,
        "chosen": chosen.and_then(lookup).map(|card| card.index),
        "running": running.and_then(lookup).map(|card| card.index),
        "chosen_uuid": chosen,
        "running_uuid": running,
        "running_name": running.and_then(lookup).map(|card| &card.name),
        "chosen_missing": chosen.and_then(|_| plan.as_ref().err()),
        "discovery_error": cache.cuda_inventory.as_ref().err(),
    })
}

/// The saved proxy, for the desktop shell to hand the window's browser before
/// the service is up.
pub fn saved_proxy() -> net::ProxySettings {
    fs::read(studio_settings_path()).ok()
        .and_then(|body| serde_json::from_slice::<PersistedStudioSettings>(&body).ok())
        .and_then(|settings| settings.proxy).unwrap_or_default()
}

fn load_studio_settings(
    path: &std::path::Path,
    inventory: impl FnOnce() -> Option<hardware::Cards>,
) -> anyhow::Result<(Option<PersistedStudioSettings>, bool)> {
    use music_engine::yue_server::ComputeBackend::{Auto, Cuda};
    let _lock = lock_studio_settings_file(path)?;
    let body = match fs::read(path) {
        Ok(body) => body,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok((None, false)),
        Err(error) => return Err(error.into()),
    };
    let mut settings: PersistedStudioSettings = serde_json::from_slice(&body)?;
    let Some(hardware::GpuChoice::LegacyIndex(index)) = settings.engine_options.gpu else {
        let reselect = settings.gpu_reselect;
        return Ok((Some(settings), reselect));
    };
    let identity = if matches!(settings.engine_options.backend, Auto | Cuda) {
        nvidia_identity_at_index(inventory().as_deref(), index).ok().map(str::to_owned)
    } else {
        None
    };
    let reselect = identity.is_none();
    let mut document: Value = serde_json::from_slice(&body)?;
    document["engine_options"]["gpu"] = serde_json::to_value(&identity)?;
    document["gpu_reselect"] = Value::Bool(reselect);
    replace_studio_settings_file(path, &document)?;
    settings.engine_options.gpu = identity.map(hardware::GpuChoice::Uuid);
    settings.gpu_reselect = reselect;
    Ok((Some(settings), reselect))
}

fn lock_studio_settings_file(path: &std::path::Path) -> anyhow::Result<fs::File> {
    if let Some(parent) = path.parent().filter(|parent| !parent.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
    }
    let lock = fs::OpenOptions::new().write(true).create(true).truncate(false).open(path.with_extension("json.lock"))?;
    fs2::FileExt::lock_exclusive(&lock)?;
    Ok(lock)
}

fn replace_studio_settings_file(path: &std::path::Path, settings: &impl Serialize) -> anyhow::Result<()> {
    let temporary = path.with_extension("json.part");
    fs::write(&temporary, serde_json::to_vec_pretty(settings)?)?;
    fs::rename(temporary, path)?;
    Ok(())
}

async fn persist_studio_settings(state: &AppState) -> anyhow::Result<()> {
    write_studio_settings(state, None, None).await?;
    Ok(())
}

async fn snapshot_setting<T: Clone>(setting: &RwLock<T>) -> T {
    setting.read().await.clone()
}

// All saves share the same temporary file. Serialize the snapshot and rename together.
async fn write_studio_settings(
    state: &AppState,
    selection: Option<SetupSelectRequest>,
    engine_options: Option<&mut EngineOptions>,
) -> anyhow::Result<bool> {
    static WRITING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _writing = WRITING.lock().await;
    // The card probe runs before the settings lock is taken: readers never wait for nvidia-smi.
    // Every writer of the card choice holds WRITING, so the choice read here is the one replaced below.
    let (saved_backend, saved_gpu) = {
        let saved = state.engine_options.read().await;
        (saved.backend, saved.gpu.clone())
    };
    let (wanted_backend, wanted_gpu) = match &engine_options {
        Some(request) => (request.backend, request.gpu.clone()),
        None => (saved_backend, saved_gpu.clone()),
    };
    let gpu_plan = if saved_backend != wanted_backend || saved_gpu != wanted_gpu {
        let wanted = EngineOptions { backend: wanted_backend, gpu: wanted_gpu, ..Default::default() };
        Some(build_engine_gpu_cache(&wanted).await.map_err(anyhow::Error::msg)?)
    } else {
        None
    };
    let mut current_options;
    let mut settings = PersistedStudioSettings {
        assistant: snapshot_setting(&state.assistant).await,
        lyrics_sync: snapshot_setting(&state.lyrics_sync_config).await,
        configuration: snapshot_setting(&state.configuration).await,
        selected_profile_id: snapshot_setting(&state.selected_profile_id).await,
        selected_component_ids: snapshot_setting(&state.selected_component_ids).await,
        own_backbone: snapshot_setting(&state.own_backbone).await,
        cover_templates: Some(snapshot_setting(&state.cover_templates).await),
        cover_template_default: snapshot_setting(&state.cover_template_default).await,
        separation: Some(snapshot_setting(&state.separation_config).await),
        tool_devices: Some(snapshot_setting(&state.tool_devices).await),
        cover_auto: Some(snapshot_setting(&state.cover_auto).await),
        file_tags_settings: Some(snapshot_setting(&state.file_tags_settings).await),
        cover_look: Some(snapshot_setting(&state.cover_look).await),
        proxy: Some(net::current()),
        network: Some(remote::current()),
        gpu_reselect: gpu_plan.is_none() && state.gpu_reselect.load(std::sync::atomic::Ordering::Relaxed),
        engine_options: {
            current_options = state.engine_options.write().await;
            match engine_options {
                Some(request) => {
                    *request = request.clone().keeping_fitted(&current_options);
                    request.clone()
                }
                None => current_options.clone(),
            }
        },
    };
    if let Some(choice) = &selection {
        settings.selected_profile_id.clone_from(&choice.profile_id);
        settings.selected_component_ids.clone_from(&choice.component_ids);
    }
    {
        let _lock = lock_studio_settings_file(&state.settings_path)?;
        replace_studio_settings_file(&state.settings_path, &settings)?;
    }
    if let Some(plan) = gpu_plan {
        *ENGINE_GPU_CACHE.write().expect("GPU cache lock poisoned") = Some(plan);
        state.failed_devices.write().await.clear();
        state.gpu_reselect.store(false, std::sync::atomic::Ordering::Relaxed);
    }
    let options_changed = EngineOptions {
        backend: settings.engine_options.backend,
        gpu: settings.engine_options.gpu.clone(),
        ..current_options.clone()
    } != settings.engine_options;
    *current_options = settings.engine_options;
    drop(current_options);
    if let Some(choice) = selection {
        let mut profile = state.selected_profile_id.write().await;
        let mut components = state.selected_component_ids.write().await;
        *profile = choice.profile_id;
        *components = choice.component_ids;
    }
    mcp::announce("settings");
    Ok(options_changed)
}

/// The set Studio will actually load. `None` means nothing has been selected
/// yet, so the manager falls back to the hardware recommendation for progress
/// reporting only — it still never downloads anything on its own.
async fn effective_install_target(state: &AppState) -> Option<InstallRequest> {
    if let Some(component_ids) = state.selected_component_ids.read().await.clone() {
        return Some(InstallRequest { profile_id: None, component_ids });
    }
    state
        .selected_profile_id
        .read()
        .await
        .clone()
        .map(|profile_id| InstallRequest { profile_id: Some(profile_id), component_ids: vec![] })
}

async fn compose_setup_status(state: &AppState, manager_status: model_manager::ManagerStatus) -> Value {
    let mut status = serde_json::to_value(manager_status).unwrap_or_else(|_| serde_json::json!({}));
    let selected_profile_id = state.selected_profile_id.read().await.clone();
    let selected_component_ids = state.selected_component_ids.read().await.clone();
    let selected_set_ready = match (&selected_profile_id, &selected_component_ids) {
        (_, Some(component_ids)) => state.model_manager.installed_component_files(component_ids).is_ok(),
        (Some(profile_id), None) => state.model_manager.installed_profile_files(profile_id).is_ok(),
        (None, None) => false,
    };
    if let Value::Object(ref mut fields) = status {
        let paused = engine_is_paused(state);
        let engine_ready = !paused && state.music_server.health().await;
        fields.insert("engine_paused".into(), Value::Bool(paused));
        fields.insert("music_pair_instance_id".into(), Value::String(music_pair::instance_id().into()));
        let matches_selection = if engine_ready && selected_set_ready {
            // Restart holds this mutex while the weights load. Status polling must remain responsive.
            let current = state.engine.try_lock().map(|guard| guard.as_ref().map(|engine| engine.config().models.clone()));
            match current {
                Ok(Some(files)) => Some(selection_matches_files(state, &files).await.unwrap_or(false)),
                Ok(None) => None, // An externally managed engine can serve this port.
                Err(_) => Some(false),
            }
        } else {
            None
        };
        fields.insert("engine_ready".into(), Value::Bool(engine_ready));
        fields.insert("selection_matches_engine".into(), serde_json::json!(matches_selection));
        let engine_error = state.engine_start_error.read().await.clone();
        fields.insert("engine_error_code".into(), serde_json::json!(engine_error.as_deref().map(engine_error_code)));
        fields.insert("engine_error".into(), serde_json::to_value(engine_error).unwrap_or(Value::Null));
        // a card is there, yet the engine ended up on the processor: Auto went down its devices one by one
        let fell = *state.active_device.read().await == Some(music_engine::yue_server::ComputeBackend::Cpu)
            && state.engine_options.read().await.backend == music_engine::yue_server::ComputeBackend::Auto
            && !hardware::hardware().on_processor;
        fields.insert("engine_on_processor".into(), Value::Bool(fell));
        fields.insert("preset".into(), if preset_in_use(state).await { Value::from("ruach") } else { Value::Null });
        fields.insert("engine_id".into(), Value::String(PRIMARY_MUSIC_ENGINE_ID.into()));
        fields.insert("trash_days".into(), Value::from(TRASH_DAYS));
        // whether the files a person downloads by hand are better taken from the mirror, as the studio's are
        fields.insert("huggingface_mirror".into(), Value::Bool(net::current().huggingface_mirror));
        fields.insert("selected_profile_id".into(), serde_json::to_value(selected_profile_id).unwrap_or(Value::Null));
        fields.insert("selected_component_ids".into(), serde_json::to_value(selected_component_ids).unwrap_or(Value::Null));
        // the person's own backbone in place of the set's, by its file name
        let own_model = state.own_backbone.read().await.clone();
        fields.insert("own_model_name".into(), serde_json::to_value(own_model.as_deref().and_then(community::name_of)).unwrap_or(Value::Null));
        fields.insert("own_model".into(), serde_json::to_value(own_model).unwrap_or(Value::Null));
        fields.insert("hardware".into(), serde_json::to_value(hardware::hardware()).unwrap_or(Value::Null));
        fields.insert("engine_options".into(), serde_json::to_value(state.engine_options.read().await.clone()).unwrap_or(Value::Null));
        fields.insert("effective_max_batch".into(), Value::from(state.engine_options.read().await.effective_max_batch()));
        // Auto's switch of the KV cache to Q8, until the window has told it once
        fields.insert("kv_cache_notice".into(), serde_json::to_value(*state.kv_q8_notice.read().await).unwrap_or(Value::Null));
        // Where everything the studio owns actually lives. People complained
        // they could not find the ten gigabytes afterwards, let alone delete
        // them; the model root is already reported, this is the folder that
        // holds it along with the library, the media and the logs.
        fields.insert(
            "data_directory".into(),
            studio_data_root().map(|root| Value::String(root.display().to_string())).unwrap_or(Value::Null),
        );
        fields.insert("portable".into(), Value::Bool(is_portable_installation()));
        fields.insert("taken_from".into(), serde_json::to_value(downloads::taken_all()).unwrap_or(Value::Null));
        // Half a gigabyte of CUDA libraries arriving is the difference between
        // an engine that starts in three seconds and one that starts in ten
        // minutes. A spinner that says nothing for ten minutes is the same
        // screen as a spinner that is stuck.
        let runtime_plan = engine_device_plan(state).await;
        let runtime_cuda = runtime_plan.as_ref().ok().and_then(EngineDevicePlan::runtime_cuda);
        let runtime_total = runtime_cuda.map(|build| engine_runtime::cuda_assets(build).iter().map(|asset| asset.bytes).sum::<u64>()).unwrap_or(0);
        let runtime_active = state.engine_runtime.downloader().active_for("engine").await;
        fields.insert(
            "engine_runtime".into(),
            serde_json::json!({
                "ready": runtime_plan.as_ref().is_ok_and(|plan| plan.runtime_ready(|build| state.engine_runtime.is_ready(build))),
                "downloading": runtime_active.as_ref().is_some_and(|active| !active.done),
                "downloaded_bytes": runtime_active.as_ref().map(|progress| progress.downloaded_bytes).unwrap_or(0),
                "total_bytes": runtime_total,
                "error": runtime_plan.err().or_else(|| runtime_active.and_then(|progress| progress.error)),
            }),
        );
        fields.insert("ready".into(), Value::Bool(selected_set_ready));
        fields.insert("first_run".into(), Value::Bool(!selected_set_ready));
        if selected_set_ready { fields.insert("download_pending".into(), Value::from(0_u64)); }
    }
    status
}

/// Whether this copy keeps everything beside its own executable.
///
/// The desktop shell decides it by the marker file next to the binary and then
/// hands the service the data root; the service reports it so the interface can
/// say "this folder is the whole studio" rather than sending people hunting
/// through AppData.
fn is_portable_installation() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|directory| directory.join("portable.flag")))
        .is_some_and(|marker| marker.is_file())
}

async fn ace_music_profiles() -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let root = native_profile_root()?;
    let installed = ace::resolve_installation(&root);
    native_profile_catalog(move || {
        serde_json::json!({
            "engine": ace::ENGINE_ID,
            "engine_installed": installed.engine_installed(),
            "adapter_runtime_update": installed.adapter_runtime_update(),
            "selected_executable": native_executable_profile(&root, ace::ENGINE_ID, installed.executable()),
            "profiles": installed.profiles(),
        })
    }).await
}

async fn minimax_music_profiles() -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let root = native_profile_root()?;
    let installed = native_minimax::Runtime::resolve_installation(&root);
    native_profile_catalog(move || {
        serde_json::json!({
            "engine": native_minimax::ENGINE_ID,
            "engine_installed": installed.engine_installed(),
            "adapter_runtime_update": installed.adapter_runtime_update(&root),
            "selected_executable": native_executable_profile(&root, native_minimax::ENGINE_ID, installed.executable()),
            "profiles": installed.profiles(),
        })
    }).await
}

fn native_profile_root() -> Result<PathBuf, (StatusCode, Json<ApiError>)> {
    studio_data_root().ok_or_else(|| {
        api_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Studio data folder is unavailable".into(),
        )
    })
}

fn native_executable_profile(root: &std::path::Path, engine: &str, executable: Option<&std::path::Path>) -> Option<Value> {
    native_music_runtime::selected_executable(root, engine, executable)
}

async fn native_profile_catalog(
    read: impl FnOnce() -> Value + Send + 'static,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let mut catalog = tokio::task::spawn_blocking(read)
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    if let Some(engine) = catalog["engine"].as_str().map(str::to_owned) {
        native_music_models::describe(&engine, &mut catalog["profiles"]).await;
    }
    Ok(Json(catalog))
}

/// Recent native engine output: `/job` reports a phase, everything finer lives
/// in the log. While the engine is starting it has no HTTP log yet, so the file
/// it writes from its first line is what gets shown.
async fn engine_logs(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let (lines, source) = match state.engine_log.lines() {
        Some(lines) => (lines, "engine"),
        None => (music_engine::yue_server::startup_log_tail(120), "startup"),
    };
    if lines.is_empty() {
        return Err(api_error(StatusCode::SERVICE_UNAVAILABLE, "the engine log is empty: the engine has not started yet".into()));
    }
    let progress = progress::from_log(&lines);
    Ok(Json(serde_json::json!({ "engine_id": PRIMARY_MUSIC_ENGINE_ID, "lines": lines, "source": source, "progress": progress })))
}

/// The running job's progress as the engine log tells it, pushed to the window
/// while songs are being made.
async fn engine_progress(State(state): State<AppState>) -> Sse<impl futures_util::Stream<Item = Result<Event, std::convert::Infallible>>> {
    Sse::new(state.engine_log.progress_events()).keep_alive(KeepAlive::default())
}

/// Live machine resources. ACE Studio's resource readout is kept, but every
/// value now comes from a real measurement on this machine.
async fn system_resources() -> Json<Value> {
    let snapshot = tokio::task::spawn_blocking(resources::snapshot)
        .await
        .unwrap_or_else(|_| resources::snapshot());
    Json(serde_json::json!({
        "poll_interval_ms": resources::SUGGESTED_INTERVAL.as_millis() as u64,
        "resources": snapshot,
    }))
}

/// Fetches a remote image on behalf of the video composer.
///
/// The canvas has to stay untainted to read frames back, which a cross-origin
/// image without CORS headers prevents. Only http(s) is accepted and the
/// response must actually be an image, so this cannot be used to reach local
/// services or to pull arbitrary files.
async fn proxy_image(
    axum::extract::Query(request): axum::extract::Query<ProxyImageRequest>,
) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    let url = reqwest::Url::parse(&request.url)
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("invalid image url: {error}")))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(api_error(StatusCode::BAD_REQUEST, "only http and https images can be proxied".into()));
    }
    if url.host_str().is_some_and(|host| host == "localhost" || host.starts_with("127.") || host == "0.0.0.0" || host == "[::1]") {
        return Err(api_error(StatusCode::BAD_REQUEST, "loopback addresses cannot be proxied".into()));
    }
    // Commons asks every client to name itself and a way to reach its authors
    let commons = url.host_str().is_some_and(|host| host.ends_with(".wikimedia.org"));
    let mut request = net::client().get(url);
    if commons {
        request = request.header(reqwest::header::USER_AGENT, cover_art::commons_agent());
    }
    let response = request
        .send()
        .await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("image request failed: {error}")))?;
    let status = response.status();
    if !status.is_success() {
        return Err(api_error(StatusCode::BAD_GATEWAY, format!("image request returned {status}")));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_owned();
    if !content_type.starts_with("image/") {
        return Err(api_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "the proxied url is not an image".into()));
    }
    const LARGEST: usize = 32 * 1024 * 1024;
    let too_large = || api_error(StatusCode::PAYLOAD_TOO_LARGE, format!("the image is larger than {} MB", LARGEST / (1024 * 1024)));
    if response.content_length().is_some_and(|length| length > LARGEST as u64) {
        return Err(too_large());
    }
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("reading the image failed: {error}")))?
    {
        if bytes.len() + chunk.len() > LARGEST {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(axum::response::Response::builder()
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, bytes.len())
        .body(Body::from(bytes))
        .expect("valid image response"))
}

async fn assistant_status(State(state): State<AppState>) -> Json<Value> {
    let config = state.assistant.read().await.clone();
    let runtime = state.assistant_runtime.status().await;
    let available = assistant_ready(config.clone(), runtime.clone()).await;
    Json(serde_json::json!({
        "available": available,
        "managed_model": config.managed_model,
        "managed_path": config.managed_path,
        "reasoning_effort": config.reasoning_effort,
        "runtime_ready": runtime.ready,
        "provider": config.provider,
        "local_base_url": config.local_base_url,
        "local_model": config.local_model,
        "local_api_key_set": credentials::local_server_key().is_some(),
        "openrouter_model": config.openrouter_model,
        "cli_agent": config.cli_agent,
        "cli_model": config.cli_model,
        "cli_path": config.cli_path,
        "own_rules": config.own_rules,
        "avoid_words": config.avoid_words,
    }))
}

/// `assistant_available` off the runtime's threads: for the cli provider it may run every CLI's `--version`.
async fn assistant_ready(config: AssistantConfig, runtime: assistant_runtime::RuntimeStatus) -> bool {
    if config.provider != AssistantProvider::Cli {
        return assistant_available(&config, &runtime);
    }
    tokio::task::spawn_blocking(move || assistant_available(&config, &runtime)).await.unwrap_or_else(|error| {
        eprintln!("[ERROR] detecting the agent CLIs stopped: {error}");
        false
    })
}

fn assistant_available(config: &AssistantConfig, runtime: &assistant_runtime::RuntimeStatus) -> bool {
    match config.provider {
        // A managed model is only usable once its file and the runtime are on disk.
        AssistantProvider::Managed => {
            let has_runtime = runtime.server_path.is_some();
            let downloaded = config
                .managed_model
                .as_deref()
                .is_some_and(|model| runtime.installed_models.iter().any(|id| id == model));
            let own_file = config
                .managed_path
                .as_deref()
                .is_some_and(|path| !path.trim().is_empty() && std::path::Path::new(path.trim()).is_file());
            has_runtime && (downloaded || own_file)
        }
        AssistantProvider::Cli => {
            if !config.available() {
                return false;
            }
            if let Some(path) = config.cli_path.as_deref().map(str::trim).filter(|path| !path.is_empty()) {
                return std::path::Path::new(path).is_file();
            }
            let detected = providers::cli_agent::detect();
            match config.cli_agent.as_deref().map(str::trim).filter(|id| !id.is_empty()) {
                Some(id) => detected.iter().any(|cli| cli.id == id),
                None => !detected.is_empty(),
            }
        }
        _ => config.available(),
    }
}

/// Every field optional, so the download page can set the provider without
/// blanking the model, the path and the reasoning effort it knows nothing of.
#[derive(Debug, Deserialize)]
struct AssistantSettingsRequest {
    provider: Option<AssistantProvider>,
    local_base_url: Option<Option<String>>,
    local_model: Option<Option<String>>,
    openrouter_model: Option<Option<String>>,
    managed_model: Option<Option<String>>,
    managed_path: Option<Option<String>>,
    reasoning_effort: Option<Option<String>>,
    cli_agent: Option<Option<String>>,
    cli_model: Option<Option<String>>,
    cli_path: Option<Option<String>>,
    own_rules: Option<assistant::OwnRules>,
    avoid_words: Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
struct LocalModelsQuery {
    base: String,
}

/// The models an OpenAI-compatible server the user runs offers, fetched through
/// the studio so the browser is never asked to reach another origin itself.
///
/// LM Studio, llama-server, Ollama's OpenAI shim - all answer `GET <base>/models`
/// with `{ "data": [ { "id": ... } ] }`. Typing the model name by hand, which
/// is what this replaces, meant a typo read as a server that answered nothing.
async fn assistant_local_models(
    axum::extract::Query(query): axum::extract::Query<LocalModelsQuery>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let base = query.base.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "no server address".into()));
    }
    let url = format!("{base}/models");
    let response = local_server_auth(net::client().get(&url), AssistantProvider::Local)
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("the server at {base} did not answer: {error}")))?;
    if !response.status().is_success() {
        return Err(api_error(StatusCode::BAD_GATEWAY, format!("{url} answered {}", response.status())));
    }
    let body = response
        .json::<Value>()
        .await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("{url} did not return JSON: {error}")))?;
    let models: Vec<String> = body
        .get("data")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(|item| item.get("id").and_then(Value::as_str).map(str::to_string)).collect())
        .unwrap_or_default();
    Ok(Json(serde_json::json!({ "models": models })))
}

/// Known agent CLIs with install state.
async fn assistant_cli_agents() -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let agents = tokio::task::spawn_blocking(providers::cli_agent::list)
        .await
        .map_err(|_| api_error(StatusCode::BAD_GATEWAY, "detecting the agent CLIs failed".into()))?;
    Ok(Json(serde_json::json!({ "agents": agents })))
}

/// A request to the user's own server with its key, when one is stored. The
/// studio's own llama-server and the other providers take none of it.
fn local_server_auth(request: reqwest::RequestBuilder, provider: AssistantProvider) -> reqwest::RequestBuilder {
    match (provider, credentials::local_server_key()) {
        (AssistantProvider::Local, Some(key)) => request.bearer_auth(key),
        _ => request,
    }
}

#[derive(Debug, Deserialize)]
struct LocalServerKeyRequest {
    api_key: Option<String>,
}

/// Stores or clears the key of the user's own server; the key itself is never
/// sent back, only whether one is set.
async fn set_local_server_key(Json(request): Json<LocalServerKeyRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let set = credentials::store_local_server_key(request.api_key.as_deref()).map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
    Ok(Json(serde_json::json!({ "local_api_key_set": set })))
}

/// Which local server runs `model` and with what context, asked of the
/// server's own API: LM Studio's `/api/v0/models`, then Ollama's `/api/ps`.
/// None for any other server, or while the model is not loaded yet.
async fn local_server_context(base: &str, model: &str) -> Option<(assistant::LocalServer, u64)> {
    let root = base.trim().trim_end_matches('/').trim_end_matches("/v1");
    let client = net::client();
    let read = |path: &'static str| {
        let request = local_server_auth(client.get(format!("{root}{path}")), AssistantProvider::Local).timeout(std::time::Duration::from_secs(3));
        async move {
            let response = request.send().await.ok()?;
            if !response.status().is_success() {
                return None;
            }
            response.json::<Value>().await.ok()
        }
    };
    if let Some(context) = read("/api/v0/models").await.and_then(|models| assistant::lm_studio_context(&models, model)) {
        return Some((assistant::LocalServer::LmStudio, context));
    }
    read("/api/ps").await.and_then(|running| assistant::ollama_context(&running, model)).map(|context| (assistant::LocalServer::Ollama, context))
}

async fn update_assistant_settings(
    State(state): State<AppState>,
    Json(incoming): Json<AssistantSettingsRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let mut configuration = state.configuration.write().await;
    let mut assistant = state.assistant.write().await;
    let request = {
        let current = assistant.clone();
        AssistantConfig {
            provider: incoming.provider.unwrap_or(current.provider),
            local_base_url: incoming.local_base_url.unwrap_or(current.local_base_url),
            local_model: incoming.local_model.unwrap_or(current.local_model),
            openrouter_model: incoming.openrouter_model.unwrap_or(current.openrouter_model),
            managed_model: incoming.managed_model.unwrap_or(current.managed_model),
            managed_path: incoming.managed_path.unwrap_or(current.managed_path),
            reasoning_effort: incoming.reasoning_effort.unwrap_or(current.reasoning_effort),
            cli_agent: incoming.cli_agent.unwrap_or(current.cli_agent).map(|id| id.trim().to_string()).filter(|id| !id.is_empty()),
            cli_model: incoming.cli_model.unwrap_or(current.cli_model),
            cli_path: incoming.cli_path.unwrap_or(current.cli_path),
            own_rules: incoming.own_rules.unwrap_or(current.own_rules),
            avoid_words: incoming.avoid_words.unwrap_or(current.avoid_words).filter(|words| !words.trim().is_empty()),
        }
    };
    if let Some(id) = request.cli_agent.as_deref() {
        if providers::cli_agent::find_kind(id).is_none() {
            return Err(api_error(StatusCode::BAD_REQUEST, format!("unknown agent CLI: {id}")));
        }
    }
    if request.provider == AssistantProvider::Local {
        let base = request.local_base_url.as_deref().unwrap_or_default();
        let url = reqwest::Url::parse(base)
            .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("invalid assistant URL: {error}")))?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err(api_error(StatusCode::BAD_REQUEST, "the assistant URL must be http or https".into()));
        }
    }
    *assistant = request.clone();
    // The providers page stores its own copy of this choice and replays it on every save of any role.
    if let Some(selection) = configuration.selections.iter_mut().find(|selection| selection.capability == Capability::PromptEnhancement) {
        if request.provider == AssistantProvider::OpenRouter {
            selection.mode = ExecutionMode::OpenRouter;
            selection.cloud_model = request.openrouter_model.clone();
        } else if request.provider != AssistantProvider::None {
            selection.mode = ExecutionMode::Local;
        }
    }
    drop(assistant);
    drop(configuration);
    let _ = persist_studio_settings(&state).await;
    Ok(Json(serde_json::json!({ "available": request.available(), "provider": request.provider })))
}

#[derive(Debug, Deserialize)]
struct AssistantAssetRequest {
    asset_id: String,
    /// The model to install along with the runtime, when the capability has a
    /// choice of them. A runtime with no model does nothing.
    #[serde(default)]
    model_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AssistantModelRequest {
    #[serde(default)]
    model_id: String,
    /// A GGUF already on this machine, used instead of a downloaded one.
    #[serde(default)]
    model_path: Option<String>,
}

/// The runtime, and the choice it belongs to.
///
/// The panel reads this one address to draw itself, and the chosen engine is
/// kept with the assistant's settings rather than with its files - so without
/// it here the tabs came back to the first one on every open, whatever the user
/// had picked.
async fn assistant_runtime_status(State(state): State<AppState>) -> Json<Value> {
    let status = state.assistant_runtime.status().await;
    let config = state.assistant.read().await.clone();
    let mut value = serde_json::to_value(&status).unwrap_or(Value::Null);
    if let Value::Object(ref mut fields) = value {
        fields.insert("provider".into(), serde_json::to_value(config.provider).unwrap_or(Value::Null));
        // And which model, so the dropdown reopens on the one that was picked
        // rather than on whichever happens to be installed first.
        fields.insert("chosen_model".into(), serde_json::to_value(&config.managed_model).unwrap_or(Value::Null));
        // why the card runs the Vulkan build of llama.cpp and not its CUDA one, for the window to say in its language
        fields.insert("llama_note".into(), assistant_runtime::llama_note().unwrap_or(Value::Null));
        // the panel's "installed" is about the chosen provider: OpenRouter or a server of the user's downloads nothing;
        // switched off, it is about the files
        if config.provider != AssistantProvider::None {
            fields.insert("set".into(), serde_json::json!({ "ready": assistant_ready(config.clone(), status.clone()).await }));
        }
    }
    Json(value)
}

/// Starts one download. Nothing is fetched until this is called, and an
/// interrupted file resumes where it stopped.
/// The llama.cpp build for a device, with the CUDA libraries it needs.
///
/// The card build is useless without its runtime companion - two downloads
/// that are one decision, the same way a recogniser is.
fn assistant_set(device: &str) -> Vec<&'static str> {
    match (device, assistant_runtime::card_flavour()) {
        ("cpu", _) | (_, None) => vec!["llama-cpu"],
        (_, Some("cuda12")) => vec!["llama-cuda12", "llama-cuda12-runtime"],
        (_, Some("vulkan")) => vec!["llama-vulkan"],
        _ => vec!["llama-cuda", "llama-cuda-runtime"],
    }
}

async fn assistant_runtime_install(
    State(state): State<AppState>,
    Json(request): Json<AssistantAssetRequest>,
) -> Result<Json<assistant_runtime::RuntimeStatus>, (StatusCode, Json<ApiError>)> {
    let set = match request.asset_id.as_str() {
        "auto" | "cuda" | "cpu" => assistant_set(&request.asset_id),
        _ => Vec::new(),
    };
    if !set.is_empty() {
        // Downloading a model is choosing it. Nothing else recorded which one,
        // so a freshly installed Gemma left the studio reporting that no
        // assistant was set up - with the model sitting on the disk.
        if let Some(model) = request.model_id.clone() {
            let mut assistant = state.assistant.write().await;
            assistant.managed_model = Some(model);
            if assistant.provider == AssistantProvider::None {
                assistant.provider = AssistantProvider::Managed;
            }
        }
        let _ = persist_studio_settings(&state).await;
        let runtime = state.assistant_runtime.clone();
        // The whole thing - runtime, CUDA libraries, model - as one download.
        // Starting them one after another only looked like a queue: each call
        // returned before its file had arrived, so the next one was refused and
        // the model, always last, was never fetched at all.
        let ids: Vec<String> = set
            .into_iter()
            .map(str::to_string)
            .chain(request.model_id.clone())
            .collect();
        tokio::spawn(async move {
            if let Err(error) = runtime.install_all(&ids).await {
                eprintln!("the assistant could not be installed: {error}");
            }
        });
        return Ok(Json(state.assistant_runtime.status().await));
    }
    state
        .assistant_runtime
        .install(&request.asset_id)
        .await
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    Ok(Json(state.assistant_runtime.status().await))
}

/// How much room the local model gets.
///
/// A score edit sends the whole ABC score and gets the whole revision back,
/// two or three thousand tokens each way; a model that runs out mid-JSON
/// produces an answer nothing can parse.
const ASSISTANT_CONTEXT: u32 = 16384;

async fn assistant_runtime_start(
    State(state): State<AppState>,
    Json(request): Json<AssistantModelRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let own_file = request.model_path.clone().unwrap_or_default();
    let reasoning = state.assistant.read().await.reasoning_effort.clone();
    let base_url = if own_file.trim().is_empty() {
        state.assistant_runtime.start(&request.model_id, ASSISTANT_CONTEXT, reasoning.as_deref()).await
    } else {
        state.assistant_runtime.start_path(std::path::Path::new(own_file.trim()), ASSISTANT_CONTEXT, reasoning.as_deref()).await
    }
    .map_err(|error| api_error(StatusCode::BAD_GATEWAY, error.to_string()))?;
    Ok(Json(serde_json::json!({ "base_url": base_url, "model_id": request.model_id, "model_path": own_file })))
}

async fn assistant_runtime_stop(State(state): State<AppState>) -> Json<Value> {
    state.assistant_runtime.stop().await;
    Json(serde_json::json!({ "running": false }))
}

#[derive(Debug, Deserialize)]
struct KaraokeRequest {
    /// Overrides the language guess for this one track.
    #[serde(default)]
    language: Option<String>,
}

/// What the chosen engine would install: its files, their weight, and how much
/// of it is already here.
fn set_progress(downloader: &crate::downloads::Downloader, set: &[&'static lyrics_sync::Asset]) -> Value {
    let total: u64 = set.iter().map(|asset| asset.bytes).sum();
    let installed: u64 = set.iter().filter(|asset| downloader.is_installed(asset)).map(|asset| asset.bytes).sum();
    serde_json::json!({
        "bytes": total,
        "installed_bytes": installed,
        "ready": !set.is_empty() && installed == total,
        "files": set.len(),
    })
}

async fn karaoke_status(State(state): State<AppState>) -> Json<Value> {
    let config = state.lyrics_sync_config.read().await.clone();
    let status = state.lyrics_sync.status(&config).await;
    let name = match config.provider {
        lyrics_sync::AsrProvider::Whisper => "whisper",
        _ => "parakeet",
    };
    let set = karaoke_set(name, config.runtime, config.whisper_model.as_deref());
    let mut value = serde_json::to_value(&status).unwrap_or(Value::Null);
    if let Some(assets) = value.get_mut("assets").and_then(Value::as_array_mut) {
        for asset in assets {
            if let Some(bytes) = asset["id"].as_str().and_then(karaoke_variant_bytes) {
                asset["variant_bytes"] = Value::from(bytes);
            }
        }
    }
    if let Value::Object(ref mut fields) = value {
        let mut progress = match set {
            Ok(set) => set_progress(state.lyrics_sync.downloader(), &set),
            Err(error) => serde_json::json!({"ready": false, "error": error.to_string()}),
        };
        // the chosen model's files are part of this set, so the window adds nothing to it
        progress["with_model"] = Value::Bool(true);
        if config.provider == lyrics_sync::AsrProvider::Whisper {
            let runtime = acpp::build_for_runtime(config.runtime);
            let installed = runtime.as_ref().is_ok_and(|build| state.acpp.installed(*build));
            if let Ok(build) = runtime {
                let runtime_files = set_progress(state.acpp.downloader(), &acpp::assets(build));
                for key in ["bytes", "installed_bytes", "files"] {
                    progress[key] = Value::from(progress[key].as_u64().unwrap_or_default() + runtime_files[key].as_u64().unwrap_or_default());
                }
            }
            progress["ready"] = Value::Bool(installed && progress["ready"] == true);
            let download = separation_download_progress(status.active_download.clone(), acpp_download(&state, "karaoke").await);
            fields.insert("active_download".into(), serde_json::json!(download));
        }
        // the files above belong to the local recogniser; OpenRouter needs only the key
        if config.provider == lyrics_sync::AsrProvider::OpenRouter {
            progress["ready"] = Value::Bool(credentials::openrouter_source().is_some());
        }
        fields.insert("set".into(), progress);
    }
    Json(value)
}

/// What choosing this recogniser model downloads: a Parakeet's one file, CrisperWhisper's folder.
fn karaoke_variant_bytes(id: &str) -> Option<u64> {
    let files: Vec<&'static lyrics_sync::Asset> = if [lyrics_sync::PARAKEET_V3, lyrics_sync::PARAKEET_ULTRA].contains(&id) {
        lyrics_sync::asset(id).into_iter().collect()
    } else if id == lyrics_sync::CRISPERWHISPER_MODEL {
        lyrics_sync::crisper_assets().into_iter().filter_map(lyrics_sync::asset).collect()
    } else {
        return None;
    };
    Some(files.iter().map(|asset| asset.bytes).sum())
}

/// Every field optional, so a panel that changes one thing changes one thing.
///
/// This took the whole configuration before: the download page, which knows
/// only which recogniser and which device were picked, would have blanked the
/// switch and both model choices by sending them absent.
#[derive(Debug, Deserialize)]
struct KaraokeSettingsRequest {
    enabled: Option<bool>,
    provider: Option<lyrics_sync::AsrProvider>,
    whisper_model: Option<Option<String>>,
    openrouter_model: Option<Option<String>>,
    runtime: Option<lyrics_sync::OnnxFlavour>,
}

async fn update_karaoke_settings(
    State(state): State<AppState>,
    Json(request): Json<KaraokeSettingsRequest>,
) -> Result<Json<lyrics_sync::SyncStatus>, (StatusCode, Json<ApiError>)> {
    let merged = {
        let mut config = state.lyrics_sync_config.write().await;
        if let Some(enabled) = request.enabled { config.enabled = enabled; }
        if let Some(provider) = request.provider { config.provider = provider; }
        if let Some(model) = request.whisper_model { config.whisper_model = model; }
        if let Some(model) = request.openrouter_model { config.openrouter_model = model; }
        if let Some(runtime) = request.runtime { config.runtime = runtime; }
        config.clone()
    };
    let _ = persist_studio_settings(&state).await;
    Ok(Json(state.lyrics_sync.status(&merged).await))
}

/// Frees the disk a karaoke recogniser takes.
/// Removes a recogniser the same way it was installed: whole.
async fn karaoke_remove(
    State(state): State<AppState>,
    Json(request): Json<AssistantAssetRequest>,
) -> Result<Json<lyrics_sync::SyncStatus>, (StatusCode, Json<ApiError>)> {
    let config = state.lyrics_sync_config.read().await.clone();
    let set = karaoke_set(&request.asset_id, config.runtime, config.whisper_model.as_deref())
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    if !set.is_empty() {
        for asset in set {
            let _ = state.lyrics_sync.downloader().remove(asset);
        }
        return Ok(Json(state.lyrics_sync.status(&config).await));
    }
    let asset = lyrics_sync::asset(&request.asset_id)
        .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, format!("unknown karaoke asset: {}", request.asset_id)))?;
    state
        .lyrics_sync
        .downloader()
        .remove(asset)
        .map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?;
    Ok(Json(state.lyrics_sync.status(&config).await))
}

async fn remove_separation_model(State(state): State<AppState>, request: Option<Json<InstallSeparationAssetRequest>>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let roformer = request.is_some_and(|Json(request)| request.asset_id == "roformer");
    let downloader = state.separator.downloader();
    let freed = if roformer {
        let mut freed = downloader.remove(separation::roformer_model()).map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?;
        for engine in separation::RoformerBuild::ALL.into_iter().filter_map(separation::roformer_asset) {
            freed += downloader.remove(engine).map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?;
        }
        freed
    } else {
        downloader.remove(separation::model()).map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?
    };
    Ok(Json(serde_json::json!({ "freed_bytes": freed })))
}

/// Installs a recogniser, not a file.
///
/// Parakeet is six downloads and Whisper is two, and which two depends on the
/// card. Asking a person to work that out from a list of file names - and to
/// notice that one of them is a runtime - is not a setup screen, it is a quiz.
/// The whole set is named here, in the order it is used.
fn karaoke_set(name: &str, device: lyrics_sync::OnnxFlavour, whisper_model: Option<&str>) -> anyhow::Result<Vec<&'static lyrics_sync::Asset>> {
    let wanted = match name {
        "parakeet" => Vec::from(lyrics_sync::parakeet_assets(device, whisper_model)?),
        // CrisperWhisper is a folder of files, useless one file short, so they go together; its server is the tools'
        "whisper" => lyrics_sync::crisper_assets(),
        _ => Vec::new(),
    };
    wanted.into_iter().map(|id| lyrics_sync::asset(id).with_context(|| format!("unknown karaoke asset: {id}"))).collect()
}

async fn karaoke_install(
    State(state): State<AppState>,
    Json(request): Json<AssistantAssetRequest>,
) -> Result<Json<lyrics_sync::SyncStatus>, (StatusCode, Json<ApiError>)> {
    let config = state.lyrics_sync_config.read().await.clone();
    let set = karaoke_set(
        &request.asset_id,
        config.runtime,
        request.model_id.as_deref().or(config.whisper_model.as_deref()),
    ).map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    if !set.is_empty() {
        // In the background, so the panel keeps answering while half a
        // gigabyte arrives; the whole set is one button, not eight.
        let sync = state.lyrics_sync.clone();
        let installed_state = state.clone();
        let recogniser = match request.asset_id.as_str() {
            "parakeet" => Some(lyrics_sync::AsrProvider::Parakeet),
            "whisper" => Some(lyrics_sync::AsrProvider::Whisper),
            _ => None,
        };
        // CrisperWhisper runs in audio.cpp's server, which the tools share and download into their own folder
        let server = if recogniser == Some(lyrics_sync::AsrProvider::Whisper) {
            Some(acpp::build_for_runtime(config.runtime).map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?)
        } else {
            None
        };
        tokio::spawn(async move {
            let downloader = sync.downloader();
            let request_id = downloader.reserve_attempt();
            if let Some(build) = server {
                if let Err(error) = install_acpp(&installed_state, build, "karaoke").await {
                    if !acpp_download(&installed_state, "karaoke").await.is_some_and(|progress| progress.error.is_some()) {
                        // A shared CUDA library can fail after the audio.cpp archive was installed successfully.
                        downloader.fail_attempt("karaoke", request_id, format!("{error:#}"));
                    }
                    eprintln!("audio.cpp's server for CrisperWhisper could not be installed: {error:#}");
                    return;
                }
            }
            match downloader.install_all_for_attempt("karaoke", request_id, &set, None).await {
                Err(error) => eprintln!("the karaoke recogniser could not be installed: {error}"),
                // Installing a recogniser is choosing it: the timings button
                // appears once it is on disk, without a second trip to Settings.
                Ok(_) => {
                    if let Some(provider) = recogniser {
                        {
                            let mut config = installed_state.lyrics_sync_config.write().await;
                            if config.provider == lyrics_sync::AsrProvider::None {
                                config.provider = provider;
                            }
                            config.enabled = true;
                        }
                        let _ = persist_studio_settings(&installed_state).await;
                    }
                }
            }
        });
        return Ok(Json(state.lyrics_sync.status(&config).await));
    }

    let asset = lyrics_sync::asset(&request.asset_id)
        .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, format!("unknown karaoke asset: {}", request.asset_id)))?;
    state
        .lyrics_sync
        .downloader()
        .install("karaoke", asset)
        .await
        .map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?;
    Ok(Json(state.lyrics_sync.status(&config).await))
}

/// The words one recogniser hears in one recording, each with its moment. The
/// provider is dispatched in one place so the button and the automatic pass
/// after a song is made hear a track the same way.
async fn recognise_track(
    state: &AppState,
    config: &lyrics_sync::LyricsSyncConfig,
    path: std::path::PathBuf,
    language: Option<String>,
) -> anyhow::Result<Vec<(f64, String)>> {
    match config.provider {
        lyrics_sync::AsrProvider::None => anyhow::bail!("karaoke.no-recogniser"),
        lyrics_sync::AsrProvider::Parakeet => {
            let sync = state.lyrics_sync.clone();
            let (runtime, variant) = (config.runtime, config.whisper_model.clone());
            tokio::task::spawn_blocking(move || sync.parakeet_words(runtime, variant.as_deref(), &path, language.as_deref()))
                .await
                .map_err(|error| anyhow::anyhow!("the recogniser stopped: {error}"))?
        }
        lyrics_sync::AsrProvider::Whisper => {
            let sync = state.lyrics_sync.clone();
            let runtime = config.runtime;
            tokio::task::spawn_blocking(move || sync.crisper_words(runtime, &path, language.as_deref()))
                .await
                .map_err(|error| anyhow::anyhow!("the recogniser stopped: {error}"))?
        }
        lyrics_sync::AsrProvider::OpenRouter => karaoke_words_from_openrouter(state, config, &path, language.as_deref()).await,
    }
}

/// Lifts the vocal out of a mix for recognition, when Mel-Band RoFormer is
/// installed; the returned file is the caller's to delete. None means there is
/// no separator to do it with, so the mix is all there is to hear.
async fn separate_vocal_for_recognition(state: &AppState, mix: &std::path::Path) -> anyhow::Result<Option<std::path::PathBuf>> {
    let runtime = state.separation_config.read().await.runtime;
    // the card is the trainer's while a LoRA trains: the vocal is lifted out on the processor then
    let gpu = roformer_on_card(state, runtime) && state.training.active_run().await.is_none();
    if !state.separator.roformer_installed(gpu) {
        return Ok(None);
    }
    let separator = state.separator.clone();
    let mix = mix.to_path_buf();
    let out = std::env::temp_dir().join(format!("yue2-karaoke-vocal-{}.wav", uuid::Uuid::now_v7()));
    let target = out.clone();
    let separated = tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let audio = audio_pcm::decode_stereo_44k(&mix)?;
        let (vocals, _instrumental) = separator.separate_roformer(&audio, gpu)?;
        separation::write_wav_stereo(&target, &vocals)
    })
    .await
    .map_err(|error| anyhow::anyhow!("the vocal separator stopped: {error}"))
    .and_then(|outcome| outcome);
    if let Err(error) = separated {
        std::fs::remove_file(&out).ok();
        return Err(error);
    }
    Ok(Some(out))
}

/// The words to time a track by. The mix is heard first - a cover sung forward
/// off a score is timed straight away. When nothing sung is heard and Mel-Band
/// RoFormer is installed, the vocal is lifted out and heard on its own, so a
/// vocal buried under the accompaniment (as freely generated originals often
/// are) is timed where the mix alone would report nothing.
async fn karaoke_words(
    state: &AppState,
    config: &lyrics_sync::LyricsSyncConfig,
    mix: std::path::PathBuf,
    language: Option<String>,
) -> anyhow::Result<Vec<(f64, String)>> {
    let heard = recognise_track(state, config, mix.clone(), language.clone()).await;
    if heard.as_ref().err().and_then(nothing_heard_code).is_none() {
        return heard;
    }
    let vocal = match separate_vocal_for_recognition(state, &mix).await {
        Ok(Some(vocal)) => vocal,
        Ok(None) => return heard,
        Err(error) => {
            eprintln!("[ERROR] the vocal was not lifted out for a second hearing: {error:#}");
            return heard;
        }
    };
    let retry = recognise_track(state, config, vocal.clone(), language).await;
    std::fs::remove_file(&vocal).ok();
    // The buried-vocal pass only ever adds a result; if the isolated vocal is
    // silent too, the track really has nothing sung and that answer stands.
    match retry {
        Ok(words) => Ok(words),
        Err(error) if nothing_heard_code(&error).is_some() => heard,
        Err(error) => Err(error),
    }
}

/// A recogniser that heard nothing to time, locally or in the cloud.
fn nothing_heard_code(error: &anyhow::Error) -> Option<&'static str> {
    error.chain().find_map(|cause| match cause.to_string().as_str() {
        lyrics_sync::NO_WORDS => Some(lyrics_sync::NO_WORDS),
        lyrics_sync::NO_TIMINGS => Some(lyrics_sync::NO_TIMINGS),
        _ => None,
    })
}

fn recogniser_failure(error: anyhow::Error) -> (StatusCode, Json<ApiError>) {
    let detail = error.to_string();
    match nothing_heard_code(&error) {
        Some(code) => typed_coded_error(StatusCode::BAD_GATEWAY, code, detail),
        None => api_error(StatusCode::BAD_GATEWAY, detail),
    }
}

/// The words the chosen recogniser hears in a recording, each with its moment: the clock karaoke
/// and the cover's section matching put the lyrics on. A buried vocal is lifted out and heard on
/// its own before the track is called wordless.
async fn recognised_words(
    state: &AppState,
    config: &lyrics_sync::LyricsSyncConfig,
    path: std::path::PathBuf,
    language: Option<String>,
) -> Result<Vec<(f64, String)>, (StatusCode, Json<ApiError>)> {
    require_lyrics_recogniser(config.provider)?;
    karaoke_words(state, config, path, language)
        .await
        .map_err(recogniser_failure)
}

/// HOT-Step's "match sections to score" for a cover: the source recording (an uploaded file or a
/// library song) is recognised as karaoke is, and each lyric block is retagged with the score
/// section it is sung in. Nothing is changed here; the window shows the proposal before applying it.
async fn match_score_sections(
    State(state): State<AppState>,
    mut multipart: axum::extract::Multipart,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let bad = |message: String| api_error(StatusCode::BAD_REQUEST, message);
    let (mut abc, mut lyrics, mut language, mut song_id, mut upload) = (String::new(), String::new(), None::<String>, None::<String>, None::<(Vec<u8>, String)>);
    while let Some(field) = multipart.next_field().await.map_err(|error| bad(error.to_string()))? {
        match field.name().unwrap_or_default() {
            "abc" => abc = field.text().await.map_err(|error| bad(error.to_string()))?,
            "lyrics" => lyrics = field.text().await.map_err(|error| bad(error.to_string()))?,
            "language" => language = Some(field.text().await.map_err(|error| bad(error.to_string()))?).filter(|value| !value.trim().is_empty()),
            "song_id" => song_id = Some(field.text().await.map_err(|error| bad(error.to_string()))?.trim().to_string()),
            "audio" => {
                let name = field.file_name().unwrap_or("source.audio").to_string();
                upload = Some((field.bytes().await.map_err(|error| bad(error.to_string()))?.to_vec(), name));
            }
            _ => {}
        }
    }
    if abc.trim().is_empty() {
        return Err(bad("Send the cover's score as abc.".into()));
    }
    if !auto_title::has_sung_lines(&lyrics) {
        return Err(bad("karaoke.instrumental".into()));
    }
    let config = state.lyrics_sync_config.read().await.clone();
    if matches!(config.provider, lyrics_sync::AsrProvider::Whisper | lyrics_sync::AsrProvider::Parakeet) {
        card_free_of_training(&state, "match sections").await?;
    }
    if !config.available() {
        return Err(api_error(StatusCode::CONFLICT, "karaoke.off".into()));
    }
    if ensure_local_recogniser(&state, &config, song_id.as_deref().unwrap_or_default()).await.is_err() {
        return Err(api_error(StatusCode::CONFLICT, "karaoke.model-missing".into()));
    }
    let work = tempfile::tempdir().map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    let path = match (song_id.as_deref(), upload) {
        (_, Some((bytes, name))) => {
            if bytes.is_empty() {
                return Err(bad("The recording is empty.".into()));
            }
            let extension = std::path::Path::new(&name).extension().and_then(|value| value.to_str()).unwrap_or("audio").to_string();
            let path = work.path().join(format!("source.{extension}"));
            tokio::fs::write(&path, bytes).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
            path
        }
        (Some(id), None) => {
            let song = state.library.get_song(id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
                .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found.".into()))?;
            refuse_trashed(&song)?;
            let source = cover_lyrics_source(&state.library, &song, stem_path(&state, id, "vocals"))
                .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "The track's audio is not in the library.".into()))?;
            if matches!(source, LyricsSource::Mix(_)) {
                studio_log!("[lyrics] song {id} has no vocal stem: the sections are matched on the full mix");
            }
            source.path().clone()
        }
        (None, None) => return Err(bad("Send the source recording as audio or a song_id.".into())),
    };
    let words = recognised_words(&state, &config, path, language).await?;
    let lines = lyrics_sync::heard_line_starts(&words, &lyrics);
    let proposal = score::section_match::match_sections(&abc, &lyrics, &lines).map_err(bad)?;
    Ok(Json(serde_json::to_value(proposal).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?))
}

const KARAOKE_MODEL_MISSING: &str = "karaoke.model-missing";
const KARAOKE_NO_MATCH: &str = "karaoke.no-match";
const LRC_SAVE_FAILED: &str = "lrc_save_failed";

fn require_lyrics_recogniser(provider: lyrics_sync::AsrProvider) -> Result<(), (StatusCode, Json<ApiError>)> {
    if provider == lyrics_sync::AsrProvider::None {
        return Err(karaoke_error(StatusCode::CONFLICT, "karaoke.no-recogniser"));
    }
    Ok(())
}

fn require_karaoke_enabled(config: &lyrics_sync::LyricsSyncConfig) -> Result<(), (StatusCode, Json<ApiError>)> {
    if !config.available() {
        return Err(karaoke_error(StatusCode::CONFLICT, "karaoke.off"));
    }
    Ok(())
}

fn karaoke_song(library: &library::Library, id: &str) -> Result<library::Song, (StatusCode, Json<ApiError>)> {
    let song = library
        .get_song(id)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| typed_coded_error(StatusCode::NOT_FOUND, "song_not_found", "no such song"))?;
    refuse_trashed(&song)?;
    Ok(song)
}

fn karaoke_audio(path: Option<LyricsSource>) -> Result<LyricsSource, (StatusCode, Json<ApiError>)> {
    path.ok_or_else(|| typed_coded_error(StatusCode::BAD_REQUEST, "song_no_audio", "this track has no audio to listen to"))
}

/// Times one track's own lyrics and stores the result with it.
///
/// Recognition is CPU or GPU bound and takes tens of seconds, so it runs on a
/// blocking thread rather than holding an async worker hostage.
async fn create_song_karaoke(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(request): Json<KaraokeRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let config = state.lyrics_sync_config.read().await.clone();
    if matches!(config.provider, lyrics_sync::AsrProvider::Whisper | lyrics_sync::AsrProvider::Parakeet) {
        card_free_of_training(&state, "make karaoke").await?;
    }
    require_karaoke_enabled(&config)?;
    let song = karaoke_song(&state.library, &id)?;
    let audio = karaoke_audio(state.library.media_path_for_song(&song).map(LyricsSource::Mix))?.path().to_string_lossy().into_owned();
    if !auto_title::has_sung_lines(&song.lyrics) {
        return Err(karaoke_error(StatusCode::BAD_REQUEST, "karaoke.instrumental"));
    }
    // Pressing the button on a track is the instruction to time it. If the
    // chosen local recogniser is not on disk yet, that is a download to start,
    // not a refusal to hand back.
    if ensure_local_recogniser(&state, &config, &id).await.is_err() {
        return Err(karaoke_error(StatusCode::CONFLICT, KARAOKE_MODEL_MISSING));
    }

    let words = match recognised_words(&state, &config, std::path::PathBuf::from(&audio), request.language.clone()).await {
        Ok(words) => words,
        Err(error) => {
            work_ended(&state, "karaoke", Err(&error.1.error), false);
            return Err(error);
        }
    };

    // Word by word, because that is what karaoke means: a line time alone
    // leaves a player sweeping the highlight linearly through the line, which
    // drifts off the singing immediately.
    let lines = lyrics_sync::align_lyrics_words(&words, &song.lyrics);
    if lines.is_empty() {
        work_ended(&state, "karaoke", Err(KARAOKE_NO_MATCH), false);
        return Err(karaoke_error(StatusCode::BAD_GATEWAY, KARAOKE_NO_MATCH));
    }
    let lrc = lyrics_sync::enhanced_lrc(&lines);
    store_karaoke(|| state.library.set_song_lrc(&id, &lrc).map(|_| ()), |ended| work_ended(&state, "karaoke", ended, false))?;
    Ok(Json(serde_json::json!({ "lrc": lrc, "lines": lines.len(), "provider": config.provider })))
}

/// Stores a karaoke that was made, and counts it made only once it is stored.
fn store_karaoke(
    save: impl FnOnce() -> anyhow::Result<()>,
    ended: impl FnOnce(Result<(), &str>),
) -> Result<(), (StatusCode, Json<ApiError>)> {
    match save() {
        Ok(()) => {
            ended(Ok(()));
            Ok(())
        }
        Err(error) => {
            let reason = error.to_string();
            ended(Err(&reason));
            Err(typed_coded_error(StatusCode::INTERNAL_SERVER_ERROR, LRC_SAVE_FAILED, reason))
        }
    }
}

#[derive(Debug, Deserialize)]
struct RecogniseLyricsRequest {
    /// A song of the library, or else a recording sent with the request.
    #[serde(default)]
    song_id: Option<String>,
    #[serde(default)]
    audio_base64: Option<String>,
    #[serde(default)]
    audio_format: Option<String>,
    /// The recording's file name, which the activity strip shows while a recogniser downloads.
    #[serde(default)]
    audio_name: Option<String>,
    /// Overrides the language guess, as for karaoke.
    #[serde(default)]
    language: Option<String>,
}

const LYRICS_RECOGNITION_AUDIO_LIMIT: usize = 256 * 1024 * 1024;
// A 256 MiB recording expands to just over 341 MiB in base64, before JSON framing.
const LYRICS_RECOGNITION_BODY_LIMIT: usize = 342 * 1024 * 1024;

/// The lyrics a song or a recording sings, heard by the recogniser chosen for
/// karaoke and laid out in lines as dataset preparation lays them out.
async fn recognise_lyrics(
    State(state): State<AppState>,
    Json(mut request): Json<RecogniseLyricsRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let config = state.lyrics_sync_config.read().await.clone();
    require_lyrics_recogniser(config.provider)?;
    if matches!(config.provider, lyrics_sync::AsrProvider::Whisper | lyrics_sync::AsrProvider::Parakeet) {
        card_free_of_training(&state, "recognise lyrics").await?;
    }
    require_karaoke_enabled(&config)?;
    let mut lyrics_source = "recording";
    let (audio, sent) = match (&request.song_id, request.audio_base64.take()) {
        (Some(id), _) => {
            let song = karaoke_song(&state.library, id)?;
            let source = karaoke_audio(cover_lyrics_source(&state.library, &song, stem_path(&state, id, "vocals")))?;
            if matches!(source, LyricsSource::Mix(_)) {
                studio_log!("[lyrics] song {id} has no vocal stem: the words are heard from the full mix");
            }
            lyrics_source = source.name();
            (source.path().clone(), false)
        }
        (None, Some(encoded)) => {
            use base64::Engine as _;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(&encoded)
                .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("the recording is not base64: {error}")))?;
            drop(encoded);
            if bytes.len() > LYRICS_RECOGNITION_AUDIO_LIMIT {
                return Err(api_error(StatusCode::PAYLOAD_TOO_LARGE, "the recording exceeds 256 MiB".into()));
            }
            let extension: String = request.audio_format.as_deref().unwrap_or("wav").chars().filter(char::is_ascii_alphanumeric).take(8).collect();
            let path = std::env::temp_dir().join(format!("yue2-lyrics-{}.{}", uuid::Uuid::now_v7().simple(), if extension.is_empty() { "wav" } else { &extension }));
            std::fs::write(&path, bytes).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("could not keep the recording: {error}")))?;
            (path, true)
        }
        (None, None) => return Err(api_error(StatusCode::BAD_REQUEST, "name a song_id or send audio_base64".into())),
    };
    let installation = match &request.song_id {
        Some(id) => ensure_local_recogniser(&state, &config, id).await,
        None => {
            let name = request.audio_name.as_deref().map(str::trim).filter(|name| !name.is_empty()).unwrap_or("recording");
            ensure_local_recogniser_named(&state, &config, &format!("recording:{name}"), name).await
        }
    };
    if installation.is_err() {
        if sent {
            std::fs::remove_file(&audio).ok();
        }
        return Err(karaoke_error(StatusCode::CONFLICT, KARAOKE_MODEL_MISSING));
    }
    let heard = recognised_words(&state, &config, audio.clone(), request.language.clone()).await;
    if sent {
        if let Err(error) = std::fs::remove_file(&audio) {
            eprintln!("[ERROR] could not remove the recording {}: {error}", audio.display());
        }
    }
    let lyrics = prepare::recognised_lyrics(&heard?).ok_or_else(|| karaoke_error(StatusCode::BAD_GATEWAY, lyrics_sync::NO_WORDS))?;
    Ok(Json(serde_json::json!({ "text": lyrics, "provider": config.provider, "source": lyrics_source })))
}

/// The audio the words of a library song are heard from, and which it is: the isolated vocals when the song has been
/// separated, otherwise the full mix. The answer names it, so a recognition from the mix is never taken for one from the vocals.
#[derive(Debug, PartialEq, Eq)]
enum LyricsSource {
    Vocals(PathBuf),
    Mix(PathBuf),
}

impl LyricsSource {
    fn path(&self) -> &PathBuf {
        match self {
            Self::Vocals(path) | Self::Mix(path) => path,
        }
    }

    fn name(&self) -> &'static str {
        match self {
            Self::Vocals(_) => "vocals",
            Self::Mix(_) => "mix",
        }
    }
}

fn cover_lyrics_source(library: &library::Library, song: &library::Song, vocals: PathBuf) -> Option<LyricsSource> {
    if vocals.is_file() {
        Some(LyricsSource::Vocals(vocals))
    } else {
        library.media_path_for_song(song).map(LyricsSource::Mix)
    }
}

async fn delete_song_karaoke(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    state
        .library
        .set_song_lrc(&id, "")
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(Json(serde_json::json!({ "lrc": Value::Null })))
}

#[derive(Debug, Deserialize)]
struct KaraokeSetRequest {
    /// The karaoke as LRC, edited line by line in the window.
    #[serde(default)]
    lrc: Option<String>,
    /// A subtitle file's text (SRT, ASS or LRC) and its name, which says its format.
    #[serde(default)]
    content: Option<String>,
    /// The subtitle file's bytes in base64, read in the encoding they are in (a BOM, UTF-8 or the code page).
    #[serde(default)]
    content_base64: Option<String>,
    #[serde(default)]
    file_name: Option<String>,
}

/// Sets a song's karaoke from the person's own subtitles or from its lines
/// edited in the window, in place of the recognised timings.
async fn set_song_karaoke(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(mut request): Json<KaraokeSetRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if let Some(encoded) = request.content_base64.take() {
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded.trim())
            .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("content_base64 is not base64: {error}")))?;
        request.content = Some(legacy_text::decode(&bytes));
    }
    let cues = match (&request.content, &request.lrc) {
        (Some(content), _) => {
            let extension = request
                .file_name
                .as_deref()
                .and_then(|name| std::path::Path::new(name).extension())
                .and_then(|extension| extension.to_str())
                .unwrap_or("srt");
            subimport::parse(content, extension)
        }
        (None, Some(lrc)) => subimport::parse(lrc, "lrc"),
        (None, None) => return Err(api_error(StatusCode::BAD_REQUEST, "send lrc, or content with file_name".into())),
    };
    if cues.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "karaoke.no-lines".into()));
    }
    // edited lines are kept as written, so a line left alone keeps the times of its words
    let lrc = match (&request.content, &request.lrc) {
        (None, Some(lrc)) => format!("{}\n", lrc.trim_end()),
        _ => subimport::to_lrc(&cues),
    };
    set_karaoke_of(&state.library, &id, &lrc)?;
    Ok(Json(serde_json::json!({ "lrc": lrc, "lines": cues.len() })))
}

/// Stores `lrc` as the karaoke of a song taken for work: a song in the bin is refused, as for any other work on it.
fn set_karaoke_of(library: &library::Library, id: &str, lrc: &str) -> Result<(), (StatusCode, Json<ApiError>)> {
    let song = library.get_song(id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")))?.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "no such song".into()))?;
    refuse_trashed(&song)?;
    library
        .set_song_lrc(id, lrc)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "no such song".into()))?;
    Ok(())
}

/// The cloud path: send bounded WAV requests and restore the original clock.
async fn karaoke_words_from_openrouter(
    state: &AppState,
    config: &lyrics_sync::LyricsSyncConfig,
    audio: &std::path::Path,
    language: Option<&str>,
) -> anyhow::Result<Vec<(f64, String)>> {
    let catalog = catalog_for(state).await.map_err(|error| anyhow::anyhow!(error))?;
    let model = config
        .openrouter_model
        .clone()
        .filter(|value| !value.trim().is_empty())
        // Only the Whisper family returns timings, and that is what karaoke is.
        .or_else(|| providers::openrouter::suggested_model(&catalog, Capability::SpeechToText))
        .unwrap_or_default();
    let path = audio.to_path_buf();
    let (send, mut chunks) = tokio::sync::mpsc::channel(1);
    let decoding = tokio::task::spawn_blocking(move || stream_lyrics_audio(&path, send));
    let (catalog, model) = (&catalog, model.as_str());
    let words = transcribe_lyrics_chunks(&mut chunks, |encoded| async move {
        let request = providers::openrouter::stt_request_for(
            catalog,
            model,
            providers::openrouter::Base64AudioInput { timestamps: true, data: &encoded, format: "wav", language },
        )?;
        Ok(execute_openrouter_json(request).await?.body)
    }).await;
    drop(chunks);
    let decoded = decoding.await;
    let words = words?;
    decoded??;
    anyhow::ensure!(!words.is_empty(), "{}", lyrics_sync::NO_TIMINGS);
    Ok(words)
}

const LYRICS_SAMPLE_RATE: u32 = 16_000;
const LYRICS_CHUNK_SECONDS: usize = 30;

async fn transcribe_lyrics_chunks<F>(
    chunks: &mut tokio::sync::mpsc::Receiver<(f64, Vec<f32>)>,
    mut transcribe: impl FnMut(String) -> F,
) -> anyhow::Result<Vec<(f64, String)>>
where
    F: std::future::Future<Output = anyhow::Result<Value>>,
{
    use base64::Engine as _;
    let spec = hound::WavSpec { channels: 1, sample_rate: LYRICS_SAMPLE_RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
    let mut words = Vec::new();
    while let Some((offset, chunk)) = chunks.recv().await {
        let mut wav = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(&mut wav, spec)?;
        for sample in chunk {
            writer.write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16)?;
        }
        writer.finalize()?;
        let body = transcribe(base64::engine::general_purpose::STANDARD.encode(wav.into_inner())).await?;
        let segments = lyrics_sync::segments_from_verbose_json(&body);
        if segments.is_empty() {
            let silent = match body.get("text").and_then(Value::as_str) {
                Some(text) => text.trim().is_empty(),
                None => ["segments", "words"].iter().any(|key| body.get(*key).and_then(Value::as_array).is_some_and(Vec::is_empty)),
            };
            anyhow::ensure!(silent, "{}", lyrics_sync::NO_TIMINGS);
        }
        words.extend(segments.into_iter().map(|(start, text)| (start + offset, text)));
    }
    Ok(words)
}

fn stream_lyrics_audio(path: &std::path::Path, send: tokio::sync::mpsc::Sender<(f64, Vec<f32>)>) -> anyhow::Result<()> {
    use symphonia::core::codecs::{CodecParameters, audio::AudioDecoderOptions};
    use symphonia::core::formats::{FormatOptions, TrackType, probe::Hint};
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;

    let mut hint = Hint::new();
    if let Some(extension) = path.extension().and_then(|value| value.to_str()) {
        hint.with_extension(extension);
    }
    let source = std::fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
    let mut format = symphonia::default::get_probe().probe(
        &hint, MediaSourceStream::new(Box::new(source), Default::default()), FormatOptions::default(), MetadataOptions::default(),
    ).context("recognise the audio format")?;
    let track = format.default_track(TrackType::Audio).context("the file carries no decodable audio track")?;
    let track_id = track.id;
    let Some(CodecParameters::Audio(params)) = &track.codec_params else {
        anyhow::bail!("the file carries no decodable audio track");
    };
    let mut decoder = symphonia::default::get_codecs().make_audio_decoder(params, &AudioDecoderOptions::default())
        .context("no decoder for this audio")?;
    let mut packet_planes: Vec<Vec<f32>> = Vec::new();
    let mut buffer = Vec::new();
    let mut sample_rate = None;
    let mut sent_frames = 0u64;
    let mut send_chunk = |rate, samples: &[f32]| -> anyhow::Result<bool> {
        let mut chunk = Vec::with_capacity(LYRICS_SAMPLE_RATE as usize * LYRICS_CHUNK_SECONDS);
        if rate == LYRICS_SAMPLE_RATE {
            chunk.extend_from_slice(samples);
        } else {
            audio_post::resample::mono_pieces(samples, rate, LYRICS_SAMPLE_RATE, |piece| {
                chunk.extend_from_slice(piece);
                Ok(())
            })?;
        }
        chunk.truncate(LYRICS_SAMPLE_RATE as usize * LYRICS_CHUNK_SECONDS);
        let offset = sent_frames as f64 / f64::from(rate);
        sent_frames += samples.len() as u64;
        Ok(send.blocking_send((offset, chunk)).is_ok())
    };
    while !send.is_closed() {
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            Err(symphonia::core::errors::Error::IoError(error)) if error.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(error) => return Err(error).context("read audio packet"),
        };
        if packet.track_id != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(symphonia::core::errors::Error::DecodeError(_)) => continue,
            Err(error) => return Err(error).context("decode audio packet"),
        };
        let rate = decoded.spec().rate();
        anyhow::ensure!((1..=384_000).contains(&rate), "unsupported sample rate for cloud lyrics: {rate} Hz");
        anyhow::ensure!(*sample_rate.get_or_insert(rate) == rate, "the sample rate changed while decoding cloud lyrics");
        let chunk_frames = rate as usize * LYRICS_CHUNK_SECONDS;
        decoded.copy_to_vecs_planar(&mut packet_planes);
        let Some(first) = packet_planes.first() else { continue };
        for frame in 0..first.len() {
            let sum = packet_planes.iter().map(|plane| plane[frame]).sum::<f32>();
            buffer.push(sum / packet_planes.len() as f32);
            if buffer.len() > chunk_frames {
                let split = quiet_lyrics_split(&buffer[..chunk_frames], rate as usize);
                if !send_chunk(rate, &buffer[..split])? {
                    return Ok(());
                }
                buffer.drain(..split);
            }
        }
    }
    if !buffer.is_empty() && !send.is_closed() {
        let rate = sample_rate.context("the decoded audio has no sample rate")?;
        send_chunk(rate, &buffer)?;
    }
    Ok(())
}

fn quiet_lyrics_split(samples: &[f32], rate: usize) -> usize {
    let window = (rate / 25).max(1);
    let energy = |samples: &[f32]| samples.iter().map(|sample| sample * sample).sum::<f32>();
    let end = samples.len();
    let mut split = end;
    let mut lowest = energy(&samples[end - window..]);
    for start in (end - 2 * rate..end - window).rev().step_by(window) {
        let level = energy(&samples[start..start + window]);
        if level < lowest {
            lowest = level;
            split = start + window / 2;
        }
    }
    split
}

/// Writes lyrics and/or the structured caption. Optional by design: with no
/// provider configured this answers 409 and the manual form is unaffected.

/// The same request as `assistant_write`, reported while it happens.
///
/// A model can take a minute, and a button that only spins says nothing about
/// whether the request even left the machine. This sends the stages as they
/// occur - the request going out, the first token coming back - and then the
/// text itself, piece by piece, so the fields fill in front of the user.

/// The OpenRouter model the writing assistant should use.
///
/// Two screens name this: the provider page, where every capability picks its
/// model, and the assistant page, which has a field of its own. They disagreed,
/// and the request went to whichever the code happened to read - so the panel
/// showed one model while another answered. The provider selection wins,
/// because that page is where every other capability is chosen.
async fn assistant_openrouter_model(state: &AppState, config: &AssistantConfig) -> String {
    let selected = state
        .configuration
        .read()
        .await
        .selections
        .iter()
        .find(|selection| selection.capability == Capability::PromptEnhancement)
        .and_then(|selection| selection.cloud_model.clone())
        .filter(|model| !model.trim().is_empty());
    if let Some(model) = selected {
        return model;
    }
    if let Some(model) = config.openrouter_model.clone().filter(|model| !model.trim().is_empty()) {
        return model;
    }
    catalog_for(state)
        .await
        .ok()
        .and_then(|catalog| providers::openrouter::suggested_model(&catalog, Capability::PromptEnhancement))
        .unwrap_or_default()
}

async fn assistant_write_stream(
    State(state): State<AppState>,
    Json(request): Json<assistant::AssistRequest>,
) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    let config = state.assistant.read().await.clone();
    if matches!(config.provider, AssistantProvider::Managed) {
        card_free_of_training(&state, "ask the assistant").await?;
    }
    if !config.available() {
        return Err(api_error(
            StatusCode::CONFLICT,
            "No writing assistant is configured. The manual form does not need one.".into(),
        ));
    }
    let (system, required) = assistant::instructions(&request);
    let system = assistant::with_own_rules(system, request.target, &config.own_rules, config.avoid_words.as_deref());
    let user = assistant::user_message(&request);
    let task = request.target;
    let target = assist_target_name(task);

    let (sender, receiver) = tokio::sync::mpsc::channel::<Result<axum::body::Bytes, std::io::Error>>(64);
    let emit = |sender: tokio::sync::mpsc::Sender<Result<axum::body::Bytes, std::io::Error>>, event: Value| async move {
        let line = format!("data: {event}\n\n");
        let _ = sender.send(Ok(axum::body::Bytes::from(line))).await;
    };

    tokio::spawn(async move {
        emit(sender.clone(), serde_json::json!({ "stage": "preparing" })).await;

        // The connected agent answers whole: there is nothing to stream.
        if config.provider == AssistantProvider::Agent {
            emit(sender.clone(), serde_json::json!({ "stage": "sent", "model": "agent" })).await;
            match mcp::ask_agent(&system, &user, Some(assistant::draft_schema(&required)), &target).await {
                Ok(text) => {
                    emit(sender.clone(), serde_json::json!({ "stage": "writing" })).await;
                    emit(sender.clone(), serde_json::json!({ "delta": text })).await;
                    match assistant::parse_draft(&text, &required) {
                        Ok(draft) => emit(sender.clone(), serde_json::json!({ "stage": "done", "text": text, "draft": draft })).await,
                        Err(error) => emit(sender.clone(), serde_json::json!({ "error": format!("the agent's answer does not fit the schema: {error}") })).await,
                    }
                }
                Err(error) => emit(sender.clone(), serde_json::json!({ "error": error })).await,
            }
            return;
        }

        // Unlike the connected agent, a CLI run can be stopped.
        if config.provider == AssistantProvider::Cli {
            let selected = match tokio::task::spawn_blocking({
                let config = config.clone();
                move || select_cli_agent(&config)
            })
            .await
            {
                Ok(selected) => selected,
                Err(_) => Err("detecting the agent CLIs failed".to_string()),
            };
            let (kind, resolved) = match selected {
                Ok(selected) => selected,
                Err(error) => {
                    emit(sender.clone(), serde_json::json!({ "error": error })).await;
                    return;
                }
            };
            let model = format!("cli:{}", kind.id);
            emit(sender.clone(), serde_json::json!({ "stage": "sent", "model": model })).await;
            request_log::asked("assistant", &model, system.chars().count() + user.chars().count());
            let started = std::time::Instant::now();
            let mut run = match providers::cli_agent::spawn(kind, &resolved, &system, &user, config.cli_model.as_deref()).await {
                Ok(run) => run,
                Err(failure) => {
                    request_log::failed("assistant", &model, &failure.message());
                    emit(sender.clone(), serde_json::json!({ "error": failure.message() })).await;
                    return;
                }
            };
            let answer = tokio::select! {
                _ = sender.closed() => {
                    request_log::failed("assistant", &model, "stopped by the user");
                    run.kill().await;
                    return;
                }
                answer = run.run_to_completion() => answer,
            };
            match answer {
                Ok(text) => {
                    request_log::answered("assistant", &model, 200, started.elapsed().as_secs_f64(), text.chars().count());
                    emit(sender.clone(), serde_json::json!({ "stage": "writing" })).await;
                    emit(sender.clone(), serde_json::json!({ "delta": text })).await;
                    match assistant::parse_draft(&text, &required) {
                        Ok(draft) => emit(sender.clone(), serde_json::json!({ "stage": "done", "text": text, "draft": draft })).await,
                        Err(error) => {
                            request_log::unusable("assistant", &model, &error.to_string(), &text);
                            emit(sender.clone(), serde_json::json!({ "error": format!("the {} answer does not fit the schema: {error}", kind.display_name) })).await;
                        }
                    }
                }
                Err(failure) => {
                    request_log::failed("assistant", &model, &failure.message());
                    emit(sender.clone(), serde_json::json!({ "error": failure.message() })).await;
                }
            }
            return;
        }

        // Where the request goes, and with which model.
        let (base, model, key): (String, String, Option<String>) = match config.provider {
            AssistantProvider::OpenRouter => {
                let model = assistant_openrouter_model(&state, &config).await;
                let key = match credentials::openrouter_api_key().map(|(key, _)| key) {
                    Some(key) => key,
                    None => {
                        emit(sender.clone(), serde_json::json!({ "error": "no OpenRouter key is stored" })).await;
                        return;
                    }
                };
                ("https://openrouter.ai/api/v1".to_string(), model, Some(key))
            }
            AssistantProvider::Managed => {
                let own_file = config.managed_path.clone().unwrap_or_default();
                let id = config.managed_model.clone().unwrap_or_default();
                let reasoning = config.reasoning_effort.clone();
                let started = if own_file.trim().is_empty() {
                    state.assistant_runtime.start(&id, ASSISTANT_CONTEXT, reasoning.as_deref()).await
                } else {
                    state.assistant_runtime.start_path(std::path::Path::new(own_file.trim()), ASSISTANT_CONTEXT, reasoning.as_deref()).await
                };
                match started {
                    Ok(base) => (base, if own_file.trim().is_empty() { id } else { "local-model".to_string() }, None),
                    Err(error) => {
                        emit(sender.clone(), serde_json::json!({ "error": format!("the local assistant did not start: {error}") })).await;
                        return;
                    }
                }
            }
            _ => (
                config.local_base_url.clone().unwrap_or_default(),
                config.local_model.clone().unwrap_or_default(),
                credentials::local_server_key(),
            ),
        };

        // A local llama-server enforces the shape while it samples, so the
        // answer cannot come back as prose or as a list where a string belongs.
        let schema = matches!(config.provider, AssistantProvider::Managed | AssistantProvider::Local)
            .then(|| assistant::draft_schema(&required));
        // What the model publishes for itself, exactly as the non-streaming
        // path uses it. Passing nothing here meant every streamed request went
        // out with the studio's own temperature on top of models that had
        // stated their own - a different request from the one the catalogue
        // describes, and the streamed path is the one the window uses.
        let entry = if matches!(config.provider, AssistantProvider::OpenRouter) {
            catalog_describing(&state, &model)
                .await
                .ok()
                .and_then(|catalog| catalog.models.iter().find(|item| item.id == model).cloned())
        } else {
            None
        };
        let published = entry.as_ref().map(|entry| serde_json::to_value(&entry.defaults).unwrap_or(Value::Null));
        // Thinking on the model's own terms: it publishes which efforts it
        // takes, which one it prefers, and whether it can be asked not to
        // think at all. A setting of ours that is not on its list becomes the
        // one it named, because naming an unknown effort is refused outright.
        let effort = match (&entry, config.provider) {
            (Some(entry), AssistantProvider::OpenRouter) => entry
                .reasoning
                .as_ref()
                .and_then(|reasoning| reasoning.effort_for(config.reasoning_effort.as_deref())),
            (_, AssistantProvider::OpenRouter) => None,
            _ => config.reasoning_effort.clone(),
        };
        let fit = if matches!(config.provider, AssistantProvider::Managed | AssistantProvider::Local) {
            assistant::fit_to_local_task
        } else {
            assistant::fit_to_task
        };
        let mut body = fit(
            assistant::chat_body_constrained(&model, &system, &user, effort.as_deref(), published.as_ref(), schema),
            task,
        );
        body["stream"] = Value::Bool(true);
        // The last event then counts the tokens, which is what tells a full
        // context from a model that would not stop.
        body["stream_options"] = serde_json::json!({ "include_usage": true });
        let limit = body.get("max_tokens").and_then(Value::as_u64);

        let prompt_chars = system.chars().count() + user.chars().count();
        if config.provider == AssistantProvider::Local {
            if let Some(refusal) = local_server_context(&base, &model)
                .await
                .and_then(|(server, context)| assistant::context_refusal(server, context, prompt_chars))
            {
                request_log::failed("assistant", &model, &refusal);
                emit(sender.clone(), serde_json::json!({ "error": refusal })).await;
                return;
            }
        }

        emit(sender.clone(), serde_json::json!({ "stage": "sent", "model": model })).await;
        request_log::asked("assistant", &model, prompt_chars);
        let started = std::time::Instant::now();

        let client = net::client();
        let outgoing = || {
            let mut outgoing = client
                .post(format!("{}/chat/completions", base.trim_end_matches('/')))
                .json(&body)
                .timeout(std::time::Duration::from_secs(600));
            if let Some(key) = &key {
                outgoing = outgoing
                    .header(reqwest::header::AUTHORIZATION, format!("Bearer {key}"))
                    .header("HTTP-Referer", "https://github.com/timoncool/YuE2-Studio")
                    .header("X-Title", "YuE2 Studio");
            }
            outgoing
        };

        // Until the first byte the window can be closed as well: a model
        // still loading or reading a long prompt sends nothing for minutes.
        let sent = tokio::select! {
            _ = sender.closed() => {
                request_log::failed("assistant", &model, "stopped by the user");
                release_assistant_unless_kept(&state).await;
                return;
            }
            sent = net::send_cloud(outgoing) => sent,
        };
        let response = match sent {
            Ok(response) => response,
            Err(error) => {
                request_log::failed("assistant", &model, &error.to_string());
                emit(sender.clone(), serde_json::json!({ "error": format!("the assistant is unreachable: {error}. Its address and model are set in Settings - Models - Writing assistant") })).await;
                return;
            }
        };
        if !response.status().is_success() {
            let status = response.status();
            let text = response.text().await.unwrap_or_default();
            request_log::answered("assistant", &model, status.as_u16(), started.elapsed().as_secs_f64(), text.chars().count());
            request_log::unusable("assistant", &model, &format!("http {status}"), &text);
            emit(sender.clone(), serde_json::json!({ "error": format!("the assistant returned {status}: {text}") })).await;
            return;
        }

        // Server-sent events, one JSON object per `data:` line, with the text in
        // `choices[0].delta.content`.
        let mut stream = response.bytes_stream();
        let mut buffer: Vec<u8> = Vec::new();
        let mut first = true;
        let mut whole = String::new();
        let mut cut_short = false;
        let mut usage: Option<(u64, u64)> = None;
        let mut window_gone = false;
        loop {
            // The window stopped the run or was closed. Dropping the stream
            // closes the connection, which is what makes the provider stop
            // generating; reading on keeps the model busy for nobody.
            let chunk = tokio::select! {
                _ = sender.closed() => {
                    window_gone = true;
                    break;
                }
                chunk = stream.next() => chunk,
            };
            let Some(Ok(chunk)) = chunk else { break };
            // Bytes until a line is whole: a Cyrillic letter split between two
            // chunks, decoded chunk by chunk, came out as two replacement marks.
            buffer.extend_from_slice(&chunk);
            while let Some(line_end) = buffer.iter().position(|byte| *byte == b'\n') {
                let line = String::from_utf8_lossy(&buffer[..line_end]).trim().to_string();
                buffer.drain(..=line_end);
                let Some(payload) = line.strip_prefix("data:") else { continue };
                let payload = payload.trim();
                if payload == "[DONE]" {
                    continue;
                }
                let Ok(event): Result<Value, _> = serde_json::from_str(payload) else { continue };
                if let Some(counted) = event.get("usage").filter(|counted| !counted.is_null()) {
                    let count = |key: &str| counted.get(key).and_then(Value::as_u64);
                    if let (Some(prompt), Some(answer)) = (count("prompt_tokens"), count("completion_tokens")) {
                        usage = Some((prompt, answer));
                    }
                }
                let choice = event.get("choices").and_then(|choices| choices.get(0));
                if choice.and_then(|choice| choice.get("finish_reason")).and_then(Value::as_str) == Some("length") {
                    cut_short = true;
                }
                let delta = choice
                    .and_then(|choice| choice.get("delta"))
                    .and_then(|delta| delta.get("content"))
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if delta.is_empty() {
                    continue;
                }
                if first {
                    first = false;
                    // The moment the model started answering. Without it a log
                    // of a run that never came back cannot say whether it was
                    // thinking or simply gone.
                    request_log::answered("assistant first token", &model, 200, started.elapsed().as_secs_f64(), 0);
                    emit(sender.clone(), serde_json::json!({ "stage": "writing" })).await;
                }
                whole.push_str(delta);
                emit(sender.clone(), serde_json::json!({ "delta": delta })).await;
            }
        }
        drop(stream);

        request_log::answered("assistant", &model, 200, started.elapsed().as_secs_f64(), whole.chars().count());
        if window_gone {
            request_log::failed("assistant", &model, "stopped by the user");
            release_assistant_unless_kept(&state).await;
            return;
        }
        if let Some(message) = usage.and_then(|(prompt, _)| assistant::instructions_cut(prompt_chars, prompt)) {
            request_log::unusable("assistant", &model, &message, &whole);
            emit(sender.clone(), serde_json::json!({ "error": message })).await;
            release_assistant_unless_kept(&state).await;
            return;
        }
        if cut_short {
            let message = assistant::cut_short_message(limit, usage);
            request_log::unusable("assistant", &model, &message, &whole);
            emit(sender.clone(), serde_json::json!({ "error": message })).await;
            release_assistant_unless_kept(&state).await;
            return;
        }
        // The answer is kept whenever it cannot be turned into a draft. That is
        // the case this log exists for: the window shows one red line, and
        // without this the text behind it is gone the moment it is closed.
        // The draft the window shows is the one it gets: the finished fields
        // come at the end of this stream, not from asking the model again.
        match assistant::parse_draft(&whole, &required) {
            Ok(draft) => emit(sender.clone(), serde_json::json!({ "stage": "done", "text": whole, "draft": draft })).await,
            Err(error) => {
                request_log::unusable("assistant", &model, &error.to_string(), &whole);
                emit(sender.clone(), serde_json::json!({ "error": error.to_string() })).await;
            }
        }
        // The card belongs to whatever runs next unless the user asked for
        // everything to stay resident.
        release_assistant_unless_kept(&state).await;
    });

    // A channel of chunks becomes the response body; the receiver is turned into
    // a stream by hand to avoid another dependency for four lines.
    let stream = futures_util::stream::unfold(receiver, |mut receiver| async move {
        receiver.recv().await.map(|item| (item, receiver))
    });
    let body = Body::from_stream(stream);
    Ok(axum::response::Response::builder()
        .header(header::CONTENT_TYPE, "text/event-stream")
        .header(header::CACHE_CONTROL, "no-cache")
        .body(body)
        .expect("valid stream response"))
}

async fn assistant_write(
    State(state): State<AppState>,
    Json(request): Json<assistant::AssistRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let draft = assistant_draft(&state, &request).await;
    release_assistant_unless_kept(&state).await;
    draft.map(Json)
}

#[derive(Deserialize)]
struct LyricsSectionsRequest {
    lyrics: String,
}

/// Lyrics laid out in tagged sections with their words untouched, the layout
/// a dataset's published lyric sheets get. Tags already there are replaced.
async fn assistant_sections(
    State(state): State<AppState>,
    Json(request): Json<LyricsSectionsRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let lines = assistant::without_section_tags(&request.lyrics);
    if lines.trim().is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "there are no lyrics to lay out".into()));
    }
    let laid_out = prepare::lay_out_lyrics(&state, &lines, assistant::AssistTarget::Sheet).await;
    release_assistant_unless_kept(&state).await;
    laid_out.map(|lyrics| Json(serde_json::json!({ "lyrics": lyrics }))).map_err(|error| api_error(StatusCode::BAD_GATEWAY, error))
}

/// A draft from the assistant, which stays loaded after it: a run of songs
/// asks it many times and releases it once at the end.
async fn assistant_draft(state: &AppState, request: &assistant::AssistRequest) -> Result<Value, (StatusCode, Json<ApiError>)> {
    let (system, required) = assistant::instructions(request);
    let config = state.assistant.read().await.clone();
    let system = assistant::with_own_rules(system, request.target, &config.own_rules, config.avoid_words.as_deref());
    let user = assistant::user_message(request);
    let content = assistant_ask(state, &system, &user, Some(assistant::draft_schema(&required)), request.target).await?;
    let draft = assistant::parse_draft(&content, required).map_err(|error| {
        // The answer, kept: this is the difference between "invalid JSON" and
        // seeing that the model wrote an apology instead of a song.
        request_log::unusable("assistant", "", &error.to_string(), &content);
        api_error(StatusCode::BAD_GATEWAY, error.to_string())
    })?;
    Ok(serde_json::to_value(draft).unwrap_or(Value::Null))
}

/// What the assistant is asked for, by the name the API uses.
fn assist_target_name(target: assistant::AssistTarget) -> String {
    serde_json::to_value(target).ok().and_then(|value| value.as_str().map(str::to_string)).unwrap_or_default()
}

/// Blocking (it probes the machine): callers run it on the blocking pool.
fn select_cli_agent(config: &AssistantConfig) -> Result<(&'static providers::cli_agent::Kind, providers::cli_agent::ResolvedCli), String> {
    let kind = match config.cli_agent.as_deref().map(str::trim).filter(|id| !id.is_empty()) {
        Some(id) => providers::cli_agent::find_kind(id).ok_or_else(|| format!("unknown agent CLI: {id}"))?,
        None => {
            let first = providers::cli_agent::detect().into_iter().next().ok_or_else(|| {
                "No agent CLI is installed. Install one - Claude Code, Codex, opencode, agy or Muse Code - or pick another assistant.".to_string()
            })?;
            providers::cli_agent::find_kind(first.id).expect("detection only reports known kinds")
        }
    };
    let resolved = providers::cli_agent::resolve(kind, config.cli_path.as_deref())?;
    Ok((kind, resolved))
}

/// One chat completion from the configured writing assistant: the system and
/// user messages, the answer's text. `schema` enforces the answer's shape where
/// the provider can; `target` sizes the answer. The assistant stays loaded:
/// the caller releases it when its questions are done.
async fn assistant_ask(
    state: &AppState,
    system: &str,
    user: &str,
    schema: Option<Value>,
    target: assistant::AssistTarget,
) -> Result<String, (StatusCode, Json<ApiError>)> {
    let state = state.clone();
    let config = state.assistant.read().await.clone();
    if matches!(config.provider, AssistantProvider::Managed) {
        card_free_of_training(&state, "ask the assistant").await?;
    }
    if !config.available() {
        return Err(api_error(
            StatusCode::CONFLICT,
            "No writing assistant is configured. The manual form does not need one.".into(),
        ));
    }

    if config.provider == AssistantProvider::Agent {
        return mcp::ask_agent(system, user, schema, &assist_target_name(target)).await.map_err(|error| api_error(StatusCode::BAD_GATEWAY, error));
    }

    if config.provider == AssistantProvider::Cli {
        let selected = tokio::task::spawn_blocking({
            let config = config.clone();
            move || select_cli_agent(&config)
        })
        .await
        .map_err(|_| api_error(StatusCode::BAD_GATEWAY, "detecting the agent CLIs failed".into()))?
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, error))?;
        let (kind, resolved) = selected;
        let model = format!("cli:{}", kind.id);
        request_log::asked("assistant", &model, system.chars().count() + user.chars().count());
        let started = std::time::Instant::now();
        let mut run = providers::cli_agent::spawn(kind, &resolved, system, user, config.cli_model.as_deref())
            .await
            .map_err(|failure| {
                request_log::failed("assistant", &model, &failure.message());
                api_error(StatusCode::BAD_GATEWAY, failure.message())
            })?;
        return run.run_to_completion().await.map_err(|failure| {
            request_log::failed("assistant", &model, &failure.message());
            api_error(StatusCode::BAD_GATEWAY, failure.message())
        }).map(|text| {
            request_log::answered("assistant", &model, 200, started.elapsed().as_secs_f64(), text.chars().count());
            text
        });
    }

    let response: Value = match config.provider {
        AssistantProvider::Local | AssistantProvider::Managed => {
            // A managed model is started on first use and then stays loaded, so
            // the second request does not pay for the load again.
            let (base, model) = match config.provider {
                AssistantProvider::Managed => {
                    let own_file = config.managed_path.clone().unwrap_or_default();
                    let id = config.managed_model.clone().unwrap_or_default();
                    let reasoning = config.reasoning_effort.as_deref();
                    let base = if own_file.trim().is_empty() {
                        state.assistant_runtime.start(&id, 8192, reasoning).await
                    } else {
                        state.assistant_runtime.start_path(std::path::Path::new(own_file.trim()), 8192, reasoning).await
                    }
                    .map_err(|error| api_error(StatusCode::BAD_GATEWAY, error.to_string()))?;
                    (base, if own_file.trim().is_empty() { id } else { own_file })
                }
                _ => (
                    config.local_base_url.clone().unwrap_or_default(),
                    config.local_model.clone().unwrap_or_default(),
                ),
            };
            let sent = local_server_auth(net::client().post(format!("{}/chat/completions", base.trim_end_matches('/'))), config.provider)
                .json(&assistant::fit_to_local_task(assistant::chat_body_constrained(
                    &model,
                    system,
                    user,
                    None,
                    None,
                    schema.filter(|_| matches!(config.provider, AssistantProvider::Managed | AssistantProvider::Local)),
                ), target))
                .timeout(std::time::Duration::from_secs(180))
                .send()
                .await
                .map_err(|error| {
                    // A sidecar that died mid-request leaves nothing but a
                    // refused connection unless its own log is quoted back.
                    let tail = state.assistant_runtime.log_tail();
                    let detail = if tail.is_empty() { String::new() } else { format!("
{tail}") };
                    if error.is_timeout() {
                        return api_error(
                            StatusCode::GATEWAY_TIMEOUT,
                            format!("the local assistant did not finish within 3 minutes: the model writes too slowly on this computer; choose a smaller model or one that fits the graphics card{detail}"),
                        );
                    }
                    api_error(StatusCode::BAD_GATEWAY, format!("the local assistant is unreachable: {error}{detail}"))
                })?;
            let status = sent.status();
            let body = sent.text().await.unwrap_or_default();
            if !status.is_success() {
                return Err(api_error(StatusCode::BAD_GATEWAY, format!("the local assistant returned {status}: {body}")));
            }
            serde_json::from_str(&body)
                .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("invalid assistant response: {error}")))?
        }
        AssistantProvider::OpenRouter => {
            let catalog_now = catalog_for(&state).await.ok();
            let model = assistant_openrouter_model(&state, &config).await;
            let catalog = catalog_for(&state)
        .await
        .map_err(|error| api_error(StatusCode::BAD_GATEWAY, error))?;
            catalog
                .selected(Capability::PromptEnhancement, &model)
                .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
            let authenticated = providers::openrouter::authenticated_request_for(providers::openrouter::OpenRouterRequest {
                method: providers::openrouter::HttpMethod::Post,
                path: providers::openrouter::CHAT_COMPLETIONS_PATH,
                // Whatever this model publishes for itself; the studio's own
                // temperature is only for models that publish nothing.
                body: {
                    let entry = catalog_now.as_ref().and_then(|catalog| catalog.models.iter().find(|entry| entry.id == model));
                    let effort = entry
                        .and_then(|entry| entry.reasoning.as_ref())
                        .and_then(|reasoning| reasoning.effort_for(config.reasoning_effort.as_deref()));
                    assistant::fit_to_task(
                        assistant::chat_body_full(
                            &model,
                            system,
                            user,
                            effort.as_deref(),
                            entry.map(|entry| serde_json::to_value(&entry.defaults).unwrap_or(Value::Null)).as_ref(),
                        ),
                        target,
                    )
                },
            })
            .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
            execute_openrouter_json(authenticated.request)
                .await
                .map_err(|error| api_error(StatusCode::BAD_GATEWAY, format!("OpenRouter assistant failed: {error}")))?
                .body
        }
        AssistantProvider::None => return Err(api_error(StatusCode::CONFLICT, "No writing assistant is configured.".into())),
        AssistantProvider::Agent => unreachable!("the agent answered above"),
        AssistantProvider::Cli => unreachable!("the CLI answered above"),
    };

    let content = assistant::content_of(&response).map_err(|error| {
        request_log::unusable("assistant", "", &error.to_string(), &response.to_string());
        api_error(StatusCode::BAD_GATEWAY, error.to_string())
    })?;
    Ok(content)
}

/// Frees the assistant's five gigabytes as soon as it has answered, unless the engine keeps its models loaded (chosen,
/// or decided by Auto for the running start). Either way the next request starts it again.
async fn release_assistant_unless_kept(state: &AppState) {
    if models_kept(state).await {
        return;
    }
    if state.assistant_runtime.base_url().await.is_some() {
        state.assistant_runtime.stop().await;
    }
}

/// Where a library song's MIDI lives: beside its audio, named after it.
fn midi_path(state: &AppState, song_id: &str) -> PathBuf {
    state.library.media_dir().join(format!("{song_id}.mid"))
}

/// What a MIDI file says about itself: its model, its instruments and notes.
fn midi_sidecar(midi: &std::path::Path) -> PathBuf {
    PathBuf::from(format!("{}.json", midi.display()))
}

// A failed MIDI recycle/removal must leave its origin for the next reader.
fn midi_sidecar_still_in_use(path: &std::path::Path) -> bool {
    path.extension().is_some_and(|extension| extension == "json")
        && {
            let midi = path.with_extension("");
            midi.extension().is_some_and(|extension| extension == "mid") && midi.is_file()
        }
}

/// The size offered first: the largest one downloaded, as the one picked for its quality, else the default.
fn preferred_midi_size(state: &AppState) -> &'static str {
    midi::SIZES.iter().rev().find(|size| size.every_instrument() && state.midi.model_installed(size)).map_or(midi::DEFAULT_SIZE, |size| size.id)
}

fn midi_size(asked: Option<&str>) -> Result<&'static midi::Size, (StatusCode, Json<ApiError>)> {
    let id = asked.map(str::trim).filter(|id| !id.is_empty()).unwrap_or(midi::DEFAULT_SIZE);
    midi::size(id).ok_or_else(|| api_error(StatusCode::BAD_REQUEST, format!("no model size {id}; the sizes are small, medium and large")))
}

/// The transcriber, its model sizes, the download and the run.
async fn midi_status(State(state): State<AppState>) -> Json<Value> {
    let build = tool_build(&state, "midi").await;
    let sizes: Vec<Value> = midi::SIZES
        .iter()
        .map(|size| {
            let missing = state.midi.missing_bytes(size) + build.as_ref().map(|build| acpp_missing_bytes(&state, *build)).unwrap_or(0);
            serde_json::json!({ "id": size.id, "params": size.params, "bytes": size.bytes, "installed": state.midi.model_installed(size), "missing_bytes": missing })
        })
        .collect();
    let run = state.midi_run.read().await.clone().map(|run| {
        let progress = run.progress();
        let mut value = serde_json::to_value(run).unwrap_or(Value::Null);
        value["progress"] = progress.into();
        with_elapsed(value)
    });
    Json(serde_json::json!({
        "runtime_build": build.as_ref().ok(),
        "tool_installed": build.as_ref().is_ok_and(|build| state.midi.server_installed(*build)),
        "sizes": sizes,
        "default_size": preferred_midi_size(&state),
        "download": separation_download_progress(state.midi.downloader().active().await, acpp_download(&state, "midi").await),
        "run": run,
        "error": build.err().map(|error| error.to_string()),
        "license": "MuScriptor by Kyutai & Mirelo (arXiv:2607.08168): code MIT, weights CC BY-NC 4.0 - non-commercial use. Run by audio.cpp.",
    }))
}

/// The notes the run at work has heard so far, for the live piano roll.
async fn midi_live_notes(State(state): State<AppState>) -> Json<Value> {
    Json(serde_json::json!({ "notes": state.midi_notes.read().await.clone() }))
}

#[derive(Debug, Deserialize)]
struct MidiSizeRequest {
    /// `model_id` when the models page sends it, as for every optional part.
    #[serde(default, alias = "model_id")]
    size: Option<String>,
}

/// Downloads audio.cpp's server and a model size ahead of the first use.
async fn install_midi(State(state): State<AppState>, Json(input): Json<MidiSizeRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let size = midi_size(input.size.as_deref())?;
    let build = tool_build(&state, "midi").await.map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
    let missing = state.midi.missing(size);
    if missing.is_empty() && state.acpp.installed(build) {
        return Ok(Json(serde_json::json!({ "installed": true, "size": size.id })));
    }
    let background = state.clone();
    tokio::spawn(async move {
        if let Err(error) = background.midi.downloader().install_all("midi", &missing).await {
            eprintln!("[ERROR] midi: download failed: {error:#}");
            return;
        }
        if let Err(error) = install_acpp(&background, build, "midi").await {
            eprintln!("[ERROR] midi: audio.cpp's server: {error:#}");
        }
    });
    Ok(Json(serde_json::json!({ "started": true, "size": size.id })))
}

async fn remove_midi_model(State(state): State<AppState>, Json(input): Json<MidiSizeRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let size = midi_size(input.size.as_deref())?;
    let freed = state.midi.remove(size).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")))?;
    Ok(Json(serde_json::json!({ "removed": size.id, "freed_bytes": freed })))
}

/// Stops the transcription at work, or the download it waits for.
async fn cancel_midi(State(state): State<AppState>) -> Json<Value> {
    state.midi_stop.0.store(true, std::sync::atomic::Ordering::Relaxed);
    state.midi_stop.1.notify_waiters();
    state.midi.downloader().cancel();
    cancel_acpp_download(&state, "midi").await;
    Json(serde_json::json!({ "cancelled": true }))
}

#[derive(Debug, Deserialize)]
struct MidiRequest {
    /// A library track: its MIDI is kept beside it.
    #[serde(default)]
    song_id: Option<String>,
    /// Or any audio file on this computer: its MIDI goes to the studio's folder.
    #[serde(default)]
    path: Option<String>,
    /// Or several library tracks, one after another.
    #[serde(default)]
    song_ids: Option<Vec<String>>,
    #[serde(default)]
    size: Option<String>,
}

async fn start_midi(State(state): State<AppState>, Json(input): Json<MidiRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    card_free_of_training(&state, "turn tracks into MIDI").await?;
    if state.midi_run.read().await.as_ref().is_some_and(|run| !run.done || run.batch.as_ref().is_some_and(|batch| !batch.queued.is_empty())) {
        return Err(api_error(StatusCode::CONFLICT, "a track is already being turned into MIDI".into()));
    }
    let size = midi_size(input.size.as_deref().or(Some(preferred_midi_size(&state))))?;
    let ids: Vec<String> = input.song_ids.unwrap_or_default().into_iter().map(|id| id.trim().to_string()).filter(|id| !id.is_empty()).collect();
    if !ids.is_empty() {
        return start_midi_batch(state, size, ids).await;
    }
    let (song_id, title, audio, output) = match (input.song_id.filter(|id| !id.trim().is_empty()), input.path.filter(|path| !path.trim().is_empty())) {
        (Some(id), _) => {
            let (title, audio) = midi_source(&state, &id)?;
            (Some(id.clone()), title, audio, midi_path(&state, &id))
        }
        (None, Some(path)) => {
            let audio = PathBuf::from(path.trim());
            if !audio.is_file() {
                return Err(api_error(StatusCode::BAD_REQUEST, format!("no audio file at {}", audio.display())));
            }
            let title = audio.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
            let output = state.midi.loose_output(&audio);
            (None, title, audio, output)
        }
        _ => return Err(api_error(StatusCode::BAD_REQUEST, "song_id, song_ids or path is required".into())),
    };
    state.midi_stop.0.store(false, std::sync::atomic::Ordering::Relaxed);
    state.midi_notes.write().await.clear();
    *state.midi_run.write().await = Some(midi::Run { song_id: song_id.clone(), title, size: size.id, stage: "preparing", chunks_done: 0, chunks_total: 0, notes: 0, started_ms: unix_millis(), done: false, error: None, file: None, batch: None });
    let background = state.clone();
    let transcribed = song_id.clone();
    tokio::spawn(async move {
        let outcome = transcribe_to_midi(&background, size, transcribed.as_deref(), &audio, &output).await;
        finish_midi_run(&background, outcome, &output).await;
    });
    Ok(Json(serde_json::json!({ "started": true, "song_id": song_id, "size": size.id })))
}

/// A library track's title and its audio on disk.
fn midi_source(state: &AppState, id: &str) -> Result<(String, PathBuf), (StatusCode, Json<ApiError>)> {
    let song = state
        .library
        .get_song(id)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, format!("Song {id} not found")))?;
    refuse_trashed(&song)?;
    let audio = state.library.media_path_for_song(&song).ok_or_else(|| api_error(StatusCode::BAD_REQUEST, format!("{} has no stored audio", song.title)))?;
    Ok((song.title, audio))
}

/// Records how the run of the current track ended.
async fn finish_midi_run(state: &AppState, outcome: anyhow::Result<usize>, output: &std::path::Path) {
    let stopped = state.midi_stop.0.load(std::sync::atomic::Ordering::Relaxed);
    match &outcome {
        Ok(_) => work_ended(state, "midi", Ok(()), false),
        Err(error) => work_ended(state, "midi", Err(&format!("{error:#}")), stopped),
    }
    if let Some(run) = state.midi_run.write().await.as_mut() {
        run.done = true;
        match outcome {
            Ok(notes) => {
                run.stage = "done";
                run.notes = notes;
                run.file = Some(plain_path(output));
            }
            // a run the person stopped did not fail: the window says it stopped, not why it broke
            Err(_) if midi_stopped(state) => run.stage = "stopped",
            Err(error) => run.error = Some(format!("{error:#}")),
        }
    }
}

/// Several library tracks, one after another. Every track is checked before the
/// first starts; a track that fails is noted and the next one goes on, and
/// stopping ends the set with the rest still queued.
async fn start_midi_batch(state: AppState, size: &'static midi::Size, ids: Vec<String>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let mut tracks = Vec::with_capacity(ids.len());
    for id in &ids {
        let (title, audio) = midi_source(&state, id)?;
        tracks.push((id.clone(), title, audio));
    }
    let total = tracks.len();
    let batch_at = |index: usize, failed: &[String]| midi::Batch { done: index, total, queued: tracks[index + 1..].iter().map(|(id, _, _)| id.clone()).collect(), failed: failed.to_vec() };
    let run_for = |index: usize, failed: &[String]| midi::Run { song_id: Some(tracks[index].0.clone()), title: tracks[index].1.clone(), size: size.id, stage: "preparing", chunks_done: 0, chunks_total: 0, notes: 0, started_ms: unix_millis(), done: false, error: None, file: None, batch: Some(batch_at(index, failed)) };
    state.midi_stop.0.store(false, std::sync::atomic::Ordering::Relaxed);
    state.midi_notes.write().await.clear();
    *state.midi_run.write().await = Some(run_for(0, &[]));
    let runs: Vec<midi::Run> = (0..total).map(|index| run_for(index, &[])).collect();
    let background = state.clone();
    tokio::spawn(async move {
        let mut failed: Vec<String> = Vec::new();
        for (index, mut run) in runs.into_iter().enumerate() {
            if index > 0 {
                background.midi_notes.write().await.clear();
                if let Some(batch) = run.batch.as_mut() {
                    batch.failed = failed.clone();
                }
                *background.midi_run.write().await = Some(run.clone());
            }
            let Some(id) = run.song_id.clone() else { continue };
            let output = midi_path(&background, &id);
            let outcome = match background.library.get_song(&id).ok().flatten().and_then(|song| background.library.media_path_for_song(&song)) {
                Some(audio) => transcribe_to_midi(&background, size, Some(&id), &audio, &output).await,
                None => Err(anyhow::anyhow!("the track is no longer in the library")),
            };
            if let Err(error) = &outcome {
                failed.push(format!("{}: {error:#}", run.title));
            }
            finish_midi_run(&background, outcome, &output).await;
            let stopped = midi_stopped(&background);
            if let Some(batch) = background.midi_run.write().await.as_mut().and_then(|current| current.batch.as_mut()) {
                batch.done = index + 1;
                batch.failed = failed.clone();
                if stopped {
                    batch.queued.clear();
                }
            }
            if stopped {
                break;
            }
        }
    });
    Ok(Json(serde_json::json!({ "started": true, "song_ids": ids, "size": size.id })))
}

async fn set_midi_stage(state: &AppState, stage: &'static str) {
    if let Some(run) = state.midi_run.write().await.as_mut() {
        run.stage = stage;
    }
}

fn midi_stopped(state: &AppState) -> bool {
    state.midi_stop.0.load(std::sync::atomic::Ordering::Relaxed)
}

/// Fetches what is missing, reads the audio as the transcriber wants it and
/// runs it on audio.cpp's server. Returns how many notes it heard.
/// The quarter-note tempo of a score's `Q:1/4=` line.
fn score_tempo(abc: &str) -> Option<u32> {
    abc.lines().find_map(|line| line.trim().strip_prefix("Q:1/4=")?.trim().parse::<u32>().ok()).filter(|bpm| (20..=400).contains(bpm))
}

/// The tempo a track's MIDI is written at, so its bars match the music: the tempo of the track's score or the BPM it was
/// generated at, or those of the track it was made from; else the beat measured by the listening pack; none when
/// neither is there.
async fn midi_tempo(state: &AppState, song_id: Option<&str>, audio: &std::path::Path) -> Option<u32> {
    let song = song_id.and_then(|id| state.library.get_song(id).ok().flatten());
    let source = song.as_ref().and_then(derived_from).and_then(|(id, _)| state.library.get_song(&id).ok().flatten());
    let asked = |song: &library::Song| {
        let settings = &song.generation_settings;
        settings.get("abc").and_then(Value::as_str).and_then(score_tempo).or_else(|| {
            let bpm = settings.get("bpm")?;
            bpm.as_u64().or_else(|| bpm.as_f64().map(|value| value.round() as u64)).or_else(|| bpm.as_str()?.trim().parse().ok())
                .and_then(|value| u32::try_from(value).ok()).filter(|value| (20..=400).contains(value))
        })
    };
    if let Some(bpm) = [song.as_ref(), source.as_ref()].into_iter().flatten().find_map(asked) {
        return Some(bpm);
    }
    let models = state.training.audio_facts_dir();
    if !models.join(audio_facts::BEAT_MODEL).is_file() || state.lyrics_sync.bind_ort().is_err() {
        return None;
    }
    let shown = audio.display().to_string();
    let audio = audio.to_path_buf();
    let measured = tokio::task::spawn_blocking(move || -> anyhow::Result<Option<u32>> {
        let mono = audio_facts::decode(&audio)?;
        let facts = audio_facts::Measurer::load(&models)?.measure_mono(&mono)?;
        Ok(((40..=240).contains(&facts.bpm) && audio_facts::supports_backing_tempo(&mono, facts.bpm)).then(|| u32::try_from(facts.bpm).ok()).flatten())
    })
    .await;
    match measured {
        Ok(Ok(bpm)) => bpm,
        Ok(Err(error)) => {
            studio_log!("[ERROR] the tempo of {shown} was not measured for its MIDI: {error:#}");
            None
        }
        Err(error) => {
            studio_log!("[ERROR] the tempo measurement of {shown} stopped: {error}");
            None
        }
    }
}

async fn transcribe_to_midi(state: &AppState, size: &'static midi::Size, song_id: Option<&str>, audio: &std::path::Path, output: &std::path::Path) -> anyhow::Result<usize> {
    let build = tool_build(&state, "midi").await?;
    let missing = state.midi.missing(size);
    if !missing.is_empty() || !state.acpp.installed(build) {
        // the first use fetches what the tool needs, as the karaoke recogniser does
        set_midi_stage(state, "downloading").await;
        state.midi.downloader().install_all("midi", &missing).await.context("download MuScriptor")?;
        if midi_stopped(state) {
            anyhow::bail!("cancelled");
        }
        install_acpp(state, build, "midi").await.context("download audio.cpp's server")?;
        if midi_stopped(state) || !state.midi.missing(size).is_empty() || !state.acpp.installed(build) {
            anyhow::bail!("stopped before everything the transcriber needs had arrived");
        }
    }

    // a WAV goes to the transcriber as it is; anything else is decoded here to a 16 kHz WAV
    let native = audio.extension().and_then(|extension| extension.to_str()).is_some_and(|extension| extension.eq_ignore_ascii_case("wav"));
    let work = state.midi.work_dir();
    std::fs::create_dir_all(&work).with_context(|| format!("create {}", work.display()))?;
    let decoded = if native {
        None
    } else {
        set_midi_stage(state, "reading").await;
        let wav = work.join(format!("{}.wav", uuid::Uuid::now_v7().simple()));
        let (from, to) = (audio.to_path_buf(), wav.clone());
        tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
            let samples = audio_pcm::decode_mono_16k(&from)?;
            audio_pcm::write_wav_f32(&to, &audio_post::Stereo { rate: 16_000, left: samples.clone(), right: samples })
        })
        .await??;
        Some(wav)
    };

    set_midi_stage(state, "transcribing").await;
    if let Some(folder) = output.parent() {
        std::fs::create_dir_all(folder).with_context(|| format!("create {}", folder.display()))?;
    }
    let input = decoded.clone().unwrap_or_else(|| audio.to_path_buf());
    let model = state.midi.model_dir(size);
    let id = acpp::muscriptor_id(size.id);
    let background = state.clone();
    let sung = !size.every_instrument();
    let sung_model = state.midi.model_file(size);
    let result = tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        if sung {
            return acpp::run(&background.acpp, build, midi::sung_entry(&sung_model), serde_json::json!({ "audio": input }), &|| midi_stopped(&background));
        }
        // the notes and the chunks as the server streams them; the file and the count come from the answer
        let mut live = midi::Events::default();
        let mut shown = std::time::Instant::now().checked_sub(std::time::Duration::from_secs(1)).unwrap_or_else(std::time::Instant::now);
        let mut on_event = |artifacts: &[acpp_server::TaskArtifact]| {
            let mut chunks = None;
            // the notes and the progress come as MuScriptor's event JSON; the stream's other artifacts are the result's
            for artifact in artifacts.iter().filter(|artifact| artifact.meta.get("format").and_then(Value::as_str) == Some("muscriptor-event-json")) {
                match live.take_streamed(&artifact.payload) {
                    Ok(Some(progress)) => chunks = Some(progress),
                    Ok(None) => {}
                    Err(error) => eprintln!("[ERROR] MuScriptor's streamed {} ({}, {} bytes): {error}", artifact.id, artifact.kind, artifact.payload.len()),
                }
            }
            if let Some(run) = background.midi_run.blocking_write().as_mut() {
                run.notes = live.notes.len();
                if let Some((done, total)) = chunks {
                    run.chunks_done = u32::try_from(done).unwrap_or(u32::MAX);
                    run.chunks_total = u32::try_from(total).unwrap_or(u32::MAX);
                }
            }
            // the window reads the notes a few times a second: copying all of them on every event of a long track is
            // thousands of copies of thousands of notes
            if shown.elapsed() >= std::time::Duration::from_millis(200) {
                *background.midi_notes.blocking_write() = live.notes.clone();
                shown = std::time::Instant::now();
            }
        };
        acpp::run_stream(&background.acpp, build, acpp_server::ModelEntry::muscriptor(&id, &model), serde_json::json!({ "audio": input }), &|| midi_stopped(&background), &mut on_event)
    })
    .await
    .context("the transcriber stopped")?;
    if let Some(wav) = &decoded {
        let _ = std::fs::remove_file(wav);
    }
    let result = result?;
    let name = if sung { "ROSVOT" } else { "MuScriptor" };
    let midi = acpp_server::task_artifact(&result, "midi")
        .map_err(|error| anyhow::anyhow!("{name}: {}", acpp::describe(&error)))?
        .with_context(|| format!("{name} returned no MIDI"))?;
    let mut events = midi::Events::default();
    let text = result.get("text").and_then(Value::as_str).unwrap_or_default();
    if sung { events.take_sung(text) } else { events.take_all(text) }.map_err(|error| anyhow::anyhow!(error))?;
    publish_transcribed_midi(output, &midi.payload, name, midi_tempo(state, song_id, audio), || midi_stopped(state), |bpm| midi::Sidecar {
        size: size.id.to_string(), bpm,
        made_at: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|since| since.as_secs().to_string()).unwrap_or_default(),
        instruments: events.instruments(), notes: events.notes.clone(), revision: None,
    }).await?;
    let heard = events.notes.len();
    if let Some(run) = state.midi_run.write().await.as_mut() {
        run.notes = heard;
    }
    *state.midi_notes.write().await = events.notes;
    Ok(heard)
}

async fn publish_transcribed_midi(
    output: &std::path::Path,
    payload: &[u8],
    name: &str,
    tempo: impl std::future::Future<Output = Option<u32>>,
    stopped: impl Fn() -> bool,
    sidecar: impl FnOnce(Option<u32>) -> midi::Sidecar,
) -> anyhow::Result<()> {
    let bpm = tempo.await;
    anyhow::ensure!(!stopped(), "cancelled");
    let retimed;
    let payload = if let Some(bpm) = bpm {
        retimed = midi::with_tempo(payload, bpm).with_context(|| format!("set {name}'s MIDI to {bpm} BPM"))?;
        retimed.as_slice()
    } else {
        payload
    };
    song_midi::publish_own_midi(output, payload, &serde_json::to_vec(&sidecar(bpm))?, stopped).map(drop)
}

/// A library song's MIDI: where it is, the model, its instruments and notes.
async fn read_song_midi(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let file = midi_path(&state, &id);
    let sidecar: Option<midi::Sidecar> = song_midi::with_own_midi_read(|| {
        if !file.is_file() {
            return Err(api_error(StatusCode::NOT_FOUND, "this track has no MIDI yet".into()));
        }
        Ok(std::fs::read(midi_sidecar(&file)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()))
    })?;
    Ok(Json(serde_json::json!({
        "song_id": id,
        "file": plain_path(&file),
        "size": sidecar.as_ref().map(|sidecar| sidecar.size.clone()),
        "made_at": sidecar.as_ref().map(|sidecar| sidecar.made_at.clone()),
        "instruments": sidecar.as_ref().map(|sidecar| sidecar.instruments.clone()).unwrap_or_default(),
        "notes": sidecar.map(|sidecar| sidecar.notes).unwrap_or_default(),
    })))
}

/// The .mid itself, named after the song, to save or open elsewhere.
async fn song_midi_file(State(state): State<AppState>, Path(id): Path<String>) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    let file = midi_path(&state, &id);
    let (bytes, origin, etag) = song_midi::own_snapshot(file).await?.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "this track has no MIDI yet".into()))?;
    let title = state.library.get_song(&id).ok().flatten().map(|song| song.title).unwrap_or_else(|| id.clone());
    let name: String = title.chars().map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { '_' } else { c }).collect();
    let disposition = format!("attachment; filename=\"midi.mid\"; filename*=UTF-8''{}", mcp::segment(&format!("{name}.mid")));
    Ok(axum::response::Response::builder()
        .header(header::CONTENT_TYPE, "audio/midi")
        .header(header::CONTENT_DISPOSITION, disposition)
        .header(header::ETAG, etag)
        .header(song_midi::ORIGIN_HEADER, origin)
        .body(axum::body::Body::from(bytes))
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?)
}

#[derive(Deserialize)]
struct MidiUpload {
    data: String,
}

/// A .mid from the MIDI editor kept as a library track's MIDI: the file as it came, and the notes the player reads from it.
/// `If-Match: "<revision>"` writes only over that snapshot, `If-None-Match: *` only creates; neither is the old unconditional write. The reply's ETag names the new snapshot.
async fn write_song_midi(State(state): State<AppState>, Path(id): Path<String>, headers: axum::http::HeaderMap, Json(body): Json<MidiUpload>) -> Result<([(header::HeaderName, String); 1], Json<Value>), (StatusCode, Json<ApiError>)> {
    use base64::Engine as _;
    let precondition = song_midi::preconditions(&headers, true)?;
    if state.library.get_song(&id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?.is_none() {
        return Err(api_error(StatusCode::NOT_FOUND, format!("no library track {id}")));
    }
    let data = base64::engine::general_purpose::STANDARD.decode(body.data.trim()).map_err(|_| api_error(StatusCode::BAD_REQUEST, "'data' is not base64".into()))?;
    if data.len() > 8 * 1024 * 1024 {
        return Err(api_error(StatusCode::PAYLOAD_TOO_LARGE, "that file is larger than 8 MB, far more than the MIDI of any song".into()));
    }
    let notes = midi_edit::read(&data).map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("this file could not be read as MIDI: {error}")))?;
    let file = midi_path(&state, &id);
    let made_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|since| since.as_secs().to_string()).unwrap_or_default();
    let bpm = score::smf::read(&data).ok().and_then(|song| song.tempos.first().copied()).filter(|(_, micros)| *micros > 0).map(|(_, micros)| (60_000_000.0 / f64::from(micros)).round() as u32);
    let sidecar = midi::Sidecar { size: "edited".into(), bpm, made_at, instruments: midi_edit::instruments(&notes), notes, revision: None };
    let sidecar_bytes = serde_json::to_vec(&sidecar).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    let output = file.clone();
    let revision = tokio::task::spawn_blocking(move || song_midi::publish_own_midi_if(&output, &data, &sidecar_bytes, &precondition, || false))
        .await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .map_err(song_midi::write_error)?;
    Ok(([(header::ETAG, format!("\"{revision}\""))], Json(serde_json::json!({
        "song_id": id,
        "file": plain_path(&file),
        "size": sidecar.size,
        "made_at": sidecar.made_at,
        "revision": revision,
        "instruments": sidecar.instruments,
        "notes": sidecar.notes,
    }))))
}

async fn delete_song_midi(State(state): State<AppState>, Path(id): Path<String>, headers: axum::http::HeaderMap) -> Result<StatusCode, (StatusCode, Json<ApiError>)> {
    let precondition = song_midi::preconditions(&headers, false)?;
    let file = midi_path(&state, &id);
    let removed = tokio::task::spawn_blocking(move || song_midi::delete_own_midi(&file, &precondition))
        .await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .map_err(song_midi::write_error)?;
    if !removed {
        return Err(api_error(StatusCode::NOT_FOUND, "this track has no MIDI".into()));
    }
    Ok(StatusCode::NO_CONTENT)
}

/// A path as other programs take it, without the `\\?\` prefix a
/// canonical Windows path carries.
fn plain_path(path: &std::path::Path) -> String {
    let text = path.display().to_string();
    text.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(text)
}

/// Where a library song's files are, for an agent that reads or opens them.
async fn library_song_files(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let song = state
        .library
        .get_song(&id)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found".into()))?;
    let stems: Vec<Value> = stems_on_disk(&state, &id).into_iter().map(|stem| serde_json::json!({ "stem": stem, "path": plain_path(&stem_path(&state, &id, &stem)) })).collect();
    Ok(Json(serde_json::json!({
        "audio": state.library.media_path_for_song(&song).map(|path| plain_path(&path)),
        "cover": state.library.cover_path_for_song(&song).map(|(path, _)| plain_path(&path)),
        "stems": stems,
        "midi": Some(midi_path(&state, &id)).filter(|path| path.is_file()).map(|path| plain_path(&path)),
    })))
}

/// Where a dataset song's audio and separated vocals are.
async fn dataset_song_files(State(state): State<AppState>, Path((id, item)): Path<(String, String)>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let audio = state.training.item_audio(&id, &item).map_err(training_error)?;
    let vocals = state.training.item_vocals(&id, &item).map_err(training_error)?;
    Ok(Json(serde_json::json!({ "audio": plain_path(&audio), "vocals": vocals.is_file().then(|| plain_path(&vocals)) })))
}

#[derive(Debug, Deserialize)]
struct GuideQuery {
    #[serde(default)]
    topic: String,
}

/// How to write for YuE2, from the rules the studio's assistant follows.
async fn writing_guide(Query(query): Query<GuideQuery>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let topics: Vec<Value> = assistant::GUIDE_TOPICS.iter().map(|(topic, about)| serde_json::json!({ "topic": topic, "about": about })).collect();
    match assistant::writing_guide(query.topic.trim()) {
        Some(guide) => Ok(Json(serde_json::json!({ "topic": query.topic, "guide": guide }))),
        None if query.topic.trim().is_empty() => Ok(Json(serde_json::json!({ "topics": topics }))),
        None => Err(api_error(StatusCode::BAD_REQUEST, format!("No guide '{}'; the topics are: {}", query.topic, assistant::GUIDE_TOPICS.iter().map(|(topic, _)| *topic).collect::<Vec<_>>().join(", ")))),
    }
}

#[derive(Debug, Deserialize)]
struct ExamplesQuery {
    #[serde(default)]
    brief: String,
}

/// The official YuE2 requests closest to a brief, to write in their shape.
async fn writing_examples(Query(query): Query<ExamplesQuery>) -> Json<Value> {
    let found: Vec<Value> = skill::references(&query.brief).into_iter().map(|reference| serde_json::json!({ "title": reference.title, "style": reference.style, "lyrics": reference.lyrics })).collect();
    Json(serde_json::json!({ "examples": found }))
}

#[derive(Debug, Deserialize)]
struct VideoName {
    name: String,
}

/// A clip the video editor rendered for an agent, kept in the studio's
/// `videos` folder under a name that does not overwrite another.
async fn store_video(Query(query): Query<VideoName>, body: axum::body::Bytes) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let folder = studio_data_root().unwrap_or_else(|| PathBuf::from(".")).join("videos");
    std::fs::create_dir_all(&folder).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("create {}: {error}", folder.display())))?;
    let name = std::path::Path::new(&query.name).file_name().and_then(|name| name.to_str()).filter(|name| !name.is_empty()).unwrap_or("clip.mp4").to_string();
    let (stem, extension) = name.rsplit_once('.').map_or((name.clone(), "mp4".to_string()), |(stem, extension)| (stem.to_string(), extension.to_string()));
    let mut path = folder.join(&name);
    let mut number = 2;
    while path.exists() {
        path = folder.join(format!("{stem}-{number}.{extension}"));
        number += 1;
    }
    tokio::fs::write(&path, &body).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("write {}: {error}", path.display())))?;
    Ok(Json(serde_json::json!({ "path": plain_path(&path), "name": path.file_name().and_then(|name| name.to_str()) })))
}

#[derive(Debug, Deserialize)]
struct FindLyricsRequest {
    #[serde(default)]
    artist: String,
    title: String,
    #[serde(default)]
    seconds: f64,
}

/// A song's published lyrics from the lyric databases, for the MCP tools.
async fn find_lyrics(Json(request): Json<FindLyricsRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let sources = lyrics_db::Sources::new().map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")))?;
    let mut failed = Vec::new();
    let song = lyrics_db::Song { artist: request.artist, title: request.title, seconds: request.seconds };
    let found = match sources.find(&song, &mut failed).await {
        Some(lyrics_db::Found::Lyrics { plain, timed, source }) => serde_json::json!({ "source": source, "lyrics": plain, "timed": timed }),
        Some(lyrics_db::Found::Instrumental { source }) => serde_json::json!({ "source": source, "instrumental": true }),
        None => serde_json::json!({ "found": false }),
    };
    Ok(Json(serde_json::json!({ "result": found, "unreachable": failed })))
}

/// What was asked of the cloud and what came back, newest last.
///
/// A failed draft used to leave one red line and nothing behind it; this is
/// where the answer itself is kept, so a model that wrote almost the right
/// thing can be told from one that wrote nothing.
async fn openrouter_logs() -> Json<Value> {
    Json(serde_json::json!({ "path": request_log::path().display().to_string(), "lines": request_log::tail(400) }))
}

async fn openrouter_settings() -> Json<Value> {
    let source = credentials::openrouter_source();
    Json(serde_json::json!({
        "configured": source.is_some(),
        "source": source,
        "environment_variable": credentials::OPENROUTER_ENV_VAR,
    }))
}

async fn update_openrouter_settings(
    State(state): State<AppState>,
    Json(request): Json<OpenRouterSettingsRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let source = credentials::store_openrouter_api_key(request.api_key.as_deref())
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;

    // Connecting a key is the moment to learn what it can reach. After this
    // the catalog is served from the cache on disk until the user asks for a
    // refresh, so the studio never goes to the network on its own again.
    let mut refreshed = false;
    if source.is_some() {
        {
            let mut cached = state.openrouter_catalog.write().await;
            cached.catalog = None;
        }
        refreshed = catalog_for(&state).await.is_ok();
    }

    Ok(Json(serde_json::json!({
        "configured": source.is_some(),
        "source": source,
        "environment_variable": credentials::OPENROUTER_ENV_VAR,
        "catalog_refreshed": refreshed,
    })))
}

async fn setup_status(State(state): State<AppState>) -> Json<Value> {
    let target = effective_install_target(&state).await;
    let manager_status = state.model_manager.status(target).await;
    Json(compose_setup_status(&state, manager_status).await)
}

/// Frees the disk a set of components takes.
///
/// The studio downloads ten gigabytes on request; it must be able to give them
/// back on request too, without sending anyone to hunt through a profile folder.
async fn setup_remove(
    State(state): State<AppState>,
    Json(request): Json<SetupDownloadRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let report = state
        .model_manager
        .remove(&request.ids)
        .await
        .map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?;
    Ok(Json(serde_json::json!({
        "removed": report.removed,
        "freed_bytes": report.freed_bytes,
    })))
}

const ADOPT_FOLDER_DEPTH: usize = 8;

/// Files in a folder and its subfolders, `depth` levels down; hidden folders
/// (caches, `.git`) are left out.
fn adoptable_files(folder: &std::path::Path, depth: usize) -> Vec<std::path::PathBuf> {
    let mut files = Vec::new();
    let Ok(entries) = std::fs::read_dir(folder) else { return files };
    for path in entries.flatten().map(|entry| entry.path()) {
        if path.is_file() {
            files.push(path);
        } else if depth > 0 && path.is_dir() && !path.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.starts_with('.')) {
            files.extend(adoptable_files(&path, depth - 1));
        }
    }
    files
}

/// The file in `entries` each missing component is taken from. The size
/// always, since an earlier release keeps the same name; the name first among
/// those, then a file renamed by another build - but only one whose contents
/// are that component's: the catalogue's quantisations of one architecture
/// weigh the same to the byte.
fn adoptable_sources(components: &[model_manager::Component], root: &std::path::Path, entries: &[std::path::PathBuf]) -> Vec<(model_manager::Component, std::path::PathBuf)> {
    components
        .iter()
        .filter_map(|component| {
            let sized = |path: &std::path::Path| std::fs::metadata(path).map(|meta| meta.is_file() && meta.len() == component.bytes).unwrap_or(false);
            if sized(&root.join(component.filename)) && model_manager::verified_file(&root.join(component.filename), component).unwrap_or(false) {
                return None;
            }
            entries
                .iter()
                .find(|path| path.file_name().is_some_and(|name| name == component.filename) && sized(path) && model_manager::verified_file(path, component).unwrap_or(false))
                .or_else(|| entries.iter().filter(|path| path.file_name().is_some_and(|name| name != component.filename) && sized(path)).find(|path| model_manager::verified_file(path, component).unwrap_or(false)))
                .map(|source| (component.clone(), source.clone()))
        })
        .collect()
}

/// The model files in `entries` the studio did not take, and why: one with a
/// catalogue name but another size is another build of that file, and a GGUF
/// the catalogue does not name is no part of the studio's sets. Files already
/// installed and the ones taken are left out.
fn adopt_refusals(components: &[model_manager::Component], root: &std::path::Path, entries: &[std::path::PathBuf], taken: &[std::path::PathBuf]) -> Vec<Value> {
    entries
        .iter()
        .filter(|path| !taken.contains(path))
        .filter(|path| path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("gguf")))
        .filter_map(|path| {
            let name = path.file_name()?.to_string_lossy().into_owned();
            let size = std::fs::metadata(path).ok()?.len();
            match components.iter().find(|component| component.filename == name) {
                Some(component) => {
                    if size == component.bytes {
                        return (!model_manager::verified_file(path, component).unwrap_or(false)).then(|| {
                            serde_json::json!({ "file": name, "kind": "copy", "error": "SHA-256 mismatch", "expected_sha256": component.sha256 })
                        });
                    }
                    let installed = std::fs::metadata(root.join(component.filename)).is_ok_and(|meta| meta.len() == component.bytes);
                    (!installed && size != component.bytes).then(|| {
                        serde_json::json!({ "file": name, "kind": "size", "size": size, "needs": component.bytes, "source": component.url })
                    })
                }
                None => Some(serde_json::json!({ "file": name, "kind": "unknown", "size": size })),
            }
        })
        .collect()
}

/// Adopt a pinned optional model from a chosen library, including libraries whose
/// folder hierarchy differs from this studio's. Multiple versions may share a name.
fn adopt_optional_file(source: &std::path::Path, target: &std::path::Path, sha: &str) -> std::io::Result<bool> {
    if target.exists() {
        if same_file::is_same_file(source, target)? || install_record::sha256_of(target).is_ok_and(|value| value == sha) {
            return Ok(false);
        }
        // An older build may have the same name. Keep it usable until its
        // replacement has been staged and verified on the destination volume.
        let parent = target.parent().ok_or_else(|| std::io::Error::other("component file has no parent directory"))?;
        let staging = tempfile::tempdir_in(parent)?;
        let checked = staging.path().join("verified");
        studio_hub_client::neighbors::take_file(source, &checked, true, |file| install_record::sha256_of(file).is_ok_and(|value| value == sha))?;
        std::fs::rename(checked, target)?;
        return Ok(true);
    }
    studio_hub_client::neighbors::take_file(source, target, true, |file| install_record::sha256_of(file).is_ok_and(|value| value == sha))?;
    Ok(true)
}

#[derive(Clone, Copy)]
enum LibraryArchive {
    Assistant(&'static assistant_runtime::Asset),
    Component(update_screen::Part, &'static downloads::Asset),
}

impl LibraryArchive {
    fn id(self) -> &'static str {
        match self { Self::Assistant(asset) => asset.id, Self::Component(_, asset) => asset.id }
    }

    async fn install(self, state: &AppState, source: &std::path::Path) -> anyhow::Result<bool> {
        match self {
            Self::Assistant(asset) => {
                if state.assistant_runtime.is_installed(asset) { return Ok(false); }
                state.assistant_runtime.install_local_archive(asset, source).await?;
            }
            Self::Component(part, asset) => {
                let (downloader, scope) = update_downloader(state, part).ok_or_else(|| anyhow::anyhow!("missing installer for {}", asset.id))?;
                if downloader.is_installed(asset) { return Ok(false); }
                downloader.install_local_archive(scope, asset, source).await?;
            }
        }
        Ok(true)
    }
}

/// Takes models the user already has instead of downloading them again.
///
/// Anyone who has run yue2.cpp by hand already has these weights on disk, and
/// they are gigabytes each. This opens a folder picker,
/// looks for the files the catalogue names - by name, then by their contents -
/// and hard-links or copies them into the studio's own model directory.
async fn setup_adopt(State(state): State<AppState>, body: axum::body::Bytes) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let Some(models_root) = studio_data_root().map(|root| root.join("models").join(model_manager::ENGINE_ID)) else {
        return Err(api_error(StatusCode::INTERNAL_SERVER_ERROR, "the studio has no data directory".into()));
    };
    // a folder an agent names is taken as it is; the window asks the user
    let named = serde_json::from_slice::<Value>(&body).ok().and_then(|value| value.get("path").and_then(Value::as_str).map(std::path::PathBuf::from));
    let picked = match named {
        Some(folder) => Some(folder),
        None => tokio::task::spawn_blocking(move || {
            rfd::FileDialog::new().set_title("Folder with YuE2 models").pick_folder()
        })
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?,
    };

    let Some(folder) = picked else {
        return Ok(Json(serde_json::json!({ "picked": false, "adopted": [] })));
    };

    // Installation owns its progress until the last archive is recorded, even if
    // the settings window closes and drops this HTTP request during extraction.
    tokio::spawn(adopt_library(state, folder, models_root)).await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
}

async fn adopt_library(state: AppState, folder: PathBuf, models_root: PathBuf) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let catalog = state.model_manager.catalog();
    std::fs::create_dir_all(&models_root).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    std::fs::read_dir(&folder).map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    // Model sets are often kept one component per folder, so the picked
    // folder is searched with its subfolders.
    let searched = folder.clone();
    let entries = tokio::task::spawn_blocking(move || adoptable_files(&searched, ADOPT_FOLDER_DEPTH))
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;

    let components = catalog.components.clone();
    let root = models_root.clone();
    let optional_state = state.clone();
    let (mut adopted, copied, mut refused, mut verified_optional, archives) = tokio::task::spawn_blocking(move || {
        let found = adoptable_sources(&components, &root, &entries);
        let mut taken: Vec<std::path::PathBuf> = found.iter().map(|(_, source)| source.clone()).collect();
        let mut adopted = Vec::new();
        let mut verified_optional = std::collections::HashSet::new();
        let mut copied = Vec::new();
        let mut by_name = std::collections::HashMap::<std::ffi::OsString, Vec<(&'static str, &'static str, std::path::PathBuf)>>::new();
        let mut errors = Vec::new();
        let mut archives_by_name = std::collections::HashMap::<std::ffi::OsString, Vec<(LibraryArchive, &'static str, std::path::PathBuf)>>::new();
        let mut pending_archives = Vec::new();
        let mut archive_targets = std::collections::HashSet::new();
        let mut checked = std::collections::HashSet::new();
        let mut register = |id: &'static str, digest: Option<&'static str>, target: std::path::PathBuf| {
            let Some(sha) = digest else { return };
            let Some(name) = target.file_name() else { return };
            if checked.insert((target.clone(), sha)) {
                by_name.entry(name.to_owned()).or_default().push((id, sha, target));
            }
        };
        let mut register_archive = |archive: LibraryArchive, url: &'static str, target: std::path::PathBuf, release_name: &str| {
            let Some(sha) = pin_sha::sha256(url) else { return };
            let mut names = vec![std::ffi::OsString::from(release_name)];
            if let Some(name) = target.file_name().filter(|name| *name != release_name) { names.push(name.to_owned()); }
            for name in names {
                archives_by_name.entry(name).or_default().push((archive, sha, target.clone()));
            }
        };
        for asset in assistant_runtime::assets() {
            let target = optional_state.assistant_runtime.path_of(asset);
            if asset.kind == assistant_runtime::AssetKind::Model {
                register(asset.id, pin_sha::sha256(asset.url), target);
            } else if asset.unzip_into.is_some() {
                if let Some(name) = asset.url.rsplit('/').next() {
                    register_archive(LibraryArchive::Assistant(asset), asset.url, target, name);
                }
            }
        }
        use update_screen::Part;
        for part in [Part::Karaoke, Part::Separation, Part::Midi, Part::Training, Part::Listening, Part::Audiocpp, Part::Engine] {
            let Some((downloader, _)) = update_downloader(&optional_state, part) else { continue };
            for asset in update_catalogue(part) {
                if !cfg!(windows) && asset.is_windows_runtime() { continue; }
                if asset.pick.is_empty() && asset.unzip_into.is_none() {
                    register(asset.id, pin_sha::sha256(asset.url), downloader.path_of(asset));
                }
                if let Some(release_name) = downloads::release_archive_name(asset) {
                    register_archive(LibraryArchive::Component(part, asset), asset.url, downloader.path_of(asset), release_name);
                }
                for &(name, sha) in pin_sha::runtime_libraries(asset.url) {
                    register(asset.id, Some(sha), downloader.picked_into(asset).join(name));
                }
                for entry in asset.pick {
                    let name = downloads::picked_file_name(entry);
                    register(asset.id, pin_sha::picked(asset.url, name), downloader.picked_into(asset).join(name));
                }
            }
        }
        for source in &entries {
            let Some(name) = source.file_name() else { continue };
            let files = by_name.get(name).map(Vec::as_slice).unwrap_or_default();
            let archives = archives_by_name.get(name).map(Vec::as_slice).unwrap_or_default();
            if files.is_empty() && archives.is_empty() { continue; }
            taken.push(source.clone());
            let result = (|| -> anyhow::Result<()> {
                let digest = install_record::sha256_of(source)?;
                let mut matched = false;
                for (archive, sha, target) in archives {
                    if *sha == digest {
                        matched = true;
                        if archive_targets.insert((target.clone(), *sha)) {
                            pending_archives.push((*archive, source.clone()));
                        }
                    }
                }
                for (id, sha, target) in files {
                    if *sha != digest { continue; }
                    matched = true;
                    let placed = adopt_optional_file(source, target, sha)?;
                    verified_optional.insert(target.clone());
                    if placed {
                        adopted.push((*id).to_owned());
                        if !same_file::is_same_file(source, target)? {
                            copied.push(serde_json::json!({ "id": id, "bytes": std::fs::metadata(target)?.len() }));
                        }
                    }
                }
                anyhow::ensure!(matched, "SHA-256 does not match a catalogued version of this file");
                Ok(())
            })();
            if let Err(error) = result {
                errors.push(serde_json::json!({ "file": source, "kind": "copy", "error": error.to_string() }));
            }
        }
        errors.extend(adopt_refusals(&components, &root, &entries, &taken));
        for (component, source) in found {
            let target = root.join(component.filename);
            let result = (|| -> anyhow::Result<()> {
                let staging = tempfile::tempdir_in(&root)?;
                let checked = staging.path().join(component.filename);
                let copied_bytes = if std::fs::hard_link(&source, &checked).is_err() {
                    Some(std::fs::copy(&source, &checked)?)
                } else { None };
                anyhow::ensure!(model_manager::verified_file(&checked, &component)?, "SHA-256 mismatch");
                std::fs::rename(&checked, &target)?;
                adopted.push(component.id.to_owned());
                if let Some(bytes) = copied_bytes {
                    copied.push(serde_json::json!({ "id": component.id, "bytes": bytes }));
                }
                Ok(())
            })();
            if let Err(error) = result {
                errors.push(serde_json::json!({ "file": component.filename, "kind": "copy", "error": error.to_string() }));
            }
        }
        (adopted, copied, errors, verified_optional.len(), pending_archives)
    })
    .await
    .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;

    for (archive, source) in archives {
        match archive.install(&state, &source).await {
            Ok(installed_now) => {
                verified_optional += 1;
                if installed_now { adopted.push(archive.id().to_owned()); }
            }
            Err(error) => refused.push(serde_json::json!({ "file": source, "kind": "copy", "error": format!("{error:#}") })),
        }
    }
    let target = effective_install_target(&state).await;
    let status = state.model_manager.status(target).await;
    Ok(Json(serde_json::json!({
        "picked": true,
        "folder": folder.display().to_string(),
        "verified_optional": verified_optional,
        "adopted": adopted,
        "copied": copied,
        "refused": refused,
        "status": compose_setup_status(&state, status).await,
    })))
}

/// Opens the studio's own folder in the system file manager.
///
/// Saying where the ten gigabytes are is half an answer; the other half is
/// getting there without retyping a path from a settings screen.
async fn open_data_directory() -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let Some(root) = studio_data_root() else {
        return Err(api_error(StatusCode::NOT_FOUND, "the studio has no data directory".into()));
    };
    let _ = std::fs::create_dir_all(&root);
    #[cfg(windows)]
    let opened = music_engine::process_group::detach_from_group(&mut std::process::Command::new("explorer.exe")).arg(&root).spawn();
    #[cfg(target_os = "macos")]
    let opened = std::process::Command::new("open").arg(&root).spawn();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let opened = music_engine::process_group::detach_from_group(&mut dub_core::proc::host_command("xdg-open")).arg(&root).spawn();
    opened.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(Json(serde_json::json!({ "opened": root.display().to_string() })))
}

async fn setup_catalog(State(state): State<AppState>) -> Json<Value> {
    let catalog = state.model_manager.catalog();
    // each file at its pinned revision, on Hugging Face and on the mirror, for a download by hand, and what an
    // unfinished download of it left on disk
    let sources: Vec<(String, String, u64)> = catalog
        .components
        .iter()
        .map(|component| (component.url(), net::mirror_url(&component.url()), state.model_manager.partial_bytes(&component.filename)))
        .collect();
    let mut value = serde_json::to_value(catalog).unwrap_or_else(|_| serde_json::json!({}));
    if let Some(components) = value.get_mut("components").and_then(Value::as_array_mut) {
        for (component, (url, mirror_url, partial)) in components.iter_mut().zip(sources) {
            if let Value::Object(fields) = component {
                fields.insert("url".into(), Value::String(url));
                fields.insert("mirror_url".into(), Value::String(mirror_url));
                fields.insert("partial_bytes".into(), Value::from(partial));
            }
        }
    }
    // the set names, memory and place in the list come from the component catalogue, as ACE-Step's and MiniMax's do
    let sets = components::sets(PRIMARY_MUSIC_ENGINE_ID);
    if let Some(profiles) = value.get_mut("profiles").and_then(Value::as_array_mut) {
        for profile in profiles {
            let Some(set) = profile["id"].as_str().and_then(|id| sets.iter().find(|set| set.id == id)) else { continue };
            profile["labels"] = serde_json::to_value(&set.label).unwrap_or(Value::Null);
            profile["vram_gb"] = Value::from(set.vram_gb);
            profile["advanced"] = Value::Bool(set.advanced);
        }
    }
    Json(value)
}

async fn setup_download(
    State(state): State<AppState>,
    Json(request): Json<SetupDownloadRequest>,
) -> Result<(StatusCode, Json<model_manager::DownloadJob>), (StatusCode, Json<ApiError>)> {
    let job = state
        .model_manager
        .install(InstallRequest {
            profile_id: request.profile_id,
            component_ids: request.ids,
        })
        .await
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    let state_for_completion = state.clone();
    let job_id = job.id.clone();
    tokio::spawn(async move { persist_completed_download_profile(state_for_completion, job_id).await });
    Ok((StatusCode::ACCEPTED, Json(job)))
}

async fn persist_completed_download_profile(state: AppState, job_id: String) {
    loop {
        let Some(job) = state.model_manager.download_job(&job_id).await else { return; };
        match job.status {
            model_manager::DownloadStatus::Completed => {
                if let Some(profile_id) = job.profile_id.or_else(|| model_manager::profile_matching(&job.component_ids).map(str::to_owned)) {
                    *state.selected_profile_id.write().await = Some(profile_id);
                    *state.selected_component_ids.write().await = None;
                } else if state.model_manager.installed_component_files(&job.component_ids).is_ok() {
                    *state.selected_profile_id.write().await = None;
                    *state.selected_component_ids.write().await = Some(job.component_ids);
                }
                let _ = persist_studio_settings(&state).await;
                reload_engine_if_models_changed(&state).await;
                return;
            }
            model_manager::DownloadStatus::Cancelled | model_manager::DownloadStatus::Failed => return,
            model_manager::DownloadStatus::Downloading => tokio::time::sleep(std::time::Duration::from_millis(250)).await,
        }
    }
}

/// Uses a set that is already on disk.
///
/// Downloading was the only way to change which quantisation the studio runs,
/// so a machine with two sets installed was stuck on whichever arrived last.
/// This switches between what is already there, and refuses a set with a
/// missing file rather than failing at generation time.
async fn setup_select(
    State(state): State<AppState>,
    Json(request): Json<SetupSelectRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let matched = request.component_ids.as_deref().and_then(model_manager::profile_matching).map(str::to_owned);
    let selection = if let Some(profile_id) = request.profile_id.filter(|value| !value.trim().is_empty()).or(matched) {
        let known = state.model_manager.catalog().profiles.iter().any(|profile| profile.id == profile_id);
        if !known {
            return Err(api_error(StatusCode::BAD_REQUEST, format!("unknown profile {profile_id}")));
        }
        state.model_manager.installed_profile_files(&profile_id)
            .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
        SetupSelectRequest { profile_id: Some(profile_id), component_ids: None }
    } else {
        let ids = request.component_ids.unwrap_or_default();
        if ids.is_empty() {
            return Err(api_error(StatusCode::BAD_REQUEST, "nothing selected".to_string()));
        }
        state
            .model_manager
            .installed_component_files(&ids)
            .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
        SetupSelectRequest { profile_id: None, component_ids: Some(ids) }
    };
    write_studio_settings(&state, Some(selection), None).await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("the choice was not saved: {error:#}")))?;
    // the songs already sent are finished on the set they were sent to first
    {
        let state = state.clone();
        tokio::spawn(async move { reload_engine_if_models_changed(&state).await });
    }
    let target = effective_install_target(&state).await;
    let manager_status = state.model_manager.status(target).await;
    Ok(Json(serde_json::to_value(compose_setup_status(&state, manager_status).await).unwrap_or(Value::Null)))
}

#[derive(Debug, Deserialize)]
struct SetupPresetRequest {
    id: String,
}

/// Whether the studio runs as the Ruach Studio preset sets it: their decoder in the chosen set and their fine-tune,
/// in either quantisation, singing in place of the set's model.
async fn preset_in_use(state: &AppState) -> bool {
    let decoder = state.selected_component_ids.read().await.as_ref().is_some_and(|ids| ids.iter().any(|id| id == model_manager::PRESET_DECODER));
    let own = state.own_backbone.read().await.clone();
    decoder
        && own.is_some_and(|file| {
            community::catalog().iter().any(|model| model.id == model_manager::PRESET_MODEL && model.files.iter().any(|entry| entry.asset.relative_path == file))
        })
}

/// POST /setup/preset - a way of the studio others made, in one step. `ruach`: Ruach Studio's fine-tune sings in
/// place of the set's model and their decoder turns the song into sound; the set chosen now keeps its other parts.
/// What is not on disk is downloaded, and the engine starts on each part as it arrives.
async fn setup_preset(State(state): State<AppState>, Json(request): Json<SetupPresetRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if request.id != "ruach" {
        return Err(api_error(StatusCode::BAD_REQUEST, format!("unknown preset {}: ruach is the one there is", request.id)));
    }
    let picked = state.selected_component_ids.read().await.clone();
    let profile = state.selected_profile_id.read().await.clone();
    let base = match (picked, profile) {
        (Some(ids), _) => ids,
        (None, Some(profile)) => model_manager::profile_components(&profile),
        (None, None) => return Err(api_error(StatusCode::CONFLICT, "no model set is selected; choose one in Settings - Models first".into())),
    };
    let ids = model_manager::with_decoder(&base, model_manager::PRESET_DECODER);
    state.model_manager.installed_component_files(&ids).map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?;
    // nothing is changed while a download is under way: the preset is taken whole or not at all
    let set_downloading = state.model_manager.status(None).await.active.is_some_and(|job| matches!(job.status, model_manager::DownloadStatus::Downloading));
    if set_downloading || state.community_downloads.active().await.is_some_and(|progress| !progress.done) {
        return Err(api_error(StatusCode::CONFLICT, "a model is downloading; wait for it or cancel it, then choose the preset".into()));
    }
    // the fine-tune first: it is the step that can be refused, and nothing else has changed yet
    let _ = own_model_select(State(state.clone()), Json(OwnModelRequest { file: None, community: Some(model_manager::PRESET_MODEL.into()), quant: None })).await?;
    let before = (state.selected_profile_id.read().await.clone(), state.selected_component_ids.read().await.clone());
    *state.selected_profile_id.write().await = None;
    *state.selected_component_ids.write().await = Some(ids.clone());
    let mut applied = persist_studio_settings(&state)
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("the choice was not saved: {error:#}")));
    if applied.is_ok() && state.model_manager.decoder_to_fetch(None, Some(&ids)).is_some() {
        applied = state
            .model_manager
            .install(model_manager::InstallRequest { profile_id: None, component_ids: ids })
            .await
            .map(|_| ())
            .map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()));
    }
    if let Err(refused) = applied {
        // the set goes back as it was: the decoder is taken with the set or not at all
        *state.selected_profile_id.write().await = before.0;
        *state.selected_component_ids.write().await = before.1;
        if let Err(error) = persist_studio_settings(&state).await {
            studio_log!("[ERROR] the set chosen before the preset was not saved back: {error:#}");
        }
        return Err(refused);
    }
    {
        let state = state.clone();
        tokio::spawn(async move { reload_engine_if_models_changed(&state).await });
    }
    let target = effective_install_target(&state).await;
    let manager_status = state.model_manager.status(target).await;
    Ok(Json(serde_json::to_value(compose_setup_status(&state, manager_status).await).unwrap_or(Value::Null)))
}

/// The person's own YuE2 files in `models/yue2-cpp/own`, the one chosen, and whether that one is still there; the
/// community models with each file's size, whether it is downloaded and how much an unfinished download of it left on
/// disk, the quantisation the card takes, and the download under way.
async fn own_model_status(State(state): State<AppState>) -> Json<Value> {
    let folder = own_models_folder(&state);
    let files = own_model_files(&folder);
    let selected = state.own_backbone.read().await.clone();
    let missing = selected.as_ref().is_some_and(|name| !files.iter().any(|(file, _)| file == name));
    let card_quant = community::file(community::catalog()[0].id, None, hardware::hardware().total_vram_gb).map(|file| file.quant);
    let community: Vec<Value> = community::catalog()
        .iter()
        .map(|model| {
            serde_json::json!({
                "id": model.id,
                "name": model.name,
                "author": model.author,
                "page": model.page,
                "license": model.license,
                "files": model.files.iter().map(|file| serde_json::json!({
                    "quant": file.quant,
                    "file": file.asset.relative_path,
                    "bytes": file.asset.bytes,
                    "installed": files.iter().any(|(name, _)| name == file.asset.relative_path),
                    "partial_bytes": state.community_downloads.partial_bytes(&file.asset),
                })).collect::<Vec<_>>(),
            })
        })
        .collect();
    Json(serde_json::json!({
        "folder": folder.display().to_string(),
        "files": files.iter().map(|(name, bytes)| serde_json::json!({ "name": name, "bytes": bytes })).collect::<Vec<_>>(),
        "selected_name": selected.as_deref().and_then(community::name_of),
        "selected": selected,
        "missing": missing,
        "community": community,
        "card_quant": card_quant,
        "download": state.community_downloads.active().await,
    }))
}

#[derive(Debug, Deserialize)]
struct OwnModelRequest {
    /// A file name in `models/yue2-cpp/own`; none or empty runs the set's own backbone again.
    #[serde(default)]
    file: Option<String>,
    /// A community model by its catalog id, downloaded into the folder first when it is not there.
    #[serde(default)]
    community: Option<String>,
    /// Its quantisation, Q8_0 or Q6_K; none takes the card's.
    #[serde(default)]
    quant: Option<String>,
}

/// Runs the engine on one of the person's own files in place of the set's backbone, or on the set's again; the engine
/// starts again on the change, as it does when the set changes. A community model (`community`, with `quant` or the
/// card's) already in the folder is chosen as its file; one not there yet is downloaded into it first and chosen
/// once its digest matches the pin.
async fn own_model_select(State(state): State<AppState>, Json(request): Json<OwnModelRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let folder = own_models_folder(&state);
    let chosen = if let Some(id) = request.community.as_deref().filter(|id| !id.trim().is_empty()) {
        let vram = hardware::hardware().total_vram_gb;
        let on_disk: Vec<String> = own_model_files(&folder).into_iter().map(|(name, _)| name).collect();
        let chosen_file = match community::choice(&on_disk, id.trim(), request.quant.as_deref(), vram) {
            community::Choice::Unknown => {
                return Err(api_error(StatusCode::BAD_REQUEST, format!("{id} in {} is not a community model", request.quant.as_deref().unwrap_or("the card's quantisation"))));
            }
            community::Choice::Select(name) => Some(name),
            community::Choice::Download(_) => None,
        };
        let file = community::file(id.trim(), request.quant.as_deref(), vram).expect("a choice the catalog knows");
        if chosen_file.is_none() {
            if state.community_downloads.active().await.is_some_and(|progress| !progress.done) {
                return Err(api_error(StatusCode::CONFLICT, "a community model is downloading; wait for it or cancel it".into()));
            }
            let background = state.clone();
            tokio::spawn(async move {
                match background.community_downloads.install_all("community", &[&file.asset]).await {
                    Ok(()) => {
                        *background.own_backbone.write().await = Some(file.asset.relative_path.to_string());
                        if let Err(error) = persist_studio_settings(&background).await {
                            studio_log!("[ERROR] the own model {} was downloaded but not saved as chosen: {error:#}", file.asset.relative_path);
                        }
                        reload_engine_if_models_changed(&background).await;
                    }
                    Err(error) => studio_log!("[ERROR] the community model {} did not download: {error:#}", file.asset.relative_path),
                }
            });
            return Ok(own_model_status(State(state)).await);
        }
        Some(file.asset.relative_path.to_string())
    } else {
        request.file.map(|name| name.trim().to_string()).filter(|name| !name.is_empty())
    };
    if let Some(name) = &chosen {
        if !own_model_files(&folder).iter().any(|(file, _)| file == name) {
            return Err(api_error(StatusCode::BAD_REQUEST, format!("{name} is not a GGUF file in {}", folder.display())));
        }
    }
    *state.own_backbone.write().await = chosen;
    persist_studio_settings(&state)
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("the choice was not saved: {error:#}")))?;
    {
        let state = state.clone();
        tokio::spawn(async move { reload_engine_if_models_changed(&state).await });
    }
    Ok(own_model_status(State(state)).await)
}

/// Stops the download of a community model; the part already fetched resumes on the next choice.
async fn own_model_cancel(State(state): State<AppState>) -> Json<Value> {
    let cancelled = state.community_downloads.cancel_for("community").await;
    Json(serde_json::json!({ "cancelled": cancelled }))
}

/// Takes away what a stopped download of a community model left in the folder (its part file and the record of its
/// pieces); the next choice of that model downloads it from the start. A file that arrived whole is removed with
/// `remove`, and one downloading now is stopped with `cancel` first.
async fn own_model_discard(State(state): State<AppState>, Json(request): Json<OwnModelRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let id = request.community.as_deref().map(str::trim).filter(|id| !id.is_empty()).ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "name the community model to discard".into()))?;
    let file = community::file(id, request.quant.as_deref(), hardware::hardware().total_vram_gb)
        .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, format!("{id} in {} is not a community model", request.quant.as_deref().unwrap_or("the card's quantisation"))))?;
    if own_model_files(&own_models_folder(&state)).iter().any(|(name, _)| name == file.asset.relative_path) {
        return Err(api_error(StatusCode::CONFLICT, format!("{} arrived whole; remove it instead", file.asset.relative_path)));
    }
    if state.community_downloads.active().await.is_some_and(|progress| !progress.done && progress.asset_id == file.asset.id) {
        return Err(api_error(StatusCode::CONFLICT, format!("{} is downloading; cancel it first", file.asset.relative_path)));
    }
    state.community_downloads.remove(&file.asset).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}")))?;
    Ok(own_model_status(State(state)).await)
}

#[derive(Debug, Deserialize)]
struct OwnModelRemoveRequest {
    file: String,
}

/// Moves one file of the own-models folder to the system's recycle bin; the engine runs the set's model again when
/// it was the chosen one.
async fn own_model_remove(State(state): State<AppState>, Json(request): Json<OwnModelRemoveRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let folder = own_models_folder(&state);
    let name = request.file.trim().to_string();
    if !own_model_files(&folder).iter().any(|(file, _)| *file == name) {
        return Err(api_error(StatusCode::BAD_REQUEST, format!("{name} is not a GGUF file in {}", folder.display())));
    }
    let was_chosen = state.own_backbone.read().await.as_deref() == Some(name.as_str());
    if was_chosen {
        *state.own_backbone.write().await = None;
        persist_studio_settings(&state)
            .await
            .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("the choice was not saved: {error:#}")))?;
        reload_engine_if_models_changed(&state).await;
    }
    trash::delete(folder.join(&name)).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{name} did not go to the recycle bin: {error}")))?;
    Ok(own_model_status(State(state)).await)
}

/// Opens the own-models folder in the file manager, made first when it is not there yet.
async fn own_model_reveal(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let folder = own_models_folder(&state);
    fs::create_dir_all(&folder).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("create {}: {error}", folder.display())))?;
    #[cfg(windows)]
    let opened = music_engine::process_group::detach_from_group(&mut std::process::Command::new("explorer.exe")).arg(&folder).spawn();
    #[cfg(target_os = "macos")]
    let opened = std::process::Command::new("open").arg(&folder).spawn();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let opened = music_engine::process_group::detach_from_group(&mut dub_core::proc::host_command("xdg-open")).arg(&folder).spawn();
    opened.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(Json(serde_json::json!({ "opened": folder.display().to_string() })))
}

/// The window told the person that Auto took the KV cache to Q8: it is not told again in this run of the studio.
async fn kv_cache_notice_seen(State(state): State<AppState>) -> Json<Value> {
    *state.kv_q8_notice.write().await = None;
    Json(serde_json::json!({ "seen": true }))
}

async fn setup_cancel(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let target = effective_install_target(&state).await;
    let manager_status = state
        .model_manager
        .cancel(target)
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(Json(compose_setup_status(&state, manager_status).await))
}

/// The downloads of a part of the studio the update screen compares with the disk, its downloader's own catalogue
/// (the assistant keeps its own kind of asset and is read apart).
fn update_catalogue(part: update_screen::Part) -> Vec<&'static downloads::Asset> {
    use update_screen::Part;
    let mut assets: Vec<&'static downloads::Asset> = match part {
        Part::Engine => engine_runtime::assets(),
        Part::Karaoke => lyrics_sync::assets(),
        Part::Separation => std::iter::once(separation::model()).chain(roformer_set(true)).chain(roformer_set(false)).chain(std::iter::once(restore::model())).collect(),
        Part::Midi => midi::SIZES.iter().flat_map(midi::weight_assets).collect(),
        Part::Training => training::pack().iter()
            .chain((trainer_cuda_build() == Some(hardware::CudaBuild::Cuda12)).then(training::cuda12_backend))
            .collect(),
        Part::Listening => training::listen_pack().iter().collect(),
        Part::Audiocpp => acpp::BUILDS.into_iter().flat_map(acpp::assets).collect(),
        Part::Assistant | Part::Models => Vec::new(),
    };
    let mut seen = std::collections::HashSet::new();
    assets.retain(|asset| seen.insert(asset.id));
    assets
}

/// The downloader of a part and the scope its panel follows; the assistant downloads through its own runtime.
fn update_downloader(state: &AppState, part: update_screen::Part) -> Option<(&downloads::Downloader, &'static str)> {
    use update_screen::Part;
    match part {
        Part::Engine => Some((state.engine_runtime.downloader(), "engine")),
        Part::Karaoke => Some((state.lyrics_sync.downloader(), "karaoke")),
        Part::Separation => Some((state.separator.downloader(), "separation")),
        Part::Midi => Some((state.midi.downloader(), "midi")),
        Part::Training => Some((state.training.downloader(), training::SCOPE)),
        Part::Listening => Some((state.training.downloader(), training::LISTEN_SCOPE)),
        Part::Audiocpp => Some((state.acpp.downloader(), "audiocpp")),
        Part::Assistant | Part::Models => None,
    }
}

/// The data folder, where the update screen notes the release it has shown and the leftovers lie.
fn update_data_root(state: &AppState) -> &std::path::Path {
    state.settings_path.parent().expect("the settings file lies in the data folder")
}

/// Karaoke hears with Whisper, CrisperWhisper since this release.
fn karaoke_on_whisper(karaoke: &lyrics_sync::LyricsSyncConfig) -> bool {
    karaoke.enabled && karaoke.provider == lyrics_sync::AsrProvider::Whisper
}

/// The builds of audio.cpp's server that take the place of what the person used: the stems' when the ONNX
/// HT-Demucs lies there, Audio to MIDI's when HOT-Step's transcriber does and a MuScriptor size is on disk.
fn update_acpp_builds(
    state: &AppState,
    leftovers: &[update_screen::Leftover],
    separation: lyrics_sync::OnnxFlavour,
    midi: tool_device::Device,
    karaoke: &lyrics_sync::LyricsSyncConfig,
) -> Vec<(acpp_server::asset::Build, &'static str)> {
    let left = |what: &str| leftovers.iter().any(|leftover| leftover.what == what && !leftover.paths.is_empty());
    let mut builds = Vec::new();
    if left("faster-whisper") && karaoke_on_whisper(karaoke) {
        if let Ok(build) = acpp::build_for_runtime(karaoke.runtime) {
            builds.push((build, "karaoke"));
        }
    }
    if left("htdemucs-onnx") {
        if let Ok(build) = separation_build(separation) {
            builds.push((build, "separation"));
        }
    }
    if left("midi-hotstep") && midi::SIZES.iter().any(|size| state.midi.model_installed(size)) {
        if let Ok(build) = tool_device::build("midi", midi) {
            builds.push((build, "midi"));
        }
    }
    builds
}

/// This release's plan against the disk. It downloads and removes nothing; a file already today's pin byte for byte
/// gets its install record on the way, as every status read writes it.
fn update_plan_now(
    state: &AppState,
    separation: lyrics_sync::OnnxFlavour,
    midi: tool_device::Device,
    karaoke: &lyrics_sync::LyricsSyncConfig,
    decoder: Option<model_manager::MissingDecoder>,
) -> update_screen::Plan {
    use update_screen::{Candidate, Part};
    let of = |part: Part, asset: &'static downloads::Asset, downloader: &downloads::Downloader, earlier: Option<String>| Candidate {
        part,
        id: asset.id,
        label: asset.label,
        model: asset.kind == downloads::AssetKind::Model,
        relative_path: asset.relative_path,
        url: asset.url.to_string(),
        bytes: asset.bytes,
        downloaded: downloader.partial_bytes(asset),
        earlier,
    };
    let mut updated = Vec::new();
    for part in [Part::Engine, Part::Karaoke, Part::Separation, Part::Midi, Part::Training, Part::Listening, Part::Audiocpp] {
        let Some((downloader, _)) = update_downloader(state, part) else { continue };
        for asset in update_catalogue(part) {
            if let Some(earlier) = downloader.earlier(asset) {
                updated.push(of(part, asset, downloader, earlier));
            }
        }
    }
    let assistant = &state.assistant_runtime;
    for asset in assistant_runtime::assets() {
        if let Some(earlier) = assistant.earlier(asset) {
            updated.push(Candidate {
                part: Part::Assistant,
                id: asset.id,
                label: asset.label,
                model: asset.kind == assistant_runtime::AssetKind::Model,
                relative_path: asset.relative_path,
                url: asset.url.to_string(),
                bytes: asset.bytes,
                downloaded: assistant.partial_bytes(asset),
                earlier,
            });
        }
    }
    let data_root = update_data_root(state);
    let leftovers = retired::leftovers(data_root);
    let mut added = Vec::new();
    // a set installed before its decoder was published decodes with the VAE's own until this arrives
    if let Some(decoder) = decoder {
        added.push(Candidate {
            part: Part::Models,
            id: decoder.id,
            label: "YuE2-VAE-RS x3 decoder",
            model: true,
            relative_path: decoder.filename,
            url: decoder.url,
            bytes: decoder.bytes,
            downloaded: decoder.partial,
            earlier: None,
        });
    }
    let mut take = |part: Part, asset: &'static downloads::Asset, downloader: &downloads::Downloader| {
        if !downloader.is_installed(asset) && !updated.iter().chain(added.iter()).any(|row: &Candidate| row.id == asset.id) {
            added.push(of(part, asset, downloader, None));
        }
    };
    if leftovers.iter().any(|leftover| leftover.what == "htdemucs-onnx" && !leftover.paths.is_empty()) {
        take(Part::Separation, separation::model(), state.separator.downloader());
    }
    // the tempo of the listening pack moves from the card's ONNX Runtime to the processor's
    if leftovers.iter().any(|leftover| leftover.what == "ort-gpu" && !leftover.paths.is_empty()) && state.training.listen_ready() {
        if let Some(runtime) = lyrics_sync::asset("onnxruntime") {
            take(Part::Karaoke, runtime, state.lyrics_sync.downloader());
        }
    }
    // Faster-Whisper of former releases: CrisperWhisper takes its place when karaoke hears with Whisper
    if leftovers.iter().any(|leftover| leftover.what == "faster-whisper" && !leftover.paths.is_empty()) && karaoke_on_whisper(karaoke) {
        for asset in lyrics_sync::crisper_assets().into_iter().filter_map(lyrics_sync::asset) {
            take(Part::Karaoke, asset, state.lyrics_sync.downloader());
        }
    }
    for (build, _) in update_acpp_builds(state, &leftovers, separation, midi, karaoke) {
        for asset in state.acpp.missing(build) {
            take(Part::Audiocpp, asset, state.acpp.downloader());
        }
    }
    update_screen::plan(updated, added, leftovers, data_root, studio_version())
}

async fn update_plan(state: &AppState) -> Result<update_screen::Plan, (StatusCode, Json<ApiError>)> {
    let separation = state.separation_config.read().await.runtime;
    let midi = tool_device_of(state, "midi").await;
    let karaoke = state.lyrics_sync_config.read().await.clone();
    let picked = state.selected_component_ids.read().await.clone();
    let profile = state.selected_profile_id.read().await.clone();
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let decoder = state.model_manager.decoder_to_fetch(profile.as_deref(), picked.as_deref());
        update_plan_now(&state, separation, midi, &karaoke, decoder)
    })
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("the update plan was not read: {error}")))
}

/// The update screen's download with what of it has arrived: a row's bytes once installed, its partial files until.
async fn update_job_now(state: &AppState) -> Option<update_screen::Job> {
    let mut job = state.update_job.read().await.clone()?;
    for row in job.rows_mut() {
        let arrived: u64 = match update_downloader(state, row.part) {
            _ if row.part == update_screen::Part::Models => row.ids.iter().map(|id| state.model_manager.arrived_bytes(id)).sum(),
            Some((downloader, _)) => update_catalogue(row.part)
                .into_iter()
                .filter(|asset| row.ids.contains(&asset.id))
                .map(|asset| if downloader.is_installed(asset) { asset.bytes } else { downloader.partial_bytes(asset) })
                .sum(),
            None => row
                .ids
                .iter()
                .filter_map(|id| assistant_runtime::asset(id))
                .map(|asset| if state.assistant_runtime.is_installed(asset) { asset.bytes } else { state.assistant_runtime.partial_bytes(asset) })
                .sum(),
        };
        row.download = row.bytes.saturating_sub(arrived);
    }
    Some(job)
}

/// GET /setup/update - the update screen: this release's plan (updated, added, retired with their reasons, the
/// totals, and whether the window shows the screen at start) and the screen's download while it runs and after.
async fn setup_update(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let plan = update_plan(&state).await?;
    Ok(Json(serde_json::json!({
        "plan": plan,
        "job": update_job_now(&state).await,
        // karaoke's engine updated while this process holds the earlier one: it runs from the next start
        "restart_to_apply": state.lyrics_sync.restart_to_apply(),
    })))
}

/// POST /setup/update/apply - the update screen's button: downloads what the plan updates and adds, part by part
/// in the background, and once all of it is in place removes what former releases left; with nothing to download it
/// removes them at once. The plan counts as shown.
async fn setup_update_apply(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    // the check and the claim under one lock, so a second press or an agent cannot start a second update
    let earlier = {
        let mut job = state.update_job.write().await;
        if job.as_ref().is_some_and(|job| job.status == update_screen::JobStatus::Running) {
            return Err(api_error(StatusCode::CONFLICT, "the update is already running".into()));
        }
        job.replace(update_screen::Job { status: update_screen::JobStatus::Running, error: None, manual_archive: None, updated: Vec::new(), added: Vec::new() })
    };
    let plan = match update_plan(&state).await {
        Ok(plan) => plan,
        Err(error) => {
            *state.update_job.write().await = earlier;
            return Err(error);
        }
    };
    if let Err(error) = update_screen::mark_seen(update_data_root(&state), studio_version()) {
        eprintln!("[ERROR] {error}");
    }
    let rows: Vec<update_screen::Row> = plan.updated.iter().chain(&plan.added).cloned().collect();
    *state.update_job.write().await =
        Some(update_screen::Job { status: update_screen::JobStatus::Running, error: None, manual_archive: None, updated: plan.updated.clone(), added: plan.added.clone() });
    let background = state.clone();
    tokio::spawn(async move {
        let mut manual_archive = None;
        let outcome = run_update(&background, &rows, &mut manual_archive).await;
        if let Err(error) = &outcome {
            eprintln!("[ERROR] the update did not finish: {error:#}");
        }
        if let Some(job) = background.update_job.write().await.as_mut() {
            job.status = if outcome.is_ok() { update_screen::JobStatus::Done } else { update_screen::JobStatus::Failed };
            job.manual_archive = manual_archive;
            job.error = outcome.err().map(|error| format!("{error:#}"));
        }
    });
    let plan = update_plan(&state).await?;
    Ok(Json(serde_json::json!({ "plan": plan, "job": update_job_now(&state).await, "restart_to_apply": state.lyrics_sync.restart_to_apply() })))
}

/// The downloads of `rows`, part after part (audio.cpp's server with the CUDA libraries its build needs), then the
/// leftovers whose replacement is in place.
async fn run_update(state: &AppState, rows: &[update_screen::Row], hint: &mut Option<downloads::ManualArchive>) -> anyhow::Result<()> {
    let separation = state.separation_config.read().await.runtime;
    let midi = tool_device_of(state, "midi").await;
    let karaoke = state.lyrics_sync_config.read().await.clone();
    let data_root = update_data_root(state).to_path_buf();
    let mut parts: Vec<update_screen::Part> = Vec::new();
    for row in rows {
        if !parts.contains(&row.part) {
            parts.push(row.part);
        }
    }
    for part in parts {
        let ids: Vec<&str> = rows.iter().filter(|row| row.part == part).flat_map(|row| row.ids.iter().copied()).collect();
        match (part, update_downloader(state, part)) {
            (update_screen::Part::Models, _) => {
                for id in &ids {
                    state.model_manager.fetch_optional(id).await?;
                }
            }
            (update_screen::Part::Audiocpp, _) => {
                let assets: Vec<&'static downloads::Asset> = update_catalogue(part).into_iter().filter(|asset| ids.contains(&asset.id)).collect();
                state.acpp.downloader().install_with_hint("audiocpp", &assets, hint).await?;
                // the CUDA 13 build runs on the engine's cuBLAS 13, which the engine's downloader keeps
                for (build, scope) in update_acpp_builds(state, &retired::leftovers(&data_root), separation, midi, &karaoke) {
                    install_acpp(state, build, scope).await?;
                }
            }
            (_, Some((downloader, scope))) => {
                let assets: Vec<&'static downloads::Asset> = update_catalogue(part).into_iter().filter(|asset| ids.contains(&asset.id)).collect();
                downloader.install_with_hint(scope, &assets, hint).await?;
            }
            (_, None) => state.assistant_runtime.install_all(&ids.iter().map(|id| id.to_string()).collect::<Vec<_>>()).await?,
        }
    }
    let demucs_ready = htdemucs_installed(state, separation);
    let midi_ready = !midi::SIZES.iter().any(|size| state.midi.model_installed(size)) || tool_device::build("midi", midi).is_ok_and(|build| state.acpp.installed(build));
    let tempo_ready = !state.training.listen_ready() || state.lyrics_sync.onnxruntime_library().is_some();
    let whisper_ready = !karaoke_on_whisper(&karaoke) || state.lyrics_sync.crisper_ready(karaoke.runtime);
    tokio::task::spawn_blocking(move || {
        let mut gone = vec!["parakeet-onnx"];
        if whisper_ready {
            gone.push("faster-whisper");
        }
        if tempo_ready {
            gone.push("ort-gpu");
        }
        if demucs_ready {
            gone.push("htdemucs-onnx");
        }
        if midi_ready {
            gone.push("midi-hotstep");
        }
        retired::remove_leftovers(&data_root, &gone);
    })
    .await?;
    Ok(())
}

/// POST /setup/update/seen - «Later»: this release's plan is not shown at start again; Settings - Models keeps it.
async fn setup_update_seen(State(state): State<AppState>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    update_screen::mark_seen(update_data_root(&state), studio_version()).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error))?;
    Ok(Json(serde_json::json!({ "seen": studio_version() })))
}

async fn capabilities(State(state): State<AppState>) -> Json<CapabilitiesResponse> {
    let primary_installed = state.music_server.health().await;
    let parakeet_installed = state.lyrics_sync.parakeet_any_ready();
    let whisper_installed = state.lyrics_sync.crisper_model_ready();
    let assistant = state.assistant.read().await.clone();
    let assistant_installed = assistant.available();
    let cli_agents = tokio::task::spawn_blocking(providers::cli_agent::detect).await.unwrap_or_default();
    let catalog = state.openrouter_catalog.read().await.catalog.clone().or_else(load_cached_catalog);
    Json(CapabilitiesResponse {
        engines: capability_engines_with(primary_installed, parakeet_installed, whisper_installed, assistant_installed, &cli_agents, catalog.as_ref()),
    })
}

fn capability_engines(primary_installed: bool) -> Vec<EngineDescriptor> {
    capability_engines_with(primary_installed, false, false, false, &[], None)
}

/// The engines the studio can offer, including the local ones it only has when
/// their models are installed. Without these the "Local" button on the provider
/// page was disabled for ever: the studio recognises speech and writes captions
/// locally, but never said so here.
fn capability_engines_with(
    primary_installed: bool,
    parakeet_installed: bool,
    whisper_installed: bool,
    assistant_installed: bool,
    cli_agents: &[providers::cli_agent::Detected],
    catalog: Option<&providers::openrouter::CapabilityCatalog>,
) -> Vec<EngineDescriptor> {
    let mut openrouter_capabilities = vec![
        Capability::SpeechToText,
        Capability::PromptEnhancement,
        Capability::CoverArt,
    ];
    if catalog.is_some_and(|catalog| catalog.models_for(Capability::MusicGeneration).next().is_some()) {
        openrouter_capabilities.push(Capability::MusicGeneration);
    }
    let mut engines = vec![
        EngineDescriptor {
            id: PRIMARY_MUSIC_ENGINE_ID.into(),
            display_name: "YuE2 (yue2.cpp)".into(),
            capabilities: vec![Capability::MusicGeneration],
            execution_mode: ExecutionMode::Local,
            installed: primary_installed,
        },
        // Two different recognisers, named. "Parakeet / Whisper" was not a
        // choice, it was a shrug.
        EngineDescriptor {
            id: "parakeet".into(),
            display_name: "Parakeet TDT 0.6B (local)".into(),
            capabilities: vec![Capability::SpeechToText],
            execution_mode: ExecutionMode::Local,
            installed: parakeet_installed,
        },
        EngineDescriptor {
            id: "whisper".into(),
            display_name: "Whisper.cpp (local)".into(),
            capabilities: vec![Capability::SpeechToText],
            execution_mode: ExecutionMode::Local,
            installed: whisper_installed,
        },
        EngineDescriptor {
            id: "local-assistant".into(),
            display_name: "Local GGUF model".into(),
            capabilities: vec![Capability::PromptEnhancement],
            execution_mode: ExecutionMode::Local,
            installed: assistant_installed,
        },
        EngineDescriptor {
            id: "openrouter".into(),
            display_name: "OpenRouter".into(),
            capabilities: openrouter_capabilities,
            execution_mode: ExecutionMode::OpenRouter,
            installed: false,
        },
    ];
    for cli in cli_agents {
        engines.push(EngineDescriptor {
            id: format!("cli-{}", cli.id),
            display_name: format!("{} (agent CLI)", cli.display_name),
            capabilities: vec![Capability::PromptEnhancement],
            execution_mode: ExecutionMode::Local,
            installed: true,
        });
    }
    engines
}

/// Gets the writing assistant off the graphics card before the engine needs it.
///
/// There is one card: Gemma holds five gigabytes from the moment it writes
/// a draft, and YuE2 needs its own few on top. The assistant starts itself on the next request it
/// receives, so stopping it here costs a reload later and nothing else.
async fn free_the_card_for_the_engine(state: &AppState) {
    if state.assistant_runtime.base_url().await.is_some() {
        state.assistant_runtime.stop().await;
    }
}

/// What the engine's own log says about why it is not there any more.
///
/// A card that ran out of memory says so in the log and then the process is
/// gone; the studio saw only a refused connection, and told the user to
/// download models that were already on disk.
fn engine_failure_reason(job_id: &str) -> Option<SongError> {
    let log = music_engine::yue_server::startup_log_tail(JOB_LOG_LINES);
    score_or_song_failure(&log, job_id)
}

fn score_or_song_failure(log: &[String], job_id: &str) -> Option<SongError> {
    let lines = engine_job_lines(log, job_id);
    let diagnostics: Vec<_> = lines.iter().filter(|line| !line.trim_start().starts_with('"')).map(String::as_str).collect();
    let tail = diagnostics.join("\n").to_lowercase();
    if describes_exhausted_memory(&tail) {
        return Some(SongError::LoadVram);
    }
    if describes_exhausted_ram(&tail) {
        return Some(SongError::LoadRam);
    }
    // the engine's log file, not the window's last lines: a song with LoRA logs
    // hundreds of lines and pushes its own start out of those
    first_fatal(lines).map(SongError::from_fatal)
}

/// How far back in the engine's log a failed job's own start is looked for.
const JOB_LOG_LINES: usize = 20_000;

/// Diagnostics belong to the job whose request precedes them in the engine log.
fn engine_job_lines<'a>(log: &'a [String], job_id: &str) -> &'a [String] {
    fn started_job(line: &str) -> Option<&str> {
        let message = line.strip_prefix("[Server] ")?;
        for prefix in ["Job ", "Transcribe job ", "Tokenize job ", "VAE encode job ", "VAE decode job "] {
            if let Some((id, detail)) = message.strip_prefix(prefix).and_then(|s| s.split_once(": ")) {
                if id.bytes().all(|c| c.is_ascii_hexdigit()) && (prefix != "Job " || detail.starts_with('{')) {
                    return Some(id);
                }
            }
        }
        None
    }
    let Some(start) = log.iter().rposition(|line| started_job(line) == Some(job_id)) else { return &[] };
    let rest = &log[start + 1..];
    let end = rest.iter().position(|line| started_job(line).is_some() || line.starts_with("[studio] ---- starting ") || line.starts_with("[Server] yue-server ")).unwrap_or(rest.len());
    &rest[..end]
}

fn first_fatal(lines: &[String]) -> Option<String> {
    lines.iter().filter(|line| !line.trim_start().starts_with('"')).filter_map(|line| line.split_once("FATAL:")).map(|(_, why)| why.trim())
        .find(|why| !why.is_empty()).map(str::to_owned)
}

fn velocity_retries(lines: &[String], job_id: &str) -> usize {
    engine_job_lines(lines, job_id).iter().filter(|line| line.starts_with("[NAR] Check FAILED velocity")).count()
}

/// Whether a lowercased log says the card ran out of room.
fn describes_exhausted_memory(log: &str) -> bool {
    [
        "out of memory",
        "cudamalloc",
        "failed to allocate",
        "insufficient memory",
        "cudaerrormemoryallocation",
    ]
    .iter()
    .any(|marker| log.contains(marker))
}

/// Whether a lowercased log says the computer's own memory ran out: an
/// allocation on the host failed, which a smaller set or fewer open programs
/// cures, not another card.
fn describes_exhausted_ram(log: &str) -> bool {
    log.contains("bad_alloc")
}

async fn create_music_job(
    State(state): State<AppState>,
    Json(request): Json<CreateMusicJobRequest>,
) -> (StatusCode, Json<MusicJob>) {
    submit_music_job(state, request, 0, None).await
}

/// The engine log's line of the KV cache a start runs with, and why, in numbers where Auto weighed them.
fn kv_cache_line(kv: &KvChoice, tracks: u32, context: u32) -> String {
    let kind = if kv.q8 { "Q8" } else { "F16" };
    let tracks = if tracks == 1 { "1 track".to_string() } else { format!("{tracks} tracks") };
    match (kv.reason, kv.need_gib, kv.free_gib) {
        ("does_not_fit", Some(need), Some(free)) => {
            format!("KV cache Q8, chosen automatically: F16 needs {need:.1} GiB for the set and {tracks} at {context} tokens, {free:.1} GiB free")
        }
        ("fits", Some(need), Some(free)) => format!("KV cache F16 (Auto): {need:.1} GiB of {free:.1} GiB free for the set and {tracks} at {context} tokens"),
        ("set", _, _) => format!("KV cache {kind}, set in Settings"),
        ("unmeasured", _, _) => "KV cache F16 (Auto): the set or the card's free memory is not measured".to_string(),
        (reason, _, _) => format!("KV cache {kind}: Q8 does not apply here ({reason})"),
    }
}

/// The tracks one request may ask for: the number from Settings, which the engine starts with.
async fn track_limit(state: &AppState) -> u32 {
    state.engine_options.read().await.effective_max_batch()
}

/// The tracks of `request` the card holds, out of those it asks for: the card's memory free when the engine started,
/// less the set and a cache for each track sized to this song (`EngineOptions::tracks_for_request`) in the type the
/// engine runs. As many as asked when the card or the set was not measured.
async fn tracks_for_card(state: &AppState, request: &CreateMusicJobRequest, asked: u32) -> u32 {
    let Some(running) = *state.kv_cache_running.read().await else { return asked };
    let Some(free) = running.free_gib else { return asked };
    let Ok(models) = selected_engine_models(state).await else { return asked };
    let context = state.running_cache_fit.read().await.max_seq;
    let guided = request.cfg_scale.is_some_and(|scale| scale > 1.0);
    let seconds = request.duration_seconds.unwrap_or(f64::from(context) / 25.0);
    let mut options = state.engine_options.read().await.clone();
    if let Some(keep) = state.keep_decision.read().await.as_ref() {
        options.keep_loaded = if keep.keep { KeepLoaded::Yes } else { KeepLoaded::No };
    }
    options.tracks_for_request(&models.backbone, free, context, seconds, guided, running.q8, asked).unwrap_or(asked)
}

/// The song a cover is made of. A new request refuses a source in the bin; a cover resumed after a restart was
/// started before its source went there and keeps it.
fn cover_source(library: &library::Library, id: &str, resumed: bool) -> Result<library::Song, (StatusCode, String)> {
    match library.get_song(id) {
        Ok(Some(original)) if !resumed && library::is_trashed(&original) => Err((StatusCode::CONFLICT, trashed_song_message(&original))),
        Ok(Some(original)) => Ok(original),
        Ok(None) => Err((StatusCode::BAD_REQUEST, format!("cover_of names no library song: {id}"))),
        Err(error) => Err((StatusCode::INTERNAL_SERVER_ERROR, error.to_string())),
    }
}

async fn create_openrouter_music_job(
    state: AppState,
    request: CreateMusicJobRequest,
    model_id: Option<String>,
) -> (StatusCode, Json<MusicJob>) {
    let rejected = |reason: String| {
        (StatusCode::BAD_REQUEST, Json(failed_request_job(request.clone(), "openrouter".into(), reason)))
    };
    if request.style.trim().is_empty() && request.lyrics.trim().is_empty() {
        return rejected("Write a style or lyrics before starting cloud music generation.".into());
    }
    if request.semantic_tokens.is_some() || request.cover_of.is_some() {
        return rejected("OpenRouter music accepts a new song, without YuE2 replay tokens or a cover source.".into());
    }
    let Some(model) = model_id.as_deref().map(str::trim).filter(|model| !model.is_empty()) else {
        return rejected("Select an OpenRouter music model before starting cloud generation.".into());
    };
    let catalog = state.openrouter_catalog.read().await.catalog.clone().or_else(load_cached_catalog);
    let Some(catalog) = catalog else {
        return rejected("Refresh the OpenRouter catalog before starting cloud music generation.".into());
    };
    let prompt = format!("Music style:\n{}\n\nLyrics:\n{}", request.style.trim(), request.lyrics.trim());
    let defaults = providers::openrouter::MusicOptions::default();
    let options = request.openrouter.as_ref().unwrap_or(&defaults);
    let stream = match providers::openrouter::music_stream_request_for(&catalog, model, &prompt, options) {
        Ok(stream) => stream,
        Err(error) => return rejected(error.to_string()),
    };
    let job = MusicJob {
        derived: None,
        id: format!("openrouter-{}", uuid_suffix()),
        client_ref: request.client_ref.clone(),
        submitted_at: unix_millis(),
        engine_id: "openrouter".into(),
        cover_prompt: request.cover_prompt.clone(),
        title: Some(titled(&request, &state.adapters)),
        status: MusicJobStatus::Running,
        dispatch: MusicJobDispatch::OpenRouter,
        phase: MusicJobPhase::Running,
        style: request.style.clone(),
        lyrics: request.lyrics.clone(),
        duration_seconds: request.duration_seconds.unwrap_or_default(),
        generation_settings: serde_json::json!({"model": model, "model_name": catalog.models.iter().find(|entry| entry.id == model).map(|entry| &entry.name), "request": request}),
        song: None,
        songs: Vec::new(),
        message: "OpenRouter music generation started.".into(),
        code: None,
        params: None,
        playlist_id: request.playlist_id.clone(),
        laid: None,
        card_memory_short: false,
        tracks_asked: None,
    };
    let stop = Arc::new(tokio::sync::Notify::new());
    state.openrouter_music_stops.write().await.insert(job.id.clone(), stop.clone());
    state.jobs.write().await.insert(job.id.clone(), job.clone());
    let job_id = job.id.clone();
    // Cloud jobs stay out of the native retry journal so a restart cannot repeat a paid request.
    tokio::spawn(async move { run_openrouter_music_generation(state, job_id, stream, stop).await });
    (StatusCode::ACCEPTED, Json(job))
}

fn openrouter_music_endpoint<'a>(path: &str, api_key: &'a str) -> (String, &'a str) {
    // A debug-built service can exercise the complete HTTP path against a local fixture.
    #[cfg(debug_assertions)]
    if let Some(port) = std::env::var("YUE2_QA_OPENROUTER_PORT").ok().and_then(|port| port.parse::<u16>().ok()) {
        return (format!("http://127.0.0.1:{port}{path}"), "fixture-only");
    }
    (format!("{}{path}", providers::openrouter::API_BASE_URL), api_key)
}

async fn run_openrouter_music_generation(
    state: AppState,
    job_id: String,
    stream_request: providers::openrouter::OpenRouterMusicStreamRequest,
    stop: Arc<tokio::sync::Notify>,
) {
    let download = async {
        let (url, key) = openrouter_music_endpoint(stream_request.request.path, &stream_request.api_key);
        let client = net::client();
        let response = client
            .post(url)
            .bearer_auth(key)
            .json(&stream_request.request.body)
            .send().await?;
        let status = response.status();
        if !status.is_success() {
            let model = stream_request.request.body.get("model").and_then(Value::as_str).unwrap_or("this model").to_owned();
            let body = response.text().await.unwrap_or_default();
            return Err(openrouter_failure(status, &model, &body));
        }
        let audio = openrouter_stream::read_audio_sse(response.bytes_stream()).await?;
        let duration = openrouter_stream::wav_duration(&audio)?;
        Ok::<_, anyhow::Error>((audio, duration))
    };
    let audio = tokio::select! {
        biased;
        _ = stop.notified() => {
            state.openrouter_music_stops.write().await.remove(&job_id);
            return;
        }
        audio = download => audio,
    };
    state.openrouter_music_stops.write().await.remove(&job_id);
    // Hold the job lock for the import and terminal state together, so cancellation
    // either wins before touching the library or observes the completed song.
    let mut jobs = state.jobs.write().await;
    let Some(job) = jobs.get_mut(&job_id) else { return };
    if !matches!(job.status, MusicJobStatus::Running) {
        return;
    }
    let outcome = audio.and_then(|(audio, duration)| {
        let imported = state.library.import_generated_song(library::GeneratedSongInput {
            title: job.title.clone(),
            metadata: serde_json::json!({"duration_seconds": duration, "cover_prompt": job.cover_prompt, "job_id": job_id}),
            caption: job.style.clone(),
            lyrics: job.lyrics.clone(),
            generation_settings: job.generation_settings.clone(),
            replay_request: None,
            audio_codes: None,
            engine_id: job.engine_id.clone(),
            profile_id: None,
            source: "openrouter_generation".into(),
            audio_extension: "wav",
            audio,
        })?;
        let id = imported.song.id.clone();
        if let Some(playlist_id) = &job.playlist_id {
            if let Err(error) = add_to_playlist(&state.library, playlist_id, std::iter::once(id.clone())) {
                studio_log!("[ERROR] the OpenRouter song could not be added to its playlist: {error:#}");
            }
        }
        Ok((CompletedSong {
            audio_url: format!("/v1/library/media/{id}"),
            id,
            song: imported.song,
        }, duration))
    });
    match outcome {
        Ok((song, duration)) => {
            let song_id = song.id.clone();
            job.duration_seconds = duration;
            job.status = MusicJobStatus::Completed;
            job.phase = MusicJobPhase::Completed;
            job.song = Some(song.clone());
            job.songs = vec![song];
            job.message = "OpenRouter music was saved to the library.".into();
            drop(jobs);
            tag_stored_song(&state, &song_id).await;
            after_import(&state, &song_id);
        }
        Err(error) => {
            job.status = MusicJobStatus::Failed;
            job.phase = MusicJobPhase::Failed;
            job.message = format!("OpenRouter music generation failed: {error}");
        }
    }
}

#[derive(Debug, PartialEq)]
enum MusicDestination {
    AudioCpp(String),
    Local(String),
    Native { engine: String, model: String },
    Signed { engine: String, model: String, generation: Option<String>, model_generation: Option<String> },
    OpenRouter(Option<String>),
    Unconfigured,
}

fn music_destination(source: Option<&MusicSource>, config: &StudioConfiguration) -> MusicDestination {
    match source {
        Some(MusicSource::AudioCpp { model }) => MusicDestination::AudioCpp(model.clone()),
        Some(MusicSource::Native { engine, model }) => MusicDestination::Native { engine: engine.clone(), model: model.clone() },
        Some(MusicSource::Signed { engine, model, generation, model_generation }) => MusicDestination::Signed {
            engine: engine.clone(), model: model.clone(), generation: generation.clone(), model_generation: model_generation.clone(),
        },
        Some(MusicSource::Local) => MusicDestination::Local(PRIMARY_MUSIC_ENGINE_ID.to_owned()),
        Some(MusicSource::OpenRouter { model }) => MusicDestination::OpenRouter(Some(model.clone())),
        None => {
            let selection = config.selections.iter().find(|s| s.capability == Capability::MusicGeneration);
            match selection {
                Some(s) if s.mode == ExecutionMode::OpenRouter => MusicDestination::OpenRouter(s.cloud_model.clone()),
                Some(s) if s.mode == ExecutionMode::Local => s.local_engine.clone()
                    .map(MusicDestination::Local).unwrap_or(MusicDestination::Unconfigured),
                _ => MusicDestination::Unconfigured,
            }
        }
    }
}

/// Sends a request to the engine and keeps it; `attempt` counts the times it
/// was started again after the studio closed on it.
async fn submit_music_job(state: AppState, request: CreateMusicJobRequest, attempt: u32, retry_engine: Option<&str>) -> (StatusCode, Json<MusicJob>) {
    let rvc_after = request.rvc_after.clone();
    let requested_source = request.music_source.clone();
    let result = dispatch_music_job(state.clone(), request, attempt, retry_engine).await;
    if result.0.is_success() && let Some(source) = requested_source {
        state.music_pair.note_generation(source);
    }
    if result.0.is_success() && let Some(options) = rvc_after {
        rvc_quick::after_generation(state, result.1.id.clone(), options);
    }
    result
}

/// Songs and choices of the engine packages 5.0.0 installed from its signed channel, which this version replaced with
/// the component catalogue.
const SIGNED_PACKAGES_GONE: &str = "Engine packages of YuE2 5.0.0 are no longer used. Choose ACE-Step or MiniMax Music3 again in Create; the studio installs its engine.";

async fn dispatch_music_job(state: AppState, mut request: CreateMusicJobRequest, attempt: u32, retry_engine: Option<&str>) -> (StatusCode, Json<MusicJob>) {
    let destination = music_destination(request.music_source.as_ref(), &*state.configuration.read().await);
    if request.backing_song_id.is_some() && !matches!(&destination, MusicDestination::Local(engine) if engine == PRIMARY_MUSIC_ENGINE_ID) {
        return (StatusCode::BAD_REQUEST, Json(failed_request_job(request, PRIMARY_MUSIC_ENGINE_ID.into(), "Singing over a backing track requires native YuE2.")));
    }
    let engine_id = match destination {
        MusicDestination::Signed { engine, .. } => {
            return (StatusCode::BAD_REQUEST, Json(failed_request_job(request, engine, SIGNED_PACKAGES_GONE)));
        }
        MusicDestination::AudioCpp(model) => {
            if let Some(original) = retry_engine && let Err(reason) = check_retry_engine(original, audio_cpp_music::ENGINE) {
                return (StatusCode::CONFLICT, Json(failed_request_job(request, audio_cpp_music::ENGINE.into(), reason)));
            }
            return audio_cpp_music::submit(state, request, model, attempt).await;
        }
        MusicDestination::OpenRouter(model) => {
            if let Some(original) = retry_engine {
                let reason = format!("The saved job used {original}, but it cannot resume with the current engine (openrouter).");
                return (StatusCode::CONFLICT, Json(failed_request_job(request, "openrouter".into(), reason)));
            }
            return create_openrouter_music_job(state, request, model).await;
        }
        MusicDestination::Native { engine, model } => {
            if retry_engine.is_some_and(|old| old != engine) {
                let reason = format!("Cannot dispatch the saved request to native engine {engine}.");
                return (StatusCode::CONFLICT, Json(failed_request_job(request, engine, reason)));
            }
            return match engine.as_str() {
                "acestep-cpp" => native_ace_jobs::submit(state, request, model, attempt).await,
                hotstep_cover::ENGINE if model == hotstep_sa3::PROFILE => hotstep_sa3::submit(state, request, attempt).await,
                hotstep_cover::ENGINE if model == hotstep_heartmula::PROFILE => hotstep_heartmula::submit(state, request, attempt).await,
                hotstep_cover::ENGINE if model == hotstep_generation::PROFILE => hotstep_generation::submit(state, request, attempt).await,
                hotstep_cover::ENGINE if model == hotstep_generation::ACE_PROFILE => hotstep_generation::submit_ace(state, request, attempt).await,
                hotstep_cover::ENGINE if model == hotstep_generation::YUE_PROFILE => hotstep_generation::submit_yue(state, request, attempt).await,
                hotstep_cover::ENGINE => hotstep_cover::submit(state, request, model, attempt).await,
                native_minimax::ENGINE_ID => native_music_jobs::submit_minimax(state, request, model, attempt).await,
                _ => (StatusCode::BAD_REQUEST, Json(failed_request_job(request, engine.clone(), format!("Unknown native engine {engine}.")))),
            };
        }
        MusicDestination::Local(engine) => engine,
        MusicDestination::Unconfigured => {
            return (StatusCode::CONFLICT, Json(failed_request_job(request, "unconfigured".into(), "Select a music engine before starting a song.".to_string())));
        }
    };
    if let Some(original) = retry_engine {
        if let Err(reason) = check_retry_engine(original, &engine_id) {
            return (StatusCode::CONFLICT, Json(failed_request_job(request, engine_id, reason)));
        }
    }
    if engine_id != PRIMARY_MUSIC_ENGINE_ID {
        let reason = format!("The configured music engine {engine_id} is unavailable.");
        return (StatusCode::CONFLICT, Json(failed_request_job(request, engine_id, reason)));
    }

    let _using = state.engine_use.read().await;
    if engine_is_paused(&state) {
        return (StatusCode::CONFLICT, Json(failed_request_job(request, engine_id, ENGINE_PAUSED_MESSAGE.to_owned())));
    }
    if let Err(error) = state.ace_runtime.stop().await {
        return (StatusCode::CONFLICT, Json(failed_request_job(request, engine_id, error.to_string())));
    }
    state.minimax.stop().await;
    if state.training.active_run().await.is_some() {
        return (StatusCode::CONFLICT, Json(failed_request_job(request, engine_id, SongError::TrainingOnCard)));
    }
    let backing = match request.backing_song_id.as_deref() {
        Some(id) => match backing_source(&state, id) {
            Ok((original, path)) => {
                let valid_score = request.abc.as_deref().and_then(score::chord_bed::read).is_some();
                let has_words = request.lyrics.lines().any(|line| !line.trim().is_empty() && !line.trim().starts_with('['));
                if !valid_score || !has_words || request.cot.as_deref() == Some("off") || request.semantic_tokens.is_some() || request.cover_of.is_some() {
                    return (StatusCode::BAD_REQUEST, Json(failed_request_job(request, engine_id, "Select a Chord bed and enter lyrics so YuE2 can compose a new melody for this backing.")));
                }
                if request.transpose.unwrap_or_default() != 0 || request.rvc_after.is_some() {
                    return (StatusCode::BAD_REQUEST, Json(failed_request_job(request, engine_id, "A backing mix keeps the original key and cannot run voice conversion after mixing.")));
                }
                let Some(duration) = audio_pcm::duration_seconds(&path) else {
                    return (StatusCode::BAD_REQUEST, Json(failed_request_job(request, engine_id, "The backing track has no readable duration.")));
                };
                request.vocals_only = true;
                request.output_format = Some("wav32".into());
                request.fade_in = None;
                request.fade_out = None;
                request.duration_seconds = Some(duration);
                Some(original)
            }
            Err(reason) => return (StatusCode::BAD_REQUEST, Json(failed_request_job(request, engine_id, reason))),
        },
        None => None,
    };
    if request.vocals_only {
        let config = state.separation_config.read().await.clone();
        let ready = match config.engine {
            separation::Engine::Htdemucs => {
                if let Err(error) = separation_build(config.runtime) {
                    return (StatusCode::BAD_REQUEST, Json(failed_request_job(request, engine_id, SongError::SeparatorUnavailable(format!("{error:#}")))));
                }
                htdemucs_installed(&state, config.runtime)
            }
            separation::Engine::Roformer => state.separator.roformer_installed(roformer_on_card(&state, config.runtime)),
        };
        if !ready {
            return (StatusCode::BAD_REQUEST, Json(failed_request_job(request, engine_id, SongError::VocalsNeedSeparator)));
        }
    }
    // an adapter named without strengths starts where the create page starts it
    let slot_ids: Vec<&str> = music_engine::yue_server::ADAPTER_SLOTS.iter().map(|slot| slot.id).collect();
    for adapter in request.adapters.iter_mut().filter(|adapter| adapter.scales.is_empty()) {
        adapter.scales = state.adapters.starting_scales(&adapter.id, &slot_ids);
    }
    if let Some(missing) = request.adapters.iter().find(|adapter| !state.adapters.exists(&adapter.id)).map(|adapter| adapter.id.clone()) {
        return (StatusCode::BAD_REQUEST, Json(failed_request_job(request, engine_id, SongError::AdapterMissing(missing))));
    }
    if let Err(error) = compatible_training_adapters(&state, &request.adapters).await {
        return (StatusCode::BAD_REQUEST, Json(failed_request_job(request, engine_id, error)));
    }
    let max_batch = track_limit(&state).await;
    // more tracks of this song than the card holds, within Settings: the request makes those and says so
    let asked = request.lm_batch_size.unwrap_or(1);
    let fits = if asked > 1 && asked <= max_batch { tracks_for_card(&state, &request, asked).await } else { asked };
    let tracks_asked = (fits < asked).then_some(asked);
    if tracks_asked.is_some() {
        request.lm_batch_size = Some(fits);
    }
    let mut body = match yue_request_from(&request, max_batch) {
        Ok(value) => value,
        Err(error) => return (StatusCode::BAD_REQUEST, Json(failed_request_job(request, engine_id, error))),
    };
    if let Some(style) = trained_style(&state.adapters, &request) {
        body["style"] = Value::String(style);
    }
    if request.companion_scale.is_none() {
        // a merged fine-tune sings worse through the companion (HOT-Step 01ab3607), so Auto leaves it off there
        let own_model = state.own_backbone.read().await.is_some();
        body["companion_scale"] = Value::from(if own_model { 0.0 } else { companion_default(&state.adapters, &request) });
    }
    // an opening is not the song: its words are laid and timed by the plan written on from it
    let opening = body.get("abc_continue").and_then(Value::as_bool) == Some(true);
    let laid = if opening { None } else { laid_out(&mut body, request.duration_seconds.is_none()) };
    if request.lyric_timing != Some(false) && !opening {
        lyric_schedule(&mut body);
    }
    let derived = match (backing, request.cover_of.clone()) {
        (Some(original), _) => Some(derivation(&original, "backing_vocals", Value::Null)),
        (_, Some(id)) => match cover_source(&state.library, &id, attempt > 0) {
            Ok(original) => Some(derivation(&original, "cover", serde_json::json!({ "cot": request.cot, "style": request.style }))),
            Err((status, reason)) => return (status, Json(failed_request_job(request, engine_id, reason))),
        },
        _ => None,
    };
    let stored_request = serde_json::to_value(&request).unwrap_or(Value::Null);
    match state.music_server.submit(engine_submission(&body)).await {
        Ok(remote) => {
            let job = MusicJob {
                derived,
                id: remote.id,
                client_ref: request.client_ref.clone(),
                submitted_at: unix_millis(),
                engine_id,
                cover_prompt: request.cover_prompt.clone(),
                title: Some(titled(&request, &state.adapters)),
                status: MusicJobStatus::Queued,
                dispatch: MusicJobDispatch::Local,
                phase: MusicJobPhase::Queued,
                style: request.style,
                lyrics: request.lyrics,
                duration_seconds: request.duration_seconds.unwrap_or_default(),
                generation_settings: body,
                song: None,
                songs: vec![],
                message: "Submitted to yue-server.".into(),
                code: None,
                params: None,
                playlist_id: request.playlist_id.clone(),
                laid,
                card_memory_short: false,
                tracks_asked,
            };
            state.jobs.write().await.insert(job.id.clone(), job.clone());
            let running = state.running_cache_fit.read().await.clone();
            state.job_cache_fits.write().await.insert(job.id.clone(), running);
            // kept at once, so a song the studio is closed on is not lost
            if let Err(error) = state.library.save_music_job(&stored_job(&job, stored_request, attempt)) {
                eprintln!("[ERROR] the song's request could not be kept: {error:#}");
            }
            spawn_job_watcher(state.clone(), job.id.clone());
            (StatusCode::ACCEPTED, Json(job))
        }
        Err(error) => {
            let job = failed_request_job(request, engine_id, SongError::EngineRefused(error.to_string()));
            state.jobs.write().await.insert(job.id.clone(), job.clone());
            (StatusCode::SERVICE_UNAVAILABLE, Json(job))
        }
    }
}

/// Re-renders a track from its semantic stream: the prefix and the codes
/// prefill in one forward, so only the flow-matching side (steps, noise seed,
/// variations, output encoding) can change while the music stays the same.
async fn replay_music_job(
    State(state): State<AppState>,
    Json(request): Json<ReplayMusicJobRequest>,
) -> Result<(StatusCode, Json<MusicJob>), (StatusCode, Json<ApiError>)> {
    submit_replay_job(state, request, 0).await
}

/// Sends a re-render to the engine and keeps it, as a new song is kept.
async fn submit_replay_job(state: AppState, request: ReplayMusicJobRequest, attempt: u32) -> Result<(StatusCode, Json<MusicJob>), (StatusCode, Json<ApiError>)> {
    let mut source_title = None;
    let replay = match (&request.song_id, &request.replay_request) {
        (Some(_), Some(_)) => return Err(api_error(StatusCode::BAD_REQUEST, "Provide either song_id or replay_request, not both.".into())),
        (Some(song_id), None) => {
            let song = state.library.get_song(song_id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
                .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found.".into()))?;
            if attempt == 0 {
                refuse_trashed(&song)?;
            }
            if song.replay_request.as_ref().is_some_and(|value| value.get("signed_engine").is_some()) {
                return Err(api_error(StatusCode::BAD_REQUEST, SIGNED_PACKAGES_GONE.into()));
            }
            if let Some(family) = hotstep_generation::family_for_replay(&song) {
                return hotstep_generation::replay(state, song, request, attempt, family).await;
            }
            match song.engine_id.as_str() {
                ace::ENGINE_ID => return native_ace_jobs::replay(state, song, request, attempt).await,
                native_minimax::ENGINE_ID => return native_music_jobs::replay(state, song, request, attempt).await,
                audio_cpp_music::ENGINE if audio_cpp_music::supports_replay(&song) => {
                    return audio_cpp_music::replay(state, song, request, attempt).await;
                }
                hotstep_cover::ENGINE if song.generation_settings["profile_id"] == hotstep_sa3::PROFILE => return hotstep_sa3::replay(state, song, request, attempt).await,
                PRIMARY_MUSIC_ENGINE_ID => {},
                _ if song.replay_request.is_none() => return Err(api_error(StatusCode::BAD_REQUEST, "This track has no replay request.".into())),
                _ => return Err(api_error(StatusCode::BAD_REQUEST, format!("Re-rendering is unavailable for engine {}.", song.engine_id))),

            }
            source_title = Some(song.title.clone());
            song.replay_request.ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "This track has no replay request: it was not generated by YuE2.".into()))?
        }
        (None, Some(replay)) => replay.clone(),
        (None, None) => return Err(api_error(StatusCode::BAD_REQUEST, "Provide song_id or replay_request.".into())),
    };
    if request.song_id.is_none() && selected_local_music_engine(&*state.configuration.read().await).as_deref() != Some(PRIMARY_MUSIC_ENGINE_ID) {
        return Err(api_error(StatusCode::CONFLICT, "A replay request without a library song requires the local YuE2 engine.".into()));
    }
    let _using = state.engine_use.read().await;
    if engine_is_paused(&state) {
        return Err(api_error(StatusCode::CONFLICT, ENGINE_PAUSED_MESSAGE.into()));
    }
    state.ace_runtime.stop().await.map_err(|error| api_error(StatusCode::CONFLICT, error.to_string()))?;
    state.minimax.stop().await;
    if state.training.active_run().await.is_some() {
        return Err(api_error(StatusCode::CONFLICT, "a training run has the card; re-render once it finishes or is stopped".into()));
    }
    let mut body = prepare_replay_synthesis(replay, &request).map_err(|error| api_error(StatusCode::BAD_REQUEST, error))?;
    let derived = if let Some(id) = body.get("backing_song_id").and_then(Value::as_str) {
        let (source, _) = backing_source(&state, id).map_err(|reason| api_error(StatusCode::BAD_REQUEST, reason))?;
        Some(derivation(&source, "backing_vocals", Value::Null))
    } else { None };
    let continuing = body.get("continue_semantic_tokens").and_then(Value::as_bool) == Some(true);
    // the part composed on keeps to the score the way a new song does
    if continuing {
        lyric_schedule(&mut body);
    }
    let style = body.get("style").and_then(Value::as_str).unwrap_or_default().to_owned();
    let lyrics = body.get("lyrics").and_then(Value::as_str).unwrap_or_default().to_owned();
    let remote = state
        .music_server
        .submit(engine_submission(&body))
        .await
        .map_err(|error| api_error(StatusCode::SERVICE_UNAVAILABLE, format!("the engine refused the job: {error}")))?;
    let title = request.title.clone().filter(|value| !value.trim().is_empty()).or(source_title);
    let mut job = MusicJob {
        derived,
        cover_prompt: None,
        id: remote.id,
        client_ref: request.client_ref.clone(),
        submitted_at: unix_millis(),
        engine_id: PRIMARY_MUSIC_ENGINE_ID.into(),
        title,
        status: MusicJobStatus::Queued,
        dispatch: MusicJobDispatch::Local,
        phase: MusicJobPhase::Queued,
        style,
        lyrics,
        duration_seconds: body.get("duration").and_then(Value::as_f64).unwrap_or_default(),
        generation_settings: body,
        song: None,
        songs: vec![],
        message: if continuing {
            "Submitted a re-render that composes on from the track's last frame.".into()
        } else {
            "Submitted a re-render: the semantic stream is present, so the autoregressive stage is skipped.".into()
        },
        code: None,
        params: None,
        playlist_id: None,
        laid: None,
        card_memory_short: false,
        tracks_asked: None,
    };
    if let Some(song_id) = &request.song_id {
        if let Some(original) = state.library.get_song(song_id).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))? {
            job.derived = Some(derivation(&original, "replay", serde_json::json!({ "steps": request.steps, "seed": request.seed, "synth_batch_size": request.synth_batch_size, "output_format": request.output_format, "mp3_bitrate": request.mp3_bitrate, "extend_seconds": request.extend_seconds })));
        }
    }
    state.jobs.write().await.insert(job.id.clone(), job.clone());
    let running = state.running_cache_fit.read().await.clone();
    state.job_cache_fits.write().await.insert(job.id.clone(), running);
    let stored_request = serde_json::json!({ "replay": serde_json::to_value(&request).unwrap_or(Value::Null) });
    if let Err(error) = state.library.save_music_job(&stored_job(&job, stored_request, attempt)) {
        eprintln!("[ERROR] the re-render's request could not be kept: {error:#}");
    }
    spawn_job_watcher(state.clone(), job.id.clone());
    Ok((StatusCode::ACCEPTED, Json(job)))
}

fn prepare_replay_synthesis(mut replay: Value, overrides: &ReplayMusicJobRequest) -> Result<Value, String> {
    let object = replay.as_object_mut().ok_or("replay_request must be a JSON object")?;
    if object.get("backing_song_id").and_then(Value::as_str).is_some() {
        if overrides.extend_seconds.is_some() || overrides.output_format.as_deref().is_some_and(|format| format != "wav32") {
            return Err("A vocal replay keeps its backing, duration and WAV format.".into());
        }
        object.insert("vocals_only".into(), Value::Bool(true));
        object.insert("output_format".into(), Value::String("wav32".into()));
    }
    let tokens = object.get("semantic_tokens").and_then(Value::as_str).unwrap_or_default().to_owned();
    let tokens = tokens.as_str();
    validate_semantic_tokens(tokens)?;
    if tokens.trim().is_empty() {
        return Err("replay_request has no semantic_tokens; it cannot skip the autoregressive stage".into());
    }
    // the stream follows the score as it is; a replay never writes it again
    object.remove("abc_continue");
    if let Some(steps) = overrides.steps {
        if steps < 1 { return Err("steps must be at least 1".into()); }
        object.insert("steps".into(), Value::from(steps));
    }
    if let Some(seed) = overrides.seed { object.insert("seed".into(), Value::from(seed)); }
    if let Some(solver) = &overrides.solver {
        validate_solver(solver)?;
        object.insert("solver".into(), Value::from(solver.as_str()));
    }
    if let Some(variations) = overrides.synth_batch_size {
        if !(1..=9).contains(&variations) { return Err("synth_batch_size must be between 1 and 9".into()); }
        object.insert("synth_batch_size".into(), Value::from(variations));
    }
    if let Some(format) = &overrides.output_format {
        validate_output_format(format)?;
        object.insert("output_format".into(), Value::String(format.clone()));
    }
    if let Some(bitrate) = overrides.mp3_bitrate {
        validate_mp3_bitrate(bitrate)?;
        object.insert("mp3_bitrate".into(), Value::from(bitrate));
    }
    if let Some(extra) = overrides.extend_seconds {
        if !extra.is_finite() || extra <= 0.0 {
            return Err("extend_seconds must be a positive number of seconds".into());
        }
        let frames = tokens.split(',').filter(|token| !token.trim().is_empty()).count();
        let total = frames as f64 / SEMANTIC_FRAMES_PER_SECOND + extra;
        if total > LONGEST_SONG_SECONDS {
            return Err(format!("the song would last {total:.0} seconds; songs go up to {LONGEST_SONG_SECONDS:.0}"));
        }
        // A stream that ended on its own needs more score before continuing.
        // A marked truncation can stop below the requested budget when the
        // engine ran out of context, so there can still be score left to sing.
        let truncated = object.remove("truncated").and_then(|value| value.as_bool()) == Some(true);
        let asked = object.get("duration").and_then(Value::as_f64).unwrap_or(CHECKPOINT_SONG_SECONDS);
        let ceiling = object.get("semantic_sampling").and_then(|sampling| sampling.get("max_tokens")).and_then(Value::as_u64).unwrap_or((CHECKPOINT_SONG_SECONDS * SEMANTIC_FRAMES_PER_SECOND) as u64);
        let budget = ((asked * SEMANTIC_FRAMES_PER_SECOND).floor() as u64).min(ceiling);
        let scored = object.get("abc").and_then(Value::as_str).is_some_and(|abc| !abc.trim().is_empty()) && object.get("cot").and_then(Value::as_str) != Some("off");
        if scored && !truncated && (frames as u64) < budget {
            let abc = object.get("abc").and_then(Value::as_str).unwrap_or_default().trim_end().to_owned();
            if let Some(label) = score::sections::reprise(&abc) {
                object.insert("abc".into(), Value::String(format!("{abc}\n% {label}\n")));
            }
            object.insert("abc_continue".into(), Value::Bool(true));
        }
        object.insert("continue_semantic_tokens".into(), Value::Bool(true));
        object.insert("duration".into(), Value::from(total));
        let budget = (total * SEMANTIC_FRAMES_PER_SECOND).ceil() as u64;
        let sampling = object.entry("semantic_sampling").or_insert_with(|| serde_json::json!({}));
        if !sampling.is_object() {
            *sampling = serde_json::json!({});
        }
        if total > CHECKPOINT_SONG_SECONDS {
            sampling["max_tokens"] = Value::from(budget);
        }
        // The carried stream already ends where the model chose to stop, so it
        // would stop again at once; the end is held off until most of the
        // seconds asked for are composed, and the last quarter may end freely.
        sampling["min_tokens"] = Value::from(frames as u64 + (extra * SEMANTIC_FRAMES_PER_SECOND * 0.75).floor() as u64);
    }
    // A replay is one song by construction; the engine ignores the counter
    // but the stored provenance should not claim a batch.
    object.insert("lm_batch_size".into(), Value::from(1));
    Ok(replay)
}

/// Covers and karaoke timings follow every finished track, local or cloud. A
/// track the cloud drew no cover for wears the look's placeholder.
fn after_import(state: &AppState, song_id: &str) {
    let (cover_state, cover_song) = (state.clone(), song_id.to_owned());
    let (timing_state, timing_song) = (state.clone(), song_id.to_owned());
    tokio::spawn(async move {
        draw_cover_for(cover_state.clone(), cover_song.clone()).await;
        if let Err(error) = pin_placeholder(&cover_state, &cover_song).await {
            eprintln!("[ERROR] no placeholder cover for {cover_song}: {error:#}");
        }
    });
    tokio::spawn(async move { time_lyrics_for(timing_state, timing_song).await });
}

/// The jobs still in flight, oldest first, so a reloaded window can show them.
/// Jobs that ended without a song, stopped or failed, newest first. They stay
/// in the window, across restarts, until the person removes them.
async fn list_ended_music_jobs(State(state): State<AppState>) -> Json<Vec<MusicJob>> {
    let mut ended: Vec<MusicJob> = state
        .jobs
        .read()
        .await
        .values()
        .filter(|job| matches!(job.status, MusicJobStatus::Failed | MusicJobStatus::Cancelled))
        .cloned()
        .collect();
    ended.sort_by(|a, b| b.submitted_at.cmp(&a.submitted_at));
    Json(ended)
}

/// Removes a stopped or failed job for good; a running one is stopped first.
async fn dismiss_music_job(State(state): State<AppState>, Path(job_id): Path<String>) -> Result<StatusCode, (StatusCode, Json<ApiError>)> {
    {
        let mut jobs = state.jobs.write().await;
        match jobs.get(&job_id).map(|job| matches!(job.status, MusicJobStatus::Failed | MusicJobStatus::Cancelled)) {
            None => return Err(api_error(StatusCode::NOT_FOUND, "Music job was not found.".into())),
            Some(false) => return Err(api_error(StatusCode::CONFLICT, "The job is still running; stop it first.".into())),
            Some(true) => {
                jobs.remove(&job_id);
            }
        }
    }
    if let Err(error) = state.library.forget_music_job(&job_id) {
        eprintln!("[ERROR] the job could not be removed from the library: {error:#}");
    }
    mcp::announce("jobs");
    Ok(StatusCode::NO_CONTENT)
}

/// The adapters' score-half strengths brought to a sum of 1.0, each in its share: one LoRA goes to 1.0, two at 1.0
/// each to 0.5 each. The sound half is left as it was. False when no adapter has a strength on the score half.
fn score_half_at_one(adapters: &mut [AdapterUse]) -> bool {
    let sum: f64 = adapters.iter().filter_map(|adapter| adapter.scales.get("ar")).filter(|scale| **scale > 0.0).sum();
    if sum <= 0.0 {
        return false;
    }
    for scale in adapters.iter_mut().filter_map(|adapter| adapter.scales.get_mut("ar")).filter(|scale| **scale > 0.0) {
        *scale = (*scale / sum * 100.0).round() / 100.0;
    }
    true
}

/// POST /v1/music/jobs/{job_id}/score-strength - a song whose score could not be written made again with its LoRA at
/// 1.0 on the score half, as the error's button offers: only this request changes, the form keeps its strengths.
async fn make_again_at_score_strength(State(state): State<AppState>, Path(job_id): Path<String>) -> Result<(StatusCode, Json<MusicJob>), (StatusCode, Json<ApiError>)> {
    let stored = state
        .library
        .music_job(&job_id)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Music job was not found.".into()))?;
    let mut request: CreateMusicJobRequest = serde_json::from_value(stored.request)
        .map_err(|error| api_error(StatusCode::CONFLICT, format!("this job's request cannot be made again: {error}")))?;
    if !score_half_at_one(&mut request.adapters) {
        return Err(api_error(StatusCode::CONFLICT, "this song had no LoRA on the score half".into()));
    }
    request.client_ref = None;
    Ok(submit_music_job(state, request, 0, None).await)
}

/// POST /v1/music/jobs/{job_id}/again - a song the card computed something other than sound on, made again with the
/// same request, as the error's button offers.
async fn make_again(State(state): State<AppState>, Path(job_id): Path<String>) -> Result<(StatusCode, Json<MusicJob>), (StatusCode, Json<ApiError>)> {
    let stored = state
        .library
        .music_job(&job_id)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Music job was not found.".into()))?;
    let mut request: CreateMusicJobRequest = serde_json::from_value(stored.request)
        .map_err(|error| api_error(StatusCode::CONFLICT, format!("this job's request cannot be made again: {error}")))?;
    request.client_ref = None;
    Ok(submit_music_job(state, request, 0, None).await)
}

async fn list_active_music_jobs(State(state): State<AppState>) -> Json<Vec<MusicJob>> {
    let mut active: Vec<MusicJob> = state
        .jobs
        .read()
        .await
        .values()
        .filter(|job| matches!(job.status, MusicJobStatus::Queued | MusicJobStatus::Running))
        .cloned()
        .collect();
    // the engine's ids are random, so the order is when each came in
    active.sort_by_key(|job| job.submitted_at);
    Json(active)
}

async fn music_job_status(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> Result<Json<MusicJob>, (StatusCode, Json<ApiError>)> {
    state
        .jobs
        .read()
        .await
        .get(&job_id)
        .cloned()
        .map(Json)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Music job was not found.".into()))
}

#[derive(Debug, Deserialize)]
struct ComfyExportQuery {
    /// Strength of the planner half, folded into the file; 1 when left out.
    ar: Option<f32>,
    /// Strength of the sound half.
    nar: Option<f32>,
}

/// A trained adapter as one LoRA file for ComfyUI's native YuE2, served for
/// the page to save where the user says.
async fn export_adapter_comfyui(
    State(state): State<AppState>,
    Path(id): Path<String>,
    axum::extract::Query(query): axum::extract::Query<ComfyExportQuery>,
) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    let work = tempfile::tempdir().map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    let out = work.path().join("comfyui.safetensors");
    export_comfyui_to(&state, &id, query.ar, query.nar, out.clone()).await?;
    let exported = std::fs::read(&out).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(axum::response::Response::builder()
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, exported.len())
        .body(axum::body::Body::from(exported))
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?)
}

/// Writes an installed adapter as one ComfyUI file at `out`; returns its size.
async fn export_comfyui_to(state: &AppState, id: &str, ar: Option<f32>, nar: Option<f32>, out: PathBuf) -> Result<u64, (StatusCode, Json<ApiError>)> {
    if !state.adapters.exists(id) || id.contains(['/', '\\']) || id.contains("..") {
        return Err(api_error(StatusCode::NOT_FOUND, format!("no adapter {id}")));
    }
    let folder = state.adapters.root().join(id);
    let meta: Value = std::fs::read(folder.join("adapter.json")).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or(Value::Null);
    let name = meta.get("name").and_then(Value::as_str).unwrap_or(id).to_string();
    let trigger = meta.get("trigger").and_then(Value::as_str).map(str::to_string);
    let (ar_strength, nar_strength) = (ar.unwrap_or(1.0), nar.unwrap_or(1.0));
    tokio::task::spawn_blocking(move || -> anyhow::Result<u64> {
        let (mut ar, mut nar) = (None, None);
        for entry in std::fs::read_dir(&folder)? {
            let path = entry?.path();
            if path.extension().and_then(|extension| extension.to_str()) != Some("safetensors") {
                continue;
            }
            match comfy_export::yue2_half(&path)? {
                Some(true) => nar = Some(path),
                Some(false) => ar = Some(path),
                None => {}
            }
        }
        if ar.is_none() && nar.is_none() {
            anyhow::bail!("this adapter is not in the studio's own format, so there is nothing to convert: a LoRA downloaded for ComfyUI loads there as it is");
        }
        comfy_export::export_yue2(ar.as_deref(), nar.as_deref(), ar_strength, nar_strength, &out, &name, trigger.as_deref())?;
        Ok(std::fs::metadata(&out)?.len())
    })
    .await
    .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
    .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))
}

#[derive(Debug, Deserialize)]
struct ComfySaveRequest {
    /// Where the file goes, a full path ending in .safetensors.
    path: String,
    ar: Option<f32>,
    nar: Option<f32>,
}

/// The ComfyUI file written where an agent says, for it has no Save dialog.
/// A file already there is refused, not replaced: the path could name a model.
async fn save_adapter_comfyui(State(state): State<AppState>, Path(id): Path<String>, Json(request): Json<ComfySaveRequest>) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let target = PathBuf::from(request.path.trim());
    if !target.is_absolute() || target.extension().and_then(|extension| extension.to_str()) != Some("safetensors") {
        return Err(api_error(StatusCode::BAD_REQUEST, "path must be a full path ending in .safetensors".into()));
    }
    if target.exists() {
        return Err(api_error(StatusCode::CONFLICT, format!("{} already exists; give a new file name", target.display())));
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("create {}: {error}", parent.display())))?;
    }
    // written beside it and renamed once whole, so a failed export leaves no half file
    let partial = target.with_extension("safetensors.part");
    let bytes = match export_comfyui_to(&state, &id, request.ar, request.nar, partial.clone()).await {
        Ok(bytes) => bytes,
        Err(error) => {
            let _ = std::fs::remove_file(&partial);
            return Err(error);
        }
    };
    std::fs::rename(&partial, &target).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("rename to {}: {error}", target.display())))?;
    Ok(Json(serde_json::json!({ "path": target.display().to_string(), "bytes": bytes })))
}

/// Songs appended to a playlist, each once.
fn add_to_playlist(library: &library::Library, playlist_id: &str, songs: impl Iterator<Item = String>) -> anyhow::Result<()> {
    let playlist = library.get_playlist(playlist_id)?.with_context(|| format!("no playlist {playlist_id}"))?;
    let mut song_ids = playlist.song_ids;
    for song in songs {
        if !song_ids.contains(&song) {
            song_ids.push(song);
        }
    }
    library.update_playlist(playlist_id, library::PlaylistInput { name: playlist.name, description: playlist.description, song_ids })?;
    Ok(())
}

/// Says once on a song, in the engine log and on its card, that the card's memory is full and the driver lends the
/// engine the computer's own memory: the song goes on many times slower instead of failing.
#[cfg(windows)]
async fn watch_card_memory(state: AppState, job_id: String) {
    let mut every = tokio::time::interval(std::time::Duration::from_secs(15));
    loop {
        every.tick().await;
        let running = state.engine.try_lock().ok().and_then(|engine| {
            let engine = engine.as_ref()?;
            Some((engine.pid()?, engine.config().options.cuda_visible_device.clone()?))
        });
        let Some((pid, uuid)) = running else { continue };
        let reading = tokio::task::spawn_blocking(move || {
            let usage = query_nvidia_gpu(Some(&uuid), "memory.used,memory.total").ok()?;
            let (used, total) = usage.trim().split_once(',')?;
            Some((gpu_memory::shared_usage(pid)?, used.trim().parse::<u64>().ok()?, total.trim().parse::<u64>().ok()?))
        })
        .await
        .ok()
        .flatten();
        let Some((shared, used, total)) = reading else { continue };
        if gpu_memory::spilling(shared, used, total) {
            music_engine::yue_server::note_in_log(&format!(
                "the card's memory is full ({used} of {total} MiB) and the driver lends the engine {} MiB of the computer's memory: the song goes many times slower; fewer tracks, a smaller set or a shorter song fit the card",
                shared / (1024 * 1024)
            ));
            if let Some(job) = state.jobs.write().await.get_mut(&job_id) {
                job.card_memory_short = true;
            }
            return;
        }
    }
}

/// Follows one engine job to its end and imports what it made.
///
/// The service owns this, not the window: a track finished while the
/// interface was reloading, closed or on another page still lands in the
/// library, and only one task ever imports a result.
fn spawn_job_watcher(state: AppState, job_id: String) {
    tokio::spawn(async move {
        // the parts as they were when the song started: the person may switch sets while it is made
        let parts_at_start = state.selected_component_ids.read().await.clone().unwrap_or_default();
        let mut started = None;
        // the hub holds its asks back while a song is made
        if let Some(hub) = &state.hub {
            hub.task_running(true);
        }
        #[cfg(windows)]
        let memory = tokio::spawn(watch_card_memory(state.clone(), job_id.clone()));
        follow_job(&state, &job_id, &mut started).await;
        #[cfg(windows)]
        memory.abort();
        if let Some(hub) = &state.hub {
            hub.task_running(false);
        }
        // a velocity that came out not a number is computed again by the engine: how often, to see it after release
        let retries = velocity_retries(&music_engine::yue_server::startup_log_tail(JOB_LOG_LINES), &job_id);
        if retries > 0 {
            eprintln!("[studio] song {job_id}: the acoustic stage computed a velocity again {retries} times after values that were not numbers");
            if let Some(hub) = &state.hub {
                hub.count("nar_velocity_retry", retries as u64);
            }
        }
        // a song made again after the card ran out of memory that runs out again says both times
        if let Some(step) = state.memory_retries.read().await.get(&job_id).copied() {
            if let Some(job) = state.jobs.write().await.get_mut(&job_id).filter(|job| job.code == Some("lost_vram")) {
                job.fail(SongError::LostVramRetried(step));
            }
        }
        let shared = another_job_under_way(&state, &job_id).await;
        let work = started.flatten().filter(|_| !shared).map(|at| at.elapsed());
        *state.engine_idle_since.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(std::time::Instant::now());
        // however it ended, it is no longer one the studio's closing could cut off
        let ended = state.jobs.read().await.get(&job_id).map(|job| {
            let profiles: Vec<String> = job.songs.iter().filter_map(|made| made.song.profile_id.clone()).collect();
            (job_status_name(&job.status), job.message.clone(), job.songs.len(), profiles, songs_seconds(&job.songs))
        });
        if let Some(hub) = &state.hub {
            let hub = hub.for_scheduled_report();
            match ended.as_ref() {
                Some(("completed", _, songs, profiles, seconds)) if *songs > 0 => {
                    hub.count("songs", *songs as u64);
                    hub.count("song_done", 1);
                    // a set put together by hand has no name: its parts say what it was
                    let set = profiles.first().cloned();
                    let parts = match &set {
                        Some(id) => model_manager::profile_components(id),
                        None => parts_at_start.clone(),
                    };
                    if let Some(work) = work {
                        hub.worked_on("song", set.as_deref(), *seconds, work);
                    }
                    for profile in profiles {
                        hub.used_model(profile);
                    }
                    hub.used_models(set.as_deref(), &parts, *songs as u64);
                }
                Some(("failed", message, ..)) => {
                    hub.count("song_failed", 1);
                    hub.failed("song", message);
                }
                Some(("cancelled", ..)) => hub.count("song_cancelled", 1),
                _ => {}
            }
        }
        if let Some((status, message, ..)) = ended {
            // a song that reached the library needs no record of its request any more
            let kept = if status == "completed" { state.library.forget_music_job(&job_id) } else { state.library.set_music_job_status(&job_id, status, &message) };
            if let Err(error) = kept {
                eprintln!("[ERROR] the song's state could not be kept: {error:#}");
            }
        }
        retry_within_context(&state, &job_id).await;
        retry_after_memory(&state, &job_id).await;
        state.job_cache_fits.write().await.remove(&job_id);
    });
}

fn memory_retry_step(lost_vram: bool, already_retried: bool, card_busy: bool, set_by_hand: bool, ran_with: u32, fitted_now: u32) -> Option<MemoryRetry> {
    if !lost_vram || already_retried || card_busy || set_by_hand {
        return None;
    }
    let step = EngineOptions::memory_step_below(ran_with)?;
    Some(if fitted_now <= step { MemoryRetry { max_seq: fitted_now, lower: false } } else { MemoryRetry { max_seq: step, lower: true } })
}

/// How a lost song is made again: with this KV cache, and whether the engine has to step down to it first (a song
/// lost together with another finds the cache already stepped).
#[derive(Debug, PartialEq, Eq)]
struct MemoryRetry {
    max_seq: u32,
    lower: bool,
}

/// The seconds a song can still be carried on by when `extra` were refused: the refusal names the seconds the KV cache
/// holds (`can_last`) and the least it was asked to hold (`asked`: the song so far and three quarters of `extra`).
/// `None` when less than two seconds fit.
fn extension_that_fits(extra: f64, asked: f64, can_last: f64) -> Option<f64> {
    let so_far = asked - extra * 0.75;
    let fits = (can_last - 1.0 - so_far).floor();
    (fits >= 2.0 && fits < extra).then_some(fits)
}

/// A song carried on further than the KV cache holds is carried on as far as it does: the engine refuses a minimum it
/// cannot reach (`context_short`), and the song is asked for again with the seconds its refusal left room for.
async fn retry_within_context(state: &AppState, job_id: &str) {
    let refusal = state.jobs.read().await.get(job_id).filter(|job| matches!(job.status, MusicJobStatus::Failed) && job.code == Some("context_short")).and_then(|job| {
        let params = job.params.as_ref()?;
        Some((params.get("can_last")?.as_f64()?, params.get("asked")?.as_f64()?))
    });
    let Some((can_last, asked)) = refusal else { return };
    let Ok(Some(stored)) = state.library.music_job(job_id) else { return };
    let Some(mut request) = stored.request.get("replay").and_then(|replay| serde_json::from_value::<ReplayMusicJobRequest>(replay.clone()).ok()) else { return };
    let Some(extra) = request.extend_seconds else { return };
    let Some(fits) = extension_that_fits(extra, asked, can_last) else { return };
    request.extend_seconds = Some(fits);
    let Ok((_, Json(again))) = submit_replay_job(state.clone(), request, stored.attempt).await else { return };
    music_engine::yue_server::note_in_log(&format!("the song is carried on by {fits:.0} s where {extra:.0} s were asked for: the KV cache holds no more (job {})", again.id));
    // the refused attempt gives way to the one made again
    state.jobs.write().await.remove(job_id);
    state.job_cache_fits.write().await.remove(job_id);
    if let Err(error) = state.library.forget_music_job(job_id) {
        eprintln!("[ERROR] the refused attempt could not be forgotten: {error:#}");
    }
}

async fn retry_after_memory(state: &AppState, job_id: &str) {
    let lost_vram = state.jobs.read().await.get(job_id).is_some_and(|job| matches!(job.status, MusicJobStatus::Failed) && job.code == Some("lost_vram"));
    if !lost_vram {
        return;
    }
    // songs lost together with this one decide after it, against the cache it fitted
    let decided = state.memory_retry_lock.lock().await;
    let already_retried = state.memory_retries.read().await.contains_key(job_id);
    let karaoke_running = state.activity.read().await.iter().any(|activity| activity.kind == "karaoke" && activity.state == "running");
    let midi_running = state.midi_run.read().await.as_ref().is_some_and(|run| !run.done);
    let card_busy = state.training.active_run().await.is_some()
        || state.separation_run.read().await.as_ref().is_some_and(|run| !run.done)
        || midi_running
        || karaoke_running;
    let options = state.engine_options.read().await.clone();
    let Ok(models) = selected_engine_models(state).await else { return };
    let job_cache = state.job_cache_fits.read().await.get(job_id).cloned();
    let ran_with = job_cache.as_ref().map_or(MODEL_CONTEXT, |fit| fit.max_seq);
    let key = job_cache.and_then(|fit| fit.key).or_else(|| options.fitted_key(&models.backbone));
    let fitted_now = key.as_ref().and_then(|key| options.fitted_max_seq.get(key).copied()).unwrap_or(MODEL_CONTEXT);
    let Some(retry) = memory_retry_step(lost_vram, already_retried, card_busy, options.max_seq.is_some(), ran_with, fitted_now) else { return };
    let stored = match state.library.music_job(job_id) {
        Ok(Some(stored)) => stored,
        Ok(None) => return,
        Err(error) => {
            eprintln!("[ERROR] the song lost to the card's memory could not be read to make it again: {error:#}");
            return;
        }
    };
    if retry.lower {
        let Some(key) = key else { return };
        state.engine_options.write().await.fitted_max_seq.insert(key, retry.max_seq);
        if let Err(error) = persist_studio_settings(state).await {
            eprintln!("[ERROR] the KV cache fitted to this card could not be kept: {error}");
        }
        let _restart = state.engine_use.write().await;
        if let Err(error) = restart_engine(state).await {
            eprintln!("[ERROR] the engine did not start again with a {} KV cache: {error}", retry.max_seq);
            return;
        }
    }
    drop(decided);
    let again = if let Some(replay) = stored.request.get("replay") {
        match serde_json::from_value::<ReplayMusicJobRequest>(replay.clone()) {
            Ok(request) => submit_replay_job(state.clone(), request, stored.attempt).await.ok().map(|(_, Json(job))| job.id),
            Err(error) => {
                eprintln!("[ERROR] the request of the song lost to the card's memory could not be read: {error}");
                None
            }
        }
    } else {
        match serde_json::from_value::<CreateMusicJobRequest>(stored.request.clone()) {
            Ok(request) => {
                let (status, Json(job)) = submit_music_job(state.clone(), request, stored.attempt, Some(&stored.engine_id)).await;
                (status == StatusCode::ACCEPTED).then_some(job.id)
            }
            Err(error) => {
                eprintln!("[ERROR] the request of the song lost to the card's memory could not be read: {error}");
                None
            }
        }
    };
    let Some(again) = again else { return };
    state.memory_retries.write().await.insert(again.clone(), retry.max_seq);
    // tracks the lost attempt handed over while it ran stay in the library; the attempt made again leaves them out
    let handed = state.jobs.read().await.get(job_id).map_or(0, |job| job.songs.len());
    let kept = state.tracks_kept.write().await.remove(job_id).unwrap_or(0) + handed;
    if kept > 0 {
        state.tracks_kept.write().await.insert(again.clone(), kept);
    }
    if let Some(hub) = &state.hub {
        hub.count("song_memory_retry", 1);
    }
    let line = library::JournalEntry {
        id: 0,
        at: String::new(),
        source: "service".into(),
        tone: "warning".into(),
        verb: "memory_retry".into(),
        kind: String::new(),
        target: stored.title.clone().unwrap_or_default(),
        text: retry.max_seq.to_string(),
    };
    if let Err(error) = state.library.note_journal(&line) {
        eprintln!("[ERROR] the journal did not take the retry: {error:#}");
    }
    // the lost attempt gives way to the one made again
    state.jobs.write().await.remove(job_id);
    state.job_cache_fits.write().await.remove(job_id);
    if let Err(error) = state.library.forget_music_job(job_id) {
        eprintln!("[ERROR] the lost attempt could not be forgotten: {error:#}");
    }
}

/// `started` is when the engine took the job, and stays `Some(None)` for a job that started while another was under
/// way: that one's time includes waiting its turn, so it is not one to measure the card by.
async fn follow_job(state: &AppState, job_id: &str, started: &mut Option<Option<std::time::Instant>>) {
    let (state, job_id) = (state.clone(), job_id.to_string());
    {
        let mut unreachable = 0u32;
        // the tracks taken into the library while the job still runs
        let mut early: Vec<CompletedSong> = Vec::new();
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(1000)).await;
            let Some(existing) = state.jobs.read().await.get(&job_id).cloned() else { return };
            if matches!(existing.status, MusicJobStatus::Completed | MusicJobStatus::Failed | MusicJobStatus::Cancelled) {
                return;
            }
            let remote = match state.music_server.job(&job_id).await {
                Ok(remote) => {
                    unreachable = 0;
                    remote
                }
                Err(error) => {
                    // The engine restarting drops its job table; a few missed
                    // polls are a restart, a minute of them is a lost job. A
                    // job the engine answers it does not know was lost with
                    // the process that had it, and the log of that process
                    // says why.
                    let forgotten = engine_http_status(&error) == Some(StatusCode::NOT_FOUND);
                    unreachable += 1;
                    if forgotten || unreachable >= 60 {
                        if let Some(job) = state.jobs.write().await.get_mut(&job_id) {
                            let reason = if forgotten { lost_job_reason(&previous_run_log()) } else { SongError::EngineUnreachable(error.to_string()) };
                            // the person's own restart stopped it: a stopped song, not a failed one
                            let stopped = matches!(reason, SongError::LostRestarted);
                            job.fail(reason);
                            if stopped {
                                job.status = MusicJobStatus::Cancelled;
                                job.phase = MusicJobPhase::Cancelled;
                            }
                        }
                        return;
                    }
                    continue;
                }
            };
            if remote.status == "running" && started.is_none() {
                *started = Some((!another_job_under_way(&state, &job_id).await).then(std::time::Instant::now));
            }
            // a job of several tracks hands each one over as it is finished, so the first is heard while the rest are made
            let asked = tracks_asked(&existing.generation_settings);
            let kept = state.tracks_kept.read().await.get(&job_id).copied().unwrap_or(0);
            if remote.status == "running" && asked > 1 && remote.tracks_ready > kept + early.len() {
                match import_ready_track(&state, &existing, &job_id, kept + early.len(), asked).await {
                    Ok(songs) => {
                        if let Some(playlist) = existing.playlist_id.as_deref() {
                            if let Err(error) = add_to_playlist(&state.library, playlist, songs.iter().map(|song| song.id.clone())) {
                                studio_log!("[ERROR] a finished track of job {job_id} could not be added to the playlist: {error:#}");
                            }
                        }
                        early.extend(songs);
                        if let Some(job) = state.jobs.write().await.get_mut(&job_id).filter(|job| !matches!(job.status, MusicJobStatus::Cancelled)) {
                            job.song = early.first().cloned();
                            job.songs = early.clone();
                        }
                    }
                    // the track stays with the engine and is taken with the rest when the job ends, where a failure is the job's
                    Err(error) => studio_log!("[ERROR] a finished track of job {job_id} was not taken while the job runs: {error:#}"),
                }
            }
            if remote.status == "done" {
                let imported = import_completed_result(&state, &existing, &job_id, kept + early.len()).await;
                state.tracks_kept.write().await.remove(&job_id);
                let mut jobs = state.jobs.write().await;
                let Some(job) = jobs.get_mut(&job_id) else { return };
                if matches!(job.status, MusicJobStatus::Cancelled) { return; }
                match imported {
                    Ok(rest) => {
                        job.status = MusicJobStatus::Completed;
                        job.phase = MusicJobPhase::Completed;
                        job.message = "The engine finished this job and its tracks were imported into the library.".into();
                        if let Some(playlist) = existing.playlist_id.as_deref() {
                            if let Err(error) = add_to_playlist(&state.library, playlist, rest.iter().map(|song| song.id.clone())) {
                                job.message = format!("{} They could not be added to the playlist: {error:#}", job.message);
                            }
                        }
                        let songs: Vec<CompletedSong> = early.iter().cloned().chain(rest).collect();
                        job.song = songs.first().cloned();
                        job.songs = songs;
                    }
                    Err(error) => job.fail(SongError::ImportFailed(error.to_string())),
                }
                return;
            }
            // a stop asked for while the engine was being polled stays a stop
            let failure = (remote.status == "failed").then(|| engine_failure_reason(&job_id)).flatten();
            if let Some(job) = state.jobs.write().await.get_mut(&job_id).filter(|job| !matches!(job.status, MusicJobStatus::Cancelled)) {
                apply_remote_status(job, &remote.status, failure);
            }
        }
    }
}

/// Whether another song is queued or being made besides this one.
async fn another_job_under_way(state: &AppState, job_id: &str) -> bool {
    state.jobs.read().await.iter().any(|(id, job)| id != job_id && matches!(job.status, MusicJobStatus::Queued | MusicJobStatus::Running))
}

/// The length of the songs a job made, as the library measured them.
fn songs_seconds(songs: &[CompletedSong]) -> f64 {
    songs.iter().filter_map(|made| made.song.metadata.get("duration_seconds").and_then(Value::as_f64)).sum()
}

/// The tracks a request asks for: its songs times the variations of each.
fn tracks_asked(settings: &Value) -> usize {
    let of = |key: &str| settings.get(key).and_then(Value::as_u64).unwrap_or(1).max(1) as usize;
    of("lm_batch_size") * of("synth_batch_size")
}

/// The finished job's tracks into the library, past the first `taken` that went there while it ran.
async fn import_completed_result(state: &AppState, job: &MusicJob, job_id: &str, taken: usize) -> anyhow::Result<Vec<CompletedSong>> {
    let result = state.music_server.result(job_id).await?;
    let tracks = engine_result::parse_multipart_result(&result.content_type, &result.body)?;
    let count = tracks.len();
    import_tracks(state, job, job_id, tracks.into_iter().enumerate().skip(taken).collect(), count).await
}

/// One finished track of a job that still runs into the library, so it is heard while the rest are made.
async fn import_ready_track(state: &AppState, job: &MusicJob, job_id: &str, index: usize, count: usize) -> anyhow::Result<Vec<CompletedSong>> {
    let result = state.music_server.result_track(job_id, index).await?;
    let tracks = engine_result::parse_multipart_result(&result.content_type, &result.body)?;
    import_tracks(state, job, job_id, tracks.into_iter().map(|track| (index, track)).collect(), count).await
}

/// `tracks` carry their place among the `count` the job makes, which numbers the titles of more than one.
async fn import_tracks(state: &AppState, job: &MusicJob, job_id: &str, tracks: Vec<(usize, engine_result::ResultTrack)>, count: usize) -> anyhow::Result<Vec<CompletedSong>> {
    // a song of the person's own model counts as the set `own`, its file named on the song only
    let own_model = state.own_backbone.read().await.clone();
    let kv_cache = *state.kv_cache_running.read().await;
    let profile_id = if own_model.is_some() { Some("own".to_string()) } else { state.selected_profile_id.read().await.clone() };
    // The engine's defaults fill whatever the request left out, so a stored
    // track records every value it was made with, not only the ones typed.
    let engine_defaults = state.music_server.props().await.ok().and_then(|props| props.get("defaults").cloned());
    let mut imported = Vec::with_capacity(tracks.len());
    for (index, track) in tracks {
        let mut replay = track.replay_request;
        let style = replay.get("style").and_then(Value::as_str).unwrap_or_default().to_owned();
        let lyrics = replay.get("lyrics").and_then(Value::as_str).unwrap_or_default().to_owned();
        let semantic_tokens = replay
            .get("semantic_tokens")
            .filter(|value| value.as_str().is_some_and(|value| !value.is_empty()))
            .context("the engine returned a track without its semantic stream")?
            .clone();
        if job.generation_settings.get("instrumental_only").and_then(Value::as_bool) == Some(true) {
            replay["instrumental_only"] = Value::Bool(true);
        }
        // The replay request is sparse: fields at their default are omitted.
        // Start from what was submitted and let the per-track values - the
        // seeds it consumed, the score it wrote - win over it.
        let mut generation_settings = job.generation_settings.clone();
        match (generation_settings.as_object_mut(), replay.as_object()) {
            (Some(target), Some(source)) => {
                for (key, value) in source {
                    target.insert(key.clone(), value.clone());
                }
            }
            _ => generation_settings = replay.clone(),
        }
        let settings = generation_settings.as_object_mut().context("generation settings are not a JSON object")?;
        if let Some(Value::Object(defaults)) = &engine_defaults {
            for (key, value) in defaults {
                if !settings.contains_key(key) && !matches!(key.as_str(), "semantic_tokens" | "lm_seed" | "seed") {
                    settings.insert(key.clone(), value.clone());
                }
            }
        }
        settings.remove("semantic_tokens");
        // a song carried on keeps the score it was sung from whole, not as an opening
        if job.generation_settings.get("continue_semantic_tokens").and_then(Value::as_bool) == Some(true) {
            settings.remove("abc_continue");
            if let Some(object) = replay.as_object_mut() {
                object.remove("abc_continue");
            }
        }
        if let Some(edit) = job.generation_settings.get("score_edit") {
            if let (Some(abc), Some(words)) = (settings.get("abc").and_then(Value::as_str), edit.get("words").and_then(Value::as_str)) {
                let marked = score::edits::attach(abc, Some(words), edit.get("keep").and_then(Value::as_bool).unwrap_or(false));
                settings.insert("abc".into(), Value::String(marked));
            }
        }
        settings.insert("lm_batch_size".into(), Value::from(1));
        settings.insert("synth_batch_size".into(), Value::from(1));
        if let Some(name) = &own_model {
            settings.insert("own_model".into(), Value::String(name.clone()));
        }
        // the same seed on another type of cache is another song
        if let Some(kv) = kv_cache {
            settings.insert("kv_cache".into(), Value::String(if kv.q8 { "q8" } else { "f16" }.into()));
        }
        let mut extension = engine_result::audio_extension(&track.audio_content_type)?;
        let mut audio = track.audio;
        let vocals_only = job.generation_settings.get("vocals_only").and_then(Value::as_bool) == Some(true);
        let format = output_format(&job.generation_settings).to_string();
        // a track that is not encoded below is checked on its own pass; vocals are checked on the mix
        if extension == "wav" && (vocals_only || format == "wav32") {
            let shared = std::sync::Arc::new(audio);
            let probe = shared.clone();
            let problem = tokio::task::spawn_blocking(move || audio_pcm::output_problem(probe, "wav")).await.context("the output check stopped")??;
            if let Some(problem) = problem {
                anyhow::bail!("The engine returned {problem} instead of a song, so nothing was kept. Make it again; if it repeats, the engine log has the cause.");
            }
            audio = std::sync::Arc::try_unwrap(shared).map_err(|_| anyhow::anyhow!("the engine's track is still held by its check"))?;
        }
        let mut vocals_used_gpu = None;
        if vocals_only {
            let model = state.separator.model_path();
            let config = state.separation_config.read().await.clone();
            let build = separation_build(config.runtime);
            if config.engine == separation::Engine::Htdemucs && !htdemucs_installed(state, config.runtime) {
                anyhow::bail!("HT-Demucs is the chosen separator and is not installed: Settings - Models - Stems");
            }
            let acpp = state.acpp.clone();
            let progress_state = state.clone();
            let progress_id = job_id.to_string();
            let roformer = (config.engine == separation::Engine::Roformer).then(|| (state.separator.clone(), roformer_on_card(state, config.runtime)));
            if let Some((separator, gpu)) = &roformer {
                if !separator.roformer_installed(*gpu) {
                    anyhow::bail!("Mel-Band RoFormer is the chosen separator and is not installed: Settings - Models - Stems");
                }
            }
            {
                let mut jobs = state.jobs.write().await;
                let active = jobs.get_mut(job_id).context("the vocals-only job no longer exists")?;
                if matches!(active.status, MusicJobStatus::Cancelled) { anyhow::bail!("Vocals extraction cancelled"); }
                active.status = MusicJobStatus::Running;
                active.phase = MusicJobPhase::ExtractingVocals;
                active.message = if roformer.is_some() { "Extracting vocals with Mel-Band RoFormer.".into() } else { "Loading the vocals separator.".into() };
            }
            let (voice_audio, used_gpu) = tokio::task::spawn_blocking(move || -> anyhow::Result<(Vec<u8>, bool)> {
                let temporary = tempfile::tempdir()?;
                let input = temporary.path().join(format!("mix.{extension}"));
                std::fs::write(&input, audio)?;
                let samples = audio_pcm::decode_stereo_44k(&input)?;
                if let Some((separator, gpu)) = roformer {
                    let (voice, _) = separator.separate_roformer(&samples, gpu)?;
                    let stereo = audio_post::Stereo { rate: 44_100, left: voice.iter().step_by(2).copied().collect(), right: voice.iter().skip(1).step_by(2).copied().collect() };
                    let output = temporary.path().join("vocals.wav");
                    audio_pcm::write_wav_f32(&output, &stereo)?;
                    return Ok((std::fs::read(output).context("read the extracted vocals")?, gpu));
                }
                {
                    let mut jobs = progress_state.jobs.blocking_write();
                    if let Some(active) = jobs.get_mut(&progress_id) {
                        active.message = "Extracting vocals with HT-Demucs.".into();
                    }
                }
                let cancelled = || progress_state.jobs.blocking_read().get(&progress_id).is_none_or(|active| matches!(active.status, MusicJobStatus::Cancelled));
                let separated = separation::separate_htdemucs(&acpp, &model, &samples, build?, &cancelled)
                    .map_err(|error| if cancelled() { anyhow::anyhow!("Vocals extraction cancelled") } else { error })?;
                let voice = separated.stems.into_iter().find(|stem| stem.name == "vocals").context("the separator returned no vocals")?;
                let stereo = audio_post::Stereo {
                    rate: 44_100,
                    left: voice.samples.iter().step_by(2).copied().collect(),
                    right: voice.samples.iter().skip(1).step_by(2).copied().collect(),
                };
                let output = temporary.path().join("vocals.wav");
                audio_pcm::write_wav_f32(&output, &stereo)?;
                Ok((std::fs::read(output).context("read the extracted vocals")?, separated.used_gpu))
            }).await.context("the vocals separator stopped")??;
            audio = voice_audio;
            vocals_used_gpu = Some(used_gpu);
            extension = "wav";
            replay["vocals_only"] = Value::Bool(true);
            if let Some(id) = job.generation_settings.get("backing_song_id").and_then(Value::as_str) {
                let (_, backing) = backing_source(state, id).map_err(anyhow::Error::msg)?;
                audio = tokio::task::spawn_blocking(move || backing_vocals::mix(&backing, audio))
                    .await.context("the backing mix stopped")??;
                replay["backing_song_id"] = Value::String(id.into());
            }
        }
        // the engine's float output is kept at the level it came: lossless FLAC unless MP3 was asked for
        if extension == "wav" {
            let kbps = job.generation_settings.get("mp3_bitrate").and_then(Value::as_u64).map_or(DEFAULT_MP3_KBPS, |value| value as u32);
            let seconds = |key: &str| job.generation_settings.get(key).and_then(Value::as_f64).unwrap_or(0.0) as f32;
            let fades = (seconds("fade_in"), seconds("fade_out"));
            let faded = fades.0 > 0.0 || fades.1 > 0.0;
            if format != "wav32" || faded {
                let target = format.clone();
                audio = tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<u8>> {
                    let mut stereo = audio_pcm::decode_stereo_bytes(audio, "wav")?;
                    if !vocals_only {
                        if let Some(problem) = audio_pcm::stereo_problem(&stereo) {
                            anyhow::bail!("The engine returned {problem} instead of a song, so nothing was kept. Make it again; if it repeats, the engine log has the cause.");
                        }
                    }
                    audio_post::encode::fade(&mut stereo, fades.0, fades.1);
                    match target.as_str() {
                        "mp3" => audio_post::encode::mp3(&stereo, kbps),
                        "wav32" => audio_pcm::wav_f32_bytes(&stereo),
                        _ => audio_post::encode::flac(&stereo),
                    }
                })
                .await
                .context("the encoder stopped")??;
                extension = match format.as_str() { "mp3" => "mp3", "wav32" => "wav", _ => "flac" };
            }
            if faded {
                replay["fade_in"] = Value::from(fades.0);
                replay["fade_out"] = Value::from(fades.1);
            }
            for record in [&mut *settings, replay.as_object_mut().context("the replay request is not a JSON object")?] {
                record.insert("output_format".into(), Value::from(if format == "mp3" { "mp3" } else if format == "wav32" { "wav32" } else { "flac" }));
                if format == "mp3" {
                    // the track says what it is: an MP3 at the rate LAME wrote
                    record.insert("mp3_bitrate".into(), Value::from(audio_post::encode::mp3_bitrate(kbps)));
                } else {
                    record.remove("mp3_bitrate");
                }
            }
        }
        let retried_max_seq = state.memory_retries.read().await.get(job_id).copied();
        let metadata = serde_json::json!({
            "retried_max_seq": retried_max_seq,
            "duration_seconds": library::audio_duration_seconds(
                &audio,
                extension,
                replay.get("mp3_bitrate").and_then(Value::as_u64).map(|value| value as u32),
            ),
            "seed": replay.get("seed"),
            "lm_seed": replay.get("lm_seed"),
            "cot": generation_settings.get("cot"),
            "output_format": generation_settings.get("output_format"),
            "cover_prompt": job.cover_prompt.clone(),
            "derived": job.derived.clone(),
            "tracks_asked": job.tracks_asked,
            // the window showing this job's card hands the card to the song
            "job_id": job_id,
            "vocals_extraction": vocals_used_gpu.map(|used_gpu| serde_json::json!({ "used_gpu": used_gpu, "model": separation::model().id })),
        });
        // Several tracks from one request share its name; number them so the
        // library can tell the takes apart.
        let title = match (&job.title, count) {
            (Some(title), count) if count > 1 => Some(format!("{title} ({})", index + 1)),
            (title, _) => title.clone(),
        };
        if state.jobs.read().await.get(job_id).is_some_and(|active| matches!(active.status, MusicJobStatus::Cancelled)) {
            anyhow::bail!("The job was cancelled before its audio reached the library");
        }
        let imported_song = state.library.import_generated_song(library::GeneratedSongInput {
            title,
            metadata,
            caption: style,
            lyrics,
            generation_settings,
            replay_request: Some(replay),
            audio_codes: Some(semantic_tokens),
            engine_id: job.engine_id.clone(),
            profile_id: profile_id.clone(),
            source: "local_generation".into(),
            audio_extension: extension,
            audio,
        })?;
        let audio_url = format!("/v1/library/media/{}", imported_song.song.id);
        tag_stored_song(state, &imported_song.song.id).await;
        after_import(state, &imported_song.song.id);
        imported.push(CompletedSong { id: imported_song.song.id.clone(), song: imported_song.song, audio_url });
    }
    Ok(imported)
}

async fn cancel_music_job(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> Result<Json<MusicJob>, (StatusCode, Json<ApiError>)> {
    let existing = state
        .jobs
        .read()
        .await
        .get(&job_id)
        .cloned()
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Music job was not found.".into()))?;
    if existing.engine_id == "acestep-cpp" {
        return native_ace_jobs::cancel(&state, existing).await;
    }
    if existing.engine_id == native_minimax::ENGINE_ID {
        return native_music_jobs::cancel_minimax(&state, existing).await;
    }
    if matches!(existing.engine_id.as_str(), audio_cpp_music::ENGINE | hotstep_cover::ENGINE) {
        return audio_cpp_music::cancel(&state, &job_id).await;
    }
    if existing.engine_id == "openrouter" {
        let mut jobs = state.jobs.write().await;
        let job = jobs.get_mut(&job_id).ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Music job was not found.".into()))?;
        if matches!(job.status, MusicJobStatus::Running) {
            job.status = MusicJobStatus::Cancelled;
            job.phase = MusicJobPhase::Cancelled;
            job.dispatch = MusicJobDispatch::Cancelled;
            job.message = "OpenRouter music generation cancelled.".into();
            if let Some(stop) = state.openrouter_music_stops.read().await.get(&job_id) {
                stop.notify_one();
            }
        }
        return Ok(Json(job.clone()));
    }
    if existing.engine_id != PRIMARY_MUSIC_ENGINE_ID {
        return Err(api_error(
            StatusCode::NOT_IMPLEMENTED,
            format!("The selected engine '{}' has no cancel adapter.", existing.engine_id),
        ));
    }
    if matches!(existing.phase, MusicJobPhase::ExtractingVocals) {
        let mut jobs = state.jobs.write().await;
        let job = jobs.get_mut(&job_id).ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Music job was not found.".into()))?;
        job.status = MusicJobStatus::Cancelled;
        job.phase = MusicJobPhase::Cancelled;
        job.message = "Vocals extraction cancelled.".into();
        // kept at once, as an engine stop is
        if let Err(error) = state.library.set_music_job_status(&job_id, job_status_name(&job.status), &job.message) {
            eprintln!("[ERROR] the stopped song's state could not be kept: {error:#}");
        }
        return Ok(Json(job.clone()));
    }
    let remote = state.music_server.cancel(&job_id).await.map_err(|error| {
        api_error(StatusCode::SERVICE_UNAVAILABLE, format!("the engine did not accept the cancel: {error}"))
    })?;
    let failure = (remote.status == "failed").then(|| engine_failure_reason(&job_id)).flatten();
    let mut jobs = state.jobs.write().await;
    let job = jobs
        .get_mut(&job_id)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Music job was not found.".into()))?;
    apply_remote_status(job, &remote.status, failure);
    stop_on_request(job);
    // kept at once: a studio closed right after the stop must not start the song again
    if let Err(error) = state.library.set_music_job_status(&job_id, job_status_name(&job.status), &job.message) {
        eprintln!("[ERROR] the stopped song's state could not be kept: {error:#}");
    }
    Ok(Json(job.clone()))
}

/// The engine ends a cancelled job at its next checkpoint, and a job that has
/// not started yet only when its turn comes; until then it still reports
/// "running". The person asked for the stop, so the job stops being shown as
/// running now - the windows drop it - instead of an answer that looks as if
/// nothing happened. The watcher ends with the job, so nothing is imported.
fn stop_on_request(job: &mut MusicJob) {
    if matches!(job.status, MusicJobStatus::Queued | MusicJobStatus::Running) {
        job.status = MusicJobStatus::Cancelled;
        job.dispatch = MusicJobDispatch::Cancelled;
        job.phase = MusicJobPhase::Cancelled;
        job.message = "Stopped; the engine ends it at its next checkpoint.".into();
    }
}

/// The engine's own defaults, version and the weights it serves: the source
/// of truth for every placeholder in the request form.
async fn local_music_model_catalog(
    State(state): State<AppState>,
) -> Result<Json<LocalMusicModelCatalog>, (StatusCode, Json<ApiError>)> {
    let engine_id = selected_local_music_engine(&*state.configuration.read().await).ok_or_else(|| {
        api_error(StatusCode::SERVICE_UNAVAILABLE, "No local music engine is selected in the capability configuration.".into())
    })?;
    if engine_id != PRIMARY_MUSIC_ENGINE_ID {
        return Err(api_error(StatusCode::NOT_IMPLEMENTED, format!("The selected engine '{engine_id}' has no catalog adapter.")));
    }
    let mut catalog = state.music_server.props().await.map_err(|error| {
        api_error(StatusCode::SERVICE_UNAVAILABLE, format!("the engine catalog is unavailable: {error}"))
    })?;
    let transcriber = {
        let supervisor = state.engine.lock().await;
        supervisor.as_ref().and_then(|engine| engine.config().models.transcriber.clone())
    };
    if let Value::Object(fields) = &mut catalog {
        fields.insert("transcriber".into(), transcriber.map(|path| Value::String(path.display().to_string())).unwrap_or(Value::Null));
        fields.insert("max_batch".into(), Value::from(track_limit(&state).await));
    }
    Ok(Json(LocalMusicModelCatalog { engine_id, catalog }))
}

/// A job whose answer is a score: a transcription of a recording, or a
/// composition from a style and lyrics.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct ScoreJob {
    id: String,
    status: String,
    #[serde(skip)]
    finished_at: Option<std::time::Instant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    abc: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    plans: Vec<ScorePlan>,
    /// The token seed a composition drew its score with.
    #[serde(skip_serializing_if = "Option::is_none")]
    lm_seed: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl ScoreJob {
    fn running(id: String) -> Self {
        Self { id, status: "running".into(), finished_at: None, abc: None, plans: vec![], lm_seed: None, error: None }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ScorePlan { abc: String, lm_seed: Option<i64> }

#[derive(Debug, Deserialize)]
struct ComposeScoreRequest {
    #[serde(default)]
    style: String,
    #[serde(default)]
    lyrics: String,
    #[serde(default)]
    cot: Option<String>,
    #[serde(default)]
    lm_seed: Option<i64>,
    #[serde(default)]
    abc_sampling: Option<SamplingPreset>,
    #[serde(default)]
    harmony: Option<harmony::Harmony>,
    /// The opening of a score the plan goes on from.
    #[serde(default)]
    abc: Option<String>,
    #[serde(default)]
    lm_batch_size: Option<u32>,
}

/// The engine request that runs the planning stage and next to nothing else.
/// The score is written from the prompt alone - the duration never reaches the
/// prompt, it only caps the semantic stage - so a one second budget, one solver
/// step and one track return the same score a full song would have been sung
/// from, the equivalent of yue2.cpp's `yue-plan`.
fn compose_request_from(request: &ComposeScoreRequest) -> Result<Value, String> {
    if request.lm_batch_size.is_some_and(|count| !(1..=8).contains(&count)) { return Err("lm_batch_size must be between 1 and 8".into()); }
    if request.style.trim().is_empty() && request.lyrics.trim().is_empty() {
        return Err("write a style or lyrics: the engine needs at least one of them".into());
    }
    let cot = request.cot.as_deref().unwrap_or("full");
    if !matches!(cot, "full" | "melody") {
        return Err("a score is composed in full or melody mode".into());
    }
    let mut body = serde_json::json!({
        "style": request.style,
        "lyrics": request.lyrics.replace("\r\n", "\n"),
        "cot": cot,
        "duration": 1.0,
        "steps": 1,
        "lm_batch_size": request.lm_batch_size.unwrap_or(1),
        "synth_batch_size": 1,
        "output_format": "wav16",
    });
    if let Some(seed) = request.lm_seed.filter(|seed| *seed >= 0) {
        body["lm_seed"] = Value::from(seed);
    }
    if let Some(sampling) = &request.abc_sampling {
        sampling.validate("abc_sampling")?;
        body["abc_sampling"] = serde_json::to_value(sampling).map_err(|error| error.to_string())?;
    }
    if let Some(harmony) = request.harmony.as_ref().filter(|harmony| harmony.active()) {
        body["harmony"] = harmony.engine_field(&request.lyrics)?;
    }
    if let Some(opening) = request.abc.as_deref().map(|text| score::edits::read(text).score).filter(|text| !text.trim().is_empty()) {
        body["abc"] = Value::String(score::opening::sung(&opening)?);
        body["abc_continue"] = Value::Bool(true);
    }
    Ok(body)
}

async fn compose_score(
    State(state): State<AppState>,
    Json(request): Json<ComposeScoreRequest>,
) -> Result<(StatusCode, Json<ScoreJob>), (StatusCode, Json<ApiError>)> {
    let maximum = track_limit(&state).await;
    if request.lm_batch_size.unwrap_or(1) > maximum { return Err(api_error(StatusCode::BAD_REQUEST, format!("lm_batch_size exceeds the configured song limit {maximum}"))); }
    let body = compose_request_from(&request).map_err(|error| api_error(StatusCode::BAD_REQUEST, error))?;
    let using = start_score_on_engine(&state).await?;
    let remote = state
        .music_server
        .submit(body)
        .await
        .map_err(|error| api_error(StatusCode::SERVICE_UNAVAILABLE, format!("the engine refused the composition: {error}")))?;
    Ok((StatusCode::ACCEPTED, Json(watch_score_job(state, remote.id, using).await)))
}

/// Reads a recording into the ABC score a cover takes as its `abc`. The audio
/// is either uploaded (`audio` part) or a library track (`song_id` field);
/// `melody_only` drops the chord symbols, which is what the `melody` mode wants.
async fn create_transcription(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<ScoreJob>), (StatusCode, Json<ApiError>)> {
    let transcriber_loaded = {
        let supervisor = state.engine.lock().await;
        supervisor.as_ref().map(|engine| engine.config().models.transcriber.is_some())
    };
    if transcriber_loaded == Some(false) {
        return Err(api_error(
            StatusCode::CONFLICT,
            "The running engine has no SheetSage2 transcriber. Add one to the model set in Settings - Models.".into(),
        ));
    }
    let mut audio: Option<(Vec<u8>, String)> = None;
    let mut melody_only = false;
    while let Some(field) = multipart.next_field().await.map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))? {
        match field.name().unwrap_or_default() {
            "audio" => {
                let name = field.file_name().unwrap_or("input.audio").to_owned();
                let bytes = field.bytes().await.map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
                audio = Some((bytes.to_vec(), name));
            }
            "song_id" => {
                let song_id = field.text().await.map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
                let song = state.library.get_song(song_id.trim()).map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
                    .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Song not found.".into()))?;
                refuse_trashed(&song)?;
                let path = state.library.media_path_for_song(&song).ok_or_else(|| api_error(StatusCode::NOT_FOUND, "The track's audio is not in the library.".into()))?;
                let bytes = tokio::fs::read(&path).await.map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("read {}: {error}", path.display())))?;
                let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| "input.audio".into());
                audio = Some((bytes, name));
            }
            "melody_only" => {
                let value = field.text().await.unwrap_or_default();
                melody_only = matches!(value.trim(), "1" | "true" | "yes");
            }
            _ => {}
        }
    }
    let (bytes, name) = audio.ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "Send an audio part or a song_id.".into()))?;
    if bytes.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "The audio is empty.".into()));
    }
    let (bytes, name) = tokio::task::spawn_blocking(move || engine_readable(bytes, name))
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
    let using = start_score_on_engine(&state).await?;
    let remote = state
        .music_server
        .transcribe(bytes, name, melody_only)
        .await
        .map_err(|error| api_error(StatusCode::SERVICE_UNAVAILABLE, format!("the engine refused the transcription: {error}")))?;
    Ok((StatusCode::ACCEPTED, Json(watch_score_job(state, remote.id, using).await)))
}

/// A recording as the engine's reader takes it: WAV and MP3 go as they are,
/// any other format the library holds (FLAC, OGG, M4A) is decoded here and
/// goes as a 24-bit WAV.
fn engine_readable(bytes: Vec<u8>, name: String) -> anyhow::Result<(Vec<u8>, String)> {
    // an MPEG audio frame names its layer; ADTS AAC shares the sync word with layer bits 00
    let mp3 = bytes.starts_with(b"ID3") || (bytes.len() > 1 && bytes[0] == 0xFF && bytes[1] & 0xE0 == 0xE0 && (bytes[1] >> 1) & 0x03 != 0);
    if bytes.starts_with(b"RIFF") || mp3 {
        return Ok((bytes, name));
    }
    let path = std::path::Path::new(&name);
    let extension = path.extension().and_then(|extension| extension.to_str()).unwrap_or_default().to_ascii_lowercase();
    let stem = path.file_stem().and_then(|stem| stem.to_str()).unwrap_or("recording").to_owned();
    let audio = audio_pcm::decode_stereo_bytes(bytes, &extension).with_context(|| format!("decode {name}"))?;
    Ok((audio_pcm::wav24_bytes(&audio)?, format!("{stem}.wav")))
}

/// The score a finished job carries. A transcription answers with JSON; a
/// composition with the engine's multipart result, whose replay request holds
/// the score it wrote and the seed it drew.
fn score_from_result(content_type: &str, body: &[u8]) -> Result<(String, Option<i64>), String> {
    let (abc, lm_seed) = if content_type.starts_with("multipart/") {
        let tracks = engine_result::parse_multipart_result(content_type, body).map_err(|error| error.to_string())?;
        let replay = tracks.into_iter().next().ok_or("the composition returned no track")?.replay_request;
        (replay.get("abc").and_then(Value::as_str).map(str::to_owned), replay.get("lm_seed").and_then(Value::as_i64))
    } else {
        let value: Value = serde_json::from_slice(body).map_err(|error| format!("the result is not JSON: {error}"))?;
        (value.get("abc").and_then(Value::as_str).map(str::to_owned), None)
    };
    let abc = abc.filter(|value| !value.trim().is_empty()).ok_or("the engine returned no score")?;
    Ok((abc.trim_end().to_owned(), lm_seed))
}

fn plans_from_result(content_type: &str, body: &[u8]) -> Result<Vec<ScorePlan>, String> {
    if !content_type.starts_with("multipart/") { return Ok(vec![]); }
    let tracks = engine_result::parse_multipart_result(content_type, body).map_err(|error| error.to_string())?;
    tracks.into_iter().map(|track| {
        let abc = track.replay_request.get("abc").and_then(Value::as_str).filter(|abc| !abc.trim().is_empty()).ok_or("A plan returned no score")?.trim_end().to_owned();
        Ok(ScorePlan { abc, lm_seed: track.replay_request.get("lm_seed").and_then(Value::as_i64) })
    }).collect()
}

async fn score_at_work(state: &AppState) -> bool {
    state.score_jobs.read().await.iter().any(|job| job.status == "running")
}

async fn start_score_on_engine(state: &AppState) -> Result<tokio::sync::OwnedRwLockReadGuard<()>, (StatusCode, Json<ApiError>)> {
    let using = state.engine_use.clone().read_owned().await;
    if engine_is_paused(state) {
        return Err(api_error(StatusCode::CONFLICT, ENGINE_PAUSED_MESSAGE.into()));
    }
    let preparing = state.prepare.lock().unwrap_or_else(std::sync::PoisonError::into_inner).as_ref().is_some_and(|job| !job.finished);
    if preparing || state.training.active_run().await.is_some() {
        return Err(api_error(StatusCode::CONFLICT, "the card is training or preparing songs; write the score once it is free".into()));
    }
    Ok(using)
}

/// Hold the engine's job table until we fetch and retain the terminal result, even when the client stops polling.
async fn watch_score_job(state: AppState, id: String, using: tokio::sync::OwnedRwLockReadGuard<()>) -> ScoreJob {
    let scores = state.score_jobs.clone();
    let submitted = ScoreJob::running(id.clone());
    track_engine_score(scores, submitted, using, async move {
        let mut errors = 0;
        let mut last_answer = std::time::Instant::now();
        let finished = loop {
            match tokio::time::timeout(std::time::Duration::from_secs(5), read_engine_score(&state.music_server, &id)).await {
                Ok(Ok(job)) if job.status != "running" => break job,
                Ok(Ok(_)) => {
                    errors = 0;
                    last_answer = std::time::Instant::now();
                }
                Ok(Err((StatusCode::NOT_FOUND, error))) => {
                    let reason = engine_failure_reason(&id).map_or(error, |reason| reason.to_string());
                    break failed_score(&id, reason);
                }
                Ok(Err((StatusCode::BAD_GATEWAY, error))) => break failed_score(&id, error),
                result => {
                    errors += 1;
                    let alive = state.engine.try_lock().map_or(true, |mut engine| engine.as_mut().is_some_and(|engine| engine.process_alive()));
                    if score_connection_lost(errors, alive, last_answer.elapsed()) {
                        let error = match result {
                            Ok(Err((_, error))) => error,
                            _ => "The engine stopped answering while writing the score.".into(),
                        };
                        break failed_score(&id, error);
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        };
        if finished.status == "done"
            && let Err(error) = state.library.save_score_result(&finished, SCORE_CACHE_LIMIT)
        {
            eprintln!("[ERROR] the completed score {id} could not be kept: {error:#}");
        }
        finished
    }).await
}

/// A responsive worker can run indefinitely. When HTTP stops answering, a
/// live process gets a grace period before the score releases the restart lock.
fn score_connection_lost(errors: u32, process_alive: bool, unanswered: std::time::Duration) -> bool {
    errors >= 3 && (!process_alive || unanswered >= std::time::Duration::from_secs(30))
}

async fn track_engine_score(
    scores: Arc<RwLock<std::collections::VecDeque<ScoreJob>>>,
    submitted: ScoreJob,
    using: tokio::sync::OwnedRwLockReadGuard<()>,
    finish: impl std::future::Future<Output = ScoreJob> + Send + 'static,
) -> ScoreJob {
    scores.write().await.push_back(submitted.clone());
    tokio::spawn(async move {
        let mut finished = finish.await;
        finished.finished_at = Some(std::time::Instant::now());
        let mut jobs = scores.write().await;
        jobs.retain(|job| job.id != finished.id && score_still_cached(job));
        jobs.push_back(finished);
        // Match the native engine's cache of 32 finished jobs; never evict a running score.
        if jobs.iter().filter(|job| job.status != "running").count() > SCORE_CACHE_LIMIT {
            if let Some(oldest) = jobs.iter().position(|job| job.status != "running") {
                jobs.remove(oldest);
            }
        }
        drop(jobs);
        drop(using);
    });
    submitted
}

/// Keep scores for a late UI poll, including after the native engine restarts.
const SCORE_CACHE_LIMIT: usize = 32;
const SCORE_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(30 * 60);

fn score_still_cached(job: &ScoreJob) -> bool {
    job.finished_at.is_none_or(|finished| finished.elapsed() < SCORE_CACHE_TTL)
}

fn failed_score(id: &str, error: String) -> ScoreJob {
    ScoreJob { status: "failed".into(), error: Some(error), ..ScoreJob::running(id.into()) }
}

async fn read_engine_score(engine: &EngineClient, id: &str) -> Result<ScoreJob, (StatusCode, String)> {
    let remote = engine.score_status(id).await.map_err(|error| (StatusCode::SERVICE_UNAVAILABLE, error.to_string()))?
        .ok_or_else(|| (StatusCode::NOT_FOUND, "The engine lost this score job.".into()))?;
    let mut job = ScoreJob { status: remote.status, ..ScoreJob::running(id.into()) };
    match job.status.as_str() {
        "done" => {
            // The worker may finish before a transient transport error interrupts delivery of its result.
            // A later read can still fetch the score from the native job table.
            let result = engine.result(id).await.map_err(|error| {
                let status = match engine_http_status(&error) {
                    Some(StatusCode::NOT_FOUND) => StatusCode::NOT_FOUND,
                    Some(status) if status.is_client_error() => StatusCode::BAD_GATEWAY,
                    _ => StatusCode::SERVICE_UNAVAILABLE,
                };
                (status, error.to_string())
            })?;
            let (abc, lm_seed) = score_from_result(&result.content_type, &result.body).map_err(|error| (StatusCode::BAD_GATEWAY, error))?;
            job.abc = Some(abc);
            job.lm_seed = lm_seed;
            job.plans = plans_from_result(&result.content_type, &result.body).map_err(|error| (StatusCode::BAD_GATEWAY, error))?;
        }
        "failed" => job.error = Some(engine_failure_reason(id).map_or_else(|| "The engine could not write this score.".into(), |reason| reason.to_string())),
        _ => {}
    }
    Ok(job)
}

async fn score_job_status(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> Result<Json<ScoreJob>, (StatusCode, Json<ApiError>)> {
    if let Some(job) = state.score_jobs.read().await.iter().find(|job| job.id == job_id && score_still_cached(job)).cloned() {
        return Ok(Json(job));
    }
    if let Some(score) = stored_score(&state.library, &job_id) {
        return Ok(Json(score));
    }
    read_engine_score(&state.music_server, &job_id).await.map(Json).map_err(|(status, error)| api_error(status, error))
}

async fn cancel_score_job(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> Result<Json<ScoreJob>, (StatusCode, Json<ApiError>)> {
    if let Some(job) = state.score_jobs.read().await.iter().find(|job| job.id == job_id && job.status != "running" && score_still_cached(job)).cloned() {
        return Ok(Json(job));
    }
    if let Some(score) = stored_score(&state.library, &job_id) {
        return Ok(Json(score));
    }
    // Cancel only requests that the worker stop. Keep the lease until it actually reports a terminal status.
    match state.music_server.cancel(&job_id).await {
        Ok(remote) => Ok(Json(ScoreJob { status: remote.status, ..ScoreJob::running(job_id) })),
        Err(error) => {
            if let Some(job) = state.score_jobs.read().await.iter().find(|job| job.id == job_id && job.status != "running" && score_still_cached(job)).cloned() {
                return Ok(Json(job));
            }
            Err(api_error(StatusCode::SERVICE_UNAVAILABLE, error.to_string()))
        }
    }
}

fn stored_score(library: &library::Library, id: &str) -> Option<ScoreJob> {
    library.score_result(id).unwrap_or_else(|error| {
        eprintln!("[ERROR] the saved score {id} could not be read: {error:#}");
        None
    })
}

async fn engine_http_error(response: reqwest::Response) -> anyhow::Error {
    let status = response.status();
    let cause = response.error_for_status_ref().err();
    let body = response.text().await.unwrap_or_default();
    let detail = serde_json::from_str::<Value>(&body).ok()
        .and_then(|json| json.get("error").and_then(Value::as_str).map(str::to_owned))
        .unwrap_or(body);
    let message = format!("yue-server returned {status}: {detail}");
    match cause {
        Some(cause) => anyhow::Error::new(cause).context(message),
        None => anyhow::anyhow!(message),
    }
}

fn engine_http_status(error: &anyhow::Error) -> Option<StatusCode> {
    error.downcast_ref::<reqwest::Error>().and_then(reqwest::Error::status)
}

impl EngineClient {
    fn from_environment() -> Self {
        let base_url = env::var("YUE_ENGINE_BASE_URL")
            .unwrap_or_else(|_| format!("http://127.0.0.1:{}", music_engine::yue_server::engine_port()))
            .trim_end_matches('/')
            .to_owned();
        // the engine's server drops a connection idle for 5 s; a pooled one can be
        // taken as it closes and the request is lost, so every request opens its own
        let http = net::builder().pool_max_idle_per_host(0).build().expect("an HTTP client with a proxy callback builds");
        Self { base_url, http, health_cache: Arc::new(std::sync::Mutex::new(None)) }
    }

    async fn health(&self) -> bool {
        const FRESH: std::time::Duration = std::time::Duration::from_millis(1500);
        if let Some((at, up)) = *self.health_cache.lock().expect("health cache") {
            if at.elapsed() < FRESH {
                return up;
            }
        }
        let up = self
            .http
            .get(self.url("/health"))
            .timeout(std::time::Duration::from_millis(500))
            .send()
            .await
            .map(|response| response.status().is_success())
            .unwrap_or(false);
        *self.health_cache.lock().expect("health cache") = Some((std::time::Instant::now(), up));
        up
    }

    async fn props(&self) -> anyhow::Result<Value> {
        self.json_response(self.http.get(self.url("/props")).send().await?).await
    }

    /// The prompt length of a caption and lyrics, counted by the engine's own tokenizer.
    async fn tokenize(&self, caption: &str, lyrics: &str) -> anyhow::Result<u64> {
        let body = serde_json::json!({ "caption": caption, "lyrics": lyrics });
        let answer: Value = self.json_response(self.http.post(self.url("/tokenize")).json(&body).send().await?).await?;
        answer.get("tokens").and_then(Value::as_u64).ok_or_else(|| anyhow::anyhow!("the engine's /tokenize answered without a count"))
    }

    async fn submit(&self, request: Value) -> anyhow::Result<EngineSubmitResponse> {
        self.json_response(self.send(self.http.post(self.url("/synth")).json(&request), false).await?).await
    }

    /// Sends a request to the engine on loopback, again when the connection
    /// drops under it: a refused connection on any method, since nothing was
    /// sent, and a reset mid-request only for a read. Three tries, a short
    /// pause between. A blip that polling rode out made a submission fail.
    async fn send(&self, request: reqwest::RequestBuilder, read: bool) -> anyhow::Result<reqwest::Response> {
        let dropped = |error: &reqwest::Error| {
            let mut source: Option<&(dyn std::error::Error + 'static)> = Some(error);
            while let Some(cause) = source {
                if let Some(io) = cause.downcast_ref::<std::io::Error>() {
                    return matches!(io.kind(), std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted | std::io::ErrorKind::BrokenPipe);
                }
                source = cause.source();
            }
            false
        };
        let mut attempt = 0u64;
        loop {
            let Some(copy) = request.try_clone() else { return Ok(request.send().await?) };
            match copy.send().await {
                Ok(response) => return Ok(response),
                Err(error) if attempt < 2 && (error.is_connect() || (read && dropped(&error))) => {
                    attempt += 1;
                    tokio::time::sleep(std::time::Duration::from_millis(300 * attempt)).await;
                }
                Err(error) => return Err(error.into()),
            }
        }
    }

    async fn transcribe(&self, audio: Vec<u8>, filename: String, melody_only: bool) -> anyhow::Result<EngineSubmitResponse> {
        let mut form = reqwest::multipart::Form::new().part("audio", reqwest::multipart::Part::bytes(audio).file_name(filename));
        if melody_only {
            form = form.text("melody_only", "1");
        }
        self.json_response(self.http.post(self.url("/transcribe")).multipart(form).send().await?).await
    }

    async fn job(&self, job_id: &str) -> anyhow::Result<EngineJobResponse> {
        self.json_response(self.send(self.http.get(self.url("/job")).query(&[("id", job_id)]), true).await?).await
    }

    async fn score_status(&self, job_id: &str) -> anyhow::Result<Option<EngineJobResponse>> {
        let response = self.send(self.http.get(self.url("/job")).query(&[("id", job_id)]), true).await?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        self.json_response(response).await.map(Some)
    }

    async fn cancel(&self, job_id: &str) -> anyhow::Result<EngineJobResponse> {
        self.json_response(self.send(self.http.post(self.url("/job")).query(&[("id", job_id), ("cancel", "1")]), false).await?).await
    }

    /// Unloads the models the engine keeps loaded and no song holds; the MB it freed.
    async fn evict(&self) -> anyhow::Result<f64> {
        let answer: Value = self.json_response(self.send(self.http.post(self.url("/evict")), false).await?).await?;
        answer.get("freed_mb").and_then(Value::as_f64).ok_or_else(|| anyhow::anyhow!("yue-server answered /evict without freed_mb: {answer}"))
    }

    async fn result(&self, job_id: &str) -> anyhow::Result<EngineResultResponse> {
        self.result_of(&[("id", job_id), ("result", "1")]).await
    }

    /// One finished track of a job that still runs, in the form of the whole result.
    async fn result_track(&self, job_id: &str, index: usize) -> anyhow::Result<EngineResultResponse> {
        self.result_of(&[("id", job_id), ("result", "1"), ("track", &index.to_string())]).await
    }

    async fn result_of(&self, query: &[(&str, &str)]) -> anyhow::Result<EngineResultResponse> {
        let response = self.send(self.http.get(self.url("/job")).query(query), true).await?;
        if !response.status().is_success() {
            return Err(engine_http_error(response).await);
        }
        let content_type = response.headers().get(reqwest::header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).unwrap_or("").to_owned();
        Ok(EngineResultResponse { content_type, body: response.bytes().await?.to_vec() })
    }

    async fn json_response<T: serde::de::DeserializeOwned>(&self, response: reqwest::Response) -> anyhow::Result<T> {
        if !response.status().is_success() {
            return Err(engine_http_error(response).await);
        }
        Ok(serde_json::from_str(&response.text().await?)?)
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base_url)
    }
}

fn initial_configuration() -> StudioConfiguration {
    let mut configuration = StudioConfiguration::default();
    if let Some(selection) = configuration
        .selections
        .iter_mut()
        .find(|selection| selection.capability == Capability::MusicGeneration)
    {
        selection.mode = ExecutionMode::Local;
        selection.local_engine = Some(PRIMARY_MUSIC_ENGINE_ID.into());
        selection.cloud_model = None;
    }
    configuration
}

/// Settings may name local engines this build does not ship; any local engine
/// not declared by `capability_engines` is dropped so the interface never
/// offers a provider nobody can serve.
fn sanitize_persisted_configuration(mut configuration: StudioConfiguration) -> StudioConfiguration {
    let declared = capability_engines(false);
    for selection in &mut configuration.selections {
        // Songs have one local engine and no cloud model to fall back on: an
        // engine id from an older build, or a cloud choice saved without a
        // model, would stop every song, so both go back to the studio's engine.
        if selection.capability == Capability::MusicGeneration {
            if selection.mode == ExecutionMode::Local || selection.cloud_model.as_deref().is_none_or(|model| model.trim().is_empty()) {
                selection.mode = ExecutionMode::Local;
                selection.local_engine = Some(PRIMARY_MUSIC_ENGINE_ID.to_owned());
            }
            continue;
        }
        let engine_serves_capability = selection.local_engine.as_deref().is_some_and(|engine_id| {
            declared.iter().any(|engine| {
                engine.id == engine_id
                    && engine.execution_mode == ExecutionMode::Local
                    && engine.capabilities.contains(&selection.capability)
            })
        });
        if engine_serves_capability {
            continue;
        }
        selection.local_engine = None;
        if selection.mode == ExecutionMode::Local {
            selection.mode = ExecutionMode::OpenRouter;
        }
    }
    configuration
}

fn check_saved_job_source(library: &library::Library, original: &str, request: &Value) -> Result<(), String> {
    if let Some(id) = request.pointer("/replay/song_id").and_then(Value::as_str) {
        let song = library.get_song(id).map_err(|error| error.to_string())?
            .ok_or_else(|| format!("The saved replay source {id} is missing."))?;
        if let Some(identity) = song.replay_request.as_ref().and_then(|value| value.get("signed_engine"))
            && original == song.engine_id && identity["engine"] == original && identity["generation"].is_string() && identity["model_generation"].is_string()
        {
            return Ok(());
        }
        return check_retry_engine(original, &song.engine_id);
    }
    if request.pointer("/music_source/kind").and_then(Value::as_str) == Some("signed") {
        return if request.pointer("/music_source/engine").and_then(Value::as_str) == Some(original)
            && request.pointer("/music_source/generation").and_then(Value::as_str).is_some_and(|value| !value.is_empty())
            && request.pointer("/music_source/model_generation").and_then(Value::as_str).is_some_and(|value| !value.is_empty())
        {
            Ok(())
        } else {
            Err("The saved job has no matching signed engine generation.".into())
        };
    }
    let selected = if request.pointer("/music_source/kind").and_then(Value::as_str) == Some("audio_cpp") {
        audio_cpp_music::ENGINE
    } else {
        request.pointer("/music_source/engine").and_then(Value::as_str).unwrap_or(PRIMARY_MUSIC_ENGINE_ID)
    };
    check_retry_engine(original, selected)
}

/// An automatic retry must reach the same local engine that accepted the saved job.
fn check_retry_engine(original: &str, selected: &str) -> Result<(), String> {
    if matches!(original, PRIMARY_MUSIC_ENGINE_ID | native_minimax::ENGINE_ID | "acestep-cpp" | audio_cpp_music::ENGINE | hotstep_cover::ENGINE) && original == selected {
        Ok(())
    } else {
        Err(format!("The saved job used {original}, but it cannot resume with the current engine ({selected})."))
    }
}

fn selected_local_music_engine(configuration: &StudioConfiguration) -> Option<String> {
    configuration
        .selections
        .iter()
        .find(|selection| selection.capability == Capability::MusicGeneration && selection.mode == ExecutionMode::Local)
        .and_then(|selection| selection.local_engine.clone())
}

fn validate_output_format(format: &str) -> Result<(), String> {
    if matches!(format, "flac" | "mp3" | "wav32") {
        Ok(())
    } else {
        Err("output_format must be one of: flac, mp3, wav32".into())
    }
}

fn validate_mp3_bitrate(bitrate: u32) -> Result<(), String> {
    if (32..=320).contains(&bitrate) {
        Ok(())
    } else {
        Err("mp3_bitrate must be between 32 and 320 kbps".into())
    }
}

fn validate_semantic_tokens(tokens: &str) -> Result<(), String> {
    let invalid = tokens
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .find(|value| value.parse::<u32>().map(|code| code >= 32768).unwrap_or(true));
    match invalid {
        Some(value) => Err(format!("semantic_tokens must be comma-separated codes below 32768; found `{value}`")),
        None => Ok(()),
    }
}

/// The bitrate a track is encoded at when the request names none.
const DEFAULT_MP3_KBPS: u32 = 320;

/// The format a track is kept in: what was asked for, else lossless FLAC.
fn output_format(settings: &Value) -> &str {
    settings.get("output_format").and_then(Value::as_str).unwrap_or("flac")
}

fn validate_solver(solver: &str) -> Result<(), String> {
    if matches!(solver, "midpoint" | "ab2") { Ok(()) } else { Err("solver must be midpoint or ab2".into()) }
}

/// A seed for a request that leaves it to chance, drawn here as a 32-bit
/// number: the engine's own draw is 64-bit, more than the page's JavaScript
/// numbers hold exactly, so a song made from it could not be made again.
fn drawn_seed() -> i64 {
    i64::from(uuid::Uuid::now_v7().as_u128() as u32)
}

/// What the engine is asked for: always its unencoded 32-bit float output, the
/// model's own rate, precision and level, so a track is encoded once, here, and
/// nothing changes its loudness on the way.
fn backing_source(state: &AppState, id: &str) -> Result<(library::Song, PathBuf), String> {
    let song = cover_source(&state.library, id, false).map_err(|(_, reason)| reason)?;
    let path = state.library.media_path_for_song(&song)
        .filter(|path| path.is_file())
        .ok_or_else(|| "The backing has no audio in the library.".to_string())?;
    Ok((song, path))
}

#[derive(Deserialize)]
struct BackingAnalysisRequest {
    song_id: String,
}

/// Measures the beat grid without guessing key, harmony or arrangement.
async fn analyze_backing_tempo(State(state): State<AppState>, Json(request): Json<BackingAnalysisRequest>) -> Json<Value> {
    let measured = async {
        let (_, audio) = backing_source(&state, &request.song_id).map_err(anyhow::Error::msg)?;
        let models = state.training.audio_facts_dir();
        anyhow::ensure!(models.join(audio_facts::BEAT_MODEL).is_file(), "Install the listening pack to measure the backing tempo.");
        state.lyrics_sync.bind_ort()?;
        tokio::task::spawn_blocking(move || {
            let mono = audio_facts::decode(&audio)?;
            anyhow::ensure!(mono.iter().any(|sample| sample.abs() > 0.001), "The backing is too quiet to measure its beat.");
            let facts = audio_facts::Measurer::load(&models)?.measure_mono(&mono)?;
            anyhow::ensure!((40..=240).contains(&facts.bpm), "The measured tempo is outside the Chord bed range of 40–240 BPM.");
            anyhow::ensure!(audio_facts::supports_backing_tempo(&mono, facts.bpm), "No regular pulse was confirmed in the backing. Enter the tempo manually if you know it.");
            Ok::<_, anyhow::Error>(facts.bpm)
        }).await?
    }.await;
    match measured {
        Ok(bpm) => Json(serde_json::json!({"ok": true, "bpm": bpm, "method": "beat-this"})),
        Err(error) => Json(serde_json::json!({"ok": false, "error": format!("{error:#}")})),
    }
}

async fn analyze_backing_harmony(State(state): State<AppState>, Json(request): Json<BackingAnalysisRequest>) -> Json<Value> {
    let measured = async {
        let (_, audio) = backing_source(&state, &request.song_id).map_err(anyhow::Error::msg)?;
        tokio::task::spawn_blocking(move || backing_harmony::analyze(&audio_facts::decode(&audio)?)).await?
    }.await;
    match measured {
        Ok(analysis) => Json(serde_json::json!({"ok": true, "analysis": analysis})),
        Err(error) => Json(serde_json::json!({"ok": false, "error": format!("{error:#}")})),
    }
}

fn engine_submission(body: &Value) -> Value {
    let mut engine = body.clone();
    if let Some(fields) = engine.as_object_mut() { fields.remove("vocals_only"); fields.remove("backing_song_id"); fields.remove("rvc_after"); fields.remove("score_edit"); fields.remove("fade_in"); fields.remove("fade_out"); fields.remove("instrumental_only"); }
    if let Some(fields) = engine.as_object_mut() {
        fields.insert("output_format".into(), Value::from("wav32"));
        fields.remove("mp3_bitrate");
        fields.remove("peak_clip");
    }
    engine
}

/// The decoder companion's strength when the request leaves it unsaid: the
/// checkpoint alone, as the model's authors and every other frontend render
/// it, except under a LoRA of the studio's own trainer, which was trained over
/// the companion and sounds as trained only with it.
fn companion_default(adapters: &adapters::AdapterLibrary, request: &CreateMusicJobRequest) -> f64 {
    let over_companion = request.adapters.iter().any(|adapter| adapter.scales.values().any(|scale| *scale != 0.0) && adapters.trained_over_companion(&adapter.id));
    if over_companion { 1.0 } else { 0.0 }
}

/// The style a request's LoRA was trained to hear: an adapter whose weights say
/// its trigger lived inside the style sentence is sent that sentence, not the
/// style as typed. One sentence carries one trigger, the one the style opens with.
fn trained_style(adapters: &adapters::AdapterLibrary, request: &CreateMusicJobRequest) -> Option<String> {
    let triggers: Vec<String> = request
        .adapters
        .iter()
        .filter(|adapter| adapter.scales.values().any(|scale| *scale != 0.0) && adapters.trained_in_sentence(&adapter.id))
        .filter_map(|adapter| adapters.trigger_of(&adapter.id))
        .collect();
    let trigger = triggers.iter().find(|trigger| adapters::opens_with(&request.style, trigger)).or(triggers.first())?;
    Some(adapters::upstream_style(&request.style, trigger))
}

/// The checkpoint's own semantic budget, 9000 frames at 25 a second.
const CHECKPOINT_SONG_SECONDS: f64 = 360.0;
/// What the model's 24576-token context holds with a prompt and a score beside the song.
const LONGEST_SONG_SECONDS: f64 = 600.0;
const SEMANTIC_FRAMES_PER_SECOND: f64 = 25.0;
/// The checkpoint's own score budget.
const CHECKPOINT_SCORE_TOKENS: u64 = 4096;
/// What a written score takes a second: 3951 tokens for 271 s of song.
const SCORE_TOKENS_PER_SECOND: f64 = 15.0;

/// Builds the yue-server request. Only what the user set travels: an absent
/// field is the engine's protocol default, and the replay request the engine
/// returns records the values it actually used.
fn yue_request_from(request: &CreateMusicJobRequest, max_batch: u32) -> Result<Value, String> {
    let semantic_tokens = request.semantic_tokens.as_deref().map(str::trim).filter(|value| !value.is_empty());
    if request.style.trim().is_empty() && request.lyrics.trim().is_empty() && semantic_tokens.is_none() {
        return Err("write a style or lyrics: the engine needs at least one of them".into());
    }
    if let Some(cot) = request.cot.as_deref() {
        if !matches!(cot, "full" | "melody" | "off") {
            return Err("cot must be full, melody or off".into());
        }
    }
    if let Some(duration) = request.duration_seconds {
        if !duration.is_finite() || !(1.0..=LONGEST_SONG_SECONDS).contains(&duration) {
            return Err(format!("duration_seconds must be between 1 and {LONGEST_SONG_SECONDS}"));
        }
    }
    if request.steps.is_some_and(|steps| !(1..=200).contains(&steps)) {
        return Err("steps must be between 1 and 200".into());
    }
    if request.lm_batch_size.is_some_and(|size| size < 1 || size > max_batch) {
        return Err(format!("lm_batch_size must be between 1 and {max_batch}; raise the song limit in Settings - Engine for more"));
    }
    if request.synth_batch_size.is_some_and(|size| !(1..=9).contains(&size)) {
        return Err("synth_batch_size must be between 1 and 9".into());
    }
    if request.cfg_scale.is_some_and(|value| !value.is_finite() || value > 10.0) {
        return Err("cfg_scale must be a finite number up to 10".into());
    }
    if request.companion_scale.is_some_and(|value| !(0.0..=1.0).contains(&value)) {
        return Err("companion_scale must be between 0 and 1".into());
    }
    if let Some(format) = request.output_format.as_deref() {
        validate_output_format(format)?;
    }
    if let Some(bitrate) = request.mp3_bitrate {
        validate_mp3_bitrate(bitrate)?;
    }
    if let Some(tokens) = semantic_tokens {
        validate_semantic_tokens(tokens)?;
    }
    let mut body = serde_json::json!({
        "style": request.style,
        "lyrics": request.lyrics.replace("\r\n", "\n"),
    });
    if request.instrumental_only == Some(true) {
        body["instrumental_only"] = Value::Bool(true);
    }
    insert_optional(&mut body, "backing_song_id", request.backing_song_id.clone());
    if request.vocals_only {
        body["vocals_only"] = Value::Bool(true);
    }
    for (key, seconds) in [("fade_in", request.fade_in), ("fade_out", request.fade_out)] {
        if let Some(seconds) = seconds.filter(|seconds| *seconds > 0.0) {
            body[key] = Value::from(seconds);
        }
    }
    let step = request.transpose.unwrap_or(0);
    if let Some(source) = request.abc.as_deref() {
        let edit = score::edits::read(source);
        if let Some(words) = &edit.words { body["score_edit"] = serde_json::json!({ "words": words, "keep": edit.keep }); }
        if score::edits::mismatch(&edit, &request.style, &request.lyrics, request.cot.as_deref().unwrap_or("full")) == Some("other_words") {
            return Err("This edited score belongs to other words or style. Open the MIDI editor again or enable Keep for new words.".into());
        }
    }
    if !(-24..=24).contains(&step) { return Err("transpose must be between -24 and 24 semitones".into()); }
    if step != 0 && (semantic_tokens.is_some() || request.cot.as_deref() == Some("off")) {
        return Err("transpose needs a score sung with full or melody mode, without an existing semantic performance".into());
    }
    if request.abc_continue && (request.abc.as_deref().is_none_or(|text| text.trim().is_empty()) || request.cot.as_deref() == Some("off") || semantic_tokens.is_some()) {
        return Err("continuing a score needs its opening, in full or melody mode, without an existing semantic performance".into());
    }
    // a chord bed under words to sing is not the song's score: its header opens the plan and its chords hold each
    // section, so the model writes the melody over them; without words it is played as it stands
    let mut bed: Option<score::chord_bed::BedPlan> = None;
    if let Some(abc) = request.abc.as_deref().map(|text| score::edits::read(text).score).filter(|value| !value.is_empty()) {
        let moved = score::transpose::move_score(&abc, step)?;
        if request.abc_continue {
            body["abc"] = Value::String(score::opening::sung(&moved)?);
            body["abc_continue"] = Value::Bool(true);
        } else {
            let sung = score::phrasing::section_lines(&request.lyrics).iter().any(|(_, lines)| *lines > 0);
            bed = score::chord_bed::read(&moved).filter(|_| sung && semantic_tokens.is_none() && request.cot.as_deref() != Some("off"));
            match &bed {
                Some(plan) => {
                    body["abc"] = Value::String(plan.header.clone());
                    body["abc_continue"] = Value::Bool(true);
                }
                None => body["abc"] = Value::String(format!("{moved}\n")),
            }
        }
    } else if step != 0 {
        return Err("compose or load a score before transposing it".into());
    }
    insert_optional(&mut body, "cot", request.cot.clone());
    insert_optional(&mut body, "duration", request.duration_seconds);
    body["lm_seed"] = Value::from(request.lm_seed.filter(|seed| *seed >= 0).unwrap_or_else(drawn_seed));
    body["seed"] = Value::from(request.seed.filter(|seed| *seed >= 0).unwrap_or_else(drawn_seed));
    insert_optional(&mut body, "steps", request.steps);
    if let Some(solver) = request.solver.as_deref() {
        validate_solver(solver)?;
        body["solver"] = Value::from(solver);
    }
    insert_optional(&mut body, "lm_batch_size", request.lm_batch_size);
    insert_optional(&mut body, "synth_batch_size", request.synth_batch_size);
    insert_optional(&mut body, "cfg_scale", request.cfg_scale.filter(|value| *value >= 0.0));
    insert_optional(&mut body, "companion_scale", request.companion_scale);
    insert_optional(&mut body, "semantic_tokens", semantic_tokens);
    insert_optional(&mut body, "output_format", request.output_format.clone());
    insert_optional(&mut body, "mp3_bitrate", request.mp3_bitrate);
    for (key, preset) in [("abc_sampling", &request.abc_sampling), ("semantic_sampling", &request.semantic_sampling)] {
        if let Some(preset) = preset.as_ref().filter(|preset| !preset.is_empty()) {
            preset.validate(key)?;
            body[key] = serde_json::to_value(preset).map_err(|error| error.to_string())?;
        }
    }
    // the checkpoint's semantic budget stops a song at 6 minutes; a longer one asked for gets its budget
    if let Some(duration) = request.duration_seconds.filter(|duration| *duration > CHECKPOINT_SONG_SECONDS) {
        if request.semantic_sampling.as_ref().and_then(|preset| preset.max_tokens).is_none() {
            if !body["semantic_sampling"].is_object() {
                body["semantic_sampling"] = serde_json::json!({});
            }
            body["semantic_sampling"]["max_tokens"] = Value::from((duration * SEMANTIC_FRAMES_PER_SECOND).ceil() as u64);
        }
    }
    // a score the model writes for a long song outgrows the checkpoint's score budget
    let writes_score = request.cot.as_deref() != Some("off") && (body.get("abc").is_none() || request.abc_continue || bed.is_some()) && semantic_tokens.is_none();
    if let Some(duration) = request.duration_seconds.filter(|_| writes_score) {
        let tokens = (duration * SCORE_TOKENS_PER_SECOND).ceil() as u64;
        if tokens > CHECKPOINT_SCORE_TOKENS && request.abc_sampling.as_ref().and_then(|preset| preset.max_tokens).is_none() {
            if !body["abc_sampling"].is_object() {
                body["abc_sampling"] = serde_json::json!({});
            }
            body["abc_sampling"]["max_tokens"] = Value::from(tokens);
        }
    }
    if let Some(harmony) = request.harmony.as_ref().filter(|harmony| harmony.active()) {
        harmony.validate()?;
        if writes_score {
            body["harmony"] = harmony.engine_field(&request.lyrics)?;
        }
    }
    if let Some(plan) = &bed {
        if !body["harmony"].is_object() {
            body["harmony"] = serde_json::json!({});
        }
        body["harmony"]["follow"] = serde_json::json!(plan.order());
        body["harmony"]["chords"] = Value::Object(plan.chords());
    }
    if !request.adapters.is_empty() {
        body["adapters"] = Value::Array(adapter_fields(&request.adapters)?);
        // with adapters the first scores are more often ones that cannot be sung: the engine writes the score again
        // from another seed more times than it does by itself
        body["plan_retries"] = Value::from(SCORE_REDRAWS);
    }
    Ok(body)
}

/// The engine's lyric schedule for a supplied score sung under the protocol's own guidance: each
/// sung section's words wait until the score reaches it, so the voice keeps to the band.
fn lyric_schedule(body: &mut Value) {
    if body.get("cot").and_then(Value::as_str) == Some("off")
        || (body.get("semantic_tokens").is_some() && body.get("continue_semantic_tokens").and_then(Value::as_bool) != Some(true))
        || body.get("cfg_scale").and_then(Value::as_f64).is_some_and(|scale| scale != 1.0)
    {
        return;
    }
    let (Some(score), Some(lyrics)) = (body.get("abc").and_then(Value::as_str), body.get("lyrics").and_then(Value::as_str)) else {
        return;
    };
    if let Some(timed) = score::schedule::schedule(score, lyrics) {
        let sections: Vec<Value> = timed.iter().map(|section| serde_json::json!({ "start_sec": section.start_sec, "lyric": [section.lyric.0, section.lyric.1] })).collect();
        body["lyric_schedule"] = serde_json::json!({ "mode": "bias", "bias": score::schedule::BIAS, "sections": sections });
    }
}

/// A score that names no section, as a tune from a MIDI file comes, is laid out for the lyrics
/// before it is sung; at an automatic length the song is stopped a little after the laid-out tune.
fn laid_out(body: &mut Value, automatic_length: bool) -> Option<Value> {
    if body.get("cot").and_then(Value::as_str) == Some("off") {
        return None;
    }
    let lyrics = body.get("lyrics").and_then(Value::as_str).unwrap_or_default();
    let laid = score::phrasing::lay(body.get("abc")?.as_str()?, lyrics)?;
    let ceiling = score::phrasing::ceiling(laid.seconds).min(LONGEST_SONG_SECONDS);
    body["abc"] = Value::String(laid.score);
    if automatic_length {
        body["duration"] = Value::from(ceiling);
    }
    Some(serde_json::json!({
        "seconds": laid.seconds,
        "ceiling": ceiling,
        "crowded": laid.crowded,
        "notices": laid.notices.iter().map(|(level, text)| serde_json::json!({ "level": level, "text": text })).collect::<Vec<_>>(),
    }))
}

/// The engine's own spelling of an adapter list: the folder as `name`, and
/// `<slot>_scale` for every slot, zero where the request leaves one out.
fn adapter_fields(uses: &[AdapterUse]) -> Result<Vec<Value>, String> {
    let slots = music_engine::yue_server::ADAPTER_SLOTS;
    uses.iter()
        .map(|adapter| {
            if adapter.id.trim().is_empty() {
                return Err("an adapter has no id".to_string());
            }
            // no strengths at all would send every slot at zero: a LoRA that does nothing
            if adapter.scales.is_empty() {
                return Err(format!("adapter {} has no strengths: give one per slot ({}); lora_list shows the ones it has", adapter.id, slots.iter().map(|slot| slot.id).collect::<Vec<_>>().join(", ")));
            }
            if let Some(unknown) = adapter.scales.keys().find(|key| !slots.iter().any(|slot| slot.id == key.as_str())) {
                return Err(format!("adapter {} names an unknown slot {unknown}", adapter.id));
            }
            let mut entry = serde_json::json!({ "name": adapter.id });
            for slot in slots {
                let scale = adapter.scales.get(slot.id).copied().unwrap_or(0.0);
                if !scale.is_finite() || !(-10.0..=10.0).contains(&scale) {
                    return Err(format!("adapter {} strength must be between -10 and 10", adapter.id));
                }
                entry[format!("{}_scale", slot.id)] = serde_json::json!(scale);
            }
            Ok(entry)
        })
        .collect()
}

fn insert_optional<T: Serialize>(body: &mut Value, key: &str, value: Option<T>) {
    if let Some(value) = value {
        body[key] = serde_json::to_value(value).expect("serializable request value");
    }
}

#[cfg(test)]
fn queued_not_configured_job(request: CreateMusicJobRequest, engine_id: String) -> MusicJob {
    MusicJob {
        derived: None,
        cover_prompt: None,
        id: format!("unconfigured-{}", uuid_suffix()),
        client_ref: request.client_ref.clone(),
        submitted_at: unix_millis(),
        engine_id,
        title: request.title.clone(),
        status: MusicJobStatus::Queued,
        dispatch: MusicJobDispatch::NotConfigured,
        phase: MusicJobPhase::Queued,
        style: request.style,
        lyrics: request.lyrics,
        duration_seconds: request.duration_seconds.unwrap_or_default(),
        generation_settings: Value::Null,
        song: None,
        songs: vec![],
        message: "The selected local music engine is not configured; this job remains queued and no inference has started.".into(),
        code: None,
        params: None,
        playlist_id: None,
        laid: None,
        card_memory_short: false,
        tracks_asked: None,
    }
}

fn failed_request_job(request: CreateMusicJobRequest, engine_id: String, error: impl Into<SongError>) -> MusicJob {
    let error = error.into();
    MusicJob {
        derived: None,
        cover_prompt: None,
        title: request.title.clone(),
        id: format!("rejected-{}", uuid_suffix()),
        client_ref: request.client_ref.clone(),
        submitted_at: unix_millis(),
        engine_id,
        status: MusicJobStatus::Failed,
        dispatch: MusicJobDispatch::NotConfigured,
        phase: MusicJobPhase::Failed,
        style: request.style,
        lyrics: request.lyrics,
        duration_seconds: request.duration_seconds.unwrap_or_default(),
        generation_settings: Value::Null,
        song: None,
        songs: vec![],
        message: error.to_string(),
        code: error.code(),
        params: error.code().map(|_| error.params()),
        playlist_id: None,
        laid: None,
        card_memory_short: false,
        tracks_asked: None,
    }
}

fn uuid_suffix() -> String {
    uuid::Uuid::now_v7().to_string()
}

/// yue-server has no queued state: a job is `running` from the moment it is
/// accepted, whether the worker has reached it or not.
fn apply_remote_status(job: &mut MusicJob, remote_status: &str, failure: Option<SongError>) {
    match remote_status {
        "running" => {
            job.status = MusicJobStatus::Running;
            job.phase = MusicJobPhase::Running;
            job.message = "The engine has this job.".into();
        }
        "done" => {
            job.status = MusicJobStatus::Completed;
            job.phase = MusicJobPhase::Completed;
            job.message = "The engine finished this job.".into();
        }
        "failed" => job.fail(failure.unwrap_or(SongError::EngineFailed)),
        "cancelled" => {
            job.status = MusicJobStatus::Cancelled;
            job.dispatch = MusicJobDispatch::Cancelled;
            job.phase = MusicJobPhase::Cancelled;
            job.message = "The engine cancelled this job.".into();
        }
        other => {
            job.status = MusicJobStatus::Failed;
            job.phase = MusicJobPhase::Failed;
            job.message = format!("The engine returned an unknown job status: {other}");
        }
    }
}

fn api_error(status: StatusCode, error: String) -> (StatusCode, Json<ApiError>) {
    (status, Json(ApiError { error, code: None }))
}

fn typed_coded_error(status: StatusCode, code: &'static str, error: impl Into<String>) -> (StatusCode, Json<ApiError>) {
    (status, Json(ApiError { error: error.into(), code: Some(code) }))
}

fn karaoke_error(status: StatusCode, code: &'static str) -> (StatusCode, Json<ApiError>) {
    typed_coded_error(status, code, code)
}

/// A refusal the window words in the person's language: a stable `code`, and the system's words in `error`.
pub(crate) fn coded_error(status: StatusCode, code: &str, error: impl Into<String>) -> (StatusCode, Json<Value>) {
    (status, Json(serde_json::json!({ "error": error.into(), "code": code })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::Method;

    async fn library_json_request(app: &Router, method: Method, path: &str, body: &str) -> (StatusCode, Value) {
        let request = Request::builder().method(method).uri(path).header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_owned())).unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), 8192).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[test]
    fn stems_run_reports_a_stage_while_it_works_and_a_code_when_it_ends_badly() {
        let queued = SeparationRun::queued("s1");
        let shown = serde_json::to_value(&queued).unwrap();
        assert_eq!(shown["stage"], "queued");
        assert_eq!(shown["done"], false);
        assert!(shown["code"].is_null());

        let mut run = SeparationRun::queued("s1");
        run.stage = "separating";
        assert_eq!(serde_json::to_value(&run).unwrap()["stage"], "separating");

        let mut done = SeparationRun::queued("s1");
        done.finish(Ok((vec!["vocals".into()], true)), Some(Ok((vec!["l1".into()], None))), false);
        assert!(done.done && done.error.is_none() && done.code.is_none());
        assert_eq!((done.stage, done.stems.clone(), done.library_songs.clone(), done.used_gpu), ("done", vec!["vocals".to_string()], vec!["l1".to_string()], Some(true)));

        let mut stopped = SeparationRun::queued("s1");
        stopped.finish(Err(anyhow::anyhow!("Separation cancelled.")), None, true);
        assert!(stopped.done);
        assert_eq!((stopped.stage, stopped.code), ("stopped", Some("cancelled")));

        let mut failed = SeparationRun::queued("s1");
        failed.finish(Err(anyhow::anyhow!("out of memory")), None, false);
        assert_eq!((failed.stage, failed.code), ("done", Some("separation_failed")));
        assert_eq!(failed.error.as_deref(), Some("out of memory"));

        let mut lost = SeparationRun::queued("s1");
        lost.finish(Ok((vec!["vocals".into()], false)), Some(Err(anyhow::anyhow!("disk full"))), false);
        assert_eq!(lost.code, Some("stems_not_in_library"));
        assert!(lost.error.unwrap().contains("disk full"));
        let mut partly = SeparationRun::queued("s1");
        partly.finish(Ok((vec![], false)), Some(Ok((vec![], Some("one stem missing".into())))), false);
        assert_eq!(partly.code, Some("stems_not_in_library"));
    }

    #[test]
    fn stems_only_a_run_of_that_song_in_progress_can_be_stopped() {
        assert!(!SeparationRun::stoppable(&None, "s1"));
        let mut run = Some(SeparationRun::queued("s1"));
        assert!(SeparationRun::stoppable(&run, "s1"));
        assert!(!SeparationRun::stoppable(&run, "s2"));
        run.as_mut().unwrap().finish(Err(anyhow::anyhow!("stopped")), None, true);
        assert!(!SeparationRun::stoppable(&run, "s1"));
    }

    #[tokio::test]
    async fn stems_delete_answers_409_no_separation_running_unless_that_song_is_being_separated() {
        let control = SeparationControl { run: Arc::new(RwLock::new(None)), stop: Arc::new(std::sync::atomic::AtomicBool::new(false)) };
        let app = Router::new().route("/v1/library/songs/{id}/stems", axum::routing::delete(cancel_separation)).with_state(control.clone());
        let (status, error) = library_json_request(&app, Method::DELETE, "/v1/library/songs/s1/stems", "").await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(error["code"], "no_separation_running");
        assert!(!control.stop.load(std::sync::atomic::Ordering::Relaxed), "a refused stop does not stop the next separation");

        *control.run.write().await = Some(SeparationRun::queued("s1"));
        let (status, error) = library_json_request(&app, Method::DELETE, "/v1/library/songs/s2/stems", "").await;
        assert_eq!(status, StatusCode::CONFLICT, "the run belongs to another song");
        assert_eq!(error["code"], "no_separation_running");
        assert!(!control.stop.load(std::sync::atomic::Ordering::Relaxed));

        let (status, stopped) = library_json_request(&app, Method::DELETE, "/v1/library/songs/s1/stems", "").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(stopped, serde_json::json!({ "cancelled": true, "song_id": "s1" }));
        assert!(control.stop.load(std::sync::atomic::Ordering::Relaxed));

        control.stop.store(false, std::sync::atomic::Ordering::Relaxed);
        control.run.write().await.as_mut().unwrap().finish(Err(anyhow::anyhow!("stopped")), None, true);
        let (status, error) = library_json_request(&app, Method::DELETE, "/v1/library/songs/s1/stems", "").await;
        assert_eq!(status, StatusCode::CONFLICT, "a run that has ended cannot be stopped");
        assert_eq!(error["code"], "no_separation_running");
    }

    #[tokio::test]
    async fn library_rating_validates_requests_and_preserves_likes_and_undo_order() {
        use serde_json::json;

        let directory = tempfile::tempdir().unwrap();
        let library = library::Library::open_at(directory.path().join("library.sqlite"), directory.path().join("media")).unwrap();
        let create_song = |title: &str| library.create_song(serde_json::from_value(json!({
            "title": title, "engine_id": "test", "metadata": { "tags": ["demo"] },
        })).unwrap()).unwrap();
        let song = create_song("Rate this");
        let other = create_song("Like only");
        let app = Router::new()
            .route("/v1/library/songs/{id}/rating", axum::routing::put(set_library_song_rating))
            .route("/v1/library/songs/{id}/liked", axum::routing::put(set_library_song_liked))
            .route("/v1/library/liked", get(library_liked))
            .with_state(library.clone());
        let rating = format!("/v1/library/songs/{}/rating", song.id);
        let liked = format!("/v1/library/songs/{}/liked", song.id);
        for input in [
            "{}", "null", "[]", "4", r#"{"rating":"4"}"#, r#"{"rating":true}"#, r#"{"rating":{}}"#,
            r#"{"rating":2.5}"#, r#"{"rating":2.0}"#, r#"{"rating":-1}"#, r#"{"rating":0}"#, r#"{"rating":6}"#, r#"{"rating": "#,
        ] {
            let (status, error) = library_json_request(&app, Method::PUT, &rating, input).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{input}");
            assert_eq!(error["code"], "invalid_rating");
        }
        assert_eq!(library.get_song(&song.id).unwrap().unwrap().metadata, song.metadata);
        let (status, error) = library_json_request(&app, Method::PUT, "/v1/library/songs/missing/rating", r#"{"rating":null}"#).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(error["code"], "song_not_found");

        let (status, rated) = library_json_request(&app, Method::PUT, &rating, r#"{"rating":1}"#).await;
        assert_eq!(status, StatusCode::OK);
        let rated: library::Song = serde_json::from_value(rated).unwrap();
        assert_eq!(rated.id, song.id);
        assert_eq!(rated.title, song.title);
        assert_eq!(rated.updated_at, song.updated_at);
        assert_eq!(rated.metadata["liked"], true);
        assert_eq!(rated.metadata["rating"], 1);
        assert!(rated.metadata["liked_at"].as_str().unwrap().parse::<u64>().unwrap() > 0);
        let (status, changed) = library_json_request(&app, Method::PUT, &rating, r#"{"rating":5}"#).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(changed["metadata"]["rating"], 5);
        assert_eq!(changed["metadata"]["liked_at"], rated.metadata["liked_at"]);
        let (status, cleared) = library_json_request(&app, Method::PUT, &rating, r#"{"rating":null}"#).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(cleared["metadata"]["liked"], true);
        assert_eq!(cleared["metadata"]["liked_at"], rated.metadata["liked_at"]);
        assert!(cleared["metadata"].get("rating").is_none());
        let (status, before_invalid) = library_json_request(&app, Method::PUT, &liked, r#"{"liked":false}"#).await;
        assert_eq!(status, StatusCode::OK);

        let other_liked = format!("/v1/library/songs/{}/liked", other.id);
        let (status, old_like) = library_json_request(&app, Method::PUT, &other_liked, r#"{"liked":true}"#).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(old_like["metadata"]["liked"], true);
        assert!(old_like["metadata"].get("rating").is_none());
        for stamp in ["-1", "18446744073709551616", "2026-12-01T00:00:00Z"] {
            let input = json!({"liked":true, "liked_at":stamp}).to_string();
            let (status, error) = library_json_request(&app, Method::PUT, &liked, &input).await;
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(error["code"], "invalid_liked_at");
        }
        let still_unliked = library.get_song(&song.id).unwrap().unwrap();
        assert_eq!(still_unliked.metadata, before_invalid["metadata"]);

        let (status, liked_earlier) = library_json_request(&app, Method::PUT, &liked, r#"{"liked":true,"liked_at":"0"}"#).await;
        assert_eq!(status, StatusCode::OK);
        let stamp = &liked_earlier["metadata"]["liked_at"];
        assert_eq!(stamp, "0");
        assert_eq!(library_json_request(&app, Method::PUT, &rating, r#"{"rating":4}"#).await.0, StatusCode::OK);
        let (status, mut before) = library_json_request(&app, Method::GET, "/v1/library/liked", "").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(before[0]["id"], other.id);
        assert_eq!(before[1]["id"], song.id);

        let (status, unliked) = library_json_request(&app, Method::PUT, &liked, r#"{"liked":false}"#).await;
        assert_eq!(status, StatusCode::OK);
        assert!(unliked["metadata"]["reaction_revision"].is_string());
        assert_eq!(unliked["metadata"], json!({
            "tags": song.metadata["tags"], "reaction_revision": unliked["metadata"]["reaction_revision"],
        }));
        let input = json!({"liked":true, "liked_at":stamp}).to_string();
        assert_eq!(library_json_request(&app, Method::PUT, &liked, &input).await.0, StatusCode::OK);
        assert_eq!(library_json_request(&app, Method::PUT, &rating, r#"{"rating":4}"#).await.0, StatusCode::OK);
        let (status, after) = library_json_request(&app, Method::GET, "/v1/library/liked", "").await;
        assert_eq!(status, StatusCode::OK);
        assert_ne!(before[1]["metadata"]["reaction_revision"], after[1]["metadata"]["reaction_revision"]);
        before[1]["metadata"]["reaction_revision"] = after[1]["metadata"]["reaction_revision"].clone();
        assert_eq!(after, before);
    }

    #[tokio::test]
    async fn library_liked_undo_and_rating_retry_compare_the_stored_reaction() {
        use serde_json::json;

        let directory = tempfile::tempdir().unwrap();
        let db_path = directory.path().join("library.sqlite");
        let media_path = directory.path().join("media");
        let library = library::Library::open_at(db_path.clone(), media_path.clone()).unwrap();
        let agent = library::Library::open_at(db_path, media_path).unwrap();
        let song = library.create_song(serde_json::from_value(json!({
            "title": "Track", "engine_id": "test", "metadata": { "note": "Keep this" },
        })).unwrap()).unwrap();
        let app = Router::new()
            .route("/v1/library/songs/{id}/rating", axum::routing::put(set_library_song_rating))
            .route("/v1/library/songs/{id}/liked", axum::routing::put(set_library_song_liked))
            .with_state(library.clone());
        let liked = format!("/v1/library/songs/{}/liked", song.id);
        let rating = format!("/v1/library/songs/{}/rating", song.id);
        let stamp = "8640000000001";
        library.set_song_liked_at(&song.id, true, Some(stamp)).unwrap().unwrap();
        let cached = library.set_song_rating(&song.id, Some(3)).unwrap().unwrap();
        let from_agent = agent.set_song_rating(&song.id, Some(5)).unwrap().unwrap();
        let remove = r#"{"liked":false,"include_previous":true}"#;
        let (status, unlike) = library_json_request(&app, Method::PUT, &liked, remove).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(cached.metadata["rating"], 3);
        assert_eq!(unlike["previous_reaction"], json!({
            "liked":true, "liked_at":stamp, "rating":5, "revision":from_agent.metadata["reaction_revision"],
        }));
        assert_eq!(unlike["song"]["metadata"], json!({
            "note": "Keep this", "reaction_revision": unlike["song"]["metadata"]["reaction_revision"],
        }));

        let undo = |unlike: &Value| json!({
            "liked": true, "liked_at": unlike["previous_reaction"]["liked_at"], "rating": unlike["previous_reaction"]["rating"],
            "expected_reaction": {
                "liked": false, "liked_at": null, "rating": null,
                "revision": unlike["song"]["metadata"]["reaction_revision"],
            },
        }).to_string();
        let restore = undo(&unlike);
        let mut invalid_target: Value = serde_json::from_str(&restore).unwrap();
        invalid_target["liked"] = json!(false);
        let (status, rejected) = library_json_request(&app, Method::PUT, &liked, &invalid_target.to_string()).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(rejected["code"], "invalid_reaction");
        assert_eq!(library.get_song(&song.id).unwrap().unwrap().metadata, unlike["song"]["metadata"]);

        invalid_target["liked"] = json!(true);
        for malformed in [
            Value::Null,
            json!(false),
            json!({"liked":false}),
            json!({"liked":false,"liked_at":null,"rating":"3","revision":null}),
            json!({"liked":false,"liked_at":null,"rating":6,"revision":null}),
            json!({"liked":false,"liked_at":null,"rating":null,"revision":42}),
        ] {
            invalid_target["expected_reaction"] = malformed.clone();
            for (path, payload) in [
                (&liked, invalid_target.to_string()),
                (&rating, json!({"rating":2,"expected_reaction":malformed}).to_string()),
            ] {
                let (status, rejected) = library_json_request(&app, Method::PUT, path, &payload).await;
                assert_eq!(status, StatusCode::BAD_REQUEST);
                assert_eq!(rejected["code"], "invalid_reaction");
                assert_eq!(library.get_song(&song.id).unwrap().unwrap().metadata, unlike["song"]["metadata"]);
            }
        }

        let mut invalid_stamp: Value = serde_json::from_str(&restore).unwrap();
        for stamp in ["", "not a timestamp", "-1", "18446744073709551616", "2026-02-30T00:00:00Z", "2026-02-30"] {
            invalid_stamp["liked_at"] = json!(stamp);
            let (status, rejected) = library_json_request(&app, Method::PUT, &liked, &invalid_stamp.to_string()).await;
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(rejected["code"], "invalid_liked_at");
            assert_eq!(library.get_song(&song.id).unwrap().unwrap().metadata, unlike["song"]["metadata"]);
        }

        let (status, restored) = library_json_request(&app, Method::PUT, &liked, &restore).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(restored["metadata"], json!({
            "liked": true, "liked_at": stamp, "rating": 5, "note": "Keep this",
            "reaction_revision": restored["metadata"]["reaction_revision"],
        }));
        assert_eq!(restored["updated_at"], song.updated_at);

        library.set_song_rating(&song.id, Some(3)).unwrap().unwrap();
        let (status, removed) = library_json_request(&app, Method::PUT, &liked, remove).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(removed["previous_reaction"]["rating"], 3);
        agent.set_song_liked_at(&song.id, true, Some("25")).unwrap().unwrap();
        let agent_song = agent.set_song_rating(&song.id, Some(5)).unwrap().unwrap();
        let (status, rejected) = library_json_request(&app, Method::PUT, &liked, &undo(&removed)).await;
        let agent_revision = &agent_song.metadata["reaction_revision"];
        let agent_reaction = json!({"liked":true,"liked_at":"25","rating":5,"revision":agent_revision});
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(rejected["code"], "reaction_conflict");
        assert_eq!(rejected["current_reaction"], agent_reaction);
        assert_eq!(library.get_song(&song.id).unwrap().unwrap().metadata, agent_song.metadata);

        let retry = |expected_reaction| json!({"rating": 2, "expected_reaction": expected_reaction}).to_string();
        for stale in [
            json!({"liked":true,"liked_at":"25","rating":3,"revision":agent_revision}),
            json!({"liked":true,"liked_at":stamp,"rating":5,"revision":agent_revision}),
        ] {
            let (status, rejected) = library_json_request(&app, Method::PUT, &rating, &retry(stale)).await;
            assert_eq!(status, StatusCode::CONFLICT);
            assert_eq!(rejected["current_reaction"], agent_reaction);
            assert_eq!(library.get_song(&song.id).unwrap().unwrap().metadata, agent_song.metadata);
        }
        agent.set_song_rating(&song.id, Some(4)).unwrap().unwrap();
        let cycled = agent.set_song_rating(&song.id, Some(5)).unwrap().unwrap();
        let (status, rejected) = library_json_request(&app, Method::PUT, &rating, &retry(agent_reaction.clone())).await;
        assert_eq!(status, StatusCode::CONFLICT);
        let new_revision = &cycled.metadata["reaction_revision"];
        assert_ne!(agent_revision, new_revision);
        assert_eq!(rejected["current_reaction"], json!({"liked":true,"liked_at":"25","rating":5,"revision":new_revision}));
        assert_eq!(library.get_song(&song.id).unwrap().unwrap().metadata, cycled.metadata);

        let (status, rated) = library_json_request(&app, Method::PUT, &rating, &retry(rejected["current_reaction"].clone())).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(rated["metadata"], json!({
            "liked":true, "liked_at":"25", "rating":2, "note":"Keep this",
            "reaction_revision": rated["metadata"]["reaction_revision"],
        }));

        let (status, desktop_unlike) = library_json_request(&app, Method::PUT, &liked, remove).await;
        assert_eq!(status, StatusCode::OK);
        agent.set_song_rating(&song.id, Some(5)).unwrap().unwrap();
        let agent_unliked = agent.set_song_liked(&song.id, false).unwrap().unwrap();
        let (status, rejected) = library_json_request(&app, Method::PUT, &liked, &undo(&desktop_unlike)).await;
        assert_eq!(status, StatusCode::CONFLICT);
        let new_revision = &agent_unliked.metadata["reaction_revision"];
        assert_ne!(desktop_unlike["song"]["metadata"]["reaction_revision"], *new_revision);
        assert_eq!(rejected["current_reaction"], json!({"liked":false,"liked_at":null,"rating":null,"revision":new_revision}));
        assert_eq!(library.get_song(&song.id).unwrap().unwrap().metadata, agent_unliked.metadata);
    }

    #[tokio::test]
    async fn library_liked_undo_and_rating_retry_reject_trashed_songs() {
        use serde_json::json;

        let directory = tempfile::tempdir().unwrap();
        let library = library::Library::open_at(directory.path().join("library.sqlite"), directory.path().join("media")).unwrap();
        let song = library.create_song(serde_json::from_value(json!({
            "title": "Track", "engine_id": "test",
        })).unwrap()).unwrap();
        library.set_song_rating(&song.id, Some(3)).unwrap().unwrap();
        let app = Router::new()
            .route("/v1/library/songs/{id}/rating", axum::routing::put(set_library_song_rating))
            .route("/v1/library/songs/{id}/liked", axum::routing::put(set_library_song_liked))
            .with_state(library.clone());
        let liked = format!("/v1/library/songs/{}/liked", song.id);
        let rating = format!("/v1/library/songs/{}/rating", song.id);
        let (status, removed) = library_json_request(&app, Method::PUT, &liked, r#"{"liked":false,"include_previous":true}"#).await;
        assert_eq!(status, StatusCode::OK);
        let trashed = library.set_song_trashed(&song.id, true, None).unwrap().unwrap();
        let expected = json!({
            "liked":false,"liked_at":null,"rating":null,"revision":removed["song"]["metadata"]["reaction_revision"],
        });
        let restore = json!({
            "liked":true,"liked_at":removed["previous_reaction"]["liked_at"],"rating":3,"expected_reaction":expected,
        }).to_string();
        let retry = json!({"rating":5,"expected_reaction":expected}).to_string();
        for (path, payload) in [(&liked, restore), (&rating, retry)] {
            let (status, rejected) = library_json_request(&app, Method::PUT, path, &payload).await;
            assert_eq!(status, StatusCode::NOT_FOUND);
            assert_eq!(rejected["error"], "Song not found");
            assert_eq!(rejected["code"], if path == &rating { json!("song_not_found") } else { Value::Null });
            assert_eq!(library.get_song(&song.id).unwrap().unwrap().metadata, trashed.metadata);
        }

        let (status, rated) = library_json_request(&app, Method::PUT, &rating, r#"{"rating":5}"#).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(rated["metadata"]["rating"], 5);
        assert!(rated["metadata"]["liked_at"].is_string());
        let (status, rejected) = library_json_request(
            &app, Method::PUT, &liked, r#"{"liked":false,"include_previous":true}"#,
        ).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(rejected["error"], "Song not found");
        assert_eq!(library.get_song(&song.id).unwrap().unwrap().metadata, rated["metadata"]);

        let (status, unliked) = library_json_request(&app, Method::PUT, &liked, r#"{"liked":false}"#).await;
        assert_eq!(status, StatusCode::OK);
        assert!(unliked["metadata"].get("liked").is_none());
        assert_eq!(unliked["metadata"]["deleted_at"], trashed.metadata["deleted_at"]);
    }

    #[tokio::test]
    async fn library_liked_undo_and_rating_retry_support_legacy_metadata() {
        use serde_json::json;

        let directory = tempfile::tempdir().unwrap();
        let library = library::Library::open_at(directory.path().join("library.sqlite"), directory.path().join("media")).unwrap();
        let create_song = |stamp: &str| library.create_song(serde_json::from_value(json!({
            "title": "Legacy", "engine_id": "test", "metadata": { "liked": true, "liked_at": stamp, "rating": 3.0 },
        })).unwrap()).unwrap();
        let app = Router::new()
            .route("/v1/library/songs/{id}/rating", axum::routing::put(set_library_song_rating))
            .route("/v1/library/songs/{id}/liked", axum::routing::put(set_library_song_liked))
            .with_state(library.clone());

        for stamp in [
            "2026-12-01T00:00:00.125Z",
            "2026-12-01",
            "2026-12-01T12:00:00",
            "Tue, 01 Dec 2026 12:00:00 GMT",
        ] {
            let song = create_song(stamp);
            let liked = format!("/v1/library/songs/{}/liked", song.id);
            let (status, removed) = library_json_request(&app, Method::PUT, &liked, r#"{"liked":false,"include_previous":true}"#).await;
            assert_eq!(status, StatusCode::OK);
            let original = &removed["previous_reaction"];
            assert_eq!(*original, json!({"liked":true,"liked_at":stamp,"rating":3,"revision":null}));

            let (status, rejected) = library_json_request(
                &app, Method::PUT, &liked, &json!({"liked":true,"liked_at":stamp}).to_string(),
            ).await;
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(rejected["code"], "invalid_liked_at");

            let undo = json!({
                "liked": original["liked"], "liked_at": original["liked_at"], "rating": original["rating"],
                "expected_reaction": {"liked":false,"liked_at":null,"rating":null,"revision":removed["song"]["metadata"]["reaction_revision"]},
            });
            let mut edited_undo = undo.clone();
            edited_undo["liked_at"] = json!("unknown timestamp");
            let (status, rejected) = library_json_request(&app, Method::PUT, &liked, &edited_undo.to_string()).await;
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(rejected["code"], "invalid_liked_at");
            assert_eq!(library.get_song(&song.id).unwrap().unwrap().metadata, removed["song"]["metadata"]);

            let undo = undo.to_string();
            let (status, restored) = library_json_request(&app, Method::PUT, &liked, &undo).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(restored["metadata"]["liked_at"], stamp);
            assert_eq!(restored["metadata"]["rating"], 3);
            assert!(restored["metadata"].get("reaction_undo_liked_at").is_none());

            let (status, replay) = library_json_request(&app, Method::PUT, &liked, &undo).await;
            assert_eq!(status, StatusCode::CONFLICT);
            assert_eq!(replay["current_reaction"]["liked_at"], stamp);
            assert_eq!(library.get_song(&song.id).unwrap().unwrap().metadata, restored["metadata"]);

            let for_rating = create_song(stamp);
            let rating = format!("/v1/library/songs/{}/rating", for_rating.id);
            let retry = json!({"rating":4,"expected_reaction":original}).to_string();
            let (status, rated) = library_json_request(&app, Method::PUT, &rating, &retry).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(rated["metadata"]["liked_at"], stamp);
            assert_eq!(rated["metadata"]["rating"], 4);
        }

        let without_stamp = library.create_song(serde_json::from_value(json!({
            "title": "Legacy without timestamp", "engine_id": "test", "metadata": { "liked": true },
        })).unwrap()).unwrap();
        let liked = format!("/v1/library/songs/{}/liked", without_stamp.id);
        let (status, removed) = library_json_request(&app, Method::PUT, &liked, r#"{"liked":false,"include_previous":true}"#).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(removed["previous_reaction"], json!({"liked":true,"liked_at":null,"rating":null,"revision":null}));
        let restore = json!({
            "liked": true,
            "expected_reaction": {"liked":false,"liked_at":null,"rating":null,"revision":removed["song"]["metadata"]["reaction_revision"]},
        }).to_string();
        let (status, restored) = library_json_request(&app, Method::PUT, &liked, &restore).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(restored["metadata"]["liked"], true);
        assert!(restored["metadata"].get("liked_at").is_none());
        assert!(restored["metadata"].get("rating").is_none());
    }

    #[tokio::test]
    async fn library_stems_and_processed_tracks_do_not_inherit_reactions() {
        #[derive(Clone)]
        struct Fixture {
            library: library::Library,
            run: Arc<RwLock<Option<processing::ProcessRun>>>,
        }
        impl axum::extract::FromRef<Fixture> for library::Library {
            fn from_ref(state: &Fixture) -> Self { state.library.clone() }
        }
        impl axum::extract::FromRef<Fixture> for Arc<RwLock<Option<processing::ProcessRun>>> {
            fn from_ref(state: &Fixture) -> Self { state.run.clone() }
        }

        let directory = tempfile::tempdir().unwrap();
        let media = directory.path().join("media");
        let workspace = processing::workspace(&media);
        fs::create_dir_all(&workspace).unwrap();
        let library = library::Library::open_at(directory.path().join("library.sqlite"), media).unwrap();
        let source = library.create_song(serde_json::from_value(serde_json::json!({
            "title": "Source", "engine_id": "test",
        })).unwrap()).unwrap();
        library.set_song_rating(&source.id, Some(5)).unwrap().unwrap();

        let stem_path = library_stem_path(&library, &source.id, "vocals");
        let spec = hound::WavSpec { channels: 1, sample_rate: 16000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut wav = hound::WavWriter::create(&stem_path, spec).unwrap();
        wav.write_sample(10i16).unwrap();
        wav.finalize().unwrap();
        let (stems, problem) = stems_into_library(&library, &source.id, &["vocals".into()], "fixture").unwrap();
        assert!(problem.is_none());
        assert_eq!(stems.len(), 1);
        let stem = library.get_song(&stems[0]).unwrap().unwrap();

        let preview = "preview.wav";
        fs::copy(&stem_path, workspace.join(preview)).unwrap();
        let run = processing::ProcessRun {
            id: "fixture".into(), song_id: source.id.clone(), stages: vec!["normalize"], stage: None,
            done: true, error: None, preview: Some(preview.into()), preview_ready: true,
            request: processing::ProcessRequest::default(),
        };
        let state = Fixture { library: library.clone(), run: Arc::new(RwLock::new(Some(run))) };
        let app = Router::new().route("/v1/processing/keep", post(keep_processing)).with_state(state);
        let (status, processed) = library_json_request(&app, Method::POST, "/v1/processing/keep", "{}").await;
        assert_eq!(status, StatusCode::OK, "{processed}");
        let processed: library::Song = serde_json::from_value(processed).unwrap();
        let processed = library.get_song(&processed.id).unwrap().unwrap();
        for (track, tool) in [(stem, "stems"), (processed, "processing")] {
            assert_eq!(derived_from(&track), Some((source.id.as_str(), tool)));
            for key in ["liked", "liked_at", "rating"] {
                assert!(track.metadata.get(key).is_none(), "{tool} inherited {key}");
            }
        }
        let liked = library.liked_songs().unwrap();
        assert_eq!(liked.len(), 1);
        assert_eq!(liked[0].id, source.id);
        assert_eq!(liked[0].metadata["rating"], 5);
    }

    #[tokio::test]
    async fn library_media_keeps_serving_the_requested_take_after_switching() {
        let directory = tempfile::tempdir().unwrap();
        let media = directory.path().join("media");
        fs::create_dir(&media).unwrap();
        let original = media.join("original.wav");
        fs::write(&original, b"original").unwrap();
        fs::write(media.join("a.wav"), b"take A").unwrap();
        fs::write(media.join("b.wav"), b"take B").unwrap();
        let library = library::Library::open_at(directory.path().join("library.sqlite"), media).unwrap();
        let song = library.create_song(serde_json::from_value(serde_json::json!({
            "title": "Take", "engine_id": "test", "audio_path": original,
            "metadata": {
                "original_audio_path": original,
                "audio_versions": [{ "id": "a", "file": "a.wav" }, { "id": "b", "file": "b.wav" }],
            },
        })).unwrap()).unwrap();
        library.select_song_version(&song.id, "a").unwrap().unwrap();
        let app = Router::new().route("/v1/library/media/{song_id}", get(library_media)).with_state(library.clone());
        let url = format!("/v1/library/media/{}", song.id);
        let take_a = format!("{url}?audioVersion=a");
        let request = |uri: &str, range: Option<&str>| {
            let mut builder = axum::http::Request::builder().uri(uri);
            if let Some(range) = range {
                builder = builder.header(header::RANGE, range);
            }
            app.clone().oneshot(builder.body(Body::empty()).unwrap())
        };
        assert_eq!(request(&take_a, None).await.unwrap().status(), StatusCode::OK);
        library.select_song_version(&song.id, "b").unwrap().unwrap();

        for (uri, range, status, bytes) in [
            (take_a, None, StatusCode::OK, &b"take A"[..]),
            (format!("{url}?audioVersion=a"), Some("bytes=2-5"), StatusCode::PARTIAL_CONTENT, &b"ke A"[..]),
            (format!("{url}?audioVersion=original"), None, StatusCode::OK, &b"original"[..]),
            (url.clone(), None, StatusCode::OK, &b"take B"[..]),
        ] {
            let response = request(&uri, range).await.unwrap();
            assert_eq!(response.status(), status);
            if range.is_some() {
                assert_eq!(response.headers()[header::CONTENT_RANGE], "bytes 2-5/6");
            }
            assert_eq!(axum::body::to_bytes(response.into_body(), 512).await.unwrap().as_ref(), bytes);
        }
        let missing = request(&format!("{url}?audioVersion=unknown"), None).await.unwrap();
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
        let body = axum::body::to_bytes(missing.into_body(), 512).await.unwrap();
        assert!(serde_json::from_slice::<Value>(&body).unwrap()["error"].is_string());
    }

    #[test]
    fn openrouter_defaults_only_fill_empty_models_for_active_cloud_providers() {
        use serde_json::json;
        let catalog = serde_json::from_value(json!({ "models": [
            { "id": "catalog/asr", "name": "ASR", "capabilities": ["speech_to_text"],
              "input_modalities": [], "output_modalities": [], "supported_parameters": [] },
            { "id": "catalog/assistant", "name": "Assistant", "capabilities": ["prompt_enhancement"],
              "input_modalities": [], "output_modalities": [], "supported_parameters": [] },
            { "id": "catalog/cover", "name": "Cover", "capabilities": ["cover_art"],
              "input_modalities": [], "output_modalities": [], "supported_parameters": [] },
        ] })).unwrap();
        let mut configuration = StudioConfiguration::default();
        let mut karaoke = lyrics_sync::LyricsSyncConfig {
            provider: lyrics_sync::AsrProvider::OpenRouter,
            openrouter_model: Some("user/asr".into()),
            ..Default::default()
        };
        let mut assistant = AssistantConfig { provider: AssistantProvider::Agent, ..Default::default() };

        let changed = fill_openrouter_defaults(&catalog, &mut configuration, &mut karaoke, &mut assistant);
        assert_eq!(changed, [Capability::CoverArt]);
        assert_eq!(karaoke.openrouter_model.as_deref(), Some("user/asr"));
        assert_eq!(assistant.provider, AssistantProvider::Agent);
        assert_eq!(assistant.openrouter_model, None);
        let cover = configuration.selections.iter_mut().find(|selection| selection.capability == Capability::CoverArt).unwrap();
        assert_eq!(cover.cloud_model.as_deref(), Some("catalog/cover"));
        cover.mode = ExecutionMode::Local;
        cover.cloud_model = None;
        assistant.provider = AssistantProvider::OpenRouter;
        karaoke.openrouter_model = Some("  ".into());

        let changed = fill_openrouter_defaults(&catalog, &mut configuration, &mut karaoke, &mut assistant);
        assert_eq!(changed, [Capability::SpeechToText, Capability::PromptEnhancement]);
        assert_eq!(karaoke.openrouter_model.as_deref(), Some("catalog/asr"));
        assert_eq!(assistant.openrouter_model.as_deref(), Some("catalog/assistant"));
        assert!(configuration.selections.iter().find(|selection| selection.capability == Capability::CoverArt).unwrap().cloud_model.is_none());
        assert!(fill_openrouter_defaults(&catalog, &mut configuration, &mut karaoke, &mut assistant).is_empty());
    }

    #[test]
    fn cover_lyrics_use_the_library_vocal_stem_when_it_exists() {
        let directory = tempfile::tempdir().unwrap();
        let media = directory.path().join("media");
        std::fs::create_dir(&media).unwrap();
        let library = library::Library::open_at(directory.path().join("library.sqlite"), media.clone()).unwrap();
        let mix = media.join("mix.wav");
        std::fs::write(&mix, b"mix").unwrap();
        let song = library.create_song(serde_json::from_value(serde_json::json!({
            "title": "Cover", "audio_path": mix, "engine_id": "test"
        })).unwrap()).unwrap();
        let vocals = media.join(format!("{}-vocals.wav", song.id));
        let selected = cover_lyrics_source(&library, &song, vocals.clone()).unwrap();
        assert_eq!(selected.name(), "mix");
        assert_eq!(std::fs::read(selected.path()).unwrap(), b"mix");
        std::fs::write(&vocals, b"isolated vocals").unwrap();
        let selected = cover_lyrics_source(&library, &song, vocals.clone()).unwrap();
        assert_eq!(selected, LyricsSource::Vocals(vocals.clone()));
        assert_eq!(selected.name(), "vocals");
        assert_eq!(std::fs::read(selected.path()).unwrap(), b"isolated vocals");
        let missing = library.create_song(serde_json::from_value(serde_json::json!({ "title": "Gone", "engine_id": "test" })).unwrap()).unwrap();
        assert_eq!(cover_lyrics_source(&library, &missing, media.join("none-vocals.wav")), None);
    }

    #[tokio::test]
    async fn cloud_lyrics_stream_bounded_wav_chunks_and_restore_their_start_times() {
        use base64::Engine as _;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("recording.wav");
        let spec = hound::WavSpec { channels: 1, sample_rate: 8_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut writer = hound::WavWriter::create(&path, spec).unwrap();
        for _ in 0..spec.sample_rate * 61 {
            writer.write_sample(0i16).unwrap();
        }
        writer.finalize().unwrap();

        let (send, mut chunks) = tokio::sync::mpsc::channel(1);
        let decoding = tokio::task::spawn_blocking(move || stream_lyrics_audio(&path, send));
        let mut sizes = Vec::new();
        let words = transcribe_lyrics_chunks(&mut chunks, |encoded| {
            if sizes.is_empty() {
                assert!(!decoding.is_finished(), "decoding must not buffer the whole recording before sending");
            }
            let wav = base64::engine::general_purpose::STANDARD.decode(encoded).unwrap();
            assert!(wav.len() <= 16_000 * 30 * 2 + 44);
            let reader = hound::WavReader::new(std::io::Cursor::new(wav)).unwrap();
            assert_eq!((reader.spec().sample_rate, reader.spec().channels), (16_000, 1));
            sizes.push(reader.duration());
            let result = match sizes.len() {
                1 => serde_json::json!({"words": [{"start": 1.5, "word": "first"}]}),
                2 => serde_json::json!({"text": "", "segments": []}),
                _ => serde_json::json!({"segments": [{"start": 0.25, "text": "last"}]}),
            };
            std::future::ready(Ok(result))
        }).await.unwrap();
        decoding.await.unwrap().unwrap();
        assert_eq!(sizes, [480_000, 480_000, 16_000]);
        assert_eq!(words, [(1.5, "first".to_string()), (60.25, "last".to_string())]);
    }

    #[tokio::test]
    async fn cloud_lyrics_split_in_the_pause_before_a_word_crossing_thirty_seconds() {
        use base64::Engine as _;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("sung.wav");
        let spec = hound::WavSpec { channels: 1, sample_rate: 16_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut writer = hound::WavWriter::create(&path, spec).unwrap();
        let pause = 470_400..473_600;
        let crossing_word = 476_800..486_400;
        for frame in 0..spec.sample_rate * 32 {
            let sample = if pause.contains(&frame) { 0i16 } else if crossing_word.contains(&frame) { 24_000 } else { 3_000 };
            writer.write_sample(sample).unwrap();
        }
        writer.finalize().unwrap();

        let (send, mut chunks) = tokio::sync::mpsc::channel(1);
        let decoding = tokio::task::spawn_blocking(move || stream_lyrics_audio(&path, send));
        let mut durations = Vec::new();
        let words = transcribe_lyrics_chunks(&mut chunks, |encoded| {
            let wav = base64::engine::general_purpose::STANDARD.decode(encoded).unwrap();
            let mut reader = hound::WavReader::new(std::io::Cursor::new(wav)).unwrap();
            durations.push(reader.duration());
            let loud: Vec<usize> = reader.samples::<i16>().map(Result::unwrap).enumerate()
                .filter_map(|(index, sample)| (sample > 16_000).then_some(index)).collect();
            let response = if loud.len() == crossing_word.len() {
                serde_json::json!({"words": [{"start": loud[0] as f64 / 16_000.0, "word": "whole"}]})
            } else {
                serde_json::json!({"text": "", "words": []})
            };
            std::future::ready(Ok(response))
        }).await.unwrap();
        decoding.await.unwrap().unwrap();
        assert_eq!(durations.len(), 2);
        assert!(pause.contains(&durations[0]), "the split must be in the pause: {durations:?}");
        assert_eq!(durations.iter().sum::<u32>(), spec.sample_rate * 32);
        assert_eq!(words.len(), 1);
        assert!((words[0].0 - 29.8).abs() < 1e-9);
        assert_eq!(words[0].1, "whole");
    }

    #[tokio::test]
    async fn cloud_lyrics_sends_one_chunk_for_exactly_thirty_seconds() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("recording.wav");
        let spec = hound::WavSpec { channels: 1, sample_rate: LYRICS_SAMPLE_RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut writer = hound::WavWriter::create(&path, spec).unwrap();
        let frames = spec.sample_rate * 30;
        for frame in 0..frames {
            let sample = if (470_400..473_600).contains(&frame) { 0i16 } else { 3000 };
            writer.write_sample(sample).unwrap();
        }
        writer.finalize().unwrap();

        let (send, mut chunks) = tokio::sync::mpsc::channel(1);
        let decoding = tokio::task::spawn_blocking(move || stream_lyrics_audio(&path, send));
        let (offset, samples) = chunks.recv().await.unwrap();
        assert_eq!(offset, 0.0);
        assert_eq!(samples.len(), frames as usize);
        assert!(chunks.recv().await.is_none());
        decoding.await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn mic_start_requires_a_direct_loopback_peer_and_refuses_agents() {
        let app = Router::new().route("/v1/mic/start", post(|| async { StatusCode::NO_CONTENT })
            .layer(axum::middleware::from_fn(require_host_mic_start)));
        for (peer, forwarded, agent, code) in [
            (Some("127.0.0.1:3210"), false, false, None),
            (Some("[::1]:3210"), false, false, None),
            (Some("192.0.2.1:3210"), false, false, Some("mic_host_only")),
            (Some("192.0.2.1:3210"), true, false, Some("mic_host_only")),
            (Some("127.0.0.1:3210"), true, false, Some("mic_host_only")),
            (None, false, false, Some("mic_host_only")),
            (None, false, true, Some("person_only")),
        ] {
            let mut request = axum::http::Request::post("/v1/mic/start").body(Body::empty()).unwrap();
            if let Some(peer) = peer {
                request.extensions_mut().insert(ConnectInfo(peer.parse::<SocketAddr>().unwrap()));
            }
            if forwarded {
                request.headers_mut().insert("x-forwarded-for", header::HeaderValue::from_static("127.0.0.1"));
            }
            if agent {
                request.headers_mut().insert(mcp::AGENT_HEADER, header::HeaderValue::from_static("test"));
            }
            let response = app.clone().oneshot(request).await.unwrap();
            if let Some(code) = code {
                assert_eq!(response.status(), StatusCode::FORBIDDEN);
                let body = axum::body::to_bytes(response.into_body(), 512).await.unwrap();
                assert_eq!(serde_json::from_slice::<Value>(&body).unwrap()["code"], code);
            } else {
                assert_eq!(response.status(), StatusCode::NO_CONTENT);
            }
        }
    }

    #[tokio::test]
    async fn midi_stop_during_tempo_measurement_preserves_existing_transcription() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let directory = tempfile::tempdir().unwrap();
        let output = directory.path().join("take.mid");
        let stopped = AtomicBool::new(false);
        let (start_measurement, measuring) = tokio::sync::oneshot::channel();
        let (end_measurement, measured) = tokio::sync::oneshot::channel();
        let tempo = async {
            start_measurement.send(()).unwrap();
            measured.await.unwrap()
        };
        fs::write(&output, b"existing transcription").unwrap();
        let (result, ()) = tokio::join!(
            publish_transcribed_midi(&output, b"new transcription", "test engine", tempo, || stopped.load(Ordering::Relaxed), |_| panic!("cancelled before preparing metadata")),
            async {
                measuring.await.unwrap();
                stopped.store(true, Ordering::Relaxed);
                end_measurement.send(None).unwrap();
            },
        );
        assert_eq!(result.unwrap_err().to_string(), "cancelled");
        assert_eq!(fs::read(&output).unwrap(), b"existing transcription");
        assert!(!directory.path().join("take.mid.part").exists());
    }

    #[test]
    fn mic_stop_uses_the_minimum_from_start() {
        const CHILD_DIR: &str = "YUE2_TEST_MIC_MINIMUM_DIR";
        // Run the file-backed recorder without changing the test runner's process-wide environment.
        if let Some(directory) = env::var_os(CHILD_DIR) {
            let directory = PathBuf::from(directory);
            let library = library::Library::open_at(directory.join("library.sqlite"), directory.join("media")).unwrap();
            let take = library.media_dir().join("recording.wav");
            let _ = MicStart { limit_seconds: Some(1.0), min_seconds: Some(5.0), ..MicStart::default() }.record(&take).unwrap();
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            while mic::level() < mic::SILENT_PEAK && std::time::Instant::now() < deadline {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let (status, Json(problem)) = MicStop::default().finish(&library).unwrap_err();
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(problem["code"], "too_short");
            assert!(!take.exists());
            return;
        }

        run_mic_fixture("tests::mic_stop_uses_the_minimum_from_start", CHILD_DIR);
    }

    #[test]
    fn mic_stop_keeps_the_finalized_wav_when_the_library_write_fails() {
        const CHILD_DIR: &str = "YUE2_TEST_MIC_IMPORT_DIR";
        if let Some(directory) = env::var_os(CHILD_DIR) {
            let directory = PathBuf::from(directory);
            let database = directory.join("library.sqlite");
            let library = library::Library::open_at(database.clone(), directory.join("media")).unwrap();
            rusqlite::Connection::open(database).unwrap().execute_batch(
                "CREATE TRIGGER reject_song BEFORE INSERT ON songs BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END;"
            ).unwrap();
            let take = mic_take_path(&library);
            let Json(started) = MicStart::default().record(&take).unwrap();
            assert_eq!(started["recording"], true);
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            while mic::level() < mic::SILENT_PEAK && std::time::Instant::now() < deadline {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let (status, Json(problem)) = MicStop::default().finish(&library).unwrap_err();
            assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
            assert_eq!(problem["code"], "recording_import_failed");
            let error = problem["error"].as_str().unwrap();
            assert!(error.contains("fixture write failure"));
            assert!(error.contains(&take.display().to_string()));
            assert!(mic::measure(&take).unwrap().0 >= mic::SILENT_PEAK);
            let next_take = mic_take_path(&library);
            assert_ne!(take, next_take);
            let Json(started) = MicStart::default().record(&next_take).unwrap();
            assert_eq!(started["recording"], true);
            let Json(discarded) = MicStop { discard: true, ..MicStop::default() }.finish(&library).unwrap();
            assert_eq!(discarded["discarded"], true);
            assert!(take.is_file());
            return;
        }

        run_mic_fixture("tests::mic_stop_keeps_the_finalized_wav_when_the_library_write_fails", CHILD_DIR);
    }

    fn run_mic_fixture(test: &str, child_dir: &str) {
        let directory = tempfile::tempdir().unwrap();
        let fixture = directory.path().join("mic.wav");
        let spec = hound::WavSpec { channels: 1, sample_rate: 16000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut writer = hound::WavWriter::create(&fixture, spec).unwrap();
        for _ in 0..spec.sample_rate {
            writer.write_sample(8000_i16).unwrap();
        }
        writer.finalize().unwrap();
        let output = std::process::Command::new(env::current_exe().unwrap())
            .args(["--exact", test])
            .env(child_dir, directory.path())
            .env("YUE2_STUDIO_MIC_FILE", fixture)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success() && stdout.contains("1 passed"), "{stdout}\n{}", String::from_utf8_lossy(&output.stderr));
    }

    #[test]
    fn separation_named_install_keeps_the_device_and_overrides_a_stale_engine_selection() {
        use lyrics_sync::OnnxFlavour::{Auto, Cpu, Cuda};
        use separation::Engine::{Htdemucs, Roformer};
        for runtime in [Auto, Cpu, Cuda] {
            let mut config = separation::SeparationConfig { runtime, engine: Roformer, ..Default::default() };
            assert_eq!(separation_install_choice("htdemucs", &config), Some((Htdemucs, runtime)));
            config.engine = Htdemucs;
            assert_eq!(separation_install_choice("roformer", &config), Some((Roformer, runtime)));
        }
    }

    #[test]
    fn separation_legacy_device_installs_keep_the_selected_engine_and_individual_assets() {
        use lyrics_sync::OnnxFlavour::{Auto, Cpu};
        use separation::Engine::{Htdemucs, Roformer};
        for engine in [Htdemucs, Roformer] {
            let config = separation::SeparationConfig { runtime: Cpu, engine, ..Default::default() };
            for id in ["auto", "cuda"] {
                assert_eq!(separation_install_choice(id, &config), Some((engine, Auto)));
            }
            assert_eq!(separation_install_choice("cpu", &config), Some((engine, Cpu)));
            for id in ["htdemucs-6s", "onnxruntime", "card", "unknown"] {
                assert_eq!(separation_install_choice(id, &config), None);
            }
        }
    }

    fn separation_test_download(id: &str, done: bool, error: Option<&str>) -> downloads::DownloadProgress {
        downloads::DownloadProgress {
            asset_id: id.into(), scope: Some("separation".into()), downloaded_bytes: 42, total_bytes: 100,
            done, error: error.map(str::to_owned), manual_archive: None,
        }
    }

    #[test]
    fn separation_finished_model_does_not_hide_a_running_or_failed_runtime() {
        let model = || Some(separation_test_download("htdemucs-6s", true, None));
        let running = separation_download_progress(model(), Some(separation_test_download("onnxruntime", false, None))).unwrap();
        assert_eq!(running.asset_id, "onnxruntime");
        assert!(!running.done);
        assert_eq!(running.downloaded_bytes, 42);
        let failed = separation_download_progress(model(), Some(separation_test_download("onnxruntime", true, Some("connection interrupted")))).unwrap();
        assert_eq!(failed.asset_id, "onnxruntime");
        assert!(failed.done);
        assert_eq!(failed.error.as_deref(), Some("connection interrupted"));
    }

    #[test]
    fn separation_progress_keeps_model_work_and_errors_visible_with_old_runtime_progress() {
        for (done, error) in [(false, None), (true, Some("model download failed"))] {
            let progress = separation_download_progress(
                Some(separation_test_download("htdemucs-6s", done, error)),
                Some(separation_test_download("onnxruntime", true, None)),
            ).unwrap();
            assert_eq!(progress.asset_id, "htdemucs-6s");
            assert_eq!(progress.error.as_deref(), error);
        }
        assert!(separation_download_progress(None, None).is_none());
        let runtime = separation_download_progress(None, Some(separation_test_download("onnxruntime", true, None))).unwrap();
        assert_eq!(runtime.asset_id, "onnxruntime");
    }

    #[test]
    fn a_lost_song_is_told_why_from_the_run_that_ended() {
        assert!(lost_job_reason("ggml_backend_cuda_buffer_type_alloc_buffer: allocating 2048 MB on device 0: cudaMalloc failed: out of memory").to_string().contains("ran out of memory"));
        assert!(lost_job_reason("[NAR] Step 3/16\nCUDA error: an illegal memory access was encountered\n  current device: 0").to_string().contains("(CUDA error: an illegal memory access was encountered"));
        assert!(lost_job_reason("ggml_cuda_compute_forward: MUL_MAT failed").to_string().contains("CUDA or driver error"));
        assert!(lost_job_reason("[NAR] Step 2/16, 87844 ms\n[NAR] Step 3/16\n[studio] the engine stopped answering").to_string().contains("its last line was [NAR] Step 3/16."));
        assert!(lost_job_reason("[Server] listening").to_string().contains("stopped during this song"));
        let taken = lost_job_reason("[Server] FATAL: cannot bind 127.0.0.1:18087").to_string();
        assert!(taken.contains(&format!("could not listen on port {}", music_engine::yue_server::engine_port())) && taken.contains("another program"), "{taken}");
    }

    #[test]
    fn the_run_that_ended_is_read_even_when_its_start_left_the_tail() {
        let lines = |text: &str| text.lines().map(str::to_owned).collect::<Vec<_>>();
        let ended = lines("[NAR] Step 3/16\n[studio] ---- starting yue-server ----\n[Server] Listening on 127.0.0.1:18087");
        assert_eq!(previous_run(&ended), "[NAR] Step 3/16");
        assert!(lost_job_reason(&previous_run(&ended)).to_string().contains("its last line was [NAR] Step 3/16."));
        let both = lines("[studio] ---- starting yue-server ----\n[Server] Job a: {\n[studio] ---- starting yue-server ----\n[Server] Listening on 127.0.0.1:18087");
        assert_eq!(previous_run(&both), "[studio] ---- starting yue-server ----\n[Server] Job a: {");
    }

    #[test]
    fn a_cover_recording_reaches_the_engine_as_wav_or_mp3() {
        let audio = audio_post::Stereo { left: vec![0.25; 4_800], right: vec![-0.25; 4_800], rate: 48_000 };
        let (sent, name) = engine_readable(audio_post::encode::flac(&audio).unwrap(), "Song.flac".into()).unwrap();
        assert!(sent.starts_with(b"RIFF") && name == "Song.wav", "{name}");
        let heard = audio_pcm::decode_stereo_bytes(sent, "wav").unwrap();
        assert_eq!((heard.rate, heard.left.len()), (48_000, 4_800));
        assert!((heard.left[100] - 0.25).abs() < 1e-5 && (heard.right[100] + 0.25).abs() < 1e-5);
        let wav = audio_pcm::wav24_bytes(&audio).unwrap();
        assert_eq!(engine_readable(wav.clone(), "a.wav".into()).unwrap().0, wav);
        let mp3 = b"ID3\x04\x00rest".to_vec();
        assert_eq!(engine_readable(mp3.clone(), "a.mp3".into()).unwrap().0, mp3);
        let frame = vec![0xFF, 0xFB, 0x90, 0x00];
        assert_eq!(engine_readable(frame.clone(), "a.mp3".into()).unwrap().0, frame, "a bare MPEG layer III frame");
        let adts = vec![0xFF, 0xF1, 0x50, 0x80, 0x00, 0x1F, 0xFC];
        assert!(engine_readable(adts.clone(), "a.aac".into()).map_or(true, |(sent, _)| sent != adts), "ADTS AAC is not passed on as MP3");
    }

    #[test]
    fn a_song_file_is_found_in_the_media_folder_however_its_path_is_written() {
        let root = tempfile::tempdir().unwrap();
        let media = root.path().join("media");
        std::fs::create_dir_all(&media).unwrap();
        let track = media.join("song.mp3");
        std::fs::write(&track, b"mp3").unwrap();
        std::fs::write(root.path().join("outside.mp3"), b"mp3").unwrap();
        assert!(in_media_folder(&media, &track.canonicalize().unwrap()), "a canonical path is in the folder");
        assert!(in_media_folder(&media, &track));
        assert!(!in_media_folder(&media, &root.path().join("outside.mp3")));
        assert!(!in_media_folder(&media, &media.join("missing.mp3")));
    }

    #[test]
    fn a_submitted_song_is_at_risk_from_restart_before_its_first_poll() {
        let request = serde_json::from_value(serde_json::json!({"style": "piano", "lyrics": "[verse]"})).unwrap();
        let mut job = queued_not_configured_job(request, "yue2-cpp".into());
        assert!(!song_in_engine(&job));
        job.dispatch = MusicJobDispatch::Local;
        assert!(song_in_engine(&job));
        job.status = MusicJobStatus::Running;
        assert!(song_in_engine(&job));
        job.status = MusicJobStatus::Completed;
        assert!(!song_in_engine(&job));
    }

    #[test]
    fn the_window_mark_comes_back_on_the_job() {
        let request: CreateMusicJobRequest = serde_json::from_value(serde_json::json!({ "style": "synth-pop", "lyrics": "[verse]", "client_ref": "temp_1" })).unwrap();
        let job = failed_request_job(request, "engine".into(), "x");
        assert_eq!(serde_json::to_value(&job).unwrap()["client_ref"], "temp_1");

        let agent: CreateMusicJobRequest = serde_json::from_value(serde_json::json!({ "style": "synth-pop", "lyrics": "[verse]" })).unwrap();
        let job = failed_request_job(agent, "engine".into(), "x");
        assert!(serde_json::to_value(&job).unwrap().get("client_ref").is_none());
    }

    #[test]
    fn the_library_list_leaves_the_replay_data_out_and_says_whether_it_is_kept() {
        let song = |replay: Option<Value>, codes: Option<Value>| library::Song {
            id: "s".into(), title: "t".into(), audio_path: None, caption: String::new(), lyrics: String::new(),
            metadata: serde_json::json!({}), generation_settings: serde_json::json!({}), engine_id: "yue2-cpp".into(),
            profile_id: None, replay_request: replay, audio_codes: codes, source: String::new(), created_at: String::new(), updated_at: String::new(),
        };
        let listed = listed_song(&song(Some(serde_json::json!({ "abc": "X:1" })), Some(serde_json::json!([1, 2, 3])))).unwrap();
        assert!(listed.get("replay_request").is_none() && listed.get("audio_codes").is_none());
        assert_eq!(listed["replay_available"], true);
        assert_eq!(listed_song(&song(Some(serde_json::json!({ "abc": "X:1" })), Some(Value::Null))).unwrap()["replay_available"], false);
        assert_eq!(listed_song(&song(None, None)).unwrap()["replay_available"], false);

        let mut ace = song(Some(serde_json::json!({ "duration": 30, "synth_model": "old-ace.gguf", "lm_model": "lm.gguf" })), None);
        ace.engine_id = ace::ENGINE_ID.into();
        ace.generation_settings = serde_json::json!({ "synth_model": "different-ace.gguf", "vae": "vae.gguf" });
        let listed = listed_song(&ace).unwrap();
        assert_eq!(listed["replay_available"], true);
        assert_eq!(listed["replay_model_files"], serde_json::json!(["old-ace.gguf", "lm.gguf", "vae.gguf"]));
        assert!(listed.get("replay_request").is_none());
        ace.replay_request = Some(serde_json::json!({}));
        assert_eq!(listed_song(&ace).unwrap()["replay_available"], false);

        let mut heartmula = song(None, None);
        heartmula.engine_id = audio_cpp_music::ENGINE.into();
        heartmula.generation_settings = serde_json::json!({ "family": audio_cpp_heartmula::FAMILY });
        assert_eq!(listed_song(&heartmula).unwrap()["replay_available"], true);
        heartmula.generation_settings["family"] = serde_json::json!(audio_cpp_yue2::FAMILY);
        assert_eq!(listed_song(&heartmula).unwrap()["replay_available"], true);
        heartmula.generation_settings["family"] = serde_json::json!("vevo2");
        assert_eq!(listed_song(&heartmula).unwrap()["replay_available"], false);
    }

    /// yue2.cpp `backend_set_device` prints this line before it exits.
    #[test]
    fn a_device_the_engine_does_not_have_is_named_with_the_ones_it_has() {
        let log = "[studio] ---- starting yue-server ----\n--device CUDA0 not found. Available: Vulkan0 Vulkan1 CPU\n";
        assert_eq!(absent_device(log), Some(("CUDA0".to_string(), "Vulkan0, Vulkan1, CPU".to_string())));
        assert_eq!(absent_device("[Server] Listening on 127.0.0.1:18087"), None);
    }

    /// The supervisor's note of how the engine ended names the lost song's cause.
    #[test]
    fn a_lost_song_names_how_the_engine_ended() {
        let crashed = "[NAR] Step 3/16\n[studio] the engine had already exited: exit code: 0xc000001d (0xc000001d)";
        let reason = lost_job_reason(crashed);
        assert_eq!(reason.code(), Some("lost_illegal_instruction"));
        assert!(reason.to_string().contains("(an instruction this processor does not have, exit code 0xc000001d)"), "{reason}");
        assert!(reason.to_string().contains("its last line was [NAR] Step 3/16."), "{reason}");
        let access = lost_job_reason("[studio] the previous engine had exited: exit code: 0xc0000005 (0xc0000005)");
        assert_eq!(access.code(), Some("lost_exited"));
        assert_eq!(access.params()["exit"], "0xc0000005");
        assert_eq!(lost_job_reason("[NAR] Step 3/16").code(), Some("lost_at_line"));
    }

    /// The person's own restart of the engine is said so, whatever the engine was writing when it went.
    #[test]
    fn a_song_lost_to_the_persons_restart_is_stopped_not_failed() {
        let log = format!("[NAR] Step 3/16\n[studio] {RESTARTED_UNDER_A_SONG}; that song is lost");
        assert_eq!(lost_job_reason(&log).code(), Some("lost_restarted"));
        assert_eq!(lost_job_reason("[NAR] Step 3/16").code(), Some("lost_at_line"));
    }

    /// A file named as the catalogue's but of another build, and a GGUF of no
    /// set, are said with the reason; the one taken and other files are not.
    #[test]
    fn a_model_file_not_taken_is_named_with_why() {
        let folder = std::env::temp_dir().join(format!("adopt-{}", uuid::Uuid::now_v7()));
        let models = folder.join("models");
        std::fs::create_dir_all(&models).unwrap();
        let component = model_manager::Component { id: "lm", kind: "lm", filename: "model.gguf", bytes: 4, sha256: "", url: "https://huggingface.co/org/repo/resolve/abcdef123/model.gguf", };
        let wrong = folder.join("model.gguf");
        std::fs::write(&wrong, b"other build").unwrap();
        let stray = folder.join("someone-else.gguf");
        std::fs::write(&stray, b"x").unwrap();
        let taken = folder.join("taken.gguf");
        std::fs::write(&taken, b"took").unwrap();
        let notes = folder.join("notes.txt");
        std::fs::write(&notes, b"x").unwrap();
        let refused = adopt_refusals(&[component], &models, &[wrong, stray, taken.clone(), notes], &[taken]);
        assert_eq!(refused.len(), 2, "{refused:?}");
        assert_eq!(refused[0]["kind"], "size");
        assert_eq!(refused[0]["needs"], 4);
        assert_eq!(refused[1]["kind"], "unknown");
        std::fs::remove_dir_all(&folder).ok();
    }

    #[test]
    fn models_are_found_in_subfolders_but_not_hidden_ones() {
        let root = tempfile::tempdir().unwrap();
        let nested = root.path().join("YuE2").join("vae");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::create_dir_all(root.path().join(".cache")).unwrap();
        std::fs::write(root.path().join("top.gguf"), b"a").unwrap();
        std::fs::write(nested.join("deep.gguf"), b"b").unwrap();
        std::fs::write(root.path().join(".cache").join("hidden.gguf"), b"c").unwrap();
        let mut names: Vec<String> = adoptable_files(root.path(), ADOPT_FOLDER_DEPTH).iter().map(|path| path.file_name().unwrap().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, ["deep.gguf", "top.gguf"]);
        assert_eq!(adoptable_files(root.path(), 0).len(), 1, "depth 0 is the folder itself");
    }

    #[test]
    fn a_file_of_the_right_size_is_taken_only_for_the_model_it_is() {
        use sha2::Digest;
        let folder = tempfile::tempdir().unwrap();
        let models = tempfile::tempdir().unwrap();
        let sha = |body: &[u8]| -> &'static str { Box::leak(sha2::Sha256::digest(body).iter().map(|byte| format!("{byte:02x}")).collect::<String>().into_boxed_str()) };
        let component = |id: &'static str, filename: &'static str, body: &[u8]| model_manager::Component { id, kind: "dit", filename, bytes: body.len() as u64, sha256: sha(body), url: "" };
        let turbo = component("turbo", "turbo.gguf", b"turbo weights");
        let merge = component("merge", "merge.gguf", b"merge weights");
        std::fs::write(folder.path().join("renamed.gguf"), b"turbo weights").unwrap();
        std::fs::write(folder.path().join("merge.gguf"), b"wrong weights").unwrap();
        std::fs::write(models.path().join("turbo.gguf"), b"stale weights").unwrap();
        let found = adoptable_sources(&[turbo, merge], models.path(), &adoptable_files(folder.path(), ADOPT_FOLDER_DEPTH));
        assert_eq!(found.iter().map(|(component, _)| component.id).collect::<Vec<_>>(), ["turbo"]);
    }

    #[test]
    fn adopting_optional_weights_checks_duplicates_and_preserves_the_library() {
        let folder = tempfile::tempdir().unwrap();
        let dest = tempfile::tempdir().unwrap();
        let name = "model.gguf";
        let first = folder.path().join("old").join(name);
        let second = folder.path().join("current").join(name);
        for file in [&first, &second] { std::fs::create_dir_all(file.parent().unwrap()).unwrap(); }
        std::fs::write(&first, b"old").unwrap();
        std::fs::write(&second, b"new").unwrap();
        let sha = install_record::sha256_of(&second).unwrap();
        let target = dest.path().join("models").join(name);
        assert!(adopt_optional_file(&first, &target, &sha).is_err());
        assert!(!target.exists());
        assert!(adopt_optional_file(&second, &target, &sha).unwrap());
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
        assert!(!adopt_optional_file(&second, &target, &sha).unwrap());
        assert_eq!(std::fs::read(&first).unwrap(), b"old");
        assert_eq!(std::fs::read(&second).unwrap(), b"new");
        std::fs::remove_file(&target).unwrap();
        std::fs::write(&target, b"bad").unwrap();
        assert!(adopt_optional_file(&first, &target, &sha).is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"bad");
        assert!(adopt_optional_file(&second, &target, &sha).unwrap());
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
        assert_eq!(std::fs::read(&first).unwrap(), b"old");
    }

    #[test]
    fn a_device_failure_is_told_from_running_out_of_memory() {
        let ptx = "[lm-kv] allocated 2 sets\nggml_cuda_compute_forward: get_rows failed\ncuda error: the provided ptx was compiled with an unsupported toolchain.";
        assert!(describes_device_failure(ptx));
        assert!(describes_device_failure("[load] fatal: self-test on vulkan0 failed (status -1, result nan, expected 132)"));
        assert!(describes_device_failure("[load] fatal: yue_cuda_backend=c:\\x\\cuda13\\ggml-cuda.dll did not load"));
        assert!(!describes_device_failure("cuda error: out of memory\ncudamalloc failed"));
        assert!(!describes_device_failure("[load] self-test on cuda0: ok (1.2 ms)\n[server] listening on 127.0.0.1:18087"));
    }

    #[test]
    fn auto_leaves_a_device_for_the_session_only_when_the_log_names_its_failure() {
        let ptx = "[server] starting\ncuda error: the provided ptx was compiled with an unsupported toolchain.";
        assert_eq!(after_a_failed_start(ptx), (true, true));
        assert_eq!(after_a_failed_start("[load] fatal: self-test on vulkan0 failed (status -1, result nan, expected 132)"), (true, true));
        let slow = "---- starting yue-server.exe ----\n[load] kv backend: cuda0 (cpu threads: 16)";
        assert_eq!(after_a_failed_start(slow), (true, false), "a slow start is no fault of the card");
        assert_eq!(after_a_failed_start(""), (true, false), "an exit without a word is no fault of the card");
        assert_eq!(after_a_failed_start("cuda error: out of memory\ncudamalloc failed"), (false, false));
    }

    #[test]
    fn the_engine_folder_goes_first_on_path_once() {
        let folder = std::env::temp_dir().join("yue2-engine");
        let other = std::env::temp_dir().join("elsewhere");
        let existing = std::env::join_paths([other.clone(), folder.clone()]).unwrap();
        let path = path_with_first(&folder, &existing).unwrap();
        assert_eq!(std::env::split_paths(&path).collect::<Vec<_>>(), vec![folder.clone(), other]);
        let again = path_with_first(&folder, &path).unwrap();
        assert_eq!(again, path, "a second start leaves PATH as it was");
        assert_eq!(std::env::split_paths(&path_with_first(&folder, std::ffi::OsStr::new("")).unwrap()).next(), Some(folder));
    }

    #[test]
    fn a_device_chosen_in_settings_is_the_only_one_tried() {
        use music_engine::yue_server::ComputeBackend;
        for device in [ComputeBackend::Cuda, ComputeBackend::Vulkan, ComputeBackend::Cpu] {
            let options = EngineOptions { backend: device, ..EngineOptions::default() };
            assert_eq!(options.device_chain(&[device]), vec![device]);
        }
        // Auto always ends on the processor and never retries a failed device.
        // Off Windows the chain starts from Auto itself - the engine's own
        // best device, Metal on macOS - so only the CUDA/Vulkan failures of a
        // Windows chain remove entries before it.
        let auto = EngineOptions::default();
        let chain = auto.device_chain(&[ComputeBackend::Cuda, ComputeBackend::Vulkan]);
        if cfg!(windows) {
            assert_eq!(chain, vec![ComputeBackend::Cpu]);
        } else {
            assert_eq!(chain, vec![ComputeBackend::Auto, ComputeBackend::Cpu]);
        }
        assert_eq!(auto.device_chain(&[]).last(), Some(&ComputeBackend::Cpu));
    }

    #[cfg(not(windows))]
    #[test]
    fn auto_device_chain_leaves_device_selection_to_the_native_build_with_a_resolved_cuda_card() {
        use music_engine::yue_server::ComputeBackend::{Auto, Cpu};
        let card = test_startup_gpu_card(0, 1);
        let options = EngineOptions {
            backend: Auto,
            resolved_cuda_gpu: Some(CudaLaunchGpu {
                uuid: card.uuid,
                name: card.name,
                compute: (8, 9),
                driver: 590,
                build: Some(hardware::CudaBuild::Cuda13),
                memory_mib: 24576,
                free_mib: None,
            }),
            ..EngineOptions::default()
        };
        assert_eq!(options.device_chain(&[]), vec![Auto, Cpu]);
        assert_eq!(options.device_chain(&[Auto]), vec![Cpu]);
    }

    #[test]
    fn auto_keeps_flash_attention_on_any_cuda_card() {
        use music_engine::yue_server::ComputeBackend;
        let auto = EngineOptions { backend: ComputeBackend::Cuda, flash_attention: FlashAttention::Auto, ..EngineOptions::default() };
        assert_eq!(auto.flash_attention_off_reason(), None, "RTX 50 cards too, as in 3.8.3");
        let off = EngineOptions { flash_attention: FlashAttention::Off, ..auto };
        assert_eq!(off.flash_attention_off_reason(), Some("chosen in Settings"));
    }

    /// A karaoke is counted made only once it is stored: a save that fails counts it failed, with the reason.
    #[test]
    fn a_karaoke_that_was_not_stored_is_not_counted_made() {
        let mut counted = Vec::new();
        let failed = store_karaoke(|| Err(anyhow::anyhow!("disk full")), |ended| counted.push(ended.map_err(str::to_string)));
        assert_karaoke_failure(failed.unwrap_err(), StatusCode::INTERNAL_SERVER_ERROR, "lrc_save_failed", "disk full");
        assert_eq!(counted, vec![Err("disk full".to_string())]);
        counted.clear();
        store_karaoke(|| Ok(()), |ended| counted.push(ended.map_err(str::to_string))).unwrap();
        assert_eq!(counted, vec![Ok(())]);
    }

    fn assert_karaoke_failure(failure: (StatusCode, Json<ApiError>), status: StatusCode, code: &str, error: &str) {
        assert_eq!(failure.0, status);
        assert_eq!(serde_json::to_value(failure.1.0).unwrap(), serde_json::json!({ "error": error, "code": code }));
    }

    #[test]
    fn karaoke_refusals_keep_the_legacy_error_alongside_the_code() {
        let disabled = lyrics_sync::LyricsSyncConfig {
            provider: lyrics_sync::AsrProvider::OpenRouter,
            ..Default::default()
        };
        assert_karaoke_failure(require_karaoke_enabled(&disabled).unwrap_err(), StatusCode::CONFLICT, "karaoke.off", "karaoke.off");
        assert_karaoke_failure(
            require_lyrics_recogniser(lyrics_sync::AsrProvider::None).unwrap_err(),
            StatusCode::CONFLICT, "karaoke.no-recogniser", "karaoke.no-recogniser",
        );
        for (status, code, legacy) in [
            (StatusCode::BAD_REQUEST, "karaoke.instrumental", "karaoke.instrumental"),
            (StatusCode::CONFLICT, KARAOKE_MODEL_MISSING, "karaoke.model-missing"),
            (StatusCode::BAD_GATEWAY, KARAOKE_NO_MATCH, "karaoke.no-match"),
        ] {
            assert_karaoke_failure(karaoke_error(status, code), status, legacy, legacy);
        }

        let root = tempfile::tempdir().unwrap();
        let library = library::Library::open_at(root.path().join("library.sqlite"), root.path().join("media")).unwrap();
        let song = library.create_song(library::SongInput {
            title: "Harbour".into(),
            audio_path: None,
            caption: String::new(),
            lyrics: String::new(),
            metadata: Value::Null,
            generation_settings: Value::Null,
            engine_id: "manual".into(),
            profile_id: None,
            replay_request: None,
            audio_codes: None,
            source: "manual".into(),
        }).unwrap();
        assert_karaoke_failure(
            karaoke_song(&library, "missing").err().expect("missing song"),
            StatusCode::NOT_FOUND, "song_not_found", "no such song",
        );
        let found = karaoke_song(&library, &song.id).unwrap();
        assert_karaoke_failure(
            karaoke_audio(library.media_path_for_song(&found).map(LyricsSource::Mix)).unwrap_err(),
            StatusCode::BAD_REQUEST, "song_no_audio", "this track has no audio to listen to",
        );
        library.set_song_trashed(&song.id, true, None).unwrap();
        assert_karaoke_failure(
            karaoke_song(&library, &song.id).err().expect("trashed song"),
            StatusCode::CONFLICT, "song_trashed",
            "\"Harbour\" is in the library's bin; restore it in Library - Bin to work with it",
        );
    }

    #[test]
    fn a_card_busy_with_training_refuses_with_its_code() {
        assert_karaoke_failure(
            card_busy_training("make karaoke"),
            StatusCode::CONFLICT, "card_busy_training", "a LoRA is training on the card; make karaoke once it finishes",
        );
    }

    #[tokio::test]
    async fn karaoke_activity_keeps_failure_detail_and_clears_stale_codes() {
        let activity = RwLock::new(Vec::new());
        for phase in ["running", "done"] {
            note_activity(
                &activity, "song", "Harbour", "karaoke", "failed",
                Some("download failed: disk full".into()), Some(KARAOKE_MODEL_MISSING),
            ).await;
            let entries = serde_json::to_value(&*activity.read().await).unwrap();
            assert_eq!(entries, serde_json::json!([{
                "song_id": "song", "title": "Harbour", "kind": "karaoke", "state": "failed",
                "detail": "download failed: disk full", "code": "karaoke.model-missing",
            }]));
            note_activity(&activity, "song", "Harbour", "karaoke", phase, None, None).await;
            let entries = serde_json::to_value(&*activity.read().await).unwrap();
            assert_eq!(entries, serde_json::json!([{
                "song_id": "song", "title": "Harbour", "kind": "karaoke", "state": phase,
            }]));
        }
        note_activity(&activity, "song", "Harbour", "cover", "failed", Some("no cover".into()), None).await;
        let entries = serde_json::to_value(&*activity.read().await).unwrap();
        assert_eq!(entries[1], serde_json::json!({
            "song_id": "song", "title": "Harbour", "kind": "cover", "state": "failed", "detail": "no cover",
        }));
    }

    /// Every file the editor page loads has to be embedded; a missing
    /// WaveSurfer bundle left the editor blank in 1.0.0 to 1.0.3.
    #[test]
    fn the_editor_page_loads_only_embedded_files() {
        let page = EDITOR
            .get_file("index.html")
            .and_then(|file| file.contents_utf8())
            .expect("the editor page is embedded");
        let mut checked = 0;
        for attribute in ["src=\"", "href=\""] {
            for (at, _) in page.match_indices(attribute) {
                let rest = &page[at + attribute.len()..];
                let target = &rest[..rest.find('"').expect("a closed attribute")];
                if target.contains(':') || target.starts_with('#') || target.is_empty() {
                    continue;
                }
                assert!(EDITOR.get_file(target).is_some(), "the editor page loads {target}, which is not embedded");
                checked += 1;
            }
        }
        assert!(checked > 20, "only {checked} local references were found in the editor page");
    }

    /// Models stay on the card only when Auto finds the room for them or Yes is chosen; the old switch reads as Yes when
    /// on and as Auto when off.
    #[test]
    fn models_are_kept_when_auto_finds_room_or_yes_is_chosen() {
        assert_eq!(EngineOptions::default().keep_loaded, KeepLoaded::Auto);
        assert!(!EngineOptions::default().to_engine(None).keep_loaded, "Auto keeps nothing until a start decides");
        assert!(EngineOptions { auto_keeps: true, ..EngineOptions::default() }.to_engine(None).keep_loaded);
        assert!(!EngineOptions { keep_loaded: KeepLoaded::No, auto_keeps: true, ..EngineOptions::default() }.to_engine(None).keep_loaded);
        use serde_json::json;
        for (saved, read) in [(json!(true), KeepLoaded::Auto), (json!(false), KeepLoaded::Auto), (json!("yes"), KeepLoaded::Yes), (json!("no"), KeepLoaded::No), (json!("auto"), KeepLoaded::Auto)] {
            let options: EngineOptions = serde_json::from_value(json!({ "keep_loaded": saved })).unwrap();
            assert_eq!(options.keep_loaded, read, "{saved}");
        }
        assert_eq!(serde_json::to_value(EngineOptions { keep_loaded: KeepLoaded::Yes, ..EngineOptions::default() }).unwrap()["keep_loaded"], "yes");
        assert!(!serde_json::to_value(EngineOptions { auto_keeps: true, ..EngineOptions::default() }).unwrap().as_object().unwrap().contains_key("auto_keeps"));
    }

    /// Auto weighs the set kept whole, a full-context cache for every track and the reserve against the card's free
    /// memory: a 24 GB card keeps the Q8 set, an 8 GB one does not; a set not measured, an unread card or the
    /// processor never.
    #[test]
    fn auto_keeps_the_models_only_where_they_and_their_work_fit() {
        let q8 = std::path::Path::new("YuE2-3B-Q8_0.gguf");
        let auto = EngineOptions { backend: music_engine::yue_server::ComputeBackend::Cuda, ..EngineOptions::default() };
        let roomy = auto.keep_choice(Some(q8), true, Some(22.0));
        assert!(roomy.keep && roomy.reason == "fits", "{roomy:?}");
        let tight = auto.keep_choice(Some(q8), true, Some(7.5));
        assert!(!tight.keep && tight.reason == "does_not_fit", "{tight:?}");
        let bf16 = std::path::Path::new("YuE2-3B-BF16.gguf");
        assert!(!auto.keep_choice(Some(q8), true, Some(11.3)).keep, "a 12 GB card is left its headroom");
        assert!(auto.keep_choice(Some(q8), true, Some(15.3)).keep, "a 16 GB card keeps the Q8 set");
        assert!(!auto.keep_choice(Some(bf16), true, Some(15.3)).keep, "a 16 GB card does not keep the BF16 set");
        assert!(auto.keep_choice(Some(bf16), true, Some(22.5)).keep, "a 24 GB card keeps the BF16 set");
        let eight = EngineOptions { max_batch: Some(8), ..auto.clone() }.keep_choice(Some(q8), true, Some(22.0));
        assert!(!eight.keep, "eight tracks' caches: {eight:?}");
        assert_eq!(auto.keep_choice(Some(std::path::Path::new("YuE2-3B-Q5_K_M.gguf")), true, Some(22.0)).reason, "unmeasured");
        assert_eq!(auto.keep_choice(Some(q8), true, None).reason, "free_unknown");
        assert_eq!(auto.keep_choice(Some(q8), false, Some(64.0)).reason, "not_on_card");
        assert!(EngineOptions { keep_loaded: KeepLoaded::Yes, ..auto }.keep_choice(Some(q8), true, Some(1.0)).keep);
        assert!(roomy.line().contains("GB needed"), "{}", roomy.line());
    }

    /// A song of 240 s carried on by 20 s is refused at 255 s where the cache holds 254: 13 s of it fit. A song the
    /// cache has no two seconds left for is not made again.
    #[test]
    fn a_song_carried_on_past_the_cache_is_carried_on_as_far_as_it_holds() {
        assert_eq!(extension_that_fits(20.0, 255.0, 254.0), Some(13.0));
        assert_eq!(extension_that_fits(30.0, 300.0, 299.0), Some(20.0));
        assert_eq!(extension_that_fits(10.0, 250.0, 241.0), None);
        assert_eq!(extension_that_fits(10.0, 100.0, 400.0), None, "a refusal that leaves room for all of it is not this one");
    }

    #[tokio::test]
    async fn karaoke_install_returns_while_the_next_listening_download_is_still_running() {
        let karaoke_started = Arc::new(tokio::sync::Notify::new());
        let listen_started = Arc::new(tokio::sync::Notify::new());
        let (release_karaoke, karaoke_ready) = tokio::sync::watch::channel(false);
        let (release_listen, listen_ready) = tokio::sync::watch::channel(false);
        let app = Router::new()
            .route("/recogniser", get({
                let started = karaoke_started.clone();
                move || {
                    let mut ready = karaoke_ready.clone();
                    let started = started.clone();
                    async move {
                        started.notify_one();
                        ready.wait_for(|ready| *ready).await.unwrap();
                        "recogniser"
                    }
                }
            }))
            .route("/listen", get({
                let started = listen_started.clone();
                move || {
                    let mut ready = listen_ready.clone();
                    let started = started.clone();
                    async move {
                        started.notify_one();
                        ready.wait_for(|ready| *ready).await.unwrap();
                        "listen"
                    }
                }
            }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let recogniser: &'static downloads::Asset = Box::leak(Box::new(downloads::Asset {
            id: "recogniser",
            label: "Recogniser fixture",
            kind: downloads::AssetKind::Model,
            url: Box::leak(format!("http://{address}/recogniser").into_boxed_str()),
            relative_path: "recogniser.bin",
            bytes: 10,
            unzip_into: None,
            marker: "",
            pick: &[],
            vram_gb: None,
            note: "",
        }));
        let listening: &'static downloads::Asset = Box::leak(Box::new(downloads::Asset {
            id: "listening-fixture",
            url: Box::leak(format!("http://{address}/listen").into_boxed_str()),
            relative_path: "listen.bin",
            bytes: 6,
            ..*recogniser
        }));
        let root = tempfile::tempdir().unwrap();
        let downloader = downloads::Downloader::new(root.path().to_owned())
            .with_test_http(reqwest::Client::builder().no_proxy().build().unwrap());
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            let karaoke = tokio::spawn({
                let downloader = downloader.clone();
                async move { downloader.install_all("karaoke", &[recogniser]).await }
            });
            karaoke_started.notified().await;
            downloader.install("listen", listening).await.unwrap();
            release_karaoke.send(true).unwrap();
            listen_started.notified().await;
            karaoke.await.unwrap().unwrap();
            let active = downloader.active().await.unwrap();
            assert_eq!(active.scope.as_deref(), Some("listen"));
            assert!(!active.done);
            let finished = downloader.active_for("karaoke").await.unwrap();
            assert_eq!(finished.asset_id, recogniser.id);
            assert!(finished.done && finished.error.is_none());
            assert!(downloader.is_installed(recogniser));
            release_listen.send(true).unwrap();
            while !downloader.active_for("listen").await.unwrap().done {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        }).await.expect("karaoke should finish without waiting for listening");
        server.abort();
    }

    #[tokio::test]
    async fn score_result_can_be_read_again_after_a_transient_engine_error() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let first = Arc::new(AtomicBool::new(true));
        let app = Router::new().route("/job", get(move |uri: axum::http::Uri| {
            let first = first.clone();
            async move {
                let query = uri.query().unwrap_or_default();
                if query.contains("id=missing") {
                    return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "job not found" })));
                }
                if !query.contains("result=1") {
                    return (StatusCode::OK, Json(serde_json::json!({ "status": "done" })));
                }
                if first.swap(false, Ordering::SeqCst) {
                    return (StatusCode::SERVICE_UNAVAILABLE, Json(serde_json::json!({ "error": "temporarily unavailable" })));
                }
                (StatusCode::OK, Json(serde_json::json!({ "abc": "X:1\nK:C\nCDEF|" })))
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let engine = EngineClient {
            base_url: format!("http://{}", listener.local_addr().unwrap()),
            http: reqwest::Client::builder().no_proxy().build().unwrap(),
            health_cache: Default::default(),
        };
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let failure = read_engine_score(&engine, "score").await.unwrap_err();
        assert_eq!(failure.0, StatusCode::SERVICE_UNAVAILABLE);
        assert!(failure.1.contains("temporarily unavailable"));
        assert_eq!(read_engine_score(&engine, "score").await.unwrap().abc.as_deref(), Some("X:1\nK:C\nCDEF|"));
        let missing = engine.job("missing").await.unwrap_err();
        assert_eq!(engine_http_status(&missing), Some(StatusCode::NOT_FOUND));
        assert!(missing.to_string().contains("job not found"));
        server.abort();
    }

    #[tokio::test]
    async fn score_holds_engine_through_completion_or_acknowledged_cancellation() {
        for terminal in ["done", "cancelled", "failed"] {
            let engine = Arc::new(RwLock::new(()));
            let scores = Arc::new(RwLock::new(std::collections::VecDeque::new()));
            let (confirmed, worker) = tokio::sync::oneshot::channel();
            let reply = track_engine_score(scores.clone(), ScoreJob::running("score".into()), engine.clone().read_owned().await, async move {
                // Cancel accepts a request immediately, then acknowledges it after the native worker stops.
                worker.await.unwrap()
            }).await;
            assert_eq!(reply.status, "running");
            assert!(engine.try_write().is_err(), "restarting now would lose the engine's score ID");
            // The window no longer owns the response and never polls the job.
            drop(reply);
            let abc = (terminal == "done").then(|| "X:1\nK:C\nC".to_string());
            let job = if terminal == "failed" {
                failed_score("score", "The engine stopped answering while writing the score.".into())
            } else {
                ScoreJob { status: terminal.into(), abc: abc.clone(), ..ScoreJob::running("score".into()) }
            };
            confirmed.send(job).unwrap();
            let _restart = engine.write().await;
            let jobs = scores.read().await;
            assert_eq!(jobs[0].status, terminal);
            assert_eq!(jobs[0].abc, abc, "the result is available before a restart can clear the native job table");
            assert!(score_still_cached(&jobs[0]));
            let mut expired = jobs[0].clone();
            expired.finished_at = Some(std::time::Instant::now() - SCORE_CACHE_TTL);
            assert!(!score_still_cached(&expired));
        }
    }

    #[tokio::test]
    async fn a_live_but_unresponsive_score_releases_the_engine_for_recovery() {
        use std::time::Duration;

        let engine = Arc::new(RwLock::new(()));
        let scores = Arc::new(RwLock::new(std::collections::VecDeque::new()));
        let (poll, mut worker) = tokio::sync::mpsc::channel::<(u32, Duration)>(4);
        let (checked, mut decision) = tokio::sync::mpsc::channel(4);
        track_engine_score(scores.clone(), ScoreJob::running("score".into()), engine.clone().read_owned().await, async move {
            while let Some((errors, unanswered)) = worker.recv().await {
                let lost = score_connection_lost(errors, true, unanswered);
                checked.send(lost).await.unwrap();
                if lost {
                    return failed_score("score", "The engine stopped answering while writing the score.".into());
                }
            }
            unreachable!("the fixture sends a sustained transport failure");
        }).await;
        for (errors, unanswered) in [(0, 0), (3, 29), (0, 0), (2, 10)] {
            poll.send((errors, Duration::from_secs(unanswered))).await.unwrap();
            assert_eq!(decision.recv().await, Some(false));
            assert!(engine.try_write().is_err(), "a responsive worker or a short interruption must keep the lock");
        }
        poll.send((6, Duration::from_secs(30))).await.unwrap();
        assert_eq!(decision.recv().await, Some(true));
        let _restart = tokio::time::timeout(Duration::from_secs(1), engine.write()).await.unwrap();
        assert_eq!(scores.read().await[0].status, "failed");
        assert!(score_connection_lost(3, false, Duration::ZERO), "a dead process needs no grace period");
    }

    /// Kept models go a while after the last song, once a spell; before the first song there is nothing to unload.
    #[test]
    fn kept_models_go_only_a_while_after_a_song() {
        let limit = std::time::Duration::from_secs(60);
        assert!(!idle_unload_due(None, None, limit), "no song yet: nothing is loaded");
        let long_ago = std::time::Instant::now() - std::time::Duration::from_secs(120);
        assert!(idle_unload_due(Some(long_ago), None, limit));
        assert!(!idle_unload_due(Some(long_ago), Some(long_ago), limit), "this spell is unloaded already");
        assert!(!idle_unload_due(Some(std::time::Instant::now()), None, limit), "a song just ended");
    }

    /// An empty overlap field hears 30 seconds again before each later chunk's fade; 0 leaves the flag out, so
    /// the engine stitches the chunks as it did before the overlap.
    #[test]
    fn the_overlap_of_the_sound_chunks_reaches_the_engine_as_frames() {
        let arguments = EngineOptions::default().to_engine(None).arguments();
        assert!(arguments.windows(2).any(|pair| pair == ["--nar-halo", "750"]), "{arguments:?}");
        let off = EngineOptions { chunk_overlap_seconds: Some(0), ..EngineOptions::default() };
        assert!(!off.to_engine(None).arguments().iter().any(|argument| argument == "--nar-halo"));
    }

    /// Auto keeps the KV cache in F16 while the set and a full-context cache for each track fit the card's free memory
    /// and takes Q8 when they do not, before any track is given up; Q8 applies only on a CUDA card with flash attention,
    /// so the processor and Vulkan stay on F16 with their reason; a saved Q8 switch reads as Q8.
    #[test]
    fn the_kv_cache_is_f16_while_it_fits_and_q8_when_it_does_not() {
        use music_engine::yue_server::ComputeBackend;
        let q8_set = std::path::Path::new("YuE2-3B-Q8_0.gguf");
        assert_eq!(EngineOptions::default().kv_cache, KvCache::Auto);
        let old: EngineOptions = serde_json::from_value(serde_json::json!({ "kv_q8": true })).unwrap();
        assert_eq!(old.migrated().kv_cache, KvCache::Q8);
        let on_cpu = EngineOptions { kv_cache: KvCache::Q8, backend: ComputeBackend::Cpu, ..EngineOptions::default() };
        assert_eq!(on_cpu.kv_cache_choice(Some(q8_set), Some(20.0)), KvChoice { q8: false, reason: "processor", need_gib: None, free_gib: Some(20.0) });
        assert!(!on_cpu.to_engine(None).arguments().iter().any(|argument| argument == "--kv-q8"));
        let vulkan = EngineOptions { kv_cache: KvCache::Auto, backend: ComputeBackend::Vulkan, flash_attention: FlashAttention::On, ..EngineOptions::default() };
        assert_eq!(vulkan.kv_cache_choice(Some(q8_set), Some(4.0)).reason, "vulkan", "measured on CUDA only");
        // the CUDA cases need a card that runs a CUDA build
        if hardware::hardware().cuda.is_some() {
            let fa_off = EngineOptions { kv_cache: KvCache::Q8, backend: ComputeBackend::Cuda, flash_attention: FlashAttention::Off, ..EngineOptions::default() };
            assert_eq!(fa_off.kv_cache_choice(Some(q8_set), Some(20.0)).reason, "flash_attention_off");
            let auto = EngineOptions { backend: ComputeBackend::Cuda, flash_attention: FlashAttention::On, max_batch: Some(4), ..EngineOptions::default() };
            // the Q8 set, four full-context F16 caches and the reserve: 2.8 + 4 x 2.625 + 1.0 = 14.3 GiB
            let roomy = auto.kv_cache_choice(Some(q8_set), Some(20.0));
            assert_eq!((roomy.q8, roomy.reason), (false, "fits"));
            let tight = auto.kv_cache_choice(Some(q8_set), Some(10.0));
            assert_eq!((tight.q8, tight.reason), (true, "does_not_fit"));
            assert!((tight.need_gib.unwrap() - 14.3).abs() < 0.01, "{tight:?}");
            assert_eq!(auto.kv_cache_choice(Some(std::path::Path::new("YuE2-3B-Q4_K_M.gguf")), Some(10.0)).reason, "unmeasured");
            // Q8 comes before giving up tracks: half the cache keeps more of them
            let ten_minutes = |q8: bool| auto.tracks_for_request(q8_set, 10.0, MODEL_CONTEXT, 600.0, false, q8, 4).unwrap_or(4);
            assert!(ten_minutes(true) > ten_minutes(false), "{} against {}", ten_minutes(true), ten_minutes(false));
            let mut started = EngineOptions { kv_cache: KvCache::Auto, ..auto.clone() };
            started.card_free_mib = Some(10 * 1024);
            assert!(started.clone().to_engine(Some(q8_set)).arguments().iter().any(|argument| argument == "--kv-q8"));
            let set = EngineOptions { kv_cache: KvCache::F16, ..started };
            assert!(!set.to_engine(Some(q8_set)).arguments().iter().any(|argument| argument == "--kv-q8"), "F16 set by hand stays");
        }
    }

    /// A request takes as many tracks as the card holds beside the set: a full-context cache of 2.625 GiB a track
    /// on a 24 GB card with 2.2 GB of the desktop leaves room for fewer than 8 BF16 tracks, and 8 GB still makes one.
    #[test]
    fn a_request_takes_the_tracks_the_card_holds() {
        const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
        let kv = f64::from(MODEL_CONTEXT) * KV_BYTES_PER_TOKEN / GIB;
        let bf16 = EngineOptions::tracks_that_fit(24.0 - 2.2, 4.4, kv, 8);
        assert!((1..8).contains(&bf16), "{bf16}");
        assert_eq!(EngineOptions::tracks_that_fit(8.0 - 1.5, 2.6, kv, 1), 1);
        assert_eq!(EngineOptions::tracks_that_fit(4.0, 2.6, kv, 4), 1, "one track at least");
        assert_eq!(EngineOptions::tracks_that_fit(48.0, 2.6, kv, 2), 2, "never more than asked");
    }

    #[test]
    fn a_request_takes_the_tracks_the_card_holds_for_its_length() {
        use music_engine::yue_server::ComputeBackend;
        let options = EngineOptions { backend: ComputeBackend::Cpu, max_batch: Some(4), ..EngineOptions::default() };
        let q8 = std::path::Path::new("YuE2-3B-Q8_0.gguf");
        let bf16 = std::path::Path::new("YuE2-3B-BF16.gguf");
        // an 8 GB card with half a gigabyte taken by the desktop, the Q8 set, four tracks asked, an F16 cache
        let eight = |seconds: f64| options.tracks_for_request(q8, 7.5, MODEL_CONTEXT, seconds, false, false, 4).unwrap_or(4);
        assert_eq!(eight(60.0), 4, "a minute's caches fit four tracks");
        assert_eq!(eight(240.0), 2);
        assert_eq!(eight(600.0), 1, "the full context fits one");
        // a guided song keeps a second cache for each track
        assert_eq!(options.tracks_for_request(q8, 7.5, MODEL_CONTEXT, 60.0, true, false, 4), Some(2));
        // a Q8 cache is half: two tracks of ten minutes on the same card
        assert_eq!(options.tracks_for_request(q8, 7.5, MODEL_CONTEXT, 600.0, false, true, 4), Some(2));
        // the BF16 set on a 24 GB card with 1.4 GB of the desktop: four tracks of 600 seconds fit
        assert_eq!(options.tracks_for_request(bf16, 22.6, MODEL_CONTEXT, 600.0, false, false, 4), None);
        // a smaller context caps every cache
        assert_eq!(options.tracks_for_request(q8, 7.5, 9216, 600.0, false, false, 4), Some(3));
        assert_eq!(options.tracks_for_request(std::path::Path::new("YuE2-3B-Q4_K_M.gguf"), 7.5, MODEL_CONTEXT, 600.0, false, false, 4), None, "an unmeasured set");
    }

    /// Extra launch arguments are kept as typed and reach the engine last,
    /// and the flags the studio passes itself are refused at the form rather
    /// than at a restart that would never find the engine again. A settings
    /// file written before this flag existed still loads.
    #[test]
    fn extra_engine_arguments_reach_the_engine_and_studio_flags_are_refused() {
        let extra = music_engine::yue_server::split_extra_args("--clown-mode --prompt \"two words\"").unwrap();
        assert_eq!(extra, vec!["--clown-mode", "--prompt", "two words"]);
        assert!(studio_owned_flag(&extra).is_none());
        assert_eq!(studio_owned_flag(&["--port".into()]), Some("--port"));
        assert_eq!(studio_owned_flag(&["--model=/x/b.gguf".into()]), Some("--model"));
        assert_eq!(studio_owned_flag(&["--clown-mode".into(), "--companion".into()]), Some("--companion"));
        let options = EngineOptions { extra_args: "--clown-mode".into(), ..EngineOptions::default() };
        assert_eq!(options.to_engine(None).extra_args, "--clown-mode");
        let older: EngineOptions = serde_json::from_str("{}").unwrap();
        assert!(older.extra_args.is_empty() && older.engine_bin.is_none());
    }

    /// A custom engine is checked while it is still a form field: empty is
    /// the bundled engine, a file that exists is stored the way it will be
    /// read, and one that does not is refused.
    #[test]
    fn a_custom_engine_path_is_checked_and_kept() {
        assert_eq!(validated_engine_bin(None).unwrap(), None);
        assert_eq!(validated_engine_bin(Some("   ".into())).unwrap(), None);
        let folder = tempfile::tempdir().unwrap();
        let executable = folder.path().join("yue-server");
        std::fs::write(&executable, b"not really an engine").unwrap();
        let stored = validated_engine_bin(Some(executable.to_string_lossy().into_owned())).unwrap().unwrap();
        assert_eq!(std::path::Path::new(&stored), executable.as_path());
        assert!(validated_engine_bin(Some(folder.path().join("missing").to_string_lossy().into_owned())).is_err());
        let options = EngineOptions { engine_bin: Some(stored), ..EngineOptions::default() };
        let restored: EngineOptions = serde_json::from_str(&serde_json::to_string(&options).unwrap()).unwrap();
        assert_eq!(restored.engine_bin, options.engine_bin);
        if env::var_os("YUE_ENGINE_BIN").is_none() {
            assert!(engine_location(EngineOptions::default(), None).configured_executable.is_none());
            assert_eq!(engine_location(options.clone(), None).configured_executable.as_deref(), options.engine_bin.as_deref().map(std::path::Path::new));
        }
    }

    #[test]
    fn a_song_cut_short_says_whether_the_length_or_the_memory_ended_it() {
        let frames = |count: usize| vec!["1"; count].join(",");
        let length = serde_json::json!({ "truncated": true, "duration": 60.0, "semantic_tokens": frames(1500) });
        assert_eq!(cut_short(&length), Some("length"), "the duration's 1500 frames were reached");
        let memory = serde_json::json!({ "truncated": true, "duration": 240.0, "semantic_tokens": frames(3537) });
        assert_eq!(cut_short(&memory), Some("memory"), "the KV cache clamped the budget below the duration's 6000");
        let capped = serde_json::json!({ "truncated": true, "duration": 600.0, "semantic_tokens": frames(9000) });
        assert_eq!(cut_short(&capped), Some("length"), "the checkpoint's own 9000 frames are the length limit too");
        let finished = serde_json::json!({ "duration": 240.0, "semantic_tokens": frames(3805) });
        assert_eq!(cut_short(&finished), None, "a song that ended by itself carries no mark");
        let older = serde_json::json!({ "duration": 60.0, "semantic_tokens": frames(1500) });
        assert_eq!(cut_short(&older), None, "a song from an engine before the mark gets none");
    }

    #[test]
    fn a_song_lost_to_the_card_s_memory_is_made_again_once_with_a_smaller_cache() {
        let lower = |max_seq| Some(MemoryRetry { max_seq, lower: true });
        assert_eq!(memory_retry_step(true, false, false, false, MODEL_CONTEXT, MODEL_CONTEXT), lower(16384), "the full context steps to 16384");
        assert_eq!(memory_retry_step(true, false, false, false, 16384, 16384), lower(12288));
        assert_eq!(memory_retry_step(true, false, false, false, 12288, 12288), lower(MIN_MAX_SEQ));
        assert_eq!(memory_retry_step(true, false, false, false, MIN_MAX_SEQ, MIN_MAX_SEQ), None, "nothing below the floor");
        assert_eq!(memory_retry_step(false, false, false, false, MODEL_CONTEXT, MODEL_CONTEXT), None, "only a song the card ran out of memory on");
        assert_eq!(memory_retry_step(true, true, false, false, MODEL_CONTEXT, MODEL_CONTEXT), None, "a song made again is not made a third time");
        assert_eq!(memory_retry_step(true, false, true, false, MODEL_CONTEXT, MODEL_CONTEXT), None, "not while other work of the studio shares the card");
        assert_eq!(memory_retry_step(true, false, false, true, MODEL_CONTEXT, MODEL_CONTEXT), None, "a cache set by hand is left as it is");
        // three songs lost at once, all made with the full context: the first steps the cache down, the other two
        // find it stepped and are sent again with it, without a step of their own or a restart
        let mut fitted = MODEL_CONTEXT;
        let mut steps = Vec::new();
        for _ in 0..3 {
            let retry = memory_retry_step(true, false, false, false, MODEL_CONTEXT, fitted).unwrap();
            if retry.lower {
                fitted = retry.max_seq;
            }
            steps.push(retry);
        }
        assert_eq!(steps, vec![MemoryRetry { max_seq: 16384, lower: true }, MemoryRetry { max_seq: 16384, lower: false }, MemoryRetry { max_seq: 16384, lower: false }]);
        // a request never sets the fitted cache: saving the form keeps it, a cache entered by hand clears it
        let mut saved = EngineOptions::default();
        saved.fitted_max_seq.insert("card".into(), 16384);
        assert_eq!(EngineOptions::default().keeping_fitted(&saved).fitted_max_seq, saved.fitted_max_seq, "a form opened before the step does not erase it");
        let mut sent = EngineOptions::default();
        sent.fitted_max_seq.insert("card".into(), 8192);
        assert_eq!(sent.keeping_fitted(&saved).fitted_max_seq, saved.fitted_max_seq, "a request cannot write its own");
        assert!(EngineOptions { max_seq: Some(20480), ..EngineOptions::default() }.keeping_fitted(&saved).fitted_max_seq.is_empty(), "a cache set by hand replaces it");
        // the fitted step belongs to this card and backbone, and a value set by hand wins over it
        let backbone = std::path::Path::new("models/YuE2-3B-Q8_0.gguf");
        let mut options = EngineOptions::default();
        options.fitted_max_seq.insert(options.fitted_key(backbone).unwrap(), 16384);
        assert_eq!(options.effective_max_seq(Some(backbone)), Some(16384));
        assert_eq!(options.effective_max_seq(Some(std::path::Path::new("models/YuE2-3B-BF16.gguf"))), None, "another set starts from the full context");
        assert_eq!(EngineOptions { max_seq: Some(20480), ..options.clone() }.effective_max_seq(Some(backbone)), Some(20480));
        assert_eq!(options.clone().to_engine(Some(backbone)).max_seq, Some(16384), "the fitted step reaches the engine");
        assert_eq!(SongError::LostVramRetried(16384).code(), Some("lost_vram_retried"));
        assert!(SongError::LostVramRetried(16384).to_string().contains("16384 KV cache"));
    }

    #[test]
    fn an_engine_that_did_not_start_is_counted_by_a_reason_without_paths() {
        let crashed = "the local engine did not start: yue-server exited during startup with status exit code: 0xc000001d; faulting module ggml-cpu-haswell.dll, exception 0xc000001d, offset 0x0000000000012345";
        assert_eq!(engine_failure_code(crashed), "exited during startup 0xc000001d; faulting module ggml-cpu-haswell.dll, exception 0xc000001d, offset 0x0000000000012345");
        let unrecorded = "the local engine did not start: yue-server exited during startup with status exit code: 0xc0000005";
        assert_eq!(engine_failure_code(unrecorded), "exited during startup 0xc0000005");
        let missing = "the local engine runtime was not found: the engine's CUDA backend C:\\Users\\someone\\YuE2\\cuda13\\ggml-cuda.dll is missing; reinstall the studio";
        let code = engine_failure_code(missing);
        assert!(!code.contains("someone"), "no path reaches the hub: {code}");
        assert_eq!(engine_failure_code("something new"), "other");
    }

    #[test]
    fn engine_start_timeouts_are_classified_by_the_reason_not_the_log_line() {
        for (error, reason, code) in [
            (
                "yue-server stopped producing output for 120 s during startup (did not pass GET /health); last line: exited during startup with status 7",
                "engine start stalled",
                "engine_start_stalled",
            ),
            (
                "yue-server did not finish starting within 900 s (did not pass GET /health); last line: stopped producing output",
                "engine start over the time cap",
                "engine_start_cap",
            ),
            (
                "yue-server did not pass GET /health before the startup timeout",
                "no answer before the startup timeout",
                "engine_no_answer",
            ),
        ] {
            assert_eq!(engine_failure_code(error), reason);
            assert_eq!(engine_error_code(error), code);
        }
    }

    #[test]
    fn the_watchdog_counts_a_failed_engine_once_until_it_starts_again() {
        let mut complained = false;
        let counted: Vec<bool> = [false, false, false, true, false, false].iter().map(|&started| failure_is_new(&mut complained, started)).collect();
        assert_eq!(counted, [true, false, false, false, true, false], "three failed restarts are one failure; after a start the next failure is a second");
    }

    #[tokio::test]
    async fn training_and_create_can_take_the_engine_lease_during_a_watchdog_download() {
        use music_engine::yue_server::ComputeBackend::Cpu;
        let engine_use = RwLock::new(());
        let downloaded = tokio::sync::Notify::new();
        let plan = EngineDevicePlan { options: EngineOptions { backend: Cpu, ..Default::default() }, chain: vec![Cpu] };
        let attempt = watchdog_lease_after_runtime(
            &engine_use,
            async {
                assert!(engine_use.try_write().is_ok());
                downloaded.notified().await;
                (Ok(plan.clone()), Ok(()))
            },
            async { panic!("the plan must not be revalidated without the lease") },
        );
        tokio::pin!(attempt);
        assert!(futures_util::poll!(&mut attempt).is_pending());

        let create = engine_use.try_read().expect("Create must not wait for the runtime download");
        downloaded.notify_one();
        assert!(attempt.await.is_none(), "the watchdog must not start while Create holds the lease");
        drop(create);
        let (_lease, runtime) = watchdog_lease_after_runtime(
            &engine_use, std::future::ready((Ok(plan.clone()), Ok(()))), std::future::ready(Ok(plan.clone())),
        ).await.unwrap();
        assert_eq!(runtime.unwrap().chain, [Cpu]);
        assert!(engine_use.try_read().is_err());
    }

    #[cfg(not(target_os = "macos"))]
    #[tokio::test]
    async fn gpu_watchdog_discards_preparation_for_a_changed_launch_plan() {
        use music_engine::yue_server::ComputeBackend::Cuda;
        let plan = |index, compute, memory| {
            let card = test_startup_gpu_card(index, index + 1);
            let options = resolve_engine_device(Cuda, Some(hardware::GpuChoice::Uuid(card.uuid.clone())),
                &Ok(vec![card.clone()]), &Ok(Vec::new()),
                |_, _| Ok(format!("{}, {compute}, 581.29, {memory}, 6144", card.uuid))).unwrap();
            EngineDevicePlan { options, chain: vec![Cuda] }
        };
        let ampere = plan(0, "8.6", 24576);
        let pascal = plan(1, "6.1", 8192);
        let engine_use = RwLock::new(());
        let attempt = watchdog_lease_after_runtime(&engine_use, std::future::ready((Ok(ampere), Ok(()))), async {
            assert!(engine_use.try_read().is_err(), "the plan must be revalidated under the lease");
            Ok(pascal.clone())
        }).await;
        assert!(attempt.is_none());
        let (_lease, runtime) = watchdog_lease_after_runtime(
            &engine_use, std::future::ready((Ok(pascal.clone()), Ok(()))), std::future::ready(Ok(pascal)),
        ).await.unwrap();
        assert_eq!(runtime.unwrap().runtime_cuda(), Some(hardware::CudaBuild::Cuda12));
    }

    #[test]
    fn training_listening_keeps_failed_captioner_install_visible_until_resolved() {
        let mut download = downloads::DownloadProgress {
            asset_id: "captioner-cublas".into(),
            scope: Some(training::LISTEN_SCOPE.into()),
            downloaded_bytes: 1,
            total_bytes: 10,
            done: true,
            error: Some("connection reset".into()),
            manual_archive: None,
        };
        assert!(captioner_install_unresolved(&download, || false));
        assert!(!captioner_install_unresolved(&download, || true));
        download.done = false;
        download.error = None;
        assert!(captioner_install_unresolved(&download, || false));
        download.done = true;
        assert!(!captioner_install_unresolved(&download, || false));
        download.error = Some("cancelled".into());
        assert!(!captioner_install_unresolved(&download, || false));
    }

    fn test_startup_gpu_card(index: u32, physical: u32) -> hardware::NvidiaCard {
        hardware::NvidiaCard {
            index,
            uuid: format!("GPU-00000000-0000-0000-0000-{physical:012}"),
            name: "NVIDIA GeForce RTX".into(),
            memory_gb: 24.0,
        }
    }

    #[test]
    fn gpu_legacy_migrates_once_with_writeback_or_asks_to_choose_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let card = test_startup_gpu_card(1, 2);
        for (backend, inventory, expected) in [
            ("cuda", Some(vec![card.clone()]), Some(card.uuid.as_str())),
            ("cuda", Some(vec![card.clone(), test_startup_gpu_card(1, 3)]), None),
            ("auto", None, None),
            ("vulkan", Some(vec![card.clone()]), None),
        ] {
            replace_studio_settings_file(&path, &serde_json::json!({
                "engine_options": {"backend": backend, "gpu": 1, "future_flag": true},
                "lyrics_sync": lyrics_sync::LyricsSyncConfig::default(),
                "configuration": initial_configuration(),
            })).unwrap();
            let (settings, reselect) = load_studio_settings(&path, || inventory).unwrap();
            assert_eq!(reselect, expected.is_none());
            assert_eq!(settings.unwrap().engine_options.gpu, expected.map(|uuid| hardware::GpuChoice::Uuid(uuid.into())));
            let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            assert_eq!(saved["engine_options"]["gpu"], serde_json::json!(expected));
            assert_eq!(saved["engine_options"]["future_flag"], true);
            let (_, reselect_again) = load_studio_settings(&path, || panic!("legacy inventory was already resolved")).unwrap();
            assert_eq!(reselect_again, expected.is_none(), "the request to choose again survives a restart");
        }
    }

    #[test]
    fn gpu_vulkan_launch_uses_stable_choice_and_default_zero() {
        use music_engine::yue_server::ComputeBackend::Vulkan;
        let first = test_vulkan_gpu(0, "vulkan:8086:Intel", 0x8086, "Intel", 4);
        let second = test_vulkan_gpu(1, "vulkan:1002:Radeon", 0x1002, "Radeon", 16);
        let chosen = hardware::GpuChoice::Uuid(second.identity.clone());
        let inventory = Ok(vec![second, first]);
        for (choice, device) in [(None, "Vulkan0"), (Some(chosen), "Vulkan1")] {
            let plan = resolve_engine_device(Vulkan, choice, &Ok(Vec::new()), &inventory, |_, _| panic!("Vulkan must not probe CUDA")).unwrap();
            assert_eq!(plan.to_engine(None).device.as_deref(), Some(device));
        }
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn gpu_cuda_launch_build_readiness_and_free_memory_use_card_one() {
        use hardware::CudaBuild::Cuda12;
        use music_engine::yue_server::ComputeBackend::Cuda;
        let cards = Ok(vec![test_startup_gpu_card(0, 1), test_startup_gpu_card(1, 2)]);
        let target = &cards.as_ref().unwrap()[1].uuid;
        let options = resolve_engine_device(Cuda, Some(hardware::GpuChoice::Uuid(target.clone())),
            &cards, &Ok(Vec::new()), |identity, fields| {
                assert_eq!(identity, Some(target.as_str()));
                assert_eq!(fields, "uuid,compute_cap,driver_version,memory.total,memory.free");
                Ok(format!("{target}, 6.1, 581.29, 8192, 6144"))
            }).unwrap();
        assert_eq!(options.card_free_gib(), Some(6.0));
        assert_eq!(options.card_total_gib(), 8.0);
        let plan = EngineDevicePlan { chain: options.device_chain(&[]), options };
        assert!(plan.runtime_ready(|build| build == Some(Cuda12)));
        let launch = plan.options.to_engine(None);
        assert_eq!(launch.cuda_folder, Some("cuda12"));
        assert_eq!(launch.cuda_visible_device.as_deref(), Some(target.as_str()));
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn gpu_inherited_mask_narrows_and_orders_cards_or_skips_cuda_in_auto() {
        use music_engine::yue_server::ComputeBackend::{Auto, Cuda, Vulkan};
        let first = test_startup_gpu_card(0, 1);
        let second = test_startup_gpu_card(1, 2);
        let cards = vec![first.clone(), second.clone()];
        let mask = std::ffi::OsStr::new("0");
        let visible = visible_cuda_cards(Some(cards.clone()), Some(mask), || Ok(vec![second.uuid.clone()]));
        assert_eq!(visible.as_ref().unwrap().as_slice(), &[second.clone()]);
        let vulkan = Ok(vec![test_vulkan_gpu(0, "vulkan:1002:Radeon", 0x1002, "Radeon", 8)]);
        let auto = resolve_engine_device(Auto, None, &visible, &vulkan, |identity, _| {
            assert_eq!(identity, Some(second.uuid.as_str()));
            Ok(format!("{}, 8.6, 581.29, 8192, 6144", second.uuid))
        }).unwrap();
        assert_eq!(auto.to_engine(None).cuda_visible_device.as_deref(), Some(second.uuid.as_str()));
        let no_probe = |_: Option<&str>, _: &str| panic!("no CUDA GPU may be probed");
        let error = resolve_engine_device(Auto, Some(hardware::GpuChoice::Uuid(first.uuid)), &visible, &vulkan, no_probe).unwrap_err();
        assert!(error.contains("outside CUDA_VISIBLE_DEVICES"));
        let unreadable = visible_cuda_cards(Some(cards), Some(std::ffi::OsStr::new("invalid")), || panic!("invalid token"));
        let auto = resolve_engine_device(Auto, None, &unreadable, &vulkan, no_probe).unwrap();
        assert_eq!(auto.uses_vulkan(), !cfg!(target_os = "macos"));
        assert_eq!(auto.device_chain(&[])[0], if cfg!(windows) { Vulkan } else { Auto });
        assert!(resolve_engine_device(Cuda, None, &unreadable, &vulkan, no_probe).unwrap_err().contains("CUDA_VISIBLE_DEVICES"));
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn gpu_missing_compute_skips_auto_cuda_but_gives_explicit_driver_advice() {
        use music_engine::yue_server::ComputeBackend::{Auto, Cpu, Cuda, Vulkan};
        let card = test_startup_gpu_card(0, 1);
        let cards = Ok(vec![card.clone()]);
        let vulkan = Ok(vec![test_vulkan_gpu(0, "vulkan:1002:Radeon", 0x1002, "Radeon", 8)]);
        let probe = |_: Option<&str>, _: &str| Ok(format!("{}, [N/A], 581.29, 8192, 6144", card.uuid));
        let auto = resolve_engine_device(Auto, None, &cards, &vulkan, probe).unwrap();
        assert_eq!(auto.uses_vulkan(), !cfg!(target_os = "macos"));
        assert_eq!(auto.device_chain(&[])[0], if cfg!(windows) { Vulkan } else { Auto });
        let chosen = Some(hardware::GpuChoice::Uuid(card.uuid.clone()));
        for compute in ["[N/A]", "5.0"] {
            let auto = resolve_engine_device(Auto, chosen.clone(), &cards, &vulkan, |_, _| {
                Ok(format!("{}, {compute}, 581.29, 8192, 6144", card.uuid))
            }).unwrap();
            assert!(auto.resolved_cuda_gpu.is_none());
            assert!(auto.resolved_vulkan_gpu.is_none());
            assert_eq!(auto.device_chain(&[]), vec![Cpu]);
        }
        let same_card = test_vulkan_gpu(1, &card.uuid, 0x10de, "NVIDIA", 8);
        let vulkan_with_choice = Ok(vec![vulkan.as_ref().unwrap()[0].clone(), same_card]);
        let auto = resolve_engine_device(Auto, chosen, &cards, &vulkan_with_choice, probe).unwrap();
        assert_eq!(auto.resolved_vulkan_gpu.unwrap().index, 1);
        let error = resolve_engine_device(Cuda, None, &cards, &vulkan, probe).unwrap_err();
        assert!(error.contains("compute_cap") && error.contains("Update the NVIDIA driver or choose Vulkan"));
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn gpu_cached_status_keeps_running_uuid_separate_from_the_next_launch() {
        use music_engine::yue_server::ComputeBackend::Cuda;
        let first = test_startup_gpu_card(0, 1);
        let second = test_startup_gpu_card(1, 2);
        let cards = Ok(vec![first.clone(), second.clone()]);
        let queried = std::cell::Cell::new(0);
        let probe = |identity: Option<&str>, _: &str| {
            queried.set(queried.get() + 1);
            Ok(format!("{}, 8.6, 581.29, 8192, 6144", identity.unwrap()))
        };
        let vulkan = Ok(Vec::new());
        let old_choice = Some(hardware::GpuChoice::Uuid(first.uuid.clone()));
        let running = resolve_engine_device(Cuda, old_choice, &cards, &vulkan, probe).unwrap().to_engine(None);
        let next_choice = Some(hardware::GpuChoice::Uuid(second.uuid.clone()));
        let cache = EngineGpuCache::resolve(Cuda, next_choice.clone(), cards, vulkan, probe);
        for _ in 0..2 {
            let status = system_gpu_status(&cache, next_choice.as_ref(), Some(&running));
            assert_eq!(status["chosen_uuid"], second.uuid);
            assert_eq!(status["running_uuid"], first.uuid);
        }
        assert_eq!(queried.get(), 2);
        assert_eq!(cache.resolved.unwrap().to_engine(None).cuda_visible_device, Some(second.uuid));
    }

    /// A card that ran out of memory has to say so. The studio used to answer
    /// with "download the five components", pointing at models already on disk.
    #[test]
    fn an_out_of_memory_engine_is_named_as_one() {
        for line in [
            "ggml_backend_cuda_buffer_type_alloc_buffer: allocating 4096 MB on device 0: cudaMalloc failed: out of memory",
            "CUDA error: out of memory",
        ] {
            assert!(
                describes_exhausted_memory(&line.to_lowercase()),
                "this is what running out of memory looks like and it was not recognised: {line}"
            );
        }
        assert!(!describes_exhausted_memory("loading model from disk"));
        assert!(!describes_exhausted_memory("terminate called after throwing an instance of 'std::bad_alloc'"));
    }

    #[test]
    fn a_failed_host_allocation_names_the_computer_s_memory_not_the_card() {
        let log = "[AR] Frame 1200/1500\nterminate called after throwing an instance of 'std::bad_alloc'\n  what():  std::bad_alloc";
        let reason = lost_job_reason(log).to_string();
        assert!(reason.contains("ran out of memory (RAM)") && !reason.contains("graphics card"), "{reason}");
        assert!(!describes_device_failure(&log.to_lowercase()));
    }

    #[test]
    fn primary_engine_is_selected_by_default() {
        assert_eq!(
            selected_local_music_engine(&initial_configuration()).as_deref(),
            Some(PRIMARY_MUSIC_ENGINE_ID)
        );
    }

    #[test]
    fn explicit_music_source_wins_over_the_configured_engine() {
        let mut config = initial_configuration();
        let selection = config.selections.iter_mut().find(|s| s.capability == Capability::MusicGeneration).unwrap();
        selection.local_engine = Some("acestep-cpp".into());
        assert_eq!(music_destination(None, &config), MusicDestination::Local("acestep-cpp".into()));
        assert_eq!(music_destination(Some(&MusicSource::Local), &config), MusicDestination::Local(PRIMARY_MUSIC_ENGINE_ID.into()));
        let source = MusicSource::OpenRouter { model: "provider/song".into() };
        assert_eq!(music_destination(Some(&source), &config), MusicDestination::OpenRouter(Some("provider/song".into())));
        config.selections.clear();
        assert_eq!(music_destination(None, &config), MusicDestination::Unconfigured);
    }

    #[test]
    fn automatic_recovery_requires_the_jobs_original_local_engine() {
        assert!(check_retry_engine(PRIMARY_MUSIC_ENGINE_ID, PRIMARY_MUSIC_ENGINE_ID).is_ok());
        assert!(check_retry_engine(native_minimax::ENGINE_ID, native_minimax::ENGINE_ID).is_ok());
        assert!(check_retry_engine(ace::ENGINE_ID, ace::ENGINE_ID).is_ok());
        for (original, selected) in [
            (PRIMARY_MUSIC_ENGINE_ID, "unconfigured"),
            ("acestep-cpp", PRIMARY_MUSIC_ENGINE_ID),
            ("openrouter", "openrouter"),
            ("unknown", "unknown"),
        ] {
            assert!(check_retry_engine(original, selected).is_err());
        }
    }

    fn sample_request() -> CreateMusicJobRequest {
        CreateMusicJobRequest {
            client_ref: None,
            style: "warm piano pop, female voice, 88 BPM".into(),
            lyrics: "[Verse]\r\none line".into(),
            ..CreateMusicJobRequest::default()
        }
    }

    #[test]
    fn an_instrumental_replay_keeps_the_saved_score_tags_and_adapter_choice() {
        let score = "X:1\nM:4/4\nL:1/16\nQ:1/4=96\nK:C\nV:Vocal\nz16|\nV:Ins\nC16|";
        let tags = "[Verse]\n\n[Outro]";
        for adapters in [serde_json::json!([]), serde_json::json!([{"name":"instrumental","ar_scale":0.0,"nar_scale":0.55}])] {
            let mut stored = yue_request_from(&CreateMusicJobRequest {
                instrumental_only: Some(true), lyrics: tags.into(), ..sample_request()
            }, 1).unwrap();
            assert_eq!(stored["instrumental_only"], true);
            stored["abc"] = Value::from(score);
            stored["semantic_tokens"] = Value::from("1,2,3");
            stored["adapters"] = adapters.clone();
            let body = prepare_replay_synthesis(stored, &replay_overrides()).unwrap();
            assert_eq!(body["instrumental_only"], true);
            let engine = engine_submission(&body);
            assert!(engine.get("instrumental_only").is_none(), "the flag belongs to Studio provenance");
            assert_eq!(engine["abc"], score);
            assert_eq!(engine["lyrics"], tags);
            assert_eq!(engine["semantic_tokens"], "1,2,3");
            assert_eq!(engine["adapters"], adapters);
        }
    }

    #[test]
    fn backing_is_studio_provenance_and_is_excluded_from_native_engine_requests() {
        let request = CreateMusicJobRequest { backing_song_id: Some("source".into()), vocals_only: true, ..sample_request() };
        let body = yue_request_from(&request, 1).unwrap();
        assert_eq!(body["backing_song_id"], "source");
        assert!(engine_submission(&body).get("backing_song_id").is_none());
        assert!(engine_submission(&body).get("vocals_only").is_none());
        let replay = prepare_replay_synthesis(serde_json::json!({ "semantic_tokens": "1,2,3", "backing_song_id": "source" }), &replay_overrides()).unwrap();
        assert_eq!(replay["backing_song_id"], "source");
        assert_eq!(replay["output_format"], "wav32");
        assert_eq!(replay["vocals_only"], true);
    }

    #[test]
    fn named_sampling_choices_replay_as_numeric_knobs() {
        use serde_json::json;
        let input = json!({"style":"folk","lyrics":"one line","abc_sampling":"wild","semantic_sampling":"tight"});
        let request: CreateMusicJobRequest = serde_json::from_value(input.clone()).unwrap();
        let numeric = serde_json::to_value(request).unwrap();
        assert_eq!(numeric["abc_sampling"]["top_k"], 30);
        assert!((numeric["semantic_sampling"]["temperature"].as_f64().unwrap() - 0.8).abs() < 1e-5);
        let replay: CreateMusicJobRequest = serde_json::from_value(numeric.clone()).unwrap();
        assert_eq!(serde_json::to_value(replay).unwrap(), numeric);
        let mut wrong_stage = input;
        wrong_stage["abc_sampling"] = json!("tight");
        assert!(serde_json::from_value::<CreateMusicJobRequest>(wrong_stage).is_err());
    }

    #[test]
    fn vocals_only_is_studio_processing_and_never_an_engine_flag() {
        let request = CreateMusicJobRequest { vocals_only: true, output_format: Some("flac".into()), ..sample_request() };
        let body = yue_request_from(&request, 1).unwrap();
        assert_eq!(body["vocals_only"], true);
        assert!(engine_submission(&body).get("vocals_only").is_none());
    }

    #[test]
    fn fades_are_studio_processing_and_never_engine_flags() {
        let request = CreateMusicJobRequest { fade_in: Some(0.0), fade_out: Some(4.5), ..sample_request() };
        let body = yue_request_from(&request, 4).unwrap();
        assert_eq!(body["fade_out"], 4.5);
        assert!(body.get("fade_in").is_none(), "a zero fade is no fade");
        let engine = engine_submission(&body);
        assert!(engine.get("fade_in").is_none() && engine.get("fade_out").is_none());
        let mut audio = audio_post::Stereo { left: vec![1.0; 48_000], right: vec![1.0; 48_000], rate: 48_000 };
        audio_post::encode::fade(&mut audio, 0.0, 0.5);
        assert_eq!((audio.left[0], audio.left[23_999]), (1.0, 1.0));
        assert!(audio.left[47_999] < 0.001 && (audio.left[36_000] - 0.5).abs() < 0.01);
    }

    #[test]
    fn score_transposition_reaches_the_engine_once_and_rejects_existing_performances() {
        let abc = "X:1\nT:\nM:4/4\nL:1/16\nQ:1/4=120\nV: Vocal clef=treble name=\"Vocal Melody\" snm=\"Vocal\"\nV: Ins clef=treble name=\"Ins Melody\" snm=\"Inst.\"\nK:C\n% verse\nV: Vocal\nC4D4E4F4|Z3|\nV: Ins\nZ4|\n".to_string();
        let request = CreateMusicJobRequest { abc: Some(abc.clone()), transpose: Some(2), ..sample_request() };
        let body = yue_request_from(&request, 1).unwrap();
        assert!(body.get("transpose").is_none());
        let moved = score::notation::read(body["abc"].as_str().unwrap()).unwrap();
        let original = score::notation::read(&abc).unwrap();
        assert_eq!(moved.notes.Vocal[0].pitch, original.notes.Vocal[0].pitch + 2);
        for rejected in [
            CreateMusicJobRequest { semantic_tokens: Some("1,2,3".into()), ..request.clone() },
            CreateMusicJobRequest { cot: Some("off".into()), ..request.clone() },
            CreateMusicJobRequest { abc: None, ..request },
        ] { assert!(yue_request_from(&rejected, 1).is_err()); }
    }

    #[test]
    fn signed_adapter_limits_allow_both_boundaries_but_reject_values_beyond() {
        for strength in [-10.0, 10.0] {
            let use_ = AdapterUse { id: "adapter".into(), scales: [("ar".into(), strength)].into() };
            assert_eq!(adapter_fields(&[use_]).unwrap()[0]["ar_scale"], strength);
        }
        for strength in [-10.01, 10.01, f64::NAN, f64::INFINITY] {
            let use_ = AdapterUse { id: "adapter".into(), scales: [("nar".into(), strength)].into() };
            assert!(adapter_fields(&[use_]).is_err());
        }
    }

    #[test]
    fn the_engine_is_always_asked_for_its_float_output() {
        let mp3 = serde_json::json!({ "style": "x", "output_format": "mp3", "mp3_bitrate": 320 });
        let sent = engine_submission(&mp3);
        assert_eq!(sent["output_format"], "wav32");
        assert!(sent.get("mp3_bitrate").is_none());
        assert_eq!(engine_submission(&serde_json::json!({ "style": "x" }))["output_format"], "wav32");
        assert_eq!(engine_submission(&serde_json::json!({ "style": "x", "output_format": "wav24", "peak_clip": 10 })), serde_json::json!({ "style": "x", "output_format": "wav32" }));
    }

    #[test]
    fn adapters_travel_as_engine_fields_with_every_slot_spelled_out() {
        let mut scales = std::collections::BTreeMap::new();
        scales.insert("ar".to_string(), 0.75);
        let request = CreateMusicJobRequest {
            client_ref: None,
            adapters: vec![AdapterUse { id: "yue2-instrumental".into(), scales }],
            ..sample_request()
        };
        let body = yue_request_from(&request, 1).unwrap();
        assert_eq!(body["adapters"], serde_json::json!([{ "name": "yue2-instrumental", "ar_scale": 0.75, "nar_scale": 0.0 }]));
        assert!(yue_request_from(&sample_request(), 1).unwrap().get("adapters").is_none());

        let mut unknown = std::collections::BTreeMap::new();
        unknown.insert("dit".to_string(), 1.0);
        let refused = CreateMusicJobRequest { client_ref: None, adapters: vec![AdapterUse { id: "x".into(), scales: unknown }], ..sample_request() };
        assert!(yue_request_from(&refused, 1).unwrap_err().contains("unknown slot"));
        let mut huge = std::collections::BTreeMap::new();
        huge.insert("nar".to_string(), 40.0);
        let refused = CreateMusicJobRequest { client_ref: None, adapters: vec![AdapterUse { id: "x".into(), scales: huge }], ..sample_request() };
        assert!(yue_request_from(&refused, 1).is_err());
    }

    /// The error's button brings the score half to a sum of 1.0 in each LoRA's share and leaves the sound half alone.
    #[test]
    fn making_again_brings_the_score_half_to_one_in_proportion() {
        let uses = |pairs: &[(&str, f64, f64)]| -> Vec<AdapterUse> {
            pairs.iter().map(|(id, ar, nar)| AdapterUse { id: id.to_string(), scales: [("ar".to_string(), *ar), ("nar".to_string(), *nar)].into_iter().collect() }).collect()
        };
        let mut one = uses(&[("folk", 3.0, 1.0)]);
        assert!(score_half_at_one(&mut one));
        assert_eq!((one[0].scales["ar"], one[0].scales["nar"]), (1.0, 1.0));
        let mut two = uses(&[("folk", 1.0, 1.0), ("metal", 1.0, 0.5)]);
        assert!(score_half_at_one(&mut two));
        assert_eq!((two[0].scales["ar"], two[1].scales["ar"], two[1].scales["nar"]), (0.5, 0.5, 0.5));
        let mut uneven = uses(&[("folk", 1.5, 0.0), ("metal", 0.5, 0.0)]);
        assert!(score_half_at_one(&mut uneven));
        assert_eq!((uneven[0].scales["ar"], uneven[1].scales["ar"]), (0.75, 0.25));
        let mut sound_only = uses(&[("voice", 0.0, 1.0)]);
        assert!(!score_half_at_one(&mut sound_only), "no LoRA on the score half: nothing to make again");
    }

    #[test]
    fn a_sparse_request_stays_sparse() {
        let body = yue_request_from(&sample_request(), 1).unwrap();
        let object = body.as_object().unwrap();
        // the seeds are drawn here when left out, so the song can be made again
        let mut keys: Vec<&str> = object.keys().map(String::as_str).collect();
        keys.sort();
        assert_eq!(keys, ["lm_seed", "lyrics", "seed", "style"], "only style, lyrics and the drawn seeds travel when nothing else was set: {body}");
        assert_eq!(body["lyrics"], "[Verse]\none line");
    }

    #[test]
    fn every_set_field_reaches_the_engine_under_its_own_name() {
        let request = CreateMusicJobRequest {
            client_ref: None,
            abc: Some("X:1\nK:C\nC".into()),
            cot: Some("melody".into()),
            duration_seconds: Some(95.0),
            lm_seed: Some(42),
            seed: Some(-1),
            steps: Some(40),
            lm_batch_size: Some(2),
            synth_batch_size: Some(3),
            cfg_scale: Some(1.2),
            companion_scale: Some(0.0),
            output_format: Some("flac".into()),
            mp3_bitrate: Some(320),
            abc_sampling: Some(SamplingPreset { temperature: Some(0.8), ..SamplingPreset::default() }),
            semantic_sampling: Some(SamplingPreset::default()),
            ..sample_request()
        };
        let body = yue_request_from(&request, 2).unwrap();
        assert_eq!(body["abc"], "X:1\nK:C\nC\n");
        assert_eq!(body["cot"], "melody");
        assert_eq!(body["duration"], 95.0);
        assert_eq!(body["lm_seed"], 42);
        let drawn = body["seed"].as_i64().expect("a negative seed is drawn here");
        assert!((0..1_i64 << 32).contains(&drawn), "a drawn seed fits 32 bits: {drawn}");
        assert_eq!(body["steps"], 40);
        assert_eq!(body["lm_batch_size"], 2);
        assert_eq!(body["synth_batch_size"], 3);
        assert_eq!(body["cfg_scale"], 1.2);
        assert_eq!(body["companion_scale"], 0.0);
        assert_eq!(body["output_format"], "flac");
        assert_eq!(body["abc_sampling"], serde_json::json!({ "temperature": 0.8 }));
        assert!(body.get("semantic_sampling").is_none(), "an empty preset is the checkpoint preset");
    }

    #[test]
    fn a_score_from_the_comfyui_node_reaches_the_engine_without_its_edit_mark() {
        let request = CreateMusicJobRequest {
            client_ref: None,
            abc: Some("X:1\n%yue2-words 0123456789abcdef keep\nK:C\nC\n".into()),
            ..sample_request()
        };
        assert_eq!(yue_request_from(&request, 1).unwrap()["abc"], "X:1\nK:C\nC\n");
        let marked_only = CreateMusicJobRequest { client_ref: None, abc: Some("%yue2-words 0123456789abcdef\n".into()), ..sample_request() };
        assert!(yue_request_from(&marked_only, 1).unwrap().get("abc").is_none());
    }

    #[test]
    fn a_chord_bed_under_words_opens_the_plan_and_holds_each_sections_chords() {
        let lyrics = "[Verse]\nwalk on\nrun home\n[Chorus]\nhold on";
        let bed = score::chord_bed::write(&score::chord_bed::BedRequest { bpm: 96, key: "Em".into(), meter: "4/4".into(), lyrics: lyrics.into(), seed: 7 }).unwrap();
        let request = CreateMusicJobRequest { client_ref: None, lyrics: lyrics.into(), abc: Some(bed.abc.clone()), ..sample_request() };
        let body = yue_request_from(&request, 1).unwrap();
        let header = body["abc"].as_str().unwrap();
        assert!(header.ends_with("K:Em\n") && !header.contains("z16"), "the plan opens with the bed's header: {header}");
        assert_eq!(body["abc_continue"], true);
        assert_eq!(body["harmony"]["follow"], serde_json::json!(["verse", "chorus"]));
        assert_eq!(body["harmony"]["chords"]["verse"].as_array().unwrap().len(), 4, "two lines, four bars");
        assert_eq!(body["harmony"]["chords"]["chorus"].as_array().unwrap().len(), 4, "a section is whole fours of bars");

        let no_words = CreateMusicJobRequest { client_ref: None, lyrics: "[Verse]\n[Chorus]".into(), abc: Some(bed.abc.clone()), ..sample_request() };
        let played = yue_request_from(&no_words, 1).unwrap();
        assert!(played["abc"].as_str().unwrap().contains("z16|"), "without words the bed is played as it stands");
        assert!(played.get("abc_continue").is_none() && played.get("harmony").is_none());

        let with_a_note = CreateMusicJobRequest { client_ref: None, lyrics: lyrics.into(), abc: Some(bed.abc.replacen("z16|", "c8z8|", 1)), ..sample_request() };
        assert!(yue_request_from(&with_a_note, 1).unwrap().get("abc_continue").is_none(), "a score with a note in it is sung as written");
    }

    #[test]
    fn a_marked_edit_needs_its_words_or_explicit_keep() {
        let base = sample_request();
        let mark = score::edits::mark(&base.style, &base.lyrics, "full");
        let marked = score::edits::attach("X:1\nK:C\nC", Some(&mark), false);
        let same = CreateMusicJobRequest { abc: Some(marked.clone()), ..base.clone() };
        assert!(yue_request_from(&same, 1).is_ok());
        let changed = CreateMusicJobRequest { lyrics: "different words".into(), ..same.clone() };
        assert!(yue_request_from(&changed, 1).unwrap_err().contains("Keep for new words"));
        let kept = CreateMusicJobRequest { abc: Some(format!("{marked} keep")), ..changed };
        assert!(yue_request_from(&kept, 1).is_ok());
    }

    #[test]
    fn a_tune_without_sections_is_laid_out_for_the_lyrics_and_stops_after_it() {
        let tune = "X:1\nT:\nM:4/4\nL:1/16\nQ:1/4=120\nV: Vocal clef=treble name=\"Vocal Melody\" snm=\"Vocal\"\nV: Ins clef=treble name=\"Ins Melody\" snm=\"Inst.\"\nK:C\nV: Vocal\nC4D4E4F4|G8z8|C4D4E4F4|G8z8|\nV: Ins\nZ4|\n";
        let lyrics = "[Verse]\nOne two three four five\nSix seven eight nine ten";
        let request = CreateMusicJobRequest { client_ref: None, abc: Some(tune.into()), lyrics: lyrics.into(), ..sample_request() };
        let mut body = yue_request_from(&request, 1).unwrap();
        let laid = laid_out(&mut body, true).expect("a bare tune is laid out");
        assert!(body["abc"].as_str().unwrap().contains("% verse"), "{}", body["abc"]);
        assert_eq!(body["duration"], laid["ceiling"]);
        assert!(laid["notices"][0]["text"].as_str().unwrap().starts_with("The score came without sections"));

        let mut chosen = yue_request_from(&CreateMusicJobRequest { duration_seconds: Some(90.0), ..request.clone() }, 1).unwrap();
        laid_out(&mut chosen, false).unwrap();
        assert_eq!(chosen["duration"], 90.0);
        let mut off = yue_request_from(&CreateMusicJobRequest { cot: Some("off".into()), ..request.clone() }, 1).unwrap();
        assert!(laid_out(&mut off, true).is_none());
        let mut named = yue_request_from(&CreateMusicJobRequest { abc: Some(tune.replace("V: Vocal\nC4", "% verse\nV: Vocal\nC4")), ..request }, 1).unwrap();
        assert!(laid_out(&mut named, true).is_none());
    }

    #[test]
    fn requests_the_engine_would_refuse_are_refused_first_with_a_reason() {
        let cases: Vec<(CreateMusicJobRequest, &str)> = vec![
            (CreateMusicJobRequest { client_ref: None, style: " ".into(), lyrics: String::new(), ..CreateMusicJobRequest::default() }, "style or lyrics"),
            (CreateMusicJobRequest { client_ref: None, cot: Some("half".into()), ..sample_request() }, "cot"),
            (CreateMusicJobRequest { client_ref: None, lm_batch_size: Some(2), ..sample_request() }, "lm_batch_size"),
            (CreateMusicJobRequest { client_ref: None, synth_batch_size: Some(10), ..sample_request() }, "synth_batch_size"),
            (CreateMusicJobRequest { client_ref: None, output_format: Some("ogg".into()), ..sample_request() }, "output_format"),
            (CreateMusicJobRequest { client_ref: None, duration_seconds: Some(700.0), ..sample_request() }, "duration"),
            (CreateMusicJobRequest { client_ref: None, semantic_tokens: Some("1,2,x".into()), ..sample_request() }, "semantic_tokens"),
            (CreateMusicJobRequest { client_ref: None, semantic_tokens: Some("1,40000".into()), ..sample_request() }, "semantic_tokens"),
            (CreateMusicJobRequest { client_ref: None, abc_sampling: Some(SamplingPreset { top_p: Some(1.5), ..SamplingPreset::default() }), ..sample_request() }, "top_p"),
            (CreateMusicJobRequest { client_ref: None, semantic_sampling: Some(SamplingPreset { min_tokens: Some(10), max_tokens: Some(5), ..SamplingPreset::default() }), ..sample_request() }, "min_tokens"),
        ];
        for (request, expected) in cases {
            let error = yue_request_from(&request, 1).expect_err(expected);
            assert!(error.contains(expected), "{expected}: {error}");
        }
    }

    #[test]
    fn a_long_song_the_model_scores_gets_room_for_its_score() {
        let long = yue_request_from(&CreateMusicJobRequest { client_ref: None, duration_seconds: Some(480.0), ..sample_request() }, 1).unwrap();
        assert_eq!(long["abc_sampling"]["max_tokens"], 7200);
        let short = yue_request_from(&CreateMusicJobRequest { client_ref: None, duration_seconds: Some(240.0), ..sample_request() }, 1).unwrap();
        assert!(short.get("abc_sampling").is_none());
        let unscored = yue_request_from(&CreateMusicJobRequest { client_ref: None, duration_seconds: Some(480.0), cot: Some("off".into()), ..sample_request() }, 1).unwrap();
        assert!(unscored.get("abc_sampling").is_none());
    }

    #[test]
    fn a_failed_job_names_the_engines_reason() {
        let lines: Vec<String> = ["[Pipeline] FATAL: an earlier job's reason", "[Server] Job abc: {", "[AR] Semantic 10/9000", "[Pipeline] FATAL: the prompt and the score take 9700 of the model's 24576 tokens, so a song can last 595 s and 600 s were asked for", "[Server] job failed"].iter().map(|line| line.to_string()).collect();
        assert_eq!(first_fatal(engine_job_lines(&lines, "abc")).unwrap(), "the prompt and the score take 9700 of the model's 24576 tokens, so a song can last 595 s and 600 s were asked for");
        assert!(first_fatal(engine_job_lines(&lines[..2], "abc")).is_none());
        assert!(first_fatal(engine_job_lines(&lines, "other")).is_none());
    }

    #[test]
    fn job_diagnostics_stop_at_the_next_request_and_survive_track_notifications() {
        let lines = [
            "[Server] Job a: {",
            "[NAR] Check FAILED velocity",
            r#"  "lyrics": "FATAL: out of memory","#,
            "[Server] Job a: track 1 ready",
            "[Server] Transcribe job b: 30.0 s of audio, melody",
            "[Pipeline] FATAL: out of memory",
        ].map(String::from);
        assert!(score_or_song_failure(&lines, "a").is_none());
        assert!(matches!(score_or_song_failure(&lines, "b"), Some(SongError::LoadVram)));
        assert_eq!(velocity_retries(&lines, "a"), 1);
    }

    /// The velocities computed again are counted from the job's own start, so an earlier song's are not.
    #[test]
    fn the_velocities_computed_again_are_counted_for_their_own_job() {
        let lines: Vec<String> = [
            "[Server] Job a: {",
            "[NAR] Check FAILED velocity at step 3, evaluation 5, attempt 1: 96000 values, 96000 NaN, 0 Inf, 0.0% zeros, sum|x| 0",
            "[Server] Job b: {",
            "[NAR] Check FAILED velocity at step 10, evaluation 21, attempt 1: 96000 values, 96000 NaN, 0 Inf, 0.0% zeros, sum|x| 0",
            "[NAR] Check FAILED velocity at step 10, evaluation 21, attempt 2: 96000 values, 96000 NaN, 0 Inf, 0.0% zeros, sum|x| 0",
            "[NAR] Check solved latents: 96000 values, 0 NaN, 0 Inf, 0.0% zeros, sum|x| 75770.3",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        assert_eq!(velocity_retries(&lines, "b"), 2);
        assert_eq!(velocity_retries(&lines, "a"), 1, "the next job's lines are its own");
        assert_eq!(velocity_retries(&lines, "c"), 0, "a job the log does not hold");
    }

    /// A cloud answer without timed words gets the buried-vocal hearing as a local "no words" does, and is not the
    /// "no words" that marks a dataset song instrumental.
    #[test]
    fn karaoke_recogniser_failure_distinguishes_no_words_from_no_timings() {
        for (sentinel, legacy) in [
            (lyrics_sync::NO_WORDS, "karaoke.no-words"),
            (lyrics_sync::NO_TIMINGS, "karaoke.no-timings"),
        ] {
            let error = anyhow::anyhow!(sentinel);
            assert_eq!(nothing_heard_code(&error), Some(legacy));
            assert_karaoke_failure(recogniser_failure(error), StatusCode::BAD_GATEWAY, legacy, legacy);
            let wrapped = anyhow::anyhow!(sentinel).context("recognition failed");
            assert_karaoke_failure(recogniser_failure(wrapped), StatusCode::BAD_GATEWAY, legacy, "recognition failed");
        }
        let detail = "the recogniser stopped: song_not_found";
        let error = anyhow::anyhow!(detail);
        assert_eq!(nothing_heard_code(&error), None);
        let (status, Json(error)) = recogniser_failure(error);
        assert_eq!(status, StatusCode::BAD_GATEWAY);
        assert_eq!(serde_json::to_value(error).unwrap(), serde_json::json!({ "error": detail }));
        assert!(!lyrics_sync::NO_TIMINGS.contains(lyrics_sync::NO_WORDS), "dataset preparation tells them apart by NO_WORDS");
    }

    #[test]
    fn karaoke_recogniser_failure_ignores_codes_mentioned_in_other_errors() {
        let decode_detail = "decode karaoke.no-words.wav for recognition";
        let provider_detail = "provider refused request for model karaoke.no-timings";
        for (error, detail) in [
            (anyhow::anyhow!("invalid audio").context(decode_detail), decode_detail),
            (anyhow::anyhow!(provider_detail), provider_detail),
        ] {
            assert_eq!(nothing_heard_code(&error), None);
            let (status, Json(error)) = recogniser_failure(error);
            assert_eq!(status, StatusCode::BAD_GATEWAY);
            assert_eq!(serde_json::to_value(error).unwrap(), serde_json::json!({ "error": detail }));
        }
    }

    #[test]
    fn a_song_longer_than_the_checkpoint_budget_brings_its_own() {
        let long = yue_request_from(&CreateMusicJobRequest { client_ref: None, duration_seconds: Some(480.0), ..sample_request() }, 1).unwrap();
        assert_eq!(long["semantic_sampling"]["max_tokens"], 12000);
        let short = yue_request_from(&CreateMusicJobRequest { client_ref: None, duration_seconds: Some(200.0), ..sample_request() }, 1).unwrap();
        assert!(short.get("semantic_sampling").is_none());
        let chosen = CreateMusicJobRequest { client_ref: None, duration_seconds: Some(480.0), semantic_sampling: Some(SamplingPreset { max_tokens: Some(9500), ..SamplingPreset::default() }), ..sample_request() };
        assert_eq!(yue_request_from(&chosen, 1).unwrap()["semantic_sampling"]["max_tokens"], 9500);
    }

    #[test]
    fn codes_alone_are_a_valid_request() {
        let request = CreateMusicJobRequest { client_ref: None, semantic_tokens: Some("12, 8433 ,22418".into()), ..CreateMusicJobRequest::default() };
        let body = yue_request_from(&request, 1).unwrap();
        assert_eq!(body["semantic_tokens"], "12, 8433 ,22418");
    }

    #[test]
    fn a_song_whose_files_the_recycle_bin_refuses_stays_in_the_studios_bin() {
        let root = std::env::temp_dir().join(format!("yue2-bin-refused-{}", uuid::Uuid::now_v7().simple()));
        let library = library::Library::open_at(root.join("library.sqlite"), root.join("media")).unwrap();
        let new_song = |title: &str| library.create_song(library::SongInput { title: title.into(), audio_path: None, caption: String::new(), lyrics: String::new(), metadata: Value::Null, generation_settings: Value::Null, engine_id: "manual".into(), profile_id: None, replay_request: None, audio_codes: None, source: "manual".into() }).unwrap().id;
        let (song, stem) = (new_song("Harbour"), new_song("Harbour · vocals"));
        library.set_song_trashed(&song, true, None).unwrap();
        library.set_song_trashed(&stem, true, Some(&song)).unwrap();
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("harbour.flac");
        std::fs::write(&file, b"fLaC").unwrap();
        let files = |_: &library::Song| vec![file.clone()];

        let refused = delete_songs_for_good(&library, &song, files, |_| Err("no recycle bin on this desktop".into())).unwrap_err();
        assert!(format!("{refused:#}").contains("no recycle bin on this desktop"), "{refused:#}");
        assert!(file.exists(), "a file the recycle bin refused is not deleted past it");
        assert_eq!(library.trashed_songs().unwrap().len(), 2, "the song and its stem stay in the studio's bin");

        let recycled = std::cell::RefCell::new(Vec::new());
        delete_songs_for_good(&library, &song, files, |path| { recycled.borrow_mut().push(path.to_path_buf()); Ok(()) }).unwrap();
        assert!(library.get_song(&song).unwrap().is_none() && library.get_song(&stem).unwrap().is_none());
        assert!(!recycled.borrow().is_empty());
        drop(library);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn purge_preserves_media_referenced_by_a_live_or_separately_trashed_song() {
        let root = std::env::temp_dir().join(format!("yue2-shared-media-{}", uuid::Uuid::now_v7()));
        let library = library::Library::open_at(root.join("library.sqlite"), root.join("media")).unwrap();
        std::fs::create_dir_all(library.media_dir()).unwrap();
        let audio = library.media_dir().join("shared.flac");
        std::fs::write(&audio, b"fLaC").unwrap();
        let make = |title: &str| library.create_song(library::SongInput {
            title: title.into(), audio_path: Some(audio.to_string_lossy().into_owned()),
            caption: String::new(), lyrics: String::new(), metadata: Value::Null,
            generation_settings: Value::Null, engine_id: "manual".into(), profile_id: None,
            replay_request: None, audio_codes: None, source: "manual".into(),
        }).unwrap().id;
        let first = make("First take");
        let second = make("Second take");
        let last = make("Last take");
        let purge = |id: &str| delete_songs_for_good(&library, id,
            |song| library.media_path_for_song(song).into_iter().collect(),
            |path| std::fs::remove_file(path).map_err(|e| e.to_string()),
        ).unwrap();

        library.set_song_trashed(&first, true, None).unwrap();
        purge(&first);
        let survivor = library.get_song(&second).unwrap().unwrap();
        assert_eq!(std::fs::read(library.media_path_for_song(&survivor).unwrap()).unwrap(), b"fLaC");
        library.set_song_trashed(&second, true, None).unwrap();
        library.set_song_trashed(&last, true, None).unwrap();
        purge(&second);
        assert!(audio.is_file());
        purge(&last);
        assert!(!audio.exists());
        drop(library);
        std::fs::remove_dir_all(root).unwrap();
    }

    /// The recycle bin takes the first file and refuses the second: the refusal names both - the one to get back
    /// from the system's recycle bin and the one still on disk - and the song stays in the studio's bin as it was.
    #[test]
    fn a_refusal_past_the_first_file_names_what_went_and_what_stayed() {
        let root = std::env::temp_dir().join(format!("yue2-bin-partly-{}", uuid::Uuid::now_v7().simple()));
        let library = library::Library::open_at(root.join("library.sqlite"), root.join("media")).unwrap();
        let song = library.create_song(library::SongInput { title: "Harbour".into(), audio_path: None, caption: String::new(), lyrics: String::new(), metadata: Value::Null, generation_settings: Value::Null, engine_id: "manual".into(), profile_id: None, replay_request: None, audio_codes: None, source: "manual".into() }).unwrap().id;
        library.set_song_trashed(&song, true, None).unwrap();
        std::fs::create_dir_all(&root).unwrap();
        let (cover, audio) = (root.join("harbour.png"), root.join("harbour.flac"));
        std::fs::write(&cover, b"png").unwrap();
        std::fs::write(&audio, b"fLaC").unwrap();
        let files = |_: &library::Song| vec![cover.clone(), audio.clone()];
        let calls = std::cell::Cell::new(0);
        let refused = delete_songs_for_good(&library, &song, files, |_| {
            calls.set(calls.get() + 1);
            if calls.get() == 1 { Ok(()) } else { Err("network drive".into()) }
        })
        .unwrap_err();
        let said = format!("{refused:#}");
        assert!(said.contains(&format!("{}: network drive", plain_path(&audio))), "{said}");
        assert!(said.contains("recycle bin already") && said.contains(&plain_path(&cover)), "{said}");
        let kept = library.trashed_songs().unwrap();
        assert_eq!(kept.len(), 1, "the song stays in the studio's bin");
        assert_eq!(kept[0].id, song);
        drop(library);
        let _ = std::fs::remove_dir_all(&root);
    }


    /// A song in the bin takes no karaoke, as it takes no other work; restored, it does.
    #[test]
    fn a_song_in_the_bin_takes_no_karaoke() {
        let root = std::env::temp_dir().join(format!("yue2-bin-karaoke-{}", uuid::Uuid::now_v7().simple()));
        let library = library::Library::open_at(root.join("library.sqlite"), root.join("media")).unwrap();
        let song = library.create_song(library::SongInput { title: "Harbour".into(), audio_path: None, caption: String::new(), lyrics: String::new(), metadata: Value::Null, generation_settings: Value::Null, engine_id: "manual".into(), profile_id: None, replay_request: None, audio_codes: None, source: "manual".into() }).unwrap().id;
        library.set_song_trashed(&song, true, None).unwrap();
        let (status, _) = set_karaoke_of(&library, &song, "[00:01.00]One\n").unwrap_err();
        assert_eq!(status, StatusCode::CONFLICT);
        assert!(library.get_song(&song).unwrap().unwrap().metadata["lrc"].is_null(), "nothing is stored");
        library.set_song_trashed(&song, false, None).unwrap();
        set_karaoke_of(&library, &song, "[00:01.00]One\n").unwrap();
        assert_eq!(library.get_song(&song).unwrap().unwrap().metadata["lrc"], "[00:01.00]One\n");
        assert_eq!(set_karaoke_of(&library, "missing", "[00:01.00]One\n").unwrap_err().0, StatusCode::NOT_FOUND);
        drop(library);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A cover of a song in the bin is refused by the song's name until it is restored; a cover resumed after a
    /// restart keeps its source.
    #[test]
    fn a_cover_of_a_song_in_the_bin_asks_to_restore_it_first() {
        let root = std::env::temp_dir().join(format!("yue2-bin-cover-{}", uuid::Uuid::now_v7().simple()));
        let library = library::Library::open_at(root.join("library.sqlite"), root.join("media")).unwrap();
        let song = library.create_song(library::SongInput { title: "Harbour".into(), audio_path: None, caption: String::new(), lyrics: String::new(), metadata: Value::Null, generation_settings: Value::Null, engine_id: "manual".into(), profile_id: None, replay_request: None, audio_codes: None, source: "manual".into() }).unwrap().id;
        assert!(cover_source(&library, &song, false).is_ok());
        library.set_song_trashed(&song, true, None).unwrap();
        let (status, reason) = cover_source(&library, &song, false).unwrap_err();
        assert_eq!(status, StatusCode::CONFLICT);
        assert!(reason.contains("\"Harbour\" is in the library's bin") && reason.contains("Library - Bin"), "{reason}");
        assert!(cover_source(&library, &song, true).is_ok());
        assert_eq!(cover_source(&library, "gone", false).unwrap_err().0, StatusCode::BAD_REQUEST);
        drop(library);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn persisted_settings_round_trip_a_complete_custom_component_selection() {
        let settings = PersistedStudioSettings {
            engine_options: EngineOptions { keep_loaded: KeepLoaded::Yes, max_batch: Some(2), ..EngineOptions::default() },
            assistant: AssistantConfig { provider: AssistantProvider::Local, local_base_url: Some("http://127.0.0.1:8080/v1".into()), local_model: Some("gemma".into()), openrouter_model: None, managed_model: None, managed_path: None, reasoning_effort: None, cli_agent: None, cli_model: None, cli_path: None, ..Default::default() },
            configuration: initial_configuration(),
            // Karaoke is off by default and has to survive a restart the same
            // way the assistant does.
            lyrics_sync: lyrics_sync::LyricsSyncConfig {
                enabled: true,
                provider: lyrics_sync::AsrProvider::Parakeet,
                whisper_model: None,
                openrouter_model: None,
                runtime: lyrics_sync::OnnxFlavour::default(),
            },
            selected_profile_id: None,
            selected_component_ids: Some(vec!["backbone-q8".into(), "vae-f32".into()]),
            own_backbone: Some("YuE2-3B-RS-TW-2.0x0.75-Q8_0.gguf".into()),
            cover_templates: Some(cover_prompt::default_templates()),
            cover_auto: Some(true),
            cover_look: None,
            file_tags_settings: None,
            proxy: None,
            network: None,
            separation: Some(separation::SeparationConfig::default()),
            tool_devices: None,
            cover_template_default: Some("photographic".into()),
            gpu_reselect: false,
        };
        let restored: PersistedStudioSettings = serde_json::from_slice(&serde_json::to_vec(&settings).unwrap()).unwrap();
        assert!(restored.lyrics_sync.available());
        assert_eq!(restored.lyrics_sync.provider, lyrics_sync::AsrProvider::Parakeet);
        assert!(restored.selected_profile_id.is_none());
        assert_eq!(restored.selected_component_ids.unwrap(), vec!["backbone-q8", "vae-f32"]);
        assert_eq!(restored.own_backbone.as_deref(), Some("YuE2-3B-RS-TW-2.0x0.75-Q8_0.gguf"));
        // Engine flags survive a restart, and the songs-per-request ceiling is
        // derived from them rather than assumed.
        assert_eq!(restored.engine_options.keep_loaded, KeepLoaded::Yes);
        assert_eq!(restored.engine_options.effective_max_batch(), 2);
        // Four by default: songs decoded together are nearly free after the
        // first, and the upstream default of 1 left the slider disabled.
        // Nothing is reserved that nobody asked for.
        assert_eq!(EngineOptions::default().effective_max_batch(), 1);
        // And whatever it is, the engine is started with it: the request
        // carries `lm_batch_size`, and the engine refuses anything above the
        // ceiling it was loaded with. Offering more in the panel than the
        // engine was given is what made a request for two songs fail at once.
        assert_eq!(EngineOptions::default().to_engine(None).max_batch, Some(1));
        assert_eq!(EngineOptions { max_batch: Some(3), ..EngineOptions::default() }.to_engine(None).max_batch, Some(3));
        let vulkan = EngineOptions { backend: music_engine::yue_server::ComputeBackend::Vulkan, ..EngineOptions::default() }.to_engine(None);
        assert!(vulkan.clamp_fp16, "Vulkan runs clamp hidden states to FP16");
        let cuda = EngineOptions { backend: music_engine::yue_server::ComputeBackend::Cuda, ..EngineOptions::default() }.to_engine(None);
        assert!(!cuda.clamp_fp16);
        // Every card starts on the model's full context; only the user's own value sets it smaller.
        assert_eq!(EngineOptions::capped_max_seq(None), None, "the full context unless set");
        assert_eq!(EngineOptions::capped_max_seq(Some(16384)), Some(16384), "the user's own value is passed as it is");
        assert_eq!(EngineOptions::capped_max_seq(Some(4096)), Some(MIN_MAX_SEQ), "never below the engine's floor");
        let set = EngineOptions { max_seq: Some(16384), ..EngineOptions::default() };
        assert_eq!(set.clone().to_engine(None).max_seq, Some(16384));
        let arguments = set.to_engine(None).arguments();
        let at = arguments.iter().position(|argument| argument == "--max-seq").expect("--max-seq reaches the engine");
        assert_eq!(arguments[at + 1], "16384", "the value saved in Settings is the one the engine starts with");
        // Without flash attention the acoustic chunk is sized to the card (two KV sets of the full context, the
        // acoustic half of the weights, a reserve); the song itself keeps the whole context.
        const Q8: u64 = 3_810_232_064;
        const BF16: u64 = 7_166_072_352;
        let chunk = |card: f64, weights: u64| EngineOptions::nar_chunk_for(card, weights, false, MODEL_CONTEXT, 2);
        assert_eq!(chunk(8.0, Q8), Some(NAR_CHUNK_MIN), "an 8 GB card gets the shortest chunk");
        assert_eq!(chunk(8.0, BF16), Some(NAR_CHUNK_MIN));
        assert_eq!(chunk(12.0, Q8), Some(3072));
        assert_eq!(chunk(12.0, BF16), Some(2048));
        assert_eq!(chunk(16.0, Q8), Some(4864));
        assert_eq!(chunk(16.0, BF16), Some(4352));
        assert_eq!(chunk(24.0, Q8), Some(7680));
        assert_eq!(chunk(24.0, BF16), Some(7168));
        assert_eq!(EngineOptions::nar_chunk_for(48.0, Q8, false, MODEL_CONTEXT, 2), None, "a card that holds every chunk the context makes is left alone");
        assert!(EngineOptions::nar_chunk_for(16.0, BF16, true, MODEL_CONTEXT, 2) < chunk(16.0, BF16), "both halves kept loaded leave less room");
        assert_eq!(chunk(16.0, Q8).unwrap() % NAR_CHUNK_STEP, 0);
        // The choice of flash attention: saved settings with the old switch on read as Off, and Off or On is kept.
        let old: EngineOptions = serde_json::from_value(serde_json::json!({ "disable_flash_attention": true })).unwrap();
        assert_eq!(old.migrated().flash_attention, FlashAttention::Off);
        let old: EngineOptions = serde_json::from_value(serde_json::json!({ "disable_flash_attention": false })).unwrap();
        assert_eq!(old.migrated().flash_attention, FlashAttention::Auto);
        let written = serde_json::to_value(EngineOptions { flash_attention: FlashAttention::On, ..EngineOptions::default() }).unwrap();
        assert_eq!(written["flash_attention"], "on");
        assert!(written.get("disable_flash_attention").is_none(), "the old switch is never written again");
        let off = EngineOptions { flash_attention: FlashAttention::Off, ..EngineOptions::default() };
        assert_eq!(off.flash_attention_off_reason(), Some("chosen in Settings"));
        assert!(off.to_engine(None).disable_flash_attention);
        let on = EngineOptions { flash_attention: FlashAttention::On, ..EngineOptions::default() };
        assert!(!on.to_engine(None).disable_flash_attention, "On is passed even where Auto would turn it off");
        // The assistant is optional: it must survive a restart when configured,
        // and stay unavailable when it is not.
        assert!(restored.assistant.available());
        assert!(!AssistantConfig::default().available());
    }

    #[test]
    fn remote_statuses_never_claim_success_for_an_unknown_value() {
        let mut job = queued_not_configured_job(sample_request(), PRIMARY_MUSIC_ENGINE_ID.into());
        apply_remote_status(&mut job, "not-a-real-status", None);
        assert!(matches!(job.status, MusicJobStatus::Failed));
    }

    #[test]
    fn a_stop_is_shown_at_once_but_never_undoes_a_finished_job() {
        let mut running = queued_not_configured_job(sample_request(), PRIMARY_MUSIC_ENGINE_ID.into());
        apply_remote_status(&mut running, "running", None);
        stop_on_request(&mut running);
        assert!(matches!(running.status, MusicJobStatus::Cancelled));
        let mut finished = queued_not_configured_job(sample_request(), PRIMARY_MUSIC_ENGINE_ID.into());
        apply_remote_status(&mut finished, "done", None);
        stop_on_request(&mut finished);
        assert!(matches!(finished.status, MusicJobStatus::Completed));
    }

    #[test]
    fn cloud_music_is_advertised_only_with_a_music_model_in_the_catalog() {
        let has_music = |engines: &[EngineDescriptor]| engines.iter().find(|engine| engine.id == "openrouter")
            .unwrap().capabilities.contains(&Capability::MusicGeneration);
        assert!(!has_music(&capability_engines(false)));
        let catalog = providers::openrouter::CapabilityCatalog::parse(r#"{"data":[{"id":"test/song","name":"Song generator","description":"Music generation","architecture":{"input_modalities":["text"],"output_modalities":["audio"]}}]}"#).unwrap();
        let after_refresh = CapabilitiesResponse { engines: capability_engines_with(false, false, false, false, &[], Some(&catalog)) };
        assert!(has_music(&after_refresh.engines));
        // The music engine, two recognisers, the local assistant and
        // OpenRouter: everything listed is something the studio can actually do.
        assert_eq!(serde_json::to_value(after_refresh).unwrap()["engines"].as_array().unwrap().len(), 5);
    }

    #[test]
    fn detected_clis_join_capabilities_as_local_writers() {
        let detected = vec![
            providers::cli_agent::Detected {
                id: "claude",
                display_name: "Claude Code",
                path: "C:/tools/claude.exe".into(),
                version: "2.1.0".into(),
                default_model: Some("opus".into()),
                features: Vec::new(),
            },
            providers::cli_agent::Detected {
                id: "muse",
                display_name: "Muse Code",
                path: "C:/tools/muse.exe".into(),
                version: "1.4.0".into(),
                default_model: None,
                features: Vec::new(),
            },
        ];
        let engines = capability_engines_with(false, false, false, false, &detected, None);
        assert_eq!(engines.len(), 7);
        let claude = engines.iter().find(|engine| engine.id == "cli-claude").expect("the detected CLI is listed");
        assert_eq!(claude.display_name, "Claude Code (agent CLI)");
        assert_eq!(claude.capabilities, vec![Capability::PromptEnhancement]);
        assert_eq!(claude.execution_mode, ExecutionMode::Local);
        assert!(claude.installed);
        assert!(engines.iter().any(|engine| engine.id == "cli-muse"));
    }

    #[test]
    fn the_cli_provider_round_trips_through_settings() {
        let provider: AssistantProvider = serde_json::from_value(serde_json::json!("cli")).expect("the engine id the UI sends");
        assert_eq!(provider, AssistantProvider::Cli);
        assert_eq!(serde_json::to_value(AssistantProvider::Cli).unwrap(), serde_json::json!("cli"));
        let chosen = AssistantConfig { provider: AssistantProvider::Cli, cli_agent: Some("codex".into()), ..Default::default() };
        assert!(chosen.available());
        let unknown = AssistantConfig { provider: AssistantProvider::Cli, cli_agent: Some("nope".into()), ..Default::default() };
        assert!(!unknown.available());
        let auto = AssistantConfig { provider: AssistantProvider::Cli, ..Default::default() };
        assert!(auto.available());
    }

    #[test]
    fn a_recogniser_variant_weighs_every_file_it_brings() {
        assert_eq!(karaoke_variant_bytes(lyrics_sync::PARAKEET_ULTRA), Some(dub_tcpp::model("parakeet-ultra").unwrap().download.size));
        assert_eq!(karaoke_variant_bytes(lyrics_sync::PARAKEET_V3), Some(dub_tcpp::model("parakeet-v3").unwrap().download.size));
        assert!(karaoke_variant_bytes(lyrics_sync::PARAKEET_FP32).is_none(), "fp32 is no choice of its own any more");
        assert!(karaoke_variant_bytes("transcribe-engine").is_none());
        assert!(karaoke_variant_bytes("onnxruntime").is_none());
    }

    #[test]
    fn a_composition_runs_the_planning_stage_and_next_to_nothing_else() {
        let request = ComposeScoreRequest { style: "folk rock".into(), lyrics: "[Verse]\r\nline".into(), cot: Some("melody".into()), lm_seed: Some(7), abc_sampling: None, harmony: None, abc: None, lm_batch_size: None };
        let body = compose_request_from(&request).unwrap();
        assert_eq!(body["cot"], "melody");
        assert_eq!(body["duration"], 1.0);
        assert_eq!(body["steps"], 1);
        assert_eq!(body["lm_batch_size"], 1);
        assert_eq!(body["lm_seed"], 7);
        assert_eq!(body["lyrics"], "[Verse]\nline");
        assert!(body.get("abc").is_none());
    }

    #[test]
    fn a_composition_needs_a_mode_that_writes_a_score_and_a_prompt() {
        let off = ComposeScoreRequest { style: "pop".into(), lyrics: String::new(), cot: Some("off".into()), lm_seed: None, abc_sampling: None, harmony: None, abc: None, lm_batch_size: None };
        assert!(compose_request_from(&off).is_err());
        let empty = ComposeScoreRequest { style: " ".into(), lyrics: String::new(), cot: None, lm_seed: None, abc_sampling: None, harmony: None, abc: None, lm_batch_size: None };
        assert!(compose_request_from(&empty).is_err());
    }

    #[test]
    fn a_transcription_result_is_read_as_json() {
        let (abc, seed) = score_from_result("application/json", br#"{"abc":"X:1\nK:C\n|C|\n"}"#).unwrap();
        assert_eq!(abc, "X:1\nK:C\n|C|");
        assert_eq!(seed, None);
        assert!(score_from_result("application/json", br#"{"abc":""}"#).is_err());
    }

    #[test]
    fn a_plan_batch_keeps_every_abc_and_its_own_seed() {
        let packet = "--b\r\nContent-Type: application/json\r\n\r\n{\"abc\":\"first score\",\"lm_seed\":7}\r\n--b\r\nContent-Type: audio/wav\r\n\r\nwave1\r\n--b\r\nContent-Type: application/json\r\n\r\n{\"abc\":\"second score\",\"lm_seed\":8}\r\n--b\r\nContent-Type: audio/wav\r\n\r\nwave2\r\n--b--\r\n";
        let plans = plans_from_result("multipart/mixed; boundary=b", packet.as_bytes()).unwrap();
        assert_eq!(plans.len(), 2);
        assert_eq!(plans[0].abc, "first score"); assert_eq!(plans[0].lm_seed, Some(7));
        assert_eq!(plans[1].abc, "second score"); assert_eq!(plans[1].lm_seed, Some(8));
    }

    fn replay_overrides() -> ReplayMusicJobRequest {
        ReplayMusicJobRequest { client_ref: None, song_id: None, replay_request: None, steps: None, solver: None, seed: None, synth_batch_size: None, output_format: None, mp3_bitrate: None, title: None, extend_seconds: None }
    }

    #[test]
    fn a_rerender_keeps_the_music_and_changes_only_the_acoustic_side() {
        let request = ReplayMusicJobRequest { client_ref: None, steps: Some(48), seed: Some(9), synth_batch_size: Some(2), output_format: Some("flac".into()), mp3_bitrate: Some(192), ..replay_overrides() };
        let replay = serde_json::json!({"style":"piano pop","lyrics":"[Verse] hi","abc":"X:1\nK:C\n","semantic_tokens":"1,2,3","lm_seed":123,"seed":1,"steps":32,"cot":"full"});
        let prepared = prepare_replay_synthesis(replay, &request).unwrap();
        assert_eq!(prepared["semantic_tokens"], "1,2,3");
        assert_eq!(prepared["abc"], "X:1\nK:C\n");
        assert_eq!(prepared["lm_seed"], 123);
        assert_eq!(prepared["steps"], 48);
        assert_eq!(prepared["seed"], 9);
        assert_eq!(prepared["synth_batch_size"], 2);
        assert_eq!(prepared["output_format"], "flac");
        assert_eq!(prepared["mp3_bitrate"], 192);
        assert_eq!(prepared["lm_batch_size"], 1);
    }

    #[test]
    fn a_longer_rerender_composes_on_from_the_tracks_last_frame() {
        let codes = vec!["7"; 250].join(",");
        let replay = serde_json::json!({"style":"pop","lyrics":"[Verse] hi","abc":"X:1\nK:C\n","semantic_tokens":codes,"lm_seed":5,"seed":1,"cot":"full"});
        let longer = prepare_replay_synthesis(replay.clone(), &ReplayMusicJobRequest { extend_seconds: Some(30.0), ..replay_overrides() }).unwrap();
        assert_eq!(longer["continue_semantic_tokens"], true);
        assert_eq!(longer["duration"], 40.0);
        assert!(longer["semantic_sampling"].get("max_tokens").is_none());
        assert_eq!(longer["semantic_sampling"]["min_tokens"], 250 + 562, "the end waits until most of the 30 s are composed");
        let past = serde_json::json!({"semantic_tokens":vec!["7"; 8750].join(","),"cot":"off"});
        let long = prepare_replay_synthesis(past, &ReplayMusicJobRequest { extend_seconds: Some(60.0), ..replay_overrides() }).unwrap();
        assert_eq!(long["semantic_sampling"]["max_tokens"], 10250);
        assert!(prepare_replay_synthesis(replay, &ReplayMusicJobRequest { extend_seconds: Some(700.0), ..replay_overrides() }).is_err());
    }

    #[test]
    fn a_longer_rerender_writes_the_score_on_when_the_song_had_sung_it_all() {
        let codes = vec!["7"; 250].join(",");
        let ended = serde_json::json!({"style":"lofi","lyrics":"[Intro]\n\n[Outro]","abc":"X:1\nK:C\n","semantic_tokens":codes,"duration":120.0});
        let longer = prepare_replay_synthesis(ended, &ReplayMusicJobRequest { extend_seconds: Some(30.0), ..replay_overrides() }).unwrap();
        assert_eq!(longer["abc_continue"], true, "a song that stopped on its own has no score left to follow");
        let sectioned = "X:1\nT:\nM:4/4\nL:1/32\nQ:1/4=90\nV: Vocal clef=treble name=\"Vocal Melody\" snm=\"Vocal\"\nV: Ins clef=treble name=\"Ins Melody\" snm=\"Inst.\"\nK:C\n% verse\nV: Vocal\n\"C\"z32|\nV: Ins\nC32|\n% outro\nV: Vocal\n\"C\"z32|\nV: Ins\nC32|\n";
        assert_eq!(score::sections::sections(sectioned).map(|found| found.len()), Ok(2));
        let ended = serde_json::json!({"abc":sectioned,"semantic_tokens":codes,"duration":120.0});
        let longer = prepare_replay_synthesis(ended, &ReplayMusicJobRequest { extend_seconds: Some(30.0), ..replay_overrides() }).unwrap();
        assert!(longer["abc"].as_str().unwrap().ends_with("C32|\n% verse\n"), "the score goes on with the section before its close, not with rests");
        let cut = serde_json::json!({"style":"lofi","lyrics":"[Verse] hi","abc":"X:1\nK:C\n","semantic_tokens":codes,"duration":10.0});
        let longer = prepare_replay_synthesis(cut, &ReplayMusicJobRequest { extend_seconds: Some(30.0), ..replay_overrides() }).unwrap();
        assert!(longer.get("abc_continue").is_none(), "a song cut by its length still has its score to follow");
        let context_cut = serde_json::json!({"abc":sectioned,"semantic_tokens":codes,"duration":120.0,"truncated":true});
        assert_eq!(cut_short(&context_cut), Some("memory"));
        let longer = prepare_replay_synthesis(context_cut, &ReplayMusicJobRequest { extend_seconds: Some(30.0), ..replay_overrides() }).unwrap();
        assert_eq!(longer["abc"], sectioned, "a context cutoff leaves the original score available");
        assert!(longer.get("abc_continue").is_none());
        assert!(longer.get("truncated").is_none(), "the new render must report its own outcome");
        assert_eq!(longer["semantic_tokens"], codes);
        assert_eq!(longer["continue_semantic_tokens"], true);
        assert_eq!(longer["duration"], 40.0);
        let unscored = serde_json::json!({"semantic_tokens":codes,"cot":"off"});
        let longer = prepare_replay_synthesis(unscored, &ReplayMusicJobRequest { extend_seconds: Some(30.0), ..replay_overrides() }).unwrap();
        assert!(longer.get("abc_continue").is_none());
        let opened = serde_json::json!({"abc":"X:1\nK:C\n","semantic_tokens":codes,"abc_continue":true});
        assert!(prepare_replay_synthesis(opened, &replay_overrides()).unwrap().get("abc_continue").is_none(), "a replay renders the score it was sung from");
    }

    #[test]
    fn a_track_without_its_semantic_stream_cannot_be_rerendered() {
        assert!(prepare_replay_synthesis(serde_json::json!({"style":"s","lyrics":"l"}), &replay_overrides()).is_err());
        assert!(prepare_replay_synthesis(serde_json::json!({"style":"s","semantic_tokens":"1,oops"}), &replay_overrides()).is_err());
    }

    #[test]
    fn engine_options_become_launch_flags_with_a_batch_ceiling() {
        let options = EngineOptions { max_seq: Some(8192), vae_core: Some(256), ..EngineOptions::default() }.to_engine(None);
        assert_eq!(options.max_batch, Some(1));
        assert_eq!(options.max_seq, Some(8192));
        assert_eq!(options.vae_core, Some(256));
    }

    fn test_vulkan_gpu(index: u32, identity: &str, vendor: u32, name: &str, memory_gib: u64) -> VulkanGpu {
        VulkanGpu { index, identity: identity.into(), vendor, name: name.into(), memory_bytes: memory_gib << 30, free_memory_bytes: None }
    }

    #[test]
    fn engine_options_gpu_inventory_uses_requested_backend_instead_of_saved_backend() {
        use music_engine::yue_server::ComputeBackend::{Auto, Cpu, Cuda, Vulkan};
        assert_eq!(SystemGpuQuery { backend: Some(Vulkan) }.inventory_backend(Auto, false), Vulkan);
        assert_eq!(SystemGpuQuery { backend: Some(Cuda) }.inventory_backend(Vulkan, false), Cuda);
        assert_eq!(SystemGpuQuery { backend: None }.inventory_backend(Vulkan, false), Vulkan);
        let cpu = SystemGpuQuery { backend: Some(Cpu) };
        assert_eq!(cpu.inventory_backend(Auto, false), Cuda);
        assert_eq!(cpu.inventory_backend(Auto, true), Vulkan);
    }

    #[test]
    fn gpu_vulkan_matches_parsed_uuid_and_vendor_id() {
        use hardware::GpuChoice;
        use music_engine::yue_server::ComputeBackend::Vulkan;
        let cards = [
            test_vulkan_gpu(0, "vulkan:abcdef00-0123-4567-89ab-0123456789ab", 0x8086, "Intel", 4),
            test_vulkan_gpu(1, "vulkan:10de:NVIDIA", 0x10de, "NVIDIA", 24),
        ];
        for (identity, index) in [("vulkan:ABCDEF000123456789AB0123456789AB", 0), ("vulkan:000010DE:NVIDIA", 1)] {
            let options = EngineOptions { backend: Vulkan, gpu: Some(GpuChoice::Uuid(identity.into())), ..Default::default() };
            options.validate_gpu().unwrap();
            assert_eq!(find_vulkan_gpu(&cards, identity).unwrap().index, index);
        }
        let duplicate = VulkanGpu { index: 2, identity: "vulkan:10DE:NVIDIA".into(), ..cards[1].clone() };
        assert!(find_vulkan_gpu(&[cards[1].clone(), duplicate], "vulkan:10de:NVIDIA").is_err());
    }

    #[test]
    fn engine_options_vulkan_sizes_and_fits_to_the_resolved_gpu_budget() {
        use hardware::GpuChoice;
        use music_engine::yue_server::ComputeBackend::Vulkan;
        let small = VulkanGpu { free_memory_bytes: Some(6 << 30), ..test_vulkan_gpu(1, "vulkan:1002:Radeon 8", 0x1002, "Radeon 8", 8) };
        let large = test_vulkan_gpu(0, "vulkan:1002:Radeon 24", 0x1002, "Radeon 24", 24);
        let backbone = std::path::Path::new("models/YuE2-3B-Q8_0.gguf");
        let mut options = EngineOptions {
            backend: Vulkan,
            gpu: Some(GpuChoice::Uuid(small.identity.clone())),
            resolved_vulkan_gpu: Some(small),
            max_batch: Some(2),
            ..Default::default()
        };
        let fitted_small = options.fitted_key(backbone).unwrap();
        options.fitted_max_seq.insert(fitted_small.clone(), MIN_MAX_SEQ);
        let free = options.card_free_gib();
        assert_eq!(free, Some(6.0));
        assert!(!options.keep_choice(Some(backbone), false, free).keep);
        assert!(options.small_radeon());
        assert_eq!(options.tracks_for_request(backbone, free.unwrap(), MODEL_CONTEXT, 600.0, true, false, 2), Some(1));
        assert_eq!(options.effective_max_seq(Some(backbone)), Some(MIN_MAX_SEQ));

        options.resolved_vulkan_gpu = None;
        assert_eq!(options.fitted_key(backbone), Some(fitted_small));
        options.resolved_vulkan_gpu = Some(large.clone());
        assert_eq!(options.card_total_gib(), 24.0);
        assert_eq!(options.card_free_gib(), None);
        assert!(!options.keep_choice(Some(backbone), false, None).keep);
        options.resolved_vulkan_gpu = Some(VulkanGpu { free_memory_bytes: Some(20 << 30), ..large });
        let free = options.card_free_gib();
        assert_eq!(free, Some(20.0));
        assert!(options.keep_choice(Some(backbone), false, free).keep);
        assert!(!options.small_radeon());
        assert_eq!(options.tracks_for_request(backbone, free.unwrap(), MODEL_CONTEXT, 600.0, true, false, 2), None);
        assert_eq!(options.effective_max_seq(Some(backbone)), None);
    }

    #[tokio::test]
    async fn engine_options_snapshot_releases_profile_before_next_lock() {
        let profile = RwLock::new(Some("profile".to_owned()));
        let snapshot = (
            snapshot_setting(&profile).await,
            profile.try_write().expect("the profile write must not wait on the settings snapshot"),
        );
        assert_eq!(snapshot.0.as_deref(), Some("profile"));
    }

    /// A song's seconds reach the day's report under its set, and the card under its compute capability on NVIDIA
    /// alone; every set id of the studio is one the hub accepts.
    #[test]
    fn the_report_carries_the_speed_of_each_set_and_the_card_generation() {
        let data = std::env::temp_dir().join(format!("hub-speed-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&data).unwrap();
        let hub_on = |gpu: studio_hub_client::Gpu| {
            studio_hub_client::Hub::new(studio_hub_client::HubConfig {
                app: PROGRAM_ID.into(),
                version: "test".into(),
                data_dir: data.join(&gpu.vendor),
                http: reqwest::Client::new(),
                os_label: "test".into(),
                gpu,
                ui_lang: "en".into(),
                urls: Vec::new(),
            })
            .unwrap()
        };
        let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
        let card = hub_on(hub_gpu("nvidia", 23.9, "cuda", Some((8, 9))));
        card.acknowledge(true);
        card.worked_on("song", Some("quality-q8"), 60.0, std::time::Duration::from_secs(20));
        let report = serde_json::to_value(card.report_for(&today).expect("a report of today")).unwrap();
        assert_eq!(report["gpu"]["compute"], "8.9");
        assert_eq!(report["speed"][0]["set"], "quality-q8");
        let amd = hub_gpu("amd", 16.0, "vulkan", Some((8, 9)));
        assert!(amd.compute.is_none(), "another make has no compute capability");
        let allowed = regex::Regex::new("^[A-Za-z0-9._+-]{1,80}$").unwrap();
        for set in model_manager::profiles().iter().map(|profile| profile.id).chain(["own"]) {
            assert!(allowed.is_match(set), "{set} is not a set id the hub takes");
        }
        std::fs::remove_dir_all(&data).ok();
    }
}
