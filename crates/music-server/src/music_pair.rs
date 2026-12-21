//! Serialise preparation requests independently of the songs already in flight.
use super::*;
use std::time::{Duration, Instant};

static INSTANCE_ID: std::sync::LazyLock<String> =
    std::sync::LazyLock::new(|| uuid::Uuid::now_v7().to_string());

pub(super) fn instance_id() -> &'static str {
    &INSTANCE_ID
}

#[derive(Clone, Copy, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Stage {
    #[default]
    Idle,
    WaitingForGeneration,
    CheckingFiles,
    NeedsInstall,
    Unloading,
    StartingEngine,
    LoadingModel,
    Ready,
    Error,
}

impl Stage {
    fn in_progress(self) -> bool {
        matches!(
            self,
            Self::WaitingForGeneration
                | Self::CheckingFiles
                | Self::Unloading
                | Self::StartingEngine
                | Self::LoadingModel
        )
    }
}

#[derive(Clone, Default, Serialize)]
pub(super) struct Status {
    instance_id: String,
    revision: u64,
    requested: Option<MusicSource>,
    active: Option<MusicSource>,
    stage: Stage,
    elapsed_ms: u64,
    waiting_job_id: Option<String>,
    missing_bytes: Option<u64>,
    error: Option<String>,
    error_code: Option<&'static str>,
    // Ready confirms the pair can accept a request. These engines can defer
    // loading their generation weights until Create.
    load_on_create: bool,
    // A snapshot of the ACE server, not a claim that the weights are resident.
    #[serde(skip_serializing_if = "Option::is_none")]
    ace_reachable: Option<bool>,
    manually_unloaded: bool,
}

struct Current {
    status: Status,
    catalogue_sequence: u64,
    started: Instant,
    // Sequence numbers belong to a window. Keep histories for recently seen windows.
    clients: std::collections::VecDeque<(String, u64)>,
}

impl Default for Current {
    fn default() -> Self {
        Self {
            status: Status::default(),
            catalogue_sequence: 0,
            started: Instant::now(),
            clients: Default::default(),
        }
    }
}

impl Current {
    fn snapshot(&self) -> Status {
        let mut status = self.status.clone();
        status.instance_id = instance_id().into();
        if status.stage.in_progress() {
            status.elapsed_ms = self
                .started
                .elapsed()
                .as_millis()
                .try_into()
                .unwrap_or(u64::MAX);
        }
        status
    }

    fn select(&mut self, request: Select) -> Option<u64> {
        self.select_at(request, components::sequence())
    }

    fn select_at(&mut self, request: Select, catalogue_sequence: u64) -> Option<u64> {
        if let (Some(client), Some(sequence)) = (request.client_id, request.sequence) {
            if let Some(position) = self.clients.iter().position(|(known, _)| *known == client) {
                if self.clients[position].1 >= sequence {
                    return None;
                }
                self.clients.remove(position);
            }
            self.clients.push_back((client, sequence));
            if self.clients.len() > 64 {
                self.clients.pop_front();
            }
        }
        if self.catalogue_sequence == catalogue_sequence && self.status.requested.as_ref() == Some(&request.music_source)
            && (self.status.stage.in_progress()
                || self.status.stage == Stage::Ready
                    && self.status.active.as_ref() == Some(&request.music_source))
        {
            return None;
        }
        self.catalogue_sequence = catalogue_sequence;
        self.started = Instant::now();
        let revision = self.status.revision + 1;
        self.status = Status {
            revision,
            requested: Some(request.music_source),
            active: self.status.active.clone(),
            stage: Stage::CheckingFiles,
            ..Status::default()
        };
        Some(revision)
    }

    fn begin_unload(&mut self, source: &MusicSource) -> Result<(u64, bool), (StatusCode, Json<ApiError>)> {
        if self.status.stage.in_progress() {
            return Err(unload_busy());
        }
        let active = self.status.active.is_some();
        if active && self.status.active.as_ref() != Some(source) {
            return Err(api_error(StatusCode::CONFLICT, "The requested model is not the active music pair.".into()));
        }
        self.started = Instant::now();
        let revision = self.status.revision + 1;
        self.status = Status {
            revision,
            requested: Some(source.clone()),
            active: self.status.active.clone(),
            stage: Stage::Unloading,
            ..Status::default()
        };
        Ok((revision, active))
    }

    fn finish_unload(&mut self, revision: u64, source: &MusicSource, outcome: &anyhow::Result<()>) {
        // A later selection can arrive while the worker is stopping, but it
        // cannot prepare its own engine until the unload lease is released.
        if outcome.is_ok() && self.status.active.as_ref() == Some(source) {
            self.status.active = None;
        }
        if self.status.revision != revision {
            return;
        }
        self.status.elapsed_ms = self.started.elapsed().as_millis().try_into().unwrap_or(u64::MAX);
        match outcome {
            Ok(()) => {
                self.status.stage = Stage::Idle;
                self.status.manually_unloaded = true;
            }
            Err(error) => {
                self.status.stage = Stage::Error;
                self.status.error = Some(format!("{error:#}"));
                self.status.error_code = Some("engine_failed");
            }
        }
    }
}

#[derive(Default)]
pub(super) struct Lifecycle {
    current: std::sync::Mutex<Current>,
    selected: tokio::sync::Notify,
}

impl Lifecycle {
    fn read(&self) -> std::sync::MutexGuard<'_, Current> {
        self.current
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn update(&self, revision: u64, update: impl FnOnce(&mut Status)) -> bool {
        let mut current = self.read();
        if current.status.revision != revision {
            return false;
        }
        current.status.elapsed_ms = current
            .started
            .elapsed()
            .as_millis()
            .try_into()
            .unwrap_or(u64::MAX);
        update(&mut current.status);
        true
    }

    async fn superseded(&self, revision: u64) {
        loop {
            let selected = self.selected.notified();
            if self.read().status.revision != revision {
                return;
            }
            selected.await;
        }
    }

    pub(super) fn manually_unloaded(&self, source: &MusicSource) -> bool {
        let current = self.read();
        current.status.manually_unloaded && current.status.requested.as_ref() == Some(source)
    }

    pub(super) fn note_generation(&self, source: MusicSource) {
        self.read().status.active = Some(source);
    }
}

#[derive(Deserialize)]
pub(super) struct Select {
    music_source: MusicSource,
    client_id: Option<String>,
    sequence: Option<u64>,
}

fn with_ace_health(mut current: Status, probed: &Status, reachable: bool) -> Status {
    if current.instance_id == probed.instance_id && current.revision == probed.revision
        && current.stage == Stage::Ready && current.active == probed.active
        && matches!(&current.active, Some(MusicSource::Native { engine, .. }) if engine == ace::ENGINE_ID)
    {
        current.ace_reachable = Some(reachable);
    }
    current
}

pub(super) async fn status(State(state): State<AppState>) -> Json<Status> {
    let snapshot = state.music_pair.read().snapshot();
    if snapshot.stage != Stage::Ready
        || !matches!(&snapshot.active, Some(MusicSource::Native { engine, .. }) if engine == ace::ENGINE_ID)
    {
        return Json(snapshot);
    }
    let reachable = state.ace_runtime.health().await;
    Json(with_ace_health(state.music_pair.read().snapshot(), &snapshot, reachable))
}

pub(super) async fn select(
    State(state): State<AppState>,
    Json(request): Json<Select>,
) -> Result<Json<Status>, (StatusCode, Json<ApiError>)> {
    if request
        .client_id
        .as_ref()
        .is_some_and(|id| id.is_empty() || id.len() > 128)
        || request.client_id.is_some() != request.sequence.is_some()
    {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Supply a client ID and sequence together.".into(),
        ));
    }
    let source = request.music_source.clone();
    let (revision, snapshot) = {
        let mut current = state.music_pair.read();
        (current.select(request), current.snapshot())
    };
    if let Some(revision) = revision {
        state.music_pair.selected.notify_waiters();
        tokio::spawn(prepare(state, revision, source));
    }
    Ok(Json(snapshot))
}

#[derive(Deserialize)]
pub(super) struct Unload {
    music_source: MusicSource,
}

#[derive(Clone, Copy)]
enum UnloadTarget {
    Ace,
    MiniMax,
    AudioCpp,
    Recipe,
}

fn unload_target(source: &MusicSource) -> Result<UnloadTarget, (StatusCode, Json<ApiError>)> {
    match source {
        MusicSource::Native { engine, .. } if engine == ace::ENGINE_ID => Ok(UnloadTarget::Ace),
        MusicSource::Native { engine, .. } if engine == native_minimax::ENGINE_ID => Ok(UnloadTarget::MiniMax),
        MusicSource::AudioCpp { .. } => Ok(UnloadTarget::AudioCpp),
        MusicSource::Native { engine, .. } if music_recipes::native_engine(engine).is_some() => Ok(UnloadTarget::Recipe),
        _ => Err(api_error(StatusCode::SERVICE_UNAVAILABLE, "This engine does not use the native pair unload endpoint.".into())),
    }
}

fn unload_busy() -> (StatusCode, Json<ApiError>) {
    api_error(StatusCode::CONFLICT, "Finish or cancel active generation, training or engine preparation before unloading.".into())
}

/// Manual unload is separate from selection. Do not interrupt live jobs or
/// training, or stop an external process. Lazy engines have no persistent
/// worker of their own; release the shared idle music cache instead.
pub(super) async fn unload(
    State(state): State<AppState>,
    Json(request): Json<Unload>,
) -> Result<Json<Status>, (StatusCode, Json<ApiError>)> {
    let source = request.music_source;
    let target = unload_target(&source)?;
    let _lease = state.engine_use.try_write().map_err(|_| unload_busy())?;
    if blocking_job(&state).await.is_some() || state.training.active_run().await.is_some() || score_at_work(&state).await {
        return Err(unload_busy());
    }
    let (revision, active) = state.music_pair.read().begin_unload(&source)?;
    let outcome: anyhow::Result<()> = async {
        if !active {
            return Ok(());
        }
        match target {
            UnloadTarget::Ace => state.ace_runtime.stop().await?,
            UnloadTarget::MiniMax => { state.minimax.stop().await; }
            UnloadTarget::AudioCpp => {
                let acpp = state.acpp.clone();
                tokio::task::spawn_blocking(move || acpp.stop_music()).await?;
            }
            UnloadTarget::Recipe => { state.acpp.evict_idle_card_music(); }
        }
        Ok(())
    }.await;
    state.music_pair.read().finish_unload(revision, &source, &outcome);
    outcome.map_err(|error| api_error(StatusCode::SERVICE_UNAVAILABLE, format!("{error:#}")))?;
    Ok(Json(state.music_pair.read().snapshot()))
}

async fn blocking_job(state: &AppState) -> Option<String> {
    state
        .jobs
        .read()
        .await
        .values()
        .filter(|job| {
            matches!(job.status, MusicJobStatus::Queued | MusicJobStatus::Running)
                && !matches!(job.dispatch, MusicJobDispatch::NotConfigured)
        })
        .min_by_key(|job| job.submitted_at)
        .map(|job| job.id.clone())
}

async fn prepare(state: AppState, revision: u64, source: MusicSource) {
    let pair = &state.music_pair;
    let lease = loop {
        if pair.read().status.revision != revision {
            return;
        }
        let job = blocking_job(&state).await;
        if job.is_none()
            && let Ok(lease) = state.engine_use.clone().try_write_owned()
        {
            // Dispatch can acquire the lease or insert an external job between samples.
            if blocking_job(&state).await.is_none() && state.training.active_run().await.is_none() {
                break lease;
            }
        }
        if !pair.update(revision, |status| {
            status.stage = Stage::WaitingForGeneration;
            status.waiting_job_id = job;
        }) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    if !pair.update(revision, |status| {
        status.stage = Stage::CheckingFiles;
        status.waiting_job_id = None;
    }) {
        return;
    }
    let outcome = check_files(&state, &source).await;
    if pair.read().status.revision != revision {
        return;
    }
    let result = match outcome {
        Ok(Preparation::Missing(bytes, code, reason)) => {
            pair.update(revision, |status| {
                status.stage = Stage::NeedsInstall;
                status.missing_bytes = bytes;
                status.error = Some(reason);
                status.error_code = Some(code);
            });
            return;
        }
        Ok(preparation) => {
            start(&state, revision, preparation).await
        }
        Err(error) => Err(error),
    };
    pair.update(revision, |status| match result {
        Ok(load_on_create) => {
            status.stage = Stage::Ready;
            status.active = Some(source);
            status.load_on_create = load_on_create;
        }
        Err(error) => {
            let text = format!("{error:#}");
            status.stage = Stage::Error;
            status.error_code = Some(error_code(&text));
            status.error = Some(text);
        }
    });
    drop(lease);
}

/// The window's code for a pair that could not be prepared: the OpenRouter choices checked here, else what the
/// engine's startup failed on.
fn error_code(text: &str) -> &'static str {
    if text.starts_with("Select an OpenRouter music model") {
        "openrouter_model_missing"
    } else if text.starts_with("Configure the OpenRouter API key") {
        "openrouter_key_missing"
    } else if text.starts_with("Unknown ") {
        "unknown_model"
    } else {
        crate::engine_error_code(text)
    }
}

enum Preparation {
    Missing(Option<u64>, &'static str, String),
    Lazy,
    YuE2(EngineDevicePlan),
    Ace(ace::Launch),
    MiniMax(String),
}

async fn check_files(state: &AppState, source: &MusicSource) -> anyhow::Result<Preparation> {
    let missing = |bytes, code, why: String| Ok(Preparation::Missing(bytes, code, why));
    let root = update_data_root(state);
    match source {
        MusicSource::Local => {
            let target = effective_install_target(state).await;
            let status = state.model_manager.status(target).await;
            if !status.ready {
                return missing(
                    Some(status.download_pending),
                    "yue2_model_set_missing",
                    "Install the selected YuE2 model set.".into(),
                );
            }
            refresh_engine_gpu_cache(state).await.map_err(anyhow::Error::msg)?;
            let plan = engine_device_plan(state).await.map_err(anyhow::Error::msg)?;
            if plan.options.backend == music_engine::yue_server::ComputeBackend::Hip {
                let status = state.engine_hip.status(Ok(plan.options.resolved_hip_card.clone())).await;
                if let Some(reason) = status.reason {
                    anyhow::bail!("{reason}");
                }
                if !status.installed {
                    return missing(
                        Some(status.missing_bytes),
                        "yue2_hip_missing",
                        "Install the YuE2 HIP component in Engine Settings.".into(),
                    );
                }
                return Ok(Preparation::YuE2(plan));
            }
            return Ok(check_yue2_cuda_runtime(plan, |cuda| {
                let assets = state.engine_runtime.missing(cuda);
                (!assets.is_empty()).then(|| {
                    assets
                        .iter()
                        .map(|asset| {
                            asset.bytes.saturating_sub(
                                state.engine_runtime.downloader().partial_bytes(asset),
                            )
                        })
                        .sum()
                })
            }));
        }
        MusicSource::OpenRouter { model } => {
            anyhow::ensure!(
                !model.trim().is_empty(),
                "Select an OpenRouter music model."
            );
            anyhow::ensure!(
                credentials::openrouter_api_key().is_some(),
                "Configure the OpenRouter API key."
            );
        }
        MusicSource::Native { engine, model } if engine == ace::ENGINE_ID => {
            let install = ace::resolve_installation(root);
            let profile = install
                .profiles()?
                .into_iter()
                .find(|profile| profile.id == model)
                .context("Unknown ACE-Step profile")?;
            if !install.engine_installed() || !profile.ready {
                return missing(
                    None,
                    "ace_files_missing",
                    format!(
                        "Install the ACE-Step engine and the missing profile files: {}",
                        profile.missing.join(", ")
                    ),
                );
            }
            return Ok(Preparation::Ace(install.launch(model)?));
        }
        MusicSource::Native { engine, model } if engine == native_minimax::ENGINE_ID => {
            let install = native_minimax::Runtime::resolve_installation(root);
            let profile = install
                .profiles()?
                .into_iter()
                .find(|profile| profile.profile.id == model)
                .context("Unknown MiniMax profile")?;
            if !install.engine_installed() || !profile.ready {
                return missing(
                    None,
                    "minimax_files_missing",
                    format!(
                        "Install the MiniMax engine and the missing profile files: {}",
                        profile.missing.join(", ")
                    ),
                );
            }
            return Ok(Preparation::MiniMax(model.clone()));
        }
        MusicSource::Native { engine, model } if matches!(engine.as_str(), music_recipes::ACEMUSIC | music_recipes::BRIDGE) => {
            let profiles = music_recipes::profiles(state, music_recipes::native_engine(engine).context("Unknown engine")?).await;
            return catalogue_result(&Value::Array(profiles), model);
        }
        MusicSource::Native { engine, model } if engine == hotstep_cover::ENGINE => {
            let Json(catalogue) = hotstep_cover::profiles(State(state.clone())).await;
            return catalogue_result(&catalogue["profiles"], model);
        }
        MusicSource::AudioCpp { model } => {
            let Json(catalogue) = audio_cpp_music::models(State(state.clone())).await;
            return catalogue_result(&catalogue["models"], model);
        }
        MusicSource::Signed { .. } => {
            return missing(None, "signed_package_gone", crate::SIGNED_PACKAGES_GONE.into());
        }
        MusicSource::Native { engine, .. } => {
            anyhow::bail!("Unknown native music engine {engine}.")
        }
    }
    Ok(Preparation::Lazy)
}

fn check_yue2_cuda_runtime(
    plan: EngineDevicePlan,
    missing_bytes: impl FnOnce(Option<hardware::CudaBuild>) -> Option<u64>,
) -> Preparation {
    match missing_bytes(plan.runtime_cuda()) {
        Some(bytes) => Preparation::Missing(
            Some(bytes),
            "yue2_runtime_missing",
            "Install the missing YuE2 runtime libraries.".into(),
        ),
        None => Preparation::YuE2(plan),
    }
}

fn check_catalogue<'a>(catalogue: &'a Value, model: &str) -> anyhow::Result<&'a Value> {
    catalogue
        .as_array()
        .and_then(|entries| entries.iter().find(|row| row["id"] == model))
        .context("Unknown music model")
}

fn catalogue_result(catalogue: &Value, model: &str) -> anyhow::Result<Preparation> {
    let item = check_catalogue(catalogue, model)?;
    if item["ready"] == true {
        return Ok(Preparation::Lazy);
    }
    Ok(Preparation::Missing(
        item["missing_bytes"].as_u64(),
        "model_files_missing",
        "Install the engine and model files for this choice.".into(),
    ))
}

async fn start(state: &AppState, revision: u64, preparation: Preparation) -> anyhow::Result<bool> {
    let pair = &state.music_pair;
    let stage = |next| {
        pair.update(revision, |status| {
            status.stage = next;
            if next == Stage::Unloading {
                status.active = None;
            }
        })
    };
    match preparation {
        Preparation::Lazy => Ok(true),
        Preparation::YuE2(plan) => {
            anyhow::ensure!(!engine_is_paused(state), ENGINE_PAUSED_MESSAGE);
            let selected = state
                .engine
                .lock()
                .await
                .as_ref()
                .map(|engine| engine.config().models.clone());
            if state.music_server.health().await {
                if let Some(files) = selected.as_ref() {
                    if selection_matches_files(state, files).await.unwrap_or(false) {
                        return Ok(true);
                    }
                }
            }
            if state.ace_runtime.health().await {
                if !stage(Stage::Unloading) {
                    return Ok(true);
                }
                state.ace_runtime.stop().await?;
            }
            if state.minimax.healthy().await {
                if !stage(Stage::Unloading) {
                    return Ok(true);
                }
                state.minimax.stop().await;
            }
            start_engine_again_with_runtime(state, plan, Some(&stage), false)
                .await
                .map(|()| true)
                .map_err(anyhow::Error::msg)
        }
        Preparation::Ace(launch) => {
            if state.minimax.healthy().await {
                if !stage(Stage::Unloading) {
                    return Ok(true);
                }
                state.minimax.stop().await;
            }
            evict_kept_models(state, "before preparing an ACE-Step pair").await;
            if stage(Stage::StartingEngine) {
                tokio::select! {
                    biased;
                    _ = pair.superseded(revision) => return Ok(true),
                    result = state.ace_runtime.start(launch) => { result?; }
                }
            }
            Ok(true)
        }
        Preparation::MiniMax(profile) => {
            if state.ace_runtime.health().await {
                if !stage(Stage::Unloading) {
                    return Ok(true);
                }
                state.ace_runtime.stop().await?;
            }
            evict_kept_models(state, "before preparing a MiniMax pair").await;
            if stage(Stage::StartingEngine) {
                tokio::select! {
                    biased;
                    _ = pair.superseded(revision) => return Ok(true),
                    result = state.minimax.start(&profile, update_data_root(state)) => { result?; }
                }
            }
            Ok(true)
        }
        Preparation::Missing(..) => unreachable!("Missing files are handled before startup"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unload_guards_the_active_pair_and_preserves_a_newer_selection() {
        let source = |model: &str| MusicSource::Native { engine: ace::ENGINE_ID.into(), model: model.into() };
        let (a, b) = (source("a"), source("b"));
        let mut current = Current {
            status: Status { revision: 3, requested: Some(a.clone()), active: Some(a.clone()),
                stage: Stage::Ready, ..Status::default() },
            ..Current::default()
        };
        let before = serde_json::to_value(&current.status).unwrap();
        assert_eq!(unload_target(&MusicSource::Local).err().unwrap().0, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(current.begin_unload(&b).unwrap_err().0, StatusCode::CONFLICT);
        assert_eq!(serde_json::to_value(&current.status).unwrap(), before);

        let (unloading_a, stop) = current.begin_unload(&a).unwrap();
        assert!(stop);
        assert_eq!(current.begin_unload(&a).unwrap_err().0, StatusCode::CONFLICT);
        let loading_b = current.select_at(Select { music_source: b.clone(), client_id: None, sequence: None }, 1).unwrap();
        current.finish_unload(unloading_a, &a, &Ok(()));
        assert_eq!(current.status.revision, loading_b);
        assert!(current.status.stage == Stage::CheckingFiles);
        assert!(current.status.requested.as_ref() == Some(&b));
        assert!(current.status.active.is_none());
        assert!(!current.status.manually_unloaded);
    }

    #[test]
    fn unloading_the_matching_or_absent_pair_keeps_manual_unload_semantics() {
        let source = MusicSource::AudioCpp { model: "a".into() };
        for was_active in [true, false] {
            let mut current = Current::default();
            current.status.active = was_active.then(|| source.clone());
            let (revision, stop) = current.begin_unload(&source).unwrap();
            assert_eq!(stop, was_active, "a missing pair has no process to stop");
            current.finish_unload(revision, &source, &Ok(()));
            assert!(current.status.stage == Stage::Idle);
            assert!(current.status.active.is_none());
            assert!(current.status.requested.as_ref() == Some(&source));
            assert!(current.status.manually_unloaded);
        }
        let mut current = Current::default();
        current.status.active = Some(source.clone());
        let (revision, _) = current.begin_unload(&source).unwrap();
        current.finish_unload(revision, &source, &Err(anyhow::anyhow!("worker did not stop")));
        assert!(current.status.stage == Stage::Error);
        assert!(current.status.active.as_ref() == Some(&source));
        assert!(!current.status.manually_unloaded);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn music_pair_checks_cuda_libraries_for_the_launch_gpu() {
        use hardware::CudaBuild::Cuda12;
        use hardware::GpuChoice;
        use music_engine::yue_server::ComputeBackend::Cuda;

        let card = |index, uuid: &str| hardware::NvidiaCard { index, uuid: uuid.into(), name: "NVIDIA".into(), memory_gb: 8.0 };
        let ampere = card(0, "GPU-00000000-0000-0000-0000-000000000001");
        let pascal = card(1, "GPU-00000000-0000-0000-0000-000000000002");
        let options = resolve_engine_device(Cuda, Some(GpuChoice::Uuid(pascal.uuid.clone())),
            &Ok(vec![ampere, pascal.clone()]), &Ok(Vec::new()), |selected, _| {
                assert_eq!(selected, Some(pascal.uuid.as_str()));
                Ok(format!("{}, 6.1, 581.29, 8192, 6144", pascal.uuid))
            }).unwrap();
        let plan = EngineDevicePlan {
            chain: options.device_chain(&[]),
            options,
        };

        assert!(matches!(
            check_yue2_cuda_runtime(plan.clone(), |cuda| {
                assert_eq!(cuda, Some(Cuda12));
                None
            }),
            Preparation::YuE2(ready_plan) if ready_plan == plan
        ));
        assert!(matches!(
            check_yue2_cuda_runtime(plan, |cuda| (cuda == Some(Cuda12)).then_some(512)),
            Preparation::Missing(Some(512), "yue2_runtime_missing", _)
        ));
    }

    #[test]
    fn ace_health_belongs_only_to_the_probed_pair_and_service() {
        let original = Status {
            instance_id: "one".into(), revision: 3, stage: Stage::Ready,
            active: Some(MusicSource::Native { engine: ace::ENGINE_ID.into(), model: "a".into() }),
            ..Status::default()
        };
        assert_eq!(with_ace_health(original.clone(), &original, false).ace_reachable, Some(false));
        assert_eq!(with_ace_health(original.clone(), &original, true).ace_reachable, Some(true));
        for changed in [
            Status { instance_id: "two".into(), ..original.clone() },
            Status { revision: 4, ..original.clone() },
            Status { stage: Stage::Unloading, ..original.clone() },
            Status { active: Some(MusicSource::Local), ..original.clone() },
        ] {
            assert_eq!(with_ace_health(changed, &original, true).ace_reachable, None);
        }
    }

    #[test]
    fn same_profile_rechecks_files_after_a_catalogue_upgrade() {
        let request = || Select { music_source: MusicSource::Native { engine: "acemusic-cpp".into(), model: "same-id".into() }, client_id: None, sequence: None };
        let mut current = Current::default();
        assert_eq!(current.select_at(request(), 20), Some(1));
        current.status.active = current.status.requested.clone();
        current.status.stage = Stage::Ready;
        assert_eq!(current.select_at(request(), 20), None);
        assert_eq!(current.select_at(request(), 21), Some(2));
        assert!(current.status.stage == Stage::CheckingFiles);
    }

    #[test]
    fn explicit_load_rearms_an_unloaded_pair() {
        let source = MusicSource::AudioCpp { model: "ace_music_flash".into() };
        let mut current = Current::default();
        current.status.requested = Some(source.clone());
        current.status.manually_unloaded = true;
        assert!(current.select(Select { music_source: source, client_id: None, sequence: None }).is_some());
        assert!(!current.status.manually_unloaded);
        assert!(current.status.stage == Stage::CheckingFiles);
    }

    /// Every code the window can be sent: from a pair that could not be prepared or an engine that did not start.
    const CODES: [&str; 27] = [
        "engine_spawn_missing", "engine_spawn_denied", "engine_spawn_invalid", "engine_spawn_os",
        "engine_no_answer", "engine_start_stalled", "engine_start_cap", "cuda_backend_missing", "runtime_libraries_failed", "device_missing", "cuda_unsupported",
        "engine_port_busy", "engine_runtime_missing", "model_set_not_selected", "chosen_card_missing", "engine_exited",
        "engine_failed", "yue2_model_set_missing", "yue2_hip_missing", "yue2_runtime_missing", "ace_files_missing",
        "minimax_files_missing", "model_files_missing", "signed_package_gone", "openrouter_model_missing",
        "openrouter_key_missing", "unknown_model",
    ];

    #[test]
    fn every_code_has_a_translation_in_every_language() {
        let dictionary = include_str!("../../../app/i18n/engineErrors.ts");
        let missing: Vec<_> = CODES
            .iter()
            .filter_map(|code| {
                let found = dictionary.matches(&format!("\n  {code}:")).count();
                (found != 9).then(|| format!("{code}: {found} of 9"))
            })
            .collect();
        assert!(missing.is_empty(), "without a translation: {missing:?}");
    }

    #[test]
    fn startup_failures_and_pair_checks_get_codes_the_window_knows() {
        for (_, _, code) in crate::ENGINE_FAILURES {
            assert!(CODES.contains(&code), "{code}");
        }
        for (reason, code) in [
            ("not found", "engine_spawn_missing"),
            ("permission denied", "engine_spawn_denied"),
            ("invalid executable", "engine_spawn_invalid"),
            ("OS refused", "engine_spawn_os"),
        ] {
            assert!(CODES.contains(&code));
            let direct = format!("start yue-server: {reason}");
            assert_eq!(super::error_code(&direct), code);
            let wrapped = format!("the local engine did not start: {direct} (OS error 5)");
            assert_eq!(super::error_code(&wrapped), code);
            let chain = anyhow::anyhow!(r"C:\Private\Configure the OpenRouter API key").context(wrapped);
            assert_eq!(super::error_code(&format!("{chain:#}")), code);
        }
        let cases = [
            (r"start yue-server C:\Private\yue-server.exe", "engine_failed"),
            ("FATAL: start yue-server: not found", "engine_failed"),
            ("did not pass GET /health; last line: start yue-server: OS refused", "engine_no_answer"),
            ("yue-server exited during startup with status exit code: 3; start yue-server: not found", "engine_exited"),
            ("the local engine runtime was not found: yue-server.exe was not found below D:\\x", "engine_runtime_missing"),
            ("the local engine runtime was not found: the engine's CUDA backend C:\\x\\ggml-cuda.dll is missing", "cuda_backend_missing"),
            ("yue-server exited during startup with status exit code: 3", "engine_exited"),
            ("Install the missing libraries for this YuE2 device first.", "yue2_runtime_missing"),
            ("Select an OpenRouter music model.", "openrouter_model_missing"),
            ("Configure the OpenRouter API key.", "openrouter_key_missing"),
            ("Unknown ACE-Step profile", "unknown_model"),
            ("something nobody foresaw", "engine_failed"),
        ];
        for (text, code) in cases {
            assert_eq!(super::error_code(text), code, "{text}");
        }
    }
}
