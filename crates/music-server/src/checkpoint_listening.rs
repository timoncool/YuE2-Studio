use super::*;
use axum::extract::{FromRequest, Request, rejection::JsonRejection};
use serde_json::json;
use sha2::{Digest, Sha256};

const AUDITION_SEED: i64 = 24917;
const SCORE: &str = "X:1\nT:Checkpoint audition\nM:4/4\nL:1/4\nQ:1/4=96\nK:C\nV:melody\n|: C D E G | A G E D | C E G A | G2 E2 :|";

const LEGACY_STYLE: &str = "warm acoustic pop, piano, clear vocal, 96 BPM";
const LEGACY_LYRICS: &str = "[Verse]\nWe follow the river\nWe sing through the night\n[Chorus]\nCarry the melody\nInto the light";
const LEGACY_PLAYLIST_PREFIX: &str = "checkpoint-listen-v1-";
// Bump this namespace if the custom audition's fixed generation settings change.
const STYLED_PLAYLIST_PREFIX: &str = "checkpoint-listen-v2-";
const AUDITION_SECONDS: f64 = 35.0;
const MAX_STYLE_CHARS: usize = 2_000;

#[derive(Default, Deserialize)]
pub(super) struct ListenOptions {
    style: Option<String>,
}

impl<S: Send + Sync> FromRequest<S> for ListenOptions {
    type Rejection = JsonRejection;

    async fn from_request(request: Request, state: &S) -> Result<Self, Self::Rejection> {
        let (parts, body) = request.into_parts();
        let request = Request::from_parts(parts.clone(), body);
        let body = axum::body::Bytes::from_request(request, state).await?;
        if body.is_empty() {
            return Ok(Self::default());
        }
        let request = Request::from_parts(parts, body.into());
        let Json(options) = Json::from_request(request, state).await?;
        Ok(options)
    }
}

pub(super) fn is_playlist(id: &str) -> bool {
    id.starts_with(STYLED_PLAYLIST_PREFIX) || id.starts_with(LEGACY_PLAYLIST_PREFIX)
}

struct Audition {
    style: String,
    label: Option<String>,
}

impl Audition {
    fn new(options: ListenOptions, trigger: &str) -> Result<Self, &'static str> {
        let style = match options.style.as_deref() {
            Some(style) if style.trim().is_empty() => {
                return Err("Write a style for the checkpoint comparison");
            }
            Some(style) if style.trim().chars().count() > MAX_STYLE_CHARS => {
                return Err("Checkpoint comparison style must be at most 2000 characters");
            }
            Some(style) => style.trim(),
            None => LEGACY_STYLE,
        };
        Ok(Self {
            style: adapters::upstream_style(style, trigger),
            label: options.style.as_ref().map(|_| short_style(style)),
        })
    }

    fn playlist_name(&self, run_name: &str) -> String {
        match &self.label {
            Some(style) => format!("{run_name} · {style}"),
            None => run_name.into(),
        }
    }

    fn playlist_id(&self, id: &str, backbone: &str, companion: &str) -> String {
        if self.label.is_none() {
            return format!("{LEGACY_PLAYLIST_PREFIX}{id}-{backbone}-{companion}");
        }
        let mut digest = Sha256::new();
        for field in [id, backbone, companion, &self.style] {
            digest.update((field.len() as u64).to_be_bytes());
            digest.update(field);
        }
        let hex: String = digest.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
        format!("{STYLED_PLAYLIST_PREFIX}{hex}")
    }

    fn take(&self, playlist: &str, client_ref: String, label: String) -> CreateMusicJobRequest {
        CreateMusicJobRequest {
            music_source: Some(MusicSource::Local),
            client_ref: Some(client_ref),
            title: Some(label),
            playlist_id: Some(playlist.to_owned()),
            style: self.style.clone(),
            // A custom audition does not force the legacy English lyrics, melody or tempo.
            lyrics: if self.label.is_some() { String::new() } else { LEGACY_LYRICS.into() },
            abc: self.label.is_none().then(|| SCORE.into()),
            lm_seed: Some(AUDITION_SEED),
            seed: Some(AUDITION_SEED),
            duration_seconds: Some(AUDITION_SECONDS),
            lm_batch_size: Some(1),
            synth_batch_size: Some(1),
            ..Default::default()
        }
    }
}

fn short_style(style: &str) -> String {
    let normalized = style.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = normalized.chars();
    let mut title: String = chars.by_ref().take(64).collect();
    if chars.next().is_some() {
        title.push('…');
    }
    title
}

/// Render the base model and every saved YuE2 checkpoint on matching inputs.
/// The playlist and per-step references survive a partially submitted batch.
pub(super) async fn listen(
    State(state): State<AppState>,
    Path(id): Path<String>,
    options: ListenOptions,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let _guard = state.checkpoint_listening.lock().await;
    let run = state.training.run(&id).map_err(training_error)?;
    if run.engine != PRIMARY_MUSIC_ENGINE_ID {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Checkpoint comparison requires a YuE2 LoRA training run".into(),
        ));
    }
    let audition = Audition::new(options, &run.trigger)
        .map_err(|message| api_error(StatusCode::BAD_REQUEST, message.into()))?;
    let mut checkpoints: Vec<_> = state
        .training
        .checkpoints(&id)
        .into_iter()
        .map(|item| item.step)
        .collect();
    checkpoints.sort_unstable();
    checkpoints.dedup();
    if checkpoints.is_empty() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "This training run has no saved checkpoints".into(),
        ));
    }
    let (backbone, companion) = selected_yue_base_fingerprints(&state)
        .await
        .map_err(|message| api_error(StatusCode::CONFLICT, message))?;
    if let Some(base) = &run.training_base
        && !base.matches_render(&backbone, &companion)
    {
        return Err(api_error(StatusCode::CONFLICT, "Select the training run's matching YuE2 backbone and companion before comparing checkpoints".into()));
    }
    let playlist = audition.playlist_id(&id, &backbone, &companion);
    state
        .library
        .ensure_checkpoint_playlist(&playlist, &audition.playlist_name(&run.name))
        .map_err(training_error)?;
    let mut jobs = Vec::new();
    let installed = state.adapters.installed(None);
    for step in std::iter::once(None).chain(checkpoints.into_iter().map(Some)) {
        let label = step
            .map(|n| format!("Step {n}"))
            .unwrap_or_else(|| "Base".into());
        let client_ref = format!("{playlist}/{label}");
        if let Some(job) = state
            .library
            .checkpoint_listening_job(&playlist, &client_ref)
            .map_err(training_error)?
        {
            jobs.push(json!({"step":step,"job_id":job,"reused":true}));
            continue;
        }
        let mut request = audition.take(&playlist, client_ref, label);
        if let Some(step) = step {
            let existing = installed.iter().find(|item| matches!(&item.meta.origin, adapters::Origin::Trained {run, step: n, ..} if run == &id && *n == step));
            let adapter = match existing {
                Some(item) => item.meta.id.clone(),
                None => {
                    install_training_checkpoint(
                        State(state.clone()),
                        Path((id.clone(), step)),
                        Json(InstallCheckpoint { name: None }),
                    )
                    .await?
                    .0
                    .id
                }
            };
            request.adapters.push(AdapterUse {
                id: adapter,
                ..Default::default()
            });
        }
        let (status, Json(job)) = submit_music_job(state.clone(), request, 0, None).await;
        if !status.is_success() || matches!(job.status, MusicJobStatus::Failed) {
            return Err(api_error(
                if status.is_success() {
                    StatusCode::CONFLICT
                } else {
                    status
                },
                job.message,
            ));
        }
        jobs.push(json!({"step":step,"job_id":job.id,"reused":false}));
    }
    Ok(Json(
        json!({"playlist_id":playlist,"seed":AUDITION_SEED,"jobs":jobs}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn custom(style: &str) -> Audition {
        let options: ListenOptions = serde_json::from_value(json!({"style": style})).unwrap();
        Audition::new(options, "trigger").unwrap()
    }

    #[tokio::test]
    async fn empty_json_body_uses_legacy_audition_but_malformed_json_is_rejected() {
        let request = |body: &'static str| {
            axum::http::Request::post("/listen")
                .header("content-type", "application/json")
                .body(axum::body::Body::from(body))
                .unwrap()
        };
        for body in ["", "{}"] {
            let options = ListenOptions::from_request(request(body), &()).await.unwrap();
            let audition = Audition::new(options, "trigger").unwrap();
            assert_eq!(
                audition.playlist_id("run", "base", "companion"),
                "checkpoint-listen-v1-run-base-companion"
            );
        }
        let styled = ListenOptions::from_request(request(r#"{"style":"folk"}"#), &()).await.unwrap();
        assert_eq!(styled.style.as_deref(), Some("folk"));
        for body in ["{", " "] {
            let Err(error) = ListenOptions::from_request(request(body), &()).await else {
                panic!("malformed JSON was accepted");
            };
            assert_eq!(error.status(), StatusCode::BAD_REQUEST);
        }
    }

    #[test]
    fn custom_style_uses_the_same_local_engine_inputs_without_the_pop_score() {
        let audition = custom("synth-pop, upbeat, English, 112 BPM");
        let playlist = audition.playlist_id("run", "base", "companion");
        let base = audition.take(&playlist, format!("{playlist}/Base"), "Base".into());
        let mut checkpoint = audition.take(&playlist, format!("{playlist}/Step 20"), "Step 20".into());
        let slot = music_engine::yue_server::ADAPTER_SLOTS[0].id;
        checkpoint.adapters.push(AdapterUse {
            id: "step-20".into(),
            scales: [(slot.into(), 1.0)].into(),
        });
        let engine = yue_request_from(&base, 1).unwrap();
        let mut checkpoint_engine = yue_request_from(&checkpoint, 1).unwrap();
        assert_eq!(checkpoint_engine["adapters"][0]["name"], "step-20");
        let checkpoint_fields = checkpoint_engine.as_object_mut().unwrap();
        checkpoint_fields.remove("adapters");
        checkpoint_fields.remove("plan_retries"); // YuE2's usual retry behaviour with an adapter.
        assert_eq!(engine, checkpoint_engine);
        assert_eq!(engine["style"], "trigger, in the style of trigger. synth-pop, upbeat, English, 112 BPM");
        assert_eq!(engine["lyrics"], "");
        assert!(!engine.as_object().unwrap().contains_key("abc"));
        assert_eq!(engine["seed"], AUDITION_SEED);
        assert_eq!(engine["lm_seed"], AUDITION_SEED);
        assert_eq!(base.duration_seconds, Some(AUDITION_SECONDS));
        assert!(matches!(base.music_source, Some(MusicSource::Local)));
    }

    #[test]
    fn cache_separates_styles_models_and_legacy_requests() {
        let legacy_options: ListenOptions = serde_json::from_value(json!({})).unwrap();
        let legacy = Audition::new(legacy_options, "trigger").unwrap();
        let legacy_id = legacy.playlist_id("run", "base", "companion");
        assert_eq!(legacy_id, "checkpoint-listen-v1-run-base-companion");
        assert_eq!(legacy.playlist_name("Training run"), "Training run");
        let legacy_job = legacy.take(&legacy_id, "reference".into(), "Base".into());
        assert_eq!(legacy_job.abc.as_deref(), Some(SCORE));
        assert_eq!(legacy_job.lyrics, LEGACY_LYRICS);
        let synth_pop = custom("synth-pop");
        assert_eq!(synth_pop.playlist_name("Training run"), "Training run · synth-pop");
        assert_eq!(short_style(&"é".repeat(65)), format!("{}…", "é".repeat(64)));
        let id = synth_pop.playlist_id("run", "base", "companion");
        assert_ne!(id, legacy_id);
        assert_ne!(custom(LEGACY_STYLE).playlist_id("run", "base", "companion"), legacy_id);
        assert_eq!(id, custom(" synth-pop ").playlist_id("run", "base", "companion"));
        assert_ne!(id, custom("folk").playlist_id("run", "base", "companion"));
        assert_ne!(id, synth_pop.playlist_id("another", "base", "companion"));
        assert_ne!(id, synth_pop.playlist_id("run", "another", "companion"));
        assert_ne!(id, synth_pop.playlist_id("run", "base", "another"));
        assert!(is_playlist(&id));
        assert!(is_playlist(&legacy_id));
    }

    #[test]
    fn accepts_exactly_2000_unicode_characters_after_trimming() {
        let style = "ж".repeat(2_000);
        let audition = custom(&format!("  \u{a0}{style}\u{a0}\n"));
        assert_eq!(audition.style, adapters::upstream_style(&style, "trigger"));
        assert_eq!(
            audition.playlist_id("run", "base", "companion"),
            custom(&style).playlist_id("run", "base", "companion")
        );
    }

    #[test]
    fn cache_uses_the_full_style_and_trigger_even_when_labels_match() {
        let prefix = "é".repeat(64);
        let style = format!("{prefix}, piano");
        let piano = custom(&style);
        let guitar = custom(&format!("{prefix}, guitar"));
        let other_trigger = Audition::new(ListenOptions { style: Some(style) }, "other").unwrap();
        let id = piano.playlist_id("run", "base", "companion");
        for variant in [guitar, other_trigger] {
            assert_eq!(piano.playlist_name("Training run"), variant.playlist_name("Training run"));
            assert_ne!(id, variant.playlist_id("run", "base", "companion"));
        }
    }

    #[test]
    fn explicit_blank_or_overlong_styles_are_rejected() {
        for style in [" \n ".into(), "ä".repeat(MAX_STYLE_CHARS + 1)] {
            assert!(Audition::new(ListenOptions { style: Some(style) }, "").is_err());
        }
    }
}
