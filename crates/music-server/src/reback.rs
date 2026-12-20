//! Re-back on the tools page: an old recording's own vocals over a new backing
//! track. The original is split (or its stems are taken where it has them),
//! its instrumental cover - made beforehand with Create - Cover, Instrumental -
//! is tuned, time-warped to the original's drifting tempo and stretched, and the
//! original vocal stem goes over it untouched. The result is a new library
//! track made from the original.

use std::future::Future;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::Context;
use audio_post::Stereo;
use audio_post::reback::{self, Report, Settings, Stage};
use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{Mutex, OwnedMutexGuard, RwLock};

use crate::{ApiError, AppState, api_error};

pub const TOOL: &str = "reback";

/// One re-back, at work or the last one, as the interface sees it.
#[derive(Debug, Clone, Serialize)]
pub struct RebackRun {
    pub song_id: String,
    pub cover_id: String,
    pub title: String,
    /// stems, tuning, aligning, stretching, mixing, saving, done, stopped
    pub stage: &'static str,
    /// When the run began, in milliseconds since the Unix epoch.
    pub started_ms: u64,
    pub done: bool,
    /// Publishing can no longer be cancelled once the library commit begins.
    #[serde(skip)]
    committing: bool,
    pub error: Option<String>,
    /// What the run found: the tuning offset, the speeds, the time map.
    pub report: Option<Report>,
    /// The library track the result became.
    pub library_song: Option<String>,
}

/// What the cover is aligned to.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AlignOn {
    /// The original without its vocals, from its stems: the cover has no voice either.
    #[default]
    Stems,
    /// The whole original mix.
    Mix,
}

#[derive(Debug, Deserialize)]
pub struct RebackRequest {
    /// The original recording, a library track.
    pub song_id: String,
    /// Its instrumental cover, a library track.
    pub cover_id: String,
    #[serde(default)]
    pub align_on: AlignOn,
    #[serde(flatten)]
    pub settings: Settings,
}

fn stage_name(stage: Stage) -> &'static str {
    match stage {
        Stage::Tuning => "tuning",
        Stage::Aligning => "aligning",
        Stage::Stretching => "stretching",
        Stage::Mixing => "mixing",
    }
}

/// The re-back at work or the last one, and whether a track without stems could be split here.
pub async fn status(State(state): State<AppState>) -> Json<Value> {
    let runtime = state.separation_config.read().await.runtime;
    Json(serde_json::json!({
        "run": state.reback_run.read().await.clone(),
        "separator_ready": crate::htdemucs_installed(&state, runtime),
    }))
}

pub async fn cancel(State(state): State<AppState>) -> Json<Value> {
    let run = state.reback_run.write().await;
    let cancelled = request_stop(run.as_ref(), &state.reback_stop);
    Json(serde_json::json!({ "cancelled": cancelled }))
}

/// The caller holds the status lock shared with the publication boundary.
fn request_stop(run: Option<&RebackRun>, stop: &AtomicBool) -> bool {
    if run.is_some_and(|run| !run.done && !run.committing) {
        stop.store(true, Ordering::Relaxed);
        true
    } else {
        false
    }
}

fn active_run(slot: &mut Option<RebackRun>, started_ms: u64) -> Option<&mut RebackRun> {
    slot.as_mut().filter(|run| !run.done && run.started_ms == started_ms)
}

/// Applies the result under the status lock and returns the diagnostic for work counters.
fn finish_run(
    run: &mut RebackRun,
    outcome: anyhow::Result<Option<(String, Report, Option<String>)>>,
    stopped: bool,
) -> Result<(), String> {
    run.done = true;
    match outcome {
        Ok(Some((id, report, problem))) => {
            run.stage = "done";
            run.library_song = Some(id);
            run.report = Some(report);
            run.error = problem;
            Ok(())
        }
        Ok(None) => {
            run.stage = "stopped";
            Err("stopped".into())
        }
        Err(error) => {
            let reason = format!("{error:#}");
            if stopped {
                run.stage = "stopped";
            } else {
                run.error = Some(reason.clone());
            }
            Err(reason)
        }
    }
}

fn encode_and_publish<T>(
    slot: &RwLock<Option<RebackRun>>,
    started_ms: u64,
    stop: &AtomicBool,
    encode: impl FnOnce() -> anyhow::Result<Vec<u8>>,
    publish: impl FnOnce(Vec<u8>) -> anyhow::Result<T>,
) -> anyhow::Result<Option<T>> {
    {
        let mut slot = slot.blocking_write();
        let Some(run) = active_run(&mut slot, started_ms) else { return Ok(None) };
        if stop.load(Ordering::Relaxed) {
            return Ok(None);
        }
        run.stage = "saving";
    }
    let audio = encode()?;
    {
        let mut slot = slot.blocking_write();
        let Some(run) = active_run(&mut slot, started_ms) else { return Ok(None) };
        if stop.load(Ordering::Relaxed) {
            return Ok(None);
        }
        run.committing = true;
    }
    publish(audio).map(Some)
}

fn song(state: &AppState, id: &str) -> Result<crate::library::Song, (StatusCode, Json<ApiError>)> {
    let song = state
        .library
        .get_song(id)
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, format!("Song {id} not found")))?;
    crate::refuse_trashed(&song)?;
    Ok(song)
}

fn interleaved(samples: &[f32], rate: u32) -> Stereo {
    let (left, right) = samples.chunks_exact(2).map(|frame| (frame[0], frame[1])).unzip();
    Stereo::new(left, right, rate)
}

/// Adds `more` into `sum`, sample by sample.
fn add_into(sum: &mut Option<Stereo>, more: Stereo) {
    match sum {
        None => *sum = Some(more),
        Some(sum) => {
            for (a, b) in sum.left.iter_mut().zip(&more.left) {
                *a += b;
            }
            for (a, b) in sum.right.iter_mut().zip(&more.right) {
                *a += b;
            }
        }
    }
}

/// RoFormer's instrumental is the whole backing. Otherwise sum the active parts in a stable order.
pub fn guide_stems(on_disk: &[String]) -> Vec<String> {
    if on_disk.iter().any(|stem| stem == "instrumental") {
        return vec!["instrumental".into()];
    }
    crate::separation::known_stems()
        .iter()
        .filter(|&&stem| stem != "vocals" && on_disk.iter().any(|name| name == stem))
        .map(|&stem| stem.to_owned())
        .collect()
}

fn alignment_guide(
    align_on: AlignOn,
    on_disk: &[String],
    mut read_stem: impl FnMut(&str) -> anyhow::Result<Stereo>,
    original: impl FnOnce() -> anyhow::Result<Stereo>,
) -> anyhow::Result<Stereo> {
    let mut guide = None;
    if align_on == AlignOn::Stems {
        for stem in guide_stems(on_disk) {
            add_into(&mut guide, read_stem(&stem)?);
        }
    }
    match guide {
        Some(guide) => Ok(guide),
        None => original(),
    }
}

struct RebackStems {
    directory: tempfile::TempDir,
    names: Vec<String>,
}

impl RebackStems {
    async fn capture(
        library: &crate::library::Library,
        song_id: &str,
        align_on: AlignOn,
    ) -> anyhow::Result<Option<Self>> {
        let publication = crate::STEM_PUBLICATION.read().await;
        let active = crate::separation::active::names(library.media_dir(), song_id);
        if !active.iter().any(|name| name == "vocals") {
            return Ok(None);
        }
        let mut names = vec!["vocals".to_owned()];
        if align_on == AlignOn::Stems {
            names.extend(guide_stems(&active));
        }
        let directory = crate::capture_stems(library, song_id, &names, publication).await?;
        Ok(Some(Self { directory, names }))
    }

    fn read(&self, name: &str) -> anyhow::Result<Stereo> {
        crate::audio_pcm::decode_stereo(&self.directory.path().join(format!("{name}.wav")))
    }

    fn import_published<T>(&self, guard: OwnedMutexGuard<()>, import: impl FnOnce(&[String]) -> T) -> T {
        // Import opens the canonical WAVs, so other separators must still be excluded.
        let result = import(&self.names);
        drop(guard);
        result
    }
}

enum StemSource {
    Cached(RebackStems),
    Split {
        build: acpp_server::asset::Build,
        guard: OwnedMutexGuard<()>,
    },
}

async fn stem_source<CaptureFuture, PrepareFuture>(
    separation: &Arc<Mutex<()>>,
    mut capture: impl FnMut() -> CaptureFuture + Send,
    prepare: impl FnOnce() -> PrepareFuture + Send,
) -> Result<StemSource, (StatusCode, Json<ApiError>)>
where
    CaptureFuture: Future<Output = anyhow::Result<Option<RebackStems>>> + Send,
    PrepareFuture: Future<Output = Result<acpp_server::asset::Build, (StatusCode, Json<ApiError>)>> + Send,
{
    let capture_error = |error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("{error:#}"));
    if let Some(stems) = capture().await.map_err(capture_error)? {
        return Ok(StemSource::Cached(stems));
    }
    let guard = separation.clone().try_lock_owned().map_err(|_| {
        api_error(StatusCode::CONFLICT, "a track is already being separated".into())
    })?;
    // A writer could have finished between the cache miss and the reservation.
    if let Some(stems) = capture().await.map_err(capture_error)? {
        return Ok(StemSource::Cached(stems));
    }
    Ok(StemSource::Split { build: prepare().await?, guard })
}

fn ht_selection(wanted: &[String]) -> bool {
    !wanted.is_empty() && wanted.iter().enumerate().all(|(index, name)| {
        crate::separation::STEMS.contains(&name.as_str()) && !wanted[..index].contains(name)
    })
}

#[allow(clippy::too_many_arguments)]
fn publish_split(
    library: &crate::library::Library,
    revisions: &crate::StemRevisions,
    song_id: &str,
    original_audio: &Path,
    wanted: &[String],
    stems: Vec<crate::separation::Stem>,
    align_on: AlignOn,
    stop: &(impl Fn() -> bool + Sync),
) -> anyhow::Result<(Stereo, RebackStems)> {
    let voice = stems.iter().find(|stem| stem.name == "vocals")
        .context("HT-Demucs gave no vocal stem")?;
    let vocals = interleaved(&voice.samples, crate::separation::SAMPLE_RATE);
    // Keep the guide at persisted PCM precision even if another split replaces it immediately.
    let directory = tempfile::tempdir_in(library.media_dir())?;
    if align_on == AlignOn::Stems {
        let guide = guide_stems(wanted);
        for stem in &stems {
            if guide.iter().any(|name| name == stem.name) {
                anyhow::ensure!(!stop(), "Separation cancelled.");
                let path = directory.path().join(format!("{}.wav", stem.name));
                crate::separation::write_wav_stereo(&path, &stem.samples)?;
            }
        }
    }
    let names = crate::publish_song_stems(
        library, revisions, song_id, original_audio, wanted, stems, stop,
    )?;
    Ok((vocals, RebackStems { directory, names }))
}

async fn separation_snapshot(
    settings: &tokio::sync::RwLock<crate::separation::SeparationConfig>,
) -> (crate::lyrics_sync::OnnxFlavour, Vec<String>) {
    let settings = settings.read().await;
    (settings.runtime, settings.stems.clone())
}

/// Re-backs a library track with its instrumental cover, in the background: the result becomes a new library track
/// beside it. Re-backing the same track with the same cover again replaces the track the last one made.
pub async fn start(
    State(state): State<AppState>,
    Json(request): Json<RebackRequest>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    crate::card_free_of_training(&state, "re-back tracks").await?;
    let (runtime, wanted) = separation_snapshot(&state.separation_config).await;
    let busy = || {
        api_error(
            StatusCode::CONFLICT,
            "a track is already being re-backed".into(),
        )
    };
    if state.reback_run.read().await.as_ref().is_some_and(|run| !run.done) {
        return Err(busy());
    }
    let original = song(&state, request.song_id.trim())?;
    let cover = song(&state, request.cover_id.trim())?;
    if original.id == cover.id {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "choose the instrumental cover of the track, not the track itself".into(),
        ));
    }
    if let Some((_, tool)) = crate::derived_from(&original)
        && (tool == "stems" || tool == TOOL)
    {
        return Err(api_error(
            StatusCode::CONFLICT,
            format!("this track was made by {tool}; re-back the recording it came from"),
        ));
    }
    let original_audio = state.library.media_path_for_song(&original).ok_or_else(|| {
        api_error(
            StatusCode::BAD_REQUEST,
            format!("{} has no stored audio", original.title),
        )
    })?;
    let cover_audio = state
        .library
        .media_path_for_song(&cover)
        .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, format!("{} has no stored audio", cover.title)))?;
    let source = stem_source(
        &state.rvc_quick.separation,
        || RebackStems::capture(&state.library, &original.id, request.align_on),
        || async {
            if state.separation_run.read().await.as_ref().is_some_and(|run| !run.done) {
                return Err(api_error(
                    StatusCode::CONFLICT,
                    "a track is being split into stems; re-back when it is done".into(),
                ));
            }
            if !crate::htdemucs_installed(&state, runtime) {
                return Err(api_error(StatusCode::BAD_REQUEST, "this track has no vocal stem yet: split it into stems first, or install HT-Demucs (Settings - Models - Stems)".into()));
            }
            if !ht_selection(&wanted) {
                return Err(api_error(
                    StatusCode::BAD_REQUEST,
                    "choose a nonempty selection of distinct HT-Demucs stems, or split the track with vocals first".into(),
                ));
            }
            crate::separation_build(runtime)
                .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))
        },
    ).await?;
    let mut slot = state.reback_run.write().await;
    if slot.as_ref().is_some_and(|run| !run.done) {
        return Err(busy());
    }
    state.reback_stop.store(false, Ordering::Relaxed);
    let started_ms = crate::unix_millis();
    *slot = Some(RebackRun {
        song_id: original.id.clone(),
        cover_id: cover.id.clone(),
        title: original.title.clone(),
        stage: if matches!(source, StemSource::Split { .. }) { "stems" } else { "tuning" },
        started_ms,
        done: false,
        committing: false,
        error: None,
        report: None,
        library_song: None,
    });
    drop(slot);

    let background = state.clone();
    let song_id = original.id.clone();
    let reply_id = original.id.clone();
    tokio::task::spawn_blocking(move || {
        let stop = || background.reback_stop.load(Ordering::Relaxed);
        let set_stage = |stage: &'static str| {
            if let Some(run) = active_run(&mut background.reback_run.blocking_write(), started_ms) {
                run.stage = stage;
            }
        };
        let outcome = (|| -> anyhow::Result<Option<(String, Report, Option<String>)>> {
            let (vocals, stems, decoded_original) = match source {
                StemSource::Split { build, guard } => {
                    let original = crate::audio_pcm::decode_stereo(&original_audio)?;
                    let separated = {
                        let resampled;
                        let split_audio = if original.rate == 44_100 || original.frames() < 2 {
                            &original
                        } else {
                            resampled = original.resampled(44_100)?;
                            &resampled
                        };
                        let audio: Vec<_> = split_audio.left.iter()
                            .zip(&split_audio.right)
                            .flat_map(|(&left, &right)| [left, right])
                            .collect();
                        crate::separation::separate_htdemucs(
                            &background.acpp,
                            &background.separator.model_path(),
                            &audio,
                            build,
                            &stop,
                        )?
                    };
                    if stop() {
                        return Ok(None);
                    }
                    let (vocals, stems) = publish_split(
                        &background.library,
                        &background.stem_revisions,
                        &song_id,
                        &original_audio,
                        &wanted,
                        separated.stems,
                        request.align_on,
                        &stop,
                    )?;
                    let imported = stems.import_published(guard, |names| {
                        crate::stems_into_library(&background.library, &song_id, names, "HT-Demucs")
                    });
                    if let Err(error) = imported {
                        crate::studio_log!(
                            "[ERROR] the stems of {song_id} made for re-back did not reach the library: {error:#}"
                        );
                    }
                    (vocals, stems, Some(original))
                }
                StemSource::Cached(stems) => (stems.read("vocals")?, stems, None),
            };
            let guide = alignment_guide(
                request.align_on,
                &stems.names,
                |stem| stems.read(stem)?.resampled(vocals.rate),
                || match decoded_original {
                    Some(original) => Ok(original),
                    None => crate::audio_pcm::decode_stereo(&original_audio),
                },
            )?;
            let cover_audio = crate::audio_pcm::decode_stereo(&cover_audio)?;
            let Some((mix, report)) = reback::reback(
                &vocals,
                &guide,
                &cover_audio,
                &request.settings,
                &mut |stage| set_stage(stage_name(stage)),
                &stop,
            )?
            else {
                return Ok(None);
            };
            let published = encode_and_publish(
                &background.reback_run,
                started_ms,
                &background.reback_stop,
                || crate::audio_pcm::wav24_bytes(&mix),
                |audio| into_library(&background, &original, &cover, &request, &report, audio),
            )?;
            Ok(published.map(|(id, problem)| (id, report, problem)))
        })();
        let handle = tokio::runtime::Handle::current();
        handle.spawn(async move {
            let (ended, cancelled) = {
                let mut slot = background.reback_run.write().await;
                let Some(run) = active_run(&mut slot, started_ms) else { return };
                let stopped = background.reback_stop.load(Ordering::Relaxed);
                let ended = finish_run(run, outcome, stopped);
                (ended, run.stage == "stopped")
            };
            crate::work_ended(&background, TOOL, ended.as_ref().map(|_| ()).map_err(String::as_str), cancelled);
        });
    });
    Ok(Json(serde_json::json!({ "started": true, "song_id": reply_id })))
}

/// The re-backed audio as a library track made from the original: its title marked, its words and its cover. It
/// replaces the track an earlier re-back of the same original with the same cover made.
fn into_library(
    state: &AppState,
    original: &crate::library::Song,
    cover: &crate::library::Song,
    request: &RebackRequest,
    report: &Report,
    audio: Vec<u8>,
) -> anyhow::Result<(String, Option<String>)> {
    let duration = crate::library::audio_duration_seconds(&audio, "wav", None);
    let settings = serde_json::json!({
        "cover_id": cover.id,
        "cover_title": cover.title,
        "align_on": request.align_on,
        "vocal_gain_db": request.settings.vocal_gain_db,
        "backing_gain_db": request.settings.backing_gain_db,
        "tuning_cents": report.tuning_cents,
        "tuning_measured": report.tuning_measured,
        "slowest": report.slowest,
        "fastest": report.fastest,
    });
    let song = state
        .library
        .import_audio_song(crate::library::AudioImportInput {
            title: format!("{} · re-backed", original.title),
            caption: if cover.caption.trim().is_empty() { original.caption.clone() } else { cover.caption.clone() },
            lyrics: original.lyrics.clone(),
            metadata: serde_json::json!({ "derived": crate::derivation(original, TOOL, settings), "duration_seconds": duration }),
            generation_settings: Value::Null,
            engine_id: TOOL.into(),
            profile_id: None,
            source: TOOL.into(),
            audio_extension: "wav".into(),
            audio,
        })?
        .song;
    crate::cover_like(state, original, &song.id)?;
    let replaced: Vec<crate::library::Song> = state
        .library
        .list_songs()?
        .into_iter()
        .filter(|old| {
            old.id != song.id
                && crate::derived_from(old) == Some((original.id.as_str(), TOOL))
                && old
                    .metadata
                    .pointer("/derived/settings/cover_id")
                    .and_then(Value::as_str)
                    == Some(cover.id.as_str())
        })
        .collect();
    let kept = crate::remove_replaced_tracks(&state.library, &replaced)?;
    let problem = (!kept.is_empty()).then(|| {
        format!(
            "the re-backed track is in the library, but files of the earlier one could not be removed: {}",
            kept.join("; ")
        )
    });
    Ok((song.id, problem))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::separation::{Stem, active};
    use std::fs;

    fn stem_library() -> (tempfile::TempDir, crate::library::Library, crate::StemRevisions) {
        let root = tempfile::tempdir().unwrap();
        let media = root.path().join("media");
        fs::create_dir(&media).unwrap();
        fs::write(media.join("mix.wav"), b"source").unwrap();
        let library = crate::library::Library::open_at(root.path().join("library.sqlite"), media).unwrap();
        (root, library, crate::StemRevisions::default())
    }

    fn separated(parts: &[(&'static str, f32)]) -> Vec<Stem> {
        parts.iter().map(|&(name, value)| Stem { name, samples: vec![value, -value] }).collect()
    }

    fn running_job(started_ms: u64) -> RebackRun {
        RebackRun {
            song_id: "original".into(),
            cover_id: "cover".into(),
            title: "Re-back fixture".into(),
            stage: "mixing",
            started_ms,
            done: false,
            committing: false,
            error: None,
            report: None,
            library_song: None,
        }
    }

    #[test]
    fn cancelled_reback_does_not_publish_before_or_during_encoding() {
        for cancel_during_encoding in [false, true] {
            let slot = RwLock::new(Some(running_job(1)));
            let stop = AtomicBool::new(false);
            let cancel = || request_stop(slot.blocking_write().as_ref(), &stop);
            let previous_mix = std::cell::Cell::new("previous");
            if !cancel_during_encoding {
                assert!(cancel());
            }
            let outcome = encode_and_publish(
                &slot,
                1,
                &stop,
                || {
                    assert!(cancel_during_encoding, "must not encode an already stopped mix");
                    assert_eq!(slot.blocking_read().as_ref().unwrap().stage, "saving");
                    assert!(cancel());
                    Ok(vec![1])
                },
                |_| {
                    previous_mix.set("replacement");
                    panic!("a stopped run must not publish")
                },
            );
            let mut run = slot.blocking_write();
            let run = run.as_mut().unwrap();
            assert_eq!(finish_run(run, outcome, stop.load(Ordering::Relaxed)).unwrap_err(), "stopped");
            assert!(run.done);
            assert_eq!(run.stage, "stopped");
            assert!(run.library_song.is_none());
            assert_eq!(previous_mix.get(), "previous");
        }
    }

    #[test]
    fn reback_cancel_refuses_idle_done_and_committing_without_setting_stop() {
        let slot = RwLock::new(None);
        let stop = AtomicBool::new(false);
        let cancel = || request_stop(slot.blocking_write().as_ref(), &stop);
        assert!(!cancel());
        assert!(!stop.load(Ordering::Relaxed));
        *slot.blocking_write() = Some(running_job(2));
        assert!(encode_and_publish(
            &slot,
            1,
            &stop,
            || panic!("a stale worker must not encode"),
            |_| -> anyhow::Result<()> { panic!("a stale worker must not publish") },
        ).unwrap().is_none());
        let result = encode_and_publish(
            &slot,
            2,
            &stop,
            || Ok(vec![42]),
            |audio| {
                assert!(!cancel(), "publication cannot be cancelled");
                assert!(!stop.load(Ordering::Relaxed));
                Ok(audio)
            },
        ).unwrap();
        assert_eq!(result, Some(vec![42]));
        *slot.blocking_write() = Some(RebackRun { done: true, ..running_job(2) });
        assert!(!cancel());
        assert!(!stop.load(Ordering::Relaxed));
    }

    #[test]
    fn a_fresh_split_and_cached_stems_use_the_same_persisted_alignment_guide() {
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        let all = [("other", -0.0625), ("bass", 0.25), ("drums", 0.125), ("vocals", 0.75)];
        for (wanted, expected, sample) in [
            (vec!["vocals", "drums"], vec!["drums"], 0.125),
            (vec!["vocals"], vec![], 0.5),
            (vec!["vocals", "other", "bass", "drums"], vec!["drums", "bass", "other"], 0.3125),
        ] {
            let (_root, library, revisions) = stem_library();
            let media = library.media_dir();
            let original = media.join("mix.wav");
            crate::publish_song_stems(
                &library, &revisions, "song", &original, &["instrumental".into()],
                separated(&[("instrumental", 0.875)]), &|| false,
            ).unwrap();
            let names: Vec<_> = wanted.iter().map(|name| name.to_string()).collect();
            let (_, fresh) = publish_split(
                &library, &revisions, "song", &original, &names, separated(&all), AlignOn::Stems, &|| false,
            ).unwrap();
            assert_eq!(active::names(media, "song"), fresh.names);
            assert_eq!(fresh.names.len(), wanted.len(), "only selected stems are saved");
            for name in crate::separation::STEMS {
                assert_eq!(media.join(format!("song-{name}.wav")).is_file(), wanted.contains(&name));
            }
            assert!(media.join("song-instrumental.wav").is_file());
            let cached = runtime.block_on(RebackStems::capture(&library, "song", AlignOn::Stems))
                .unwrap().unwrap();
            let mix = runtime.block_on(RebackStems::capture(&library, "song", AlignOn::Mix))
                .unwrap().unwrap();
            assert_eq!(mix.names, ["vocals"]);
            let assert_guide = |stems: &RebackStems, mode, expected_reads: &[&str], sample: f32| {
                let mut reads = Vec::new();
                let mut used_original = false;
                let guide = alignment_guide(
                    mode,
                    &stems.names,
                    |name| {
                        reads.push(name.to_owned());
                        stems.read(name)
                    },
                    || {
                        used_original = true;
                        Ok(Stereo::new(vec![0.5], vec![-0.5], 44_100))
                    },
                ).unwrap();
                assert_eq!(reads.iter().map(String::as_str).collect::<Vec<_>>().as_slice(), expected_reads);
                assert_eq!(used_original, expected_reads.is_empty());
                assert!((guide.left[0] - sample).abs() <= 3.0 / 32768.0);
                guide
            };
            let fresh = assert_guide(&fresh, AlignOn::Stems, &expected, sample);
            let cached_guide = assert_guide(&cached, AlignOn::Stems, &expected, sample);
            assert_eq!(fresh.left, cached_guide.left);
            assert_eq!(fresh.right, cached_guide.right);
            assert_guide(&cached, AlignOn::Mix, &[], 0.5);
            assert_guide(&mix, AlignOn::Mix, &[], 0.5);
        }
    }

    #[test]
    fn cached_and_fresh_inputs_survive_republication_without_saving_the_new_voice() {
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        let (_root, library, revisions) = stem_library();
        let media = library.media_dir();
        let original = media.join("mix.wav");
        let publish = |wanted: &[String], level: f32| {
            publish_split(
                &library, &revisions, "song", &original, wanted,
                separated(&[("drums", level), ("vocals", -level), ("bass", 0.125)]),
                AlignOn::Stems, &|| false,
            ).unwrap()
        };
        let wanted = ["drums".into(), "vocals".into()];
        let (_, first) = publish(&wanted, 0.25);
        let cached = runtime.block_on(RebackStems::capture(&library, "song", AlignOn::Stems))
            .unwrap().unwrap();
        publish(&wanted, 0.75);
        let second = runtime.block_on(RebackStems::capture(&library, "song", AlignOn::Stems))
            .unwrap().unwrap();
        assert!((cached.read("vocals").unwrap().left[0] + 0.25).abs() < 0.0001);
        assert!((second.read("vocals").unwrap().left[0] + 0.75).abs() < 0.0001);
        assert_eq!(first.read("drums").unwrap().left, cached.read("drums").unwrap().left);
        assert!((cached.read("drums").unwrap().left[0] - 0.25).abs() < 0.0001);
        assert!((second.read("drums").unwrap().left[0] - 0.75).abs() < 0.0001);

        let previous_voice = fs::read(media.join("song-vocals.wav")).unwrap();
        let (voice, partial) = publish(&["bass".into()], 0.375);
        assert_eq!(voice.left, [-0.375]);
        assert_eq!(partial.names, ["bass"]);
        assert_eq!(active::names(media, "song"), ["bass"]);
        assert_eq!(fs::read(media.join("song-vocals.wav")).unwrap(), previous_voice);
        assert!(runtime.block_on(RebackStems::capture(&library, "song", AlignOn::Stems)).unwrap().is_none());
    }

    #[test]
    fn a_partial_deformer_snapshot_sums_only_its_active_backing() {
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        let (_root, library, revisions) = stem_library();
        let media = library.media_dir();
        let parts = [("strings", 0.25), ("vocals", 0.75), ("wind", 0.125), ("ac_guitar", -0.0625)];
        let wanted: Vec<_> = parts.iter().map(|&(name, _)| name.to_owned()).collect();
        crate::publish_song_stems(
            &library, &revisions, "song", &media.join("mix.wav"), &wanted, separated(&parts), &|| false,
        ).unwrap();
        let cached = runtime.block_on(RebackStems::capture(&library, "song", AlignOn::Stems))
            .unwrap().unwrap();
        assert_eq!(cached.names, ["vocals", "ac_guitar", "wind", "strings"]);
        let guide = alignment_guide(
            AlignOn::Stems, &cached.names, |name| cached.read(name),
            || panic!("the active DeFormer parts are the guide"),
        ).unwrap();
        assert!((guide.left[0] - 0.3125).abs() <= 3.0 / 32768.0);
    }

    #[test]
    fn cancelled_or_protected_publication_preserves_the_previous_set() {
        let (_root, library, revisions) = stem_library();
        let media = library.media_dir();
        let original = media.join("mix.wav");
        let drums = media.join("song-drums.wav");
        let vocals = media.join("song-vocals.wav");
        let manifest = active::manifest_path(media, "song").unwrap();
        publish_split(
            &library, &revisions, "song", &original, &["drums".into()],
            separated(&[("drums", 0.25), ("vocals", 0.5)]), AlignOn::Stems, &|| false,
        ).unwrap();
        let old_manifest = fs::read(&manifest).unwrap();
        let old_drums = fs::read(&drums).unwrap();
        let wanted = ["drums".into(), "vocals".into()];
        let replacement = || separated(&[("drums", 0.75), ("vocals", 0.125)]);
        let stopped = AtomicBool::new(false);
        let error = publish_split(
            &library, &revisions, "song", &original, &wanted, replacement(), AlignOn::Mix,
            &|| stopped.swap(true, Ordering::Relaxed),
        ).err().unwrap();
        assert!(error.to_string().contains("cancelled"));
        assert!(!vocals.exists());
        assert_eq!(fs::read(&drums).unwrap(), old_drums);
        assert_eq!(fs::read(&manifest).unwrap(), old_manifest);

        crate::separation::write_wav_stereo(&vocals, &[0.875, -0.875]).unwrap();
        let foreign = fs::read(&vocals).unwrap();
        library.create_song(crate::library::SongInput {
            title: "Another recording".into(),
            audio_path: Some(vocals.display().to_string()),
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
        let error = publish_split(
            &library, &revisions, "song", &original, &wanted, replacement(), AlignOn::Stems, &|| false,
        ).err().unwrap();
        assert!(error.to_string().contains("cannot replace"));
        assert_eq!(fs::read(&vocals).unwrap(), foreign);
        assert_eq!(fs::read(&drums).unwrap(), old_drums);
        assert_eq!(fs::read(&manifest).unwrap(), old_manifest);
        assert_eq!(active::names(media, "song"), ["drums"]);
    }

    #[test]
    fn automatic_ht_requires_a_compatible_selection() {
        assert!(ht_selection(&["bass".into()]));
        assert!(!ht_selection(&[]));
        assert!(!ht_selection(&["vocals".into(), "vocals".into()]));
        assert!(!ht_selection(&["vocals".into(), "instrumental".into()]));
        assert!(!ht_selection(&["wind".into(), "drums".into()]));
    }

    #[tokio::test]
    async fn only_a_cache_miss_needs_the_separator_and_rechecks_after_reserving_it() {
        async fn unexpected_split() -> Result<acpp_server::asset::Build, (StatusCode, Json<ApiError>)> {
            panic!("a cache hit or a busy separator must skip HT preparation")
        }

        let (_root, library, revisions) = stem_library();
        let separation = Arc::new(Mutex::new(()));
        let capture = || RebackStems::capture(&library, "song", AlignOn::Stems);
        let busy = separation.try_lock().unwrap();
        assert!(matches!(
            stem_source(&separation, capture, unexpected_split).await,
            Err((StatusCode::CONFLICT, _))
        ));
        drop(busy);

        let captures = std::sync::atomic::AtomicUsize::new(0);
        let source = stem_source(
            &separation,
            || async {
                let cached = capture().await?;
                if captures.fetch_add(1, Ordering::Relaxed) == 0 {
                    assert!(cached.is_none());
                    let writer = separation.clone().try_lock_owned().unwrap();
                    let library = library.clone();
                    let revisions = revisions.clone();
                    tokio::task::spawn_blocking(move || {
                        let _writer = writer;
                        crate::publish_song_stems(
                            &library, &revisions, "song", &library.media_dir().join("mix.wav"),
                            &["vocals".into()], separated(&[("vocals", 0.25)]), &|| false,
                        )
                    }).await??;
                } else {
                    assert!(separation.try_lock().is_err());
                }
                Ok(cached)
            },
            unexpected_split,
        ).await;
        assert_eq!(captures.load(Ordering::Relaxed), 2);
        let Ok(StemSource::Cached(cached)) = source else { panic!("expected the new cache") };
        assert!((cached.read("vocals").unwrap().left[0] - 0.25).abs() < 0.0001);

        let _busy = separation.try_lock().expect("cached input must release the reservation");
        assert!(matches!(
            stem_source(&separation, capture, unexpected_split).await,
            Ok(StemSource::Cached(_))
        ));
    }

    #[tokio::test]
    async fn split_reserves_the_separator_through_import_even_when_import_fails() {
        for fail_import in [false, true] {
            let (_root, library, revisions) = stem_library();
            let separation = Arc::new(Mutex::new(()));
            let source = stem_source(
                &separation,
                || RebackStems::capture(&library, "song", AlignOn::Stems),
                || async {
                    assert!(separation.try_lock().is_err());
                    Ok(acpp_server::asset::Build::Cpu)
                },
            ).await;
            let Ok(StemSource::Split { guard, .. }) = source else { panic!("expected a split") };
            tokio::task::spawn_blocking(move || {
                assert!(separation.try_lock().is_err());
                let (_, stems) = publish_split(
                    &library, &revisions, "song", &library.media_dir().join("mix.wav"),
                    &["vocals".into()], separated(&[("vocals", 0.25)]), AlignOn::Stems, &|| false,
                ).unwrap();
                let result = stems.import_published(guard, |names| {
                    assert_eq!(names, ["vocals"]);
                    assert!(separation.try_lock().is_err());
                    if fail_import { Err("import failed") } else { Ok(()) }
                });
                assert_eq!(result.is_err(), fail_import);
                assert!(separation.try_lock().is_ok(), "DSP must not hold the separator");
            }).await.unwrap();
        }
    }

    #[test]
    fn the_guide_is_the_original_without_its_voice() {
        let names = |list: &[&str]| list.iter().map(|name| name.to_string()).collect::<Vec<_>>();
        assert_eq!(
            guide_stems(&names(&["drums", "bass", "other", "vocals", "guitar", "piano"])),
            names(&["drums", "bass", "other", "guitar", "piano"])
        );
        assert_eq!(
            guide_stems(&names(&["vocals", "instrumental", "bass"])),
            names(&["instrumental"]),
            "RoFormer's instrumental is the whole band at once"
        );
        let deformer = crate::separation::DEFORMER_STEMS;
        let mut shuffled = names(&deformer);
        shuffled.reverse();
        assert_eq!(
            guide_stems(&shuffled),
            names(&["drums", "bass", "piano", "ac_guitar", "e_guitar", "wind",
                "pitched_perc", "keys", "sitar", "sfx", "strings"])
        );
        assert_eq!(
            guide_stems(&names(&["strings", "wind", "vocals", "ac_guitar"])),
            names(&["ac_guitar", "wind", "strings"])
        );
        assert!(
            guide_stems(&names(&["vocals"])).is_empty(),
            "nothing but the voice: the mix is the guide"
        );
    }

    #[test]
    fn a_request_takes_the_settings_beside_the_tracks() {
        let request: RebackRequest = serde_json::from_value(
            serde_json::json!({ "song_id": "a", "cover_id": "b", "vocal_gain_db": 2.0, "align_on": "mix" }),
        )
        .unwrap();
        assert_eq!(request.align_on, AlignOn::Mix);
        assert_eq!(request.settings.vocal_gain_db, 2.0);
        assert!(request.settings.tune, "measuring the tuning is the default");
        let bare: RebackRequest =
            serde_json::from_value(serde_json::json!({ "song_id": "a", "cover_id": "b" })).unwrap();
        assert_eq!(bare.align_on, AlignOn::Stems);
    }

    #[tokio::test]
    async fn separation_snapshot_waits_for_one_settings_version_then_releases_the_lock() {
        use crate::lyrics_sync::OnnxFlavour;
        let config = tokio::sync::RwLock::new(crate::separation::SeparationConfig::default());
        let mut writer = config.write().await;
        writer.runtime = OnnxFlavour::Cpu;
        let snapshot = separation_snapshot(&config);
        tokio::pin!(snapshot);
        tokio::select! {
            biased;
            _ = &mut snapshot => panic!("a settings edit is still in progress"),
            _ = std::future::ready(()) => {}
        }
        writer.stems = vec!["vocals".into(), "drums".into()];
        drop(writer);
        let (runtime, wanted) = snapshot.await;

        let mut writer = config.try_write().expect("the prepared settings own their data");
        writer.runtime = OnnxFlavour::Auto;
        writer.stems.clear();
        assert_eq!(runtime, OnnxFlavour::Cpu);
        assert_eq!(wanted, vec!["vocals".to_string(), "drums".to_string()]);
    }
}
