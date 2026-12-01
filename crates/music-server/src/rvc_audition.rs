use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use axum::{
    Json,
    body::Body,
    extract::{FromRef, Path, Request, State, rejection::JsonRejection},
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use bytes::Bytes;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    AppState, audio_pcm, coded_error,
    rvc_apply::{self, ApplyRequest, Backend},
    rvc_quick::{self, Failure, Run},
};

const KEEP: Duration = Duration::from_secs(30 * 60);
const CAPACITY: usize = 6;
const MAX_SECONDS: f64 = 15.0;
const NEAR_END: &str = "Слишком близко к концу.";

#[derive(Default)]
pub(super) struct Cache(Mutex<VecDeque<CachedAudio>>);

struct CachedAudio {
    id: String,
    created: Instant,
    before: Bytes,
    after: Bytes,
}

impl FromRef<AppState> for Arc<Cache> {
    fn from_ref(state: &AppState) -> Self {
        state.rvc_auditions.clone()
    }
}

impl Cache {
    fn entries(&self) -> MutexGuard<'_, VecDeque<CachedAudio>> {
        let mut entries = self.0.lock().unwrap();
        entries.retain(|entry| entry.created.elapsed() < KEEP);
        entries
    }

    pub(super) fn contains(&self, id: &str) -> bool {
        self.entries().iter().any(|entry| entry.id == id)
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub(super) struct Preview {
    before_url: String,
    after_url: String,
}

impl Preview {
    fn new(id: &str) -> Self {
        Self {
            before_url: format!("/v1/rvc/preview/{id}/before"),
            after_url: format!("/v1/rvc/preview/{id}/after"),
        }
    }
}

#[derive(Deserialize)]
pub(super) struct PreviewRequest {
    #[serde(flatten)]
    apply: ApplyRequest,
    start_seconds: f64,
    end_seconds: f64,
}

pub(super) struct Range {
    start: f64,
    end: f64,
    pub(super) run: Option<Arc<Run>>,
}

pub(super) struct Clip {
    pub(super) input: std::path::PathBuf,
    source: audio_post::Stereo,
    offset: usize,
    start: usize,
    end: usize,
    run: Option<Arc<Run>>,
}

impl Range {
    pub(super) fn new(start: f64, end: f64) -> Result<Self, Failure> {
        if !start.is_finite()
            || !end.is_finite()
            || start < 0.0
            || end - start < 0.5
            || end - start > MAX_SECONDS
        {
            return Err(range_error());
        }
        Ok(Self { start, end, run: None })
    }

    pub(super) fn stage(
        self,
        source: &audio_post::Stereo,
        folder: &std::path::Path,
    ) -> anyhow::Result<Clip> {
        let rate = source.rate as f64;
        let start = (self.start * rate).round() as usize;
        let end = ((self.end * rate).round() as usize).min(source.frames());
        anyhow::ensure!(
            end.saturating_sub(start) >= (rate / 2.0) as usize,
            NEAR_END
        );
        let pad = (rate / 2.0) as usize;
        let left = start.saturating_sub(pad);
        let right = end.saturating_add(pad).min(source.frames());
        let input = folder.join("preview-input.wav");
        // The native worker reads plain PCM. Hound uses WAVE_FORMAT_EXTENSIBLE for 24-bit WAV.
        let mut wav = hound::WavWriter::create(
            &input,
            hound::WavSpec {
                channels: 2,
                sample_rate: source.rate,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )?;
        for frame in left..right {
            for sample in [source.left[frame], source.right[frame]] {
                wav.write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16)?;
            }
        }
        wav.finalize()?;
        Ok(Clip {
            input,
            source: slice(source, start, end),
            offset: start - left,
            start,
            end,
            run: self.run,
        })
    }
}

fn slice(audio: &audio_post::Stereo, start: usize, end: usize) -> audio_post::Stereo {
    audio_post::Stereo::new(
        audio.left[start..end].to_vec(),
        audio.right[start..end].to_vec(),
        audio.rate,
    )
}

impl Clip {
    pub(super) fn publish(
        self,
        cache: &Cache,
        converted: audio_post::Stereo,
        requested: Backend,
        effective: Backend,
        fallback: Option<String>,
    ) -> anyhow::Result<Value> {
        let mut converted = converted.resampled(self.source.rate)?;
        let end = self.offset + self.source.frames();
        anyhow::ensure!(
            end.saturating_sub(converted.frames()) <= self.source.rate as usize / 4,
            "The converted fragment does not align with the source vocal."
        );
        converted.left.resize(end, 0.0);
        converted.right.resize(end, 0.0);
        let mut after = slice(&converted, self.offset, end);
        anyhow::ensure!(
            after
                .left
                .iter()
                .chain(&after.right)
                .all(|sample| sample.is_finite()),
            "The converted fragment contains invalid audio."
        );
        let vocal_gain_db = match_playback_level(&self.source, &mut after);
        let before = Bytes::from(audio_pcm::wav_f32_bytes(&self.source)?);
        let after = Bytes::from(audio_pcm::wav_f32_bytes(&after)?);
        let id = self.run.as_ref().map_or_else(
            || uuid::Uuid::now_v7().to_string(),
            |run| run.id().to_owned(),
        );
        let commit = self.run.as_ref().map(|run| run.commit()).transpose()?;
        let preview = Preview::new(&id);
        let mut entries = cache.entries();
        if let Some(commit) = commit {
            commit.complete_preview(preview.clone())?;
        }
        while entries.len() >= CAPACITY {
            entries.pop_front();
        }
        entries.push_back(CachedAudio {
            id: id.clone(),
            created: Instant::now(),
            before,
            after,
        });
        Ok(json!({
            "id": id,
            "before_url": preview.before_url,
            "after_url": preview.after_url,
            "start_seconds": self.start as f64 / self.source.rate as f64,
            "end_seconds": self.end as f64 / self.source.rate as f64,
            "frames": self.source.frames(),
            "sample_rate": self.source.rate, "vocal_gain_db": vocal_gain_db,
            "requested_backend": requested, "effective_backend": effective, "fallback_reason": fallback
        }))
    }
}

/// Limit the level adjustment to the temporary comparison audio.
fn match_playback_level(
    reference: &audio_post::Stereo,
    vocal: &mut audio_post::Stereo,
) -> Option<f64> {
    if vocal.peak() == 0.0 {
        return Some(0.0);
    }
    use audio_post::loudness::{integrated, true_peak_db};
    let target = integrated(reference);
    let adjustment = if let Some(target) = target.filter(|level| *level >= -45.0) {
        // Keep a missing or barely audible conversion from being boosted as noise.
        integrated(vocal)
            .filter(|level| *level >= -55.0)
            .map_or(0.0, |current| (target - current).clamp(-12.0, 12.0))
    } else {
        // A quiet selection may contain a rest or room tone. Match at most its peak.
        (true_peak_db(reference) - true_peak_db(vocal)).min(0.0)
    };
    let gain = 10_f64
        .powf(adjustment / 20.0)
        .min(0.98 / f64::from(vocal.peak()));
    for sample in vocal.left.iter_mut().chain(&mut vocal.right) {
        *sample *= gain as f32;
    }
    (gain > 0.0).then(|| 20.0 * gain.log10())
}

pub(super) async fn preview(
    State(state): State<AppState>,
    request: Result<Json<PreviewRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), Failure> {
    let Json(request) = request.map_err(|error| rvc_quick::invalid(error.body_text()))?;
    let range = Range::new(request.start_seconds, request.end_seconds)?;
    crate::card_free_of_training(&state, "preview vocals").await.map_err(conversion_refusal)?;
    render(state, request.apply, range).await
}

pub(super) async fn render(
    state: AppState,
    request: ApplyRequest,
    range: Range,
) -> Result<(StatusCode, Json<Value>), Failure> {
    rvc_apply::process_request(state, request, range.run.clone(), Some(range))
        .await
        .map_err(conversion_refusal)
}

fn conversion_refusal((status, Json(error)): crate::rvc_voices::ApiFailure) -> Failure {
    let code = if error.error == NEAR_END {
        "preview_near_end"
    } else {
        match error.code {
            Some(code) => code,
            None => "conversion_failed",
        }
    };
    let status = if code == "preview_near_end" {
        StatusCode::BAD_REQUEST
    } else {
        status
    };
    coded_error(status, code, error.error)
}

pub(super) fn range_error() -> Failure {
    coded_error(StatusCode::BAD_REQUEST, "preview_range", "Фрагмент 0,5–15 секунд.")
}

pub(super) fn expired() -> Failure {
    coded_error(StatusCode::NOT_FOUND, "preview_expired", "Прослушайте заново.")
}

pub(super) async fn audio(
    State(cache): State<Arc<Cache>>,
    Path((id, side)): Path<(String, String)>,
    request: Request,
) -> Result<Response, Failure> {
    let bytes = {
        let entries = cache.entries();
        let entry = entries.iter().find(|entry| entry.id == id).ok_or_else(expired)?;
        match side.as_str() {
            "before" => entry.before.clone(),
            "after" => entry.after.clone(),
            _ => return Err(expired()),
        }
    };
    let len = bytes.len();
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, "audio/wav")
        .header(header::ACCEPT_RANGES, "bytes");
    let bytes = match request.headers().get(header::RANGE).and_then(|value| value.to_str().ok()) {
        Some(range) if !range.contains(',') && range.starts_with("bytes=") => {
            let Some((first, last)) = byte_range(&range[6..], len) else {
                let mut refusal = coded_error(
                    StatusCode::RANGE_NOT_SATISFIABLE,
                    "invalid_request",
                    "Invalid audio byte range.",
                ).into_response();
                refusal.headers_mut().insert(
                    header::CONTENT_RANGE,
                    format!("bytes */{len}").parse().expect("valid content range"),
                );
                return Ok(refusal);
            };
            response = response.status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {first}-{last}/{len}"));
            bytes.slice(first..=last)
        }
        _ => bytes,
    };
    let response = response.header(header::CONTENT_LENGTH, bytes.len());
    let body = if request.method() == Method::HEAD {
        Body::empty()
    } else {
        Body::from(bytes)
    };
    Ok(response.body(body).expect("valid audio response"))
}

fn byte_range(range: &str, len: usize) -> Option<(usize, usize)> {
    let (first, last) = range.trim().split_once('-')?;
    let end = len.checked_sub(1)?;
    if first.is_empty() {
        let count = last.parse::<usize>().ok()?;
        return (count > 0).then_some((len.saturating_sub(count), end));
    }
    let first = first.parse::<usize>().ok()?;
    let last = if last.is_empty() {
        end
    } else {
        last.parse::<usize>().ok()?.min(end)
    };
    (first <= last).then_some((first, last))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_the_same_sample_range_on_both_sides() {
        let temp = tempfile::tempdir().unwrap();
        let audio = audio_post::Stereo::new(vec![0.25; 2000], vec![0.0; 2000], 1000);
        let clip = Range::new(0.7, 2.1)
            .unwrap()
            .stage(&audio, temp.path())
            .unwrap();
        let input = std::fs::read(&clip.input).unwrap();
        assert_eq!(&input[20..22], &[1, 0]);
        let cache = Cache::default();
        let converted = audio_post::Stereo::new(vec![0.1; 1775], vec![0.0; 1775], 1000);
        let result = clip
            .publish(&cache, converted, Backend::Auto, Backend::AudioCpp, None)
            .unwrap();
        assert_eq!(result["start_seconds"], 0.7);
        assert_eq!(result["end_seconds"], 2.0);
        assert_eq!(result["frames"], 1300);
        let entries = cache.entries();
        for bytes in [&entries[0].before, &entries[0].after] {
            let wave = audio_pcm::decode_stereo_bytes(bytes.to_vec(), "wav").unwrap();
            assert_eq!(wave.frames(), 1300);
        }
    }

    #[test]
    fn matches_vocal_level_with_one_gain_and_keeps_rest_samples_quiet() {
        let rate = 44_100_u32;
        let source: Vec<_> = (0..rate * 2)
            .map(|frame| {
                if (rate / 2..rate).contains(&frame) {
                    return 0.0;
                }
                (frame as f32 * 250.0 * std::f32::consts::TAU / rate as f32).sin() * 0.1
            })
            .collect();
        let reference = audio_post::Stereo::new(source.clone(), source.clone(), rate);
        let louder: Vec<_> = source.iter().map(|sample| sample * 2.0).collect();
        let mut vocal = audio_post::Stereo::new(louder.clone(), louder, rate);
        let target = audio_post::loudness::integrated(&reference);
        let gain_db = match_playback_level(&reference, &mut vocal).unwrap();
        assert!((gain_db + 6.0206).abs() < 0.001);
        assert!(
            (target.unwrap() - audio_post::loudness::integrated(&vocal).unwrap()).abs() < 0.001
        );
        assert!(
            vocal.left[(rate / 2) as usize..rate as usize]
                .iter()
                .all(|sample| *sample == 0.0)
        );
    }

    #[test]
    fn leaves_noise_unamplified_for_quiet_or_silent_fragments() {
        let rate = 44_100_u32;
        let signal = |amplitude| {
            (0..rate)
                .map(|frame| {
                    (frame as f32 * 250.0 * std::f32::consts::TAU / rate as f32).sin() * amplitude
                })
                .collect::<Vec<f32>>()
        };
        let quiet = signal(0.002);
        let reference = audio_post::Stereo::new(quiet.clone(), quiet, rate);
        let noise = signal(0.0005);
        let mut quiet_output = audio_post::Stereo::new(noise.clone(), noise.clone(), rate);
        assert_eq!(
            match_playback_level(&reference, &mut quiet_output),
            Some(0.0)
        );
        assert_eq!(quiet_output.left, noise);
        assert_eq!(quiet_output.right, noise);

        let loud_noise = signal(0.005);
        let mut output = audio_post::Stereo::new(loud_noise.clone(), loud_noise, rate);
        assert!(match_playback_level(&reference, &mut output).unwrap() < 0.0);
        assert!(
            (audio_post::loudness::true_peak_db(&reference)
                - audio_post::loudness::true_peak_db(&output))
            .abs()
                < 0.001
        );
        let silence =
            audio_post::Stereo::new(vec![0.0; rate as usize], vec![0.0; rate as usize], rate);
        assert_eq!(match_playback_level(&silence, &mut output), None);
        assert_eq!(output.peak(), 0.0);
    }

    #[test]
    fn rejects_invalid_or_unbounded_ranges() {
        for (start, end) in [(-1.0, 2.0), (3.0, 3.0), (0.0, 15.01), (0.0, f64::INFINITY)] {
            let (status, Json(error)) = Range::new(start, end).err().unwrap();
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(error, json!({"code": "preview_range", "error": "Фрагмент 0,5–15 секунд."}));
        }
    }

    #[test]
    fn refuses_a_fragment_shortened_below_half_a_second_at_the_end() {
        let temp = tempfile::tempdir().unwrap();
        let audio = audio_post::Stereo::new(vec![0.25; 2000], vec![0.0; 2000], 1000);
        let result = Range::new(1.51, 2.51).unwrap().stage(&audio, temp.path());
        let failure = crate::api_error(StatusCode::BAD_GATEWAY, result.err().unwrap().to_string());
        let (status, Json(error)) = conversion_refusal(failure);
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(error, json!({"code": "preview_near_end", "error": "Слишком близко к концу."}));
        assert!(!temp.path().join("preview-input.wav").exists());
    }

    #[tokio::test]
    async fn serves_cached_audio_ranges_and_reports_an_expired_preview() {
        let cache = Arc::new(Cache::default());
        cache.entries().push_back(CachedAudio {
            id: "available".into(),
            created: Instant::now(),
            before: Bytes::from_static(b"RIFF data"),
            after: Bytes::from_static(b"second"),
        });
        let response = audio(
            State(cache.clone()),
            Path(("available".into(), "before".into())),
            axum::http::Request::builder()
                .header(header::RANGE, "bytes=0-3")
                .body(Body::empty()).unwrap(),
        ).await.unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.headers()[header::CONTENT_RANGE], "bytes 0-3/9");
        assert_eq!(axum::body::to_bytes(response.into_body(), 9).await.unwrap(), Bytes::from_static(b"RIFF"));

        let (status, Json(error)) = audio(
            State(cache),
            Path(("expired".into(), "before".into())),
            Request::new(Body::empty()),
        ).await.unwrap_err();
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(error, json!({"code": "preview_expired", "error": "Прослушайте заново."}));
    }
}
