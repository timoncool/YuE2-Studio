//! Re-back on the tools page: an old recording's own vocals over a new backing
//! track. The original is split (or its stems are taken where it has them),
//! its instrumental cover - made beforehand with Create - Cover, Instrumental -
//! is tuned, time-warped to the original's drifting tempo and stretched, and the
//! original vocal stem goes over it untouched. The result is a new library
//! track made from the original.

use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::Context;
use audio_post::Stereo;
use audio_post::reback::{self, Report, Settings, Stage};
use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::RwLock;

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

/// The stems that make the original without its voice, of those on disk: Mel-Band RoFormer's instrumental, or
/// every HT-Demucs stem but the vocals.
pub fn guide_stems(on_disk: &[String]) -> Vec<String> {
    if on_disk.iter().any(|stem| stem == "instrumental") {
        return vec!["instrumental".into()];
    }
    crate::separation::STEMS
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

fn save_selected_stems(
    stems: Vec<crate::separation::Stem>,
    wanted: &[String],
    mut write: impl FnMut(&str, &[f32]) -> anyhow::Result<()>,
) -> anyhow::Result<(Stereo, Vec<String>)> {
    let mut vocals = None;
    let mut written = Vec::new();
    for stem in stems {
        if wanted.iter().any(|name| name == stem.name) {
            write(stem.name, &stem.samples)?;
            written.push(stem.name.to_owned());
        }
        if stem.name == "vocals" {
            vocals = Some(interleaved(&stem.samples, 44_100));
        }
    }
    Ok((vocals.context("HT-Demucs gave no vocal stem")?, written))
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
    let on_disk = crate::stems_on_disk(&state, &original.id);
    let split = !on_disk.iter().any(|stem| stem == "vocals");
    let build = if split {
        if state.separation_run.read().await.as_ref().is_some_and(|run| !run.done) {
            return Err(api_error(
                StatusCode::CONFLICT,
                "a track is being split into stems; re-back when it is done".into(),
            ));
        }
        if !crate::htdemucs_installed(&state, runtime) {
            return Err(api_error(StatusCode::BAD_REQUEST, "this track has no vocal stem yet: split it into stems first, or install HT-Demucs (Settings - Models - Stems)".into()));
        }
        Some(
            crate::separation_build(runtime)
                .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("{error:#}")))?,
        )
    } else {
        None
    };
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
        stage: if split { "stems" } else { "tuning" },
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
            let mut available = on_disk;
            let (vocals, decoded_original) = match build {
                Some(build) => {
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
                    let (vocals, written) = save_selected_stems(separated.stems, &wanted, |name, samples| {
                        crate::separation::write_wav_stereo(&crate::stem_path(&background, &song_id, name), samples)
                    })?;
                    // the stems are a result like any other: they go into the library beside the song
                    if let Err(error) = crate::stems_into_library(&background.library, &song_id, &written, "HT-Demucs")
                    {
                        crate::studio_log!(
                            "[ERROR] the stems of {song_id} made for re-back did not reach the library: {error:#}"
                        );
                    }
                    available.extend(written);
                    (vocals, Some(original))
                }
                None => {
                    let vocals = crate::audio_pcm::decode_stereo(&crate::stem_path(&background, &song_id, "vocals"))?;
                    (vocals, None)
                }
            };
            // Read the same persisted PCM on the first run and on a cache hit.
            let guide = alignment_guide(
                request.align_on,
                &available,
                |stem| crate::audio_pcm::decode_stereo(&crate::stem_path(&background, &song_id, stem))?
                    .resampled(vocals.rate),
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
        let all = [("vocals", 0.75), ("drums", 0.125), ("bass", 0.25), ("other", -0.0625)];
        for (wanted, expected, sample) in [
            (vec!["vocals", "drums"], vec!["drums"], 0.125),
            (vec!["vocals"], vec![], 0.5),
            (vec!["vocals", "other", "bass", "drums"], vec!["drums", "bass", "other"], 0.3125),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let path = |name: &str| dir.path().join(format!("{name}.wav"));
            let names: Vec<_> = wanted.iter().map(|name| name.to_string()).collect();
            let separated = all.into_iter().rev()
                .map(|(name, value)| crate::separation::Stem { name, samples: vec![value, -value] })
                .collect();
            let (_, written) = save_selected_stems(separated, &names, |name, samples| {
                crate::separation::write_wav_stereo(&path(name), samples)
            }).unwrap();
            let cached: Vec<_> = crate::separation::STEMS.into_iter()
                .filter(|name| path(name).is_file())
                .map(str::to_owned)
                .collect();
            assert_eq!(cached.len(), wanted.len(), "only selected stems are saved");
            let assert_guide = |available: &[String], mode, expected_reads: &[&str], sample: f32| {
                let mut reads = Vec::new();
                let mut used_original = false;
                let guide = alignment_guide(
                    mode,
                    available,
                    |name| {
                        reads.push(name.to_owned());
                        crate::audio_pcm::decode_stereo(&path(name))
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
            let fresh = assert_guide(&written, AlignOn::Stems, &expected, sample);
            let cached_guide = assert_guide(&cached, AlignOn::Stems, &expected, sample);
            assert_eq!(fresh.left, cached_guide.left);
            assert_eq!(fresh.right, cached_guide.right);
            assert_guide(&written, AlignOn::Mix, &[], 0.5);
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
