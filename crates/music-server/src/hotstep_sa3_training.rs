use super::*;
use anyhow::{Context, ensure};
use music_engine::yue_train::TrainingStage;
use std::{ffi::OsString, io::Read, path::Path as FsPath};

use crate::{
    hotstep_cover_assets, hotstep_sa3_tokenizer::Sa3Tokenizer, hotstep_sa3_train_assets as assets,
};

const SCOPE: &str = "hotstep-sa3-training";
pub(super) const STAGE: &str = "sa3-train";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Model {
    Sa3,
    Heartmula,
}

impl Model {
    fn scope(self) -> &'static str {
        match self {
            Self::Sa3 => SCOPE,
            Self::Heartmula => "hotstep-heartmula-training",
        }
    }

    pub(super) fn profile(self) -> &'static str {
        match self {
            Self::Sa3 => hotstep_sa3::PROFILE,
            Self::Heartmula => hotstep_heartmula::PROFILE,
        }
    }

    fn missing(self, downloader: &downloads::Downloader) -> Vec<&'static downloads::Asset> {
        match self {
            Self::Sa3 => assets::missing(downloader),
            Self::Heartmula => {
                let mut missing = hotstep_heartmula_assets::missing(downloader, true);
                missing.extend(assets::missing_runtime(downloader));
                missing
            }
        }
    }
}

#[derive(Debug, Deserialize)]
pub(super) struct Start {
    dataset_id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    settings: Settings,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default)]
pub struct Settings {
    pub(super) steps: u32,
    pub(super) rank: u32,
    pub(super) alpha: f64,
    pub(super) learning_rate: f64,
    pub(super) duration_seconds: f64,
    pub(super) seed: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    sa3: Option<Sa3Options>,
    #[serde(skip_serializing_if = "Option::is_none")]
    heartmula: Option<HeartOptions>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Sa3Bwd {
    Mm,
    Outprod,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Sa3Options {
    #[serde(skip_serializing_if = "Option::is_none")]
    checkpoint_every: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    export_every: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bwd: Option<Sa3Bwd>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tf32: Option<bool>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum HeartWeights {
    F16,
    Bf16,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum HeartAttention {
    Auto,
    FlashBf16,
    Flash,
    Exact,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct HeartOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    grad_accum: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    save_every: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    weight_decay: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_grad_norm: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_frames: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_chunk: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    keep_layers: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    weights: Option<HeartWeights>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attn: Option<HeartAttention>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lora_dropout: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lora_mlp: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    eos: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cb0_weighted: Option<bool>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            steps: 200,
            rank: 8,
            alpha: 8.0,
            learning_rate: 0.0001,
            duration_seconds: 30.0,
            seed: 42,
            sa3: None,
            heartmula: None,
        }
    }
}

impl Settings {
    fn check(&self, model: Model) -> anyhow::Result<()> {
        ensure!(
            model == Model::Sa3 || self.sa3.is_none(),
            "The sa3 settings block is only valid for Stable Audio 3."
        );
        ensure!(
            model == Model::Heartmula || self.heartmula.is_none(),
            "The heartmula settings block is only valid for HeartMuLa."
        );
        ensure!(
            (1..=100_000).contains(&self.steps),
            "Choose between 1 and 100,000 training steps."
        );
        ensure!(
            (1..=128).contains(&self.rank),
            "Choose an adapter rank between 1 and 128."
        );
        ensure!(
            (0.01..=512.0).contains(&self.alpha),
            "Choose adapter alpha between 0.01 and 512."
        );
        ensure!(
            (0.000000001..=0.1).contains(&self.learning_rate),
            "Choose a learning rate between 0.000000001 and 0.1."
        );
        ensure!(
            (1.0..=384.0).contains(&self.duration_seconds),
            "Choose a crop duration between 1 and 384 seconds."
        );
        if let Some(heart) = &self.heartmula {
            ensure!(
                heart.grad_accum.is_none_or(|value| value > 0),
                "heartmula.grad_accum must be positive."
            );
            ensure!(
                heart.save_every.is_none_or(|value| value >= 0),
                "heartmula.save_every must be non-negative."
            );
            ensure!(
                heart
                    .weight_decay
                    .is_none_or(|value| value.is_finite() && value >= 0.0),
                "heartmula.weight_decay must be finite and non-negative."
            );
            ensure!(
                heart
                    .max_grad_norm
                    .is_none_or(|value| value.is_finite() && value >= 0.0),
                "heartmula.max_grad_norm must be finite and non-negative."
            );
            ensure!(
                heart.max_frames.is_none_or(|value| value >= 0),
                "heartmula.max_frames must be non-negative."
            );
            ensure!(
                heart.local_chunk.is_none_or(|value| value >= 0),
                "heartmula.local_chunk must be non-negative."
            );
            ensure!(
                heart
                    .keep_layers
                    .is_none_or(|value| (-1..=28).contains(&value)),
                "heartmula.keep_layers must be between -1 and 28."
            );
            ensure!(
                heart
                    .lora_dropout
                    .is_none_or(|value| (0.0..1.0).contains(&value)),
                "heartmula.lora_dropout must be finite, at least 0 and less than 1."
            );
        }
        Ok(())
    }
}

fn card_available() -> bool {
    hardware::hardware().card_cuda.is_some()
}

pub(super) async fn status(State(state): State<AppState>) -> Json<Value> {
    training_status(state, Model::Sa3).await
}
pub(super) async fn heartmula_status(State(state): State<AppState>) -> Json<Value> {
    training_status(state, Model::Heartmula).await
}
async fn training_status(state: AppState, model: Model) -> Json<Value> {
    let downloader = &state.hotstep_cover;
    let can_install = assets::trainer(downloader).is_some();
    let missing = model.missing(downloader);
    let trainer = assets::trainer(downloader).is_some_and(|path| path.is_file());
    let installing = state.hotstep_sa3_train_install.try_lock().is_err();
    Json(serde_json::json!({
        "model":model.profile(), "cuda":card_available(), "installable":can_install,
        "ready":trainer && missing.is_empty() && !installing, "installing":installing,
        "missing":missing.iter().map(|item| item.label).collect::<Vec<_>>(),
        "missing_bytes":missing.iter().map(|item| item.bytes).sum::<u64>(),
        "download":downloader.active_for(model.scope()).await,
    }))
}

pub(super) async fn install(
    State(state): State<AppState>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    install_model(state, Model::Sa3).await
}

pub(super) async fn heartmula_install(
    State(state): State<AppState>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    install_model(state, Model::Heartmula).await
}

async fn install_model(
    state: AppState,
    model: Model,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let scope = model.scope();
    let downloader = state.hotstep_cover.clone();
    if !card_available() || assets::trainer(&downloader).is_none() {
        return Err(api_error(StatusCode::SERVICE_UNAVAILABLE, "HOT-Step training requires a CUDA trainer and an NVIDIA CUDA card.".into()));
    }
    let Ok(lease) = state.hotstep_sa3_train_install.try_lock_owned() else {
        return Ok(Json(serde_json::json!({"started":false,"installing":true})));
    };
    let missing = model.missing(&downloader);
    install_assets(downloader, lease, scope, missing).await
}

pub(super) async fn install_assets(
    downloader: Arc<downloads::Downloader>,
    lease: tokio::sync::OwnedMutexGuard<()>,
    scope: &'static str,
    missing: Vec<&'static downloads::Asset>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    if missing.is_empty() {
        return Ok(Json(
            serde_json::json!({"started":false,"installing":false,"ready":true}),
        ));
    }
    downloader.clear_finished(scope).await;
    tokio::spawn(async move {
        let _lease = lease;
        let request_id = downloader.reserve_attempt();
        let outcome = async {
            let repair = downloader.clone();
            let repair_missing = missing.clone();
            tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
                for item in repair_missing
                    .into_iter()
                    .filter(|item| item.kind == downloads::AssetKind::Model)
                {
                    let sha = crate::pin_sha::sha256(item.url)
                        .context("No pinned HOT-Step training checksum")?;
                    audio_cpp_music::repair_managed_file(&repair.path_of(item), item, sha)?;
                }
                Ok(())
            })
            .await??;
            downloader.install_all_for_attempt(scope, request_id, &missing, None).await?;
            Ok::<(), anyhow::Error>(())
        }
        .await;
        if let Err(error) = outcome {
            downloader.fail_attempt(scope, request_id, format!("{error:#}"));
        }
    });
    Ok(Json(serde_json::json!({"started":true,"installing":true})))
}

pub(super) async fn start(
    State(state): State<AppState>,
    Json(input): Json<Start>,
) -> Result<Json<training::Run>, (StatusCode, Json<ApiError>)> {
    start_model(state, input, Model::Sa3).await
}

pub(super) async fn heartmula_start(
    State(state): State<AppState>,
    Json(input): Json<Start>,
) -> Result<Json<training::Run>, (StatusCode, Json<ApiError>)> {
    start_model(state, input, Model::Heartmula).await
}

async fn start_model(
    state: AppState,
    input: Start,
    model: Model,
) -> Result<Json<training::Run>, (StatusCode, Json<ApiError>)> {
    input
        .settings
        .check(model)
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, error.to_string()))?;
    let outcome = async {
        ensure!(
            card_available(),
            "HOT-Step training needs an NVIDIA CUDA card."
        );
        let trainer = assets::trainer(&state.hotstep_cover)
            .filter(|path| path.is_file())
            .context("Install the HOT-Step training pack.")?;
        ensure!(
            model.missing(&state.hotstep_cover).is_empty(),
            "Finish installing the selected HOT-Step training assets."
        );
        let _exclusive = state
            .engine_use
            .try_write()
            .context("The local music engine is busy.")?;
        no_song_rendering(&state)
            .await
            .map_err(anyhow::Error::msg)?;
        ensure!(
            !state
                .prepare
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .as_ref()
                .is_some_and(|job| !job.finished),
            "The training dataset is still being prepared."
        );
        ensure!(
            state.training.active_run().await.is_none(),
            "A training run is already going."
        );
        state.ace_runtime.stop().await?;
        state.minimax.stop().await;
        evict_kept_models(&state, "before HOT-Step training").await;
        state
            .training
            .start_hotstep(
                model,
                trainer,
                hotstep_cover_assets::model_folder(&state.hotstep_cover),
                &input.dataset_id,
                &input.name,
                input.settings,
                card_hooks(&state).await,
            )
            .await
    }
    .await;
    outcome
        .map(Json)
        .map_err(|error| api_error(StatusCode::CONFLICT, format!("{error:#}")))
}

pub(super) fn dataset_manifest(
    models: &FsPath,
    run_dir: &FsPath,
    input_audio: &FsPath,
    dataset: &training::Dataset,
    stop: &std::sync::atomic::AtomicBool,
) -> anyhow::Result<()> {
    let tokenizer = Sa3Tokenizer::load(models)?;
    let clips = run_dir.join("clips");
    std::fs::create_dir_all(&clips)?;
    let mut samples = Vec::with_capacity(dataset.items.len());
    for (index, item) in dataset.items.iter().enumerate() {
        if stop.load(std::sync::atomic::Ordering::Relaxed) {
            return Ok(());
        }
        let file = FsPath::new(&item.file);
        ensure!(
            file.components().count() == 1
                && matches!(
                    file.components().next(),
                    Some(std::path::Component::Normal(_))
                ),
            "Invalid Stable Audio 3 sample filename"
        );
        let audio = audio_pcm::decode_stereo_44k(&input_audio.join(file))
            .with_context(|| format!("Decoding {}", item.title))?;
        let target = clips.join(format!("{index}.wav"));
        audio_pcm::write_wav24_interleaved(&target, 44_100, 2, &audio)?;
        let prompt = item.style.trim();
        let (ids, count) = tokenizer.encode(prompt)?;
        samples.push(serde_json::json!({"audio_path":target,"token_ids":ids,"n_tokens":count,"prompt":prompt}));
    }
    std::fs::write(
        run_dir.join("sa3-samples.json"),
        serde_json::to_vec(&serde_json::json!({"samples":samples}))?,
    )?;
    Ok(())
}

pub(super) fn stage(models: &FsPath, run: &FsPath, settings: &Settings) -> TrainingStage {
    let sa3 = settings.sa3.as_ref();
    let bwd = match sa3.and_then(|options| options.bwd) {
        Some(Sa3Bwd::Outprod) => "outprod",
        Some(Sa3Bwd::Mm) | None => "mm",
    };
    let mut args = vec![
        STAGE.into(),
        "--models".into(),
        models.as_os_str().to_owned(),
        "--base-dit".into(),
        models.join(assets::BASE).into_os_string(),
        "--inference-dit".into(),
        models.join("sa3-dit-BF16.gguf").into_os_string(),
        "--manifest".into(),
        run.join("sa3-samples.json").into_os_string(),
        "--out".into(),
        run.join("sa3-output").into_os_string(),
        "--steps".into(),
        OsString::from(settings.steps.to_string()),
        "--rank".into(),
        OsString::from(settings.rank.to_string()),
        "--alpha".into(),
        OsString::from(settings.alpha.to_string()),
        "--lr".into(),
        OsString::from(settings.learning_rate.to_string()),
        "--duration".into(),
        OsString::from(settings.duration_seconds.to_string()),
        "--seed".into(),
        OsString::from(settings.seed.to_string()),
        "--bwd".into(),
        bwd.into(),
    ];
    if let Some(options) = sa3 {
        if let Some(every) = options.checkpoint_every {
            args.extend([OsString::from("--checkpoint-every"), every.to_string().into()]);
        }
        if let Some(every) = options.export_every {
            args.extend([OsString::from("--export-every"), every.to_string().into()]);
        }
        if let Some(tf32) = options.tf32 {
            let value = if tf32 { "on" } else { "off" };
            args.extend([OsString::from("--tf32"), value.into()]);
        }
    }
    args.push("--jsonl".into());
    TrainingStage { id: STAGE, args }
}

pub(super) fn progress(line: &str) -> Option<training::TrainingStepRecord> {
    if !line.starts_with('{') {
        return None;
    }
    let data: Value = serde_json::from_str(line).ok()?;
    (data["type"] == "step" && data.get("lossEma").is_some()).then_some(())?;
    Some(training::TrainingStepRecord {
        step: u32::try_from(data["step"].as_u64()?).ok()?,
        loss: data["loss"].as_f64()?,
        ar_kl: None,
        step_ms: data["ms"].as_f64(),
    })
}

pub(super) fn publish(models: &FsPath, run: &FsPath, id: &str) -> anyhow::Result<String> {
    publish_file(
        run.join("sa3-output/adapter.gguf"),
        models.join("sa3-adapters"),
        format!("sa3-{id}"),
    )
}

fn publish_file(path: PathBuf, adapters: PathBuf, name: String) -> anyhow::Result<String> {
    let mut source =
        std::fs::File::open(path).context("The HOT-Step trainer did not export an adapter.")?;
    let mut magic = [0; 4];
    source.read_exact(&mut magic)?;
    ensure!(
        &magic == b"GGUF",
        "The HOT-Step trainer exported an invalid GGUF adapter."
    );
    std::fs::create_dir_all(&adapters)?;
    let mut target = tempfile::NamedTempFile::new_in(&adapters)?;
    std::io::Write::write_all(&mut target, &magic)?;
    std::io::copy(&mut source, &mut target)?;
    target.as_file().sync_all()?;
    target.persist_noclobber(adapters.join(format!("{name}.gguf")))?;
    Ok(name)
}

pub(super) const HEART_PREPARE: &str = "heartmula-prepare";
pub(super) const HEART_STAGE: &str = "heartmula-train";

pub(super) fn heart_manifest(
    run: &FsPath,
    input_audio: &FsPath,
    dataset: &training::Dataset,
) -> anyhow::Result<()> {
    let mut samples = Vec::with_capacity(dataset.items.len());
    for item in &dataset.items {
        let file = FsPath::new(&item.file);
        ensure!(
            file.components().count() == 1
                && matches!(
                    file.components().next(),
                    Some(std::path::Component::Normal(_))
                ),
            "Invalid HeartMuLa sample filename"
        );
        let lyrics = if item.instrumental {
            ""
        } else {
            item.lyrics.trim()
        };
        let audio = input_audio.join(file);
        ensure!(audio.is_file(), "Missing HeartMuLa sample: {}", item.title);
        samples.push(
            serde_json::json!({"id":item.id,"audio":audio,"tags":item.style,"lyrics":lyrics}),
        );
    }
    std::fs::write(
        run.join("heartmula-samples.json"),
        serde_json::to_vec(&serde_json::json!({"samples":samples}))?,
    )?;
    Ok(())
}

pub(super) fn heart_stages(
    models: &FsPath,
    run: &FsPath,
    settings: &Settings,
) -> Vec<TrainingStage> {
    let prepared = run.join("heartmula-prepared").into_os_string();
    let prepare = TrainingStage {
        id: HEART_PREPARE,
        args: vec![
            HEART_PREPARE.into(),
            "--dataset".into(),
            run.join("heartmula-samples.json").into_os_string(),
            "--out".into(),
            prepared.clone(),
            "--models".into(),
            models.as_os_str().to_owned(),
            "--encoder".into(),
            models.as_os_str().to_owned(),
        ],
    };
    let heart = settings.heartmula.as_ref();
    let grad_accum = heart.and_then(|options| options.grad_accum).unwrap_or(1);
    let save_every = heart
        .and_then(|options| options.save_every)
        .map(|every| every.to_string())
        .unwrap_or_else(|| settings.steps.to_string());
    let mut args = vec![
        HEART_STAGE.into(),
        "--data".into(),
        prepared,
        "--out".into(),
        run.join("heartmula-output").into_os_string(),
        "--models".into(),
        models.as_os_str().to_owned(),
        "--variant".into(),
        "3B".into(),
        "--type".into(),
        "Q8_0".into(),
        "--steps".into(),
        settings.steps.to_string().into(),
        "--rank".into(),
        settings.rank.to_string().into(),
        "--alpha".into(),
        settings.alpha.to_string().into(),
        "--lr".into(),
        settings.learning_rate.to_string().into(),
        "--grad-accum".into(),
        grad_accum.to_string().into(),
        "--seed".into(),
        settings.seed.to_string().into(),
        "--save-every".into(),
        save_every.into(),
        "--crop-frames".into(),
        ((settings.duration_seconds * 12.5).round() as u32)
            .to_string()
            .into(),
    ];
    if let Some(options) = heart {
        if let Some(value) = options.weight_decay {
            args.extend([OsString::from("--weight-decay"), value.to_string().into()]);
        }
        if let Some(value) = options.max_grad_norm {
            args.extend([OsString::from("--max-grad-norm"), value.to_string().into()]);
        }
        if let Some(value) = options.max_frames {
            args.extend([OsString::from("--max-frames"), value.to_string().into()]);
        }
        if let Some(value) = options.local_chunk {
            args.extend([OsString::from("--local-chunk"), value.to_string().into()]);
        }
        if let Some(value) = options.keep_layers {
            args.extend([OsString::from("--keep-layers"), value.to_string().into()]);
        }
        if let Some(weights) = options.weights {
            let value = match weights {
                HeartWeights::F16 => "f16",
                HeartWeights::Bf16 => "bf16",
            };
            args.extend([OsString::from("--weights"), value.into()]);
        }
        if let Some(attn) = options.attn {
            let value = match attn {
                HeartAttention::Auto => "auto",
                HeartAttention::FlashBf16 => "flash-bf16",
                HeartAttention::Flash => "flash",
                HeartAttention::Exact => "exact",
            };
            args.extend([OsString::from("--attn"), value.into()]);
        }
        if let Some(value) = options.lora_dropout {
            args.extend([OsString::from("--lora-dropout"), value.to_string().into()]);
        }
        if options.lora_mlp == Some(true) {
            args.push("--lora-mlp".into());
        }
        if options.eos == Some(true) {
            args.push("--eos".into());
        }
        if options.cb0_weighted == Some(true) {
            args.push("--cb0-weighted".into());
        }
    }
    vec![
        prepare,
        TrainingStage {
            id: HEART_STAGE,
            args,
        },
    ]
}

pub(super) fn heart_progress(line: &str) -> Option<training::TrainingStepRecord> {
    let data: Value = serde_json::from_str(line.strip_prefix("HMTRAIN ")?).ok()?;
    (data["event"] == "step").then_some(())?;
    Some(training::TrainingStepRecord {
        step: u32::try_from(data["step"].as_u64()?).ok()?,
        loss: data["loss"].as_f64()?,
        ar_kl: None,
        step_ms: data["ms_step"].as_f64(),
    })
}

pub(super) fn publish_heart(
    models: &FsPath,
    run: &FsPath,
    id: &str,
    step: u32,
) -> anyhow::Result<String> {
    publish_file(
        run.join(format!("heartmula-output/adapters/step-{step:06}.gguf")),
        models.join(hotstep_heartmula::ADAPTERS),
        format!("heartmula-{id}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn saved_settings(model: Model, blocks: Value) -> Settings {
        let mut saved = json!({
            "steps": 37, "rank": 4, "alpha": 12.5,
            "learning_rate": 0.00025, "duration_seconds": 5.0, "seed": 123
        });
        saved
            .as_object_mut()
            .unwrap()
            .extend(blocks.as_object().unwrap().clone());
        let settings: Settings = serde_json::from_value(saved.clone()).unwrap();
        settings.check(model).unwrap();
        assert_eq!(serde_json::to_value(&settings).unwrap(), saved);
        settings
    }

    fn assert_stage(stage: &TrainingStage, expected: &[&str]) {
        assert_eq!(stage.id, expected[0]);
        let args: Vec<OsString> = expected
            .iter()
            .map(|arg| arg.replace('/', std::path::MAIN_SEPARATOR_STR).into())
            .collect();
        assert_eq!(stage.args, args);
    }

    fn assert_sa3(settings: &Settings, bwd: &str, extra: &[&str]) {
        let train = stage(FsPath::new("model dir"), FsPath::new("run dir"), settings);
        let mut expected = vec![
            "sa3-train",
            "--models", "model dir",
            "--base-dit", "model dir/sa3-dit-base-BF16.gguf",
            "--inference-dit", "model dir/sa3-dit-BF16.gguf",
            "--manifest", "run dir/sa3-samples.json",
            "--out", "run dir/sa3-output",
            "--steps", "37",
            "--rank", "4",
            "--alpha", "12.5",
            "--lr", "0.00025",
            "--duration", "5",
            "--seed", "123",
            "--bwd", bwd,
        ];
        expected.extend_from_slice(extra);
        expected.push("--jsonl");
        assert_stage(&train, &expected);
    }

    fn assert_heart(settings: &Settings, grad_accum: &str, save_every: &str, extra: &[&str]) {
        let stages = heart_stages(FsPath::new("model dir"), FsPath::new("run dir"), settings);
        assert_eq!(stages.len(), 2);
        assert_stage(&stages[0], &[
            "heartmula-prepare",
            "--dataset", "run dir/heartmula-samples.json",
            "--out", "run dir/heartmula-prepared",
            "--models", "model dir",
            "--encoder", "model dir",
        ]);
        let mut expected = vec![
            "heartmula-train",
            "--data", "run dir/heartmula-prepared",
            "--out", "run dir/heartmula-output",
            "--models", "model dir",
            "--variant", "3B",
            "--type", "Q8_0",
            "--steps", "37",
            "--rank", "4",
            "--alpha", "12.5",
            "--lr", "0.00025",
            "--grad-accum", grad_accum,
            "--seed", "123",
            "--save-every", save_every,
            "--crop-frames", "63",
        ];
        expected.extend_from_slice(extra);
        assert_stage(&stages[1], &expected);
    }

    #[test]
    fn legacy_settings_and_empty_blocks_keep_original_commands() {
        let start: Start = serde_json::from_value(json!({"dataset_id": "test"})).unwrap();
        assert_eq!(serde_json::to_value(start.settings).unwrap(), json!({
            "steps": 200, "rank": 8, "alpha": 8.0,
            "learning_rate": 0.0001, "duration_seconds": 30.0, "seed": 42
        }));
        for blocks in [json!({}), json!({"sa3": {}})] {
            assert_sa3(&saved_settings(Model::Sa3, blocks), "mm", &[]);
        }
        for blocks in [json!({}), json!({"heartmula": {}})] {
            assert_heart(&saved_settings(Model::Heartmula, blocks), "1", "37", &[]);
        }
    }

    #[test]
    fn sa3_options_round_trip_and_replace_bwd_once() {
        let settings = saved_settings(Model::Sa3, json!({"sa3": {
            "checkpoint_every": 0, "export_every": 17, "bwd": "outprod", "tf32": false
        }}));
        assert_sa3(&settings, "outprod", &[
            "--checkpoint-every", "0", "--export-every", "17", "--tf32", "off",
        ]);
        let settings = saved_settings(Model::Sa3, json!({"sa3": {
            "checkpoint_every": u32::MAX, "export_every": 0, "bwd": "mm", "tf32": true
        }}));
        assert_sa3(&settings, "mm", &[
            "--checkpoint-every", "4294967295", "--export-every", "0", "--tf32", "on",
        ]);
    }

    #[test]
    fn heart_options_round_trip_and_only_change_training() {
        let settings = saved_settings(Model::Heartmula, json!({"heartmula": {
            "grad_accum": 4, "save_every": 0, "weight_decay": 0.125, "max_grad_norm": 1.5,
            "max_frames": 1000, "local_chunk": 16, "keep_layers": -1,
            "weights": "bf16", "attn": "flash-bf16", "lora_dropout": 0.25,
            "lora_mlp": true, "eos": true, "cb0_weighted": true
        }}));
        assert_heart(&settings, "4", "0", &[
            "--weight-decay", "0.125",
            "--max-grad-norm", "1.5",
            "--max-frames", "1000",
            "--local-chunk", "16",
            "--keep-layers", "-1",
            "--weights", "bf16",
            "--attn", "flash-bf16",
            "--lora-dropout", "0.25",
            "--lora-mlp", "--eos", "--cb0-weighted",
        ]);
    }

    #[test]
    fn heart_zero_values_are_explicit_but_false_switches_are_omitted() {
        let settings = saved_settings(Model::Heartmula, json!({"heartmula": {
            "grad_accum": 1, "save_every": 7, "weight_decay": 0.0, "max_grad_norm": 0.0,
            "max_frames": 0, "local_chunk": 0, "keep_layers": 28,
            "weights": "f16", "attn": "auto", "lora_dropout": 0.0,
            "lora_mlp": false, "eos": false, "cb0_weighted": false
        }}));
        assert_heart(&settings, "1", "7", &[
            "--weight-decay", "0",
            "--max-grad-norm", "0",
            "--max-frames", "0",
            "--local-chunk", "0",
            "--keep-layers", "28",
            "--weights", "f16",
            "--attn", "auto",
            "--lora-dropout", "0",
        ]);
        for attn in ["flash", "exact"] {
            let settings = saved_settings(Model::Heartmula, json!({"heartmula": {"attn": attn}}));
            assert_heart(&settings, "1", "37", &["--attn", attn]);
        }
    }

    #[test]
    fn heart_accepts_full_integer_widths() {
        let settings = saved_settings(Model::Heartmula, json!({"heartmula": {
            "grad_accum": i32::MAX, "save_every": i32::MAX,
            "max_frames": i64::MAX, "local_chunk": i64::MAX
        }}));
        assert_heart(&settings, "2147483647", "2147483647", &[
            "--max-frames", "9223372036854775807", "--local-chunk", "9223372036854775807",
        ]);
    }

    #[test]
    fn rejects_other_profiles_even_when_empty() {
        let both = json!({"sa3": {}, "heartmula": {}});
        for (model, blocks, foreign) in [
            (Model::Sa3, json!({"heartmula": {}}), "heartmula"),
            (Model::Heartmula, json!({"sa3": {}}), "sa3"),
            (Model::Sa3, both.clone(), "heartmula"),
            (Model::Heartmula, both, "sa3"),
        ] {
            let settings: Settings = serde_json::from_value(blocks).unwrap();
            let error = settings.check(model).unwrap_err().to_string();
            assert!(error.contains(foreign), "{error}");
        }
    }

    #[test]
    fn rejects_unknown_modes_incompatible_fields_and_wrong_types() {
        for invalid in [
            json!({"sa3": {"bwd": "auto"}}),
            json!({"sa3": {"tf32": "off"}}),
            json!({"sa3": {"checkpoint_every": -1}}),
            json!({"sa3": {"export_every": 4294967296_u64}}),
            json!({"sa3": {"train_seconds": true}}),
            json!({"sa3": {"grad_accum": 1}}),
            json!({"heartmula": {"weights": "fp32"}}),
            json!({"heartmula": {"attn": "flash_bf16"}}),
            json!({"heartmula": {"grad_accum": 2147483648_i64}}),
            json!({"heartmula": {"save_every": 2147483648_i64}}),
            json!({"heartmula": {"max_frames": u64::MAX}}),
            json!({"heartmula": {"local_chunk": u64::MAX}}),
            json!({"heartmula": {"lora_mlp": 1}}),
            json!({"heartmula": {"tf32": true}}),
            json!({"heartmula": {"crop_frames": 5}}),
            json!({"heartmula": {"resume": "checkpoint"}}),
            json!({"heartmula": {"args": ["--out", "elsewhere"]}}),
        ] {
            assert!(
                serde_json::from_value::<Settings>(invalid.clone()).is_err(),
                "{invalid}"
            );
        }
    }

    #[test]
    fn heart_range_errors_name_the_field() {
        for (field, value) in [
            ("grad_accum", json!(0)),
            ("grad_accum", json!(-1)),
            ("save_every", json!(-1)),
            ("weight_decay", json!(-0.01)),
            ("max_grad_norm", json!(-0.01)),
            ("max_frames", json!(-1)),
            ("local_chunk", json!(-1)),
            ("keep_layers", json!(-2)),
            ("keep_layers", json!(29)),
            ("lora_dropout", json!(-0.01)),
            ("lora_dropout", json!(1.0)),
        ] {
            let settings: Settings =
                serde_json::from_value(json!({"heartmula": {(field): value}})).unwrap();
            let error = settings.check(Model::Heartmula).unwrap_err().to_string();
            assert!(error.contains(field), "{error}");
        }
    }

    #[test]
    fn rejects_non_finite_heart_values() {
        for value in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            for field in ["weight_decay", "max_grad_norm", "lora_dropout"] {
                let mut settings: Settings =
                    serde_json::from_value(json!({"heartmula": {}})).unwrap();
                let options = settings.heartmula.as_mut().unwrap();
                match field {
                    "weight_decay" => options.weight_decay = Some(value),
                    "max_grad_norm" => options.max_grad_norm = Some(value),
                    "lora_dropout" => options.lora_dropout = Some(value),
                    _ => unreachable!(),
                }
                let error = settings.check(Model::Heartmula).unwrap_err().to_string();
                assert!(error.contains(field), "{error}");
            }
        }
    }
}
