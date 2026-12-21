use super::*;
use acpp_server::{Mode, ModelEntry};
use base64::{Engine as Base64Engine, engine::general_purpose::STANDARD};

const MAX_SCORE_BYTES: usize = 32768;
const MAX_FRAMES: usize = 15000;
const MAX_CODES_BYTES: usize = 128 * 1024;

#[derive(Default)]
struct CancelOnDrop {
    stop: Arc<AtomicBool>,
    running: Arc<std::sync::Mutex<()>>,
}

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // The caller owns engine_use. Do not let it drop until music_task has reaped its server.
        if self.running.try_lock().is_ok() {
            return;
        }
        let wait = || drop(self.running.lock().unwrap_or_else(std::sync::PoisonError::into_inner));
        if tokio::runtime::Handle::try_current().is_ok_and(|handle|
            handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
        {
            tokio::task::block_in_place(wait);
        } else {
            wait();
        }
    }
}

async fn run_offline<T: Send + 'static>(
    work: impl FnOnce(&AtomicBool) -> Result<T, (StatusCode, Json<ApiError>)> + Send + 'static,
) -> Result<T, (StatusCode, Json<ApiError>)> {
    let cancel = CancelOnDrop::default();
    let stop = cancel.stop.clone();
    let running = cancel.running.clone();
    tokio::task::spawn_blocking(move || {
        // A queued task may start after the request and its lease are already gone.
        let _active = running.lock().expect("private composition lock");
        if stop.load(Ordering::SeqCst) {
            return Err(api_error(StatusCode::REQUEST_TIMEOUT, "Composition cancelled.".into()));
        }
        work(&stop)
    }).await.map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Composition task failed.".into()))?
}

fn check_installation(
    dl: &Downloader,
    exe: &FsPath,
    assets: &[&Asset],
    stop: &AtomicBool,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    if !exe.is_file() || !assets.iter().all(|asset| !stop.load(Ordering::SeqCst) && dl.is_installed(asset)) {
        return Err(api_error(StatusCode::SERVICE_UNAVAILABLE,
            "Install or repair the selected ACE Music package.".into()));
    }
    Ok(())
}

fn run_installed(
    dl: &Downloader,
    exe: &FsPath,
    assets: &[&Asset],
    stop: &AtomicBool,
    keep: bool,
    idle: &std::sync::Mutex<Option<Instant>>,
    task: impl FnOnce() -> anyhow::Result<Value>,
) -> Result<Value, (StatusCode, Json<ApiError>)> {
    // The package can change while the other engines are unloading.
    check_installation(dl, exe, assets, stop)?;
    let result = task();
    if keep {
        *idle.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(Instant::now());
    }
    result.map_err(|_| api_error(StatusCode::BAD_GATEWAY, "ACE Music composition failed.".into()))
}

fn prepare(
    profile: &Profile,
    request: &mut CreateMusicJobRequest,
    stop_after: &str,
    dl: &Downloader,
    build: Build,
) -> Result<(Plan, jobs::Payload), (StatusCode, Json<ApiError>)> {
    let invalid = |message: &str| api_error(StatusCode::BAD_REQUEST, message.into());
    let unavailable = |message: &str| api_error(StatusCode::SERVICE_UNAVAILABLE, message.into());
    if profile.engine != audio_cpp_music::ENGINE || profile.recipe.family != "ace_music"
        || profile.recipe.route != "ace_music" || !profile.recipe.acpp_flash_score_v1
    {
        return Err(invalid("Select an audio.cpp ACE Music Flash profile."));
    }
    if !matches!(stop_after, "abc" | "semantic") {
        return Err(invalid("Expected stop_after to be abc or semantic."));
    }
    if !request.parameters.get("stream").is_some_and(|value| value == false) {
        return Err(invalid("Set stream to false to compose without audio."));
    }
    if stop_after == "abc" && (request.abc.as_deref().is_some_and(|abc| !abc.trim().is_empty())
        || !request.parameters.get("generate_score").is_some_and(|value| value == true))
    {
        return Err(invalid("Enable generate_score and omit the input score to compose ABC."));
    }

    let mut plan = profile.resolve(dl, build)
        .map_err(|_| unavailable("No compatible ACE Music runtime."))?;
    if plan.exe.is_none() {
        return Err(unavailable("Missing ACE Music runtime."));
    }
    // Apply device defaults to a private recipe from the same catalogue snapshot.
    let mut local;
    let profile = if let Some((free, total)) = recipe_memory(plan.build) {
        let raw = profile.set.recipe.as_ref().ok_or_else(|| unavailable("Missing ACE Music recipe."))?;
        local = Profile {
            engine: profile.engine,
            set: profile.set.clone(),
            recipe: Recipe::decode(profile.engine, &profile.set, raw)
                .map_err(|_| unavailable("Invalid ACE Music recipe."))?,
            snapshot: profile.snapshot.clone(),
        };
        local.apply_memory_defaults(plan.build, free.unwrap_or(total));
        &local
    } else {
        profile
    };
    let mut payload = profile.payload(request, &plan)
        .map_err(|_| invalid("Invalid ACE Music composition settings."))?;
    if payload.stream || (stop_after == "abc" && payload.body["options"]["generate_score"] != true) {
        return Err(invalid("Incompatible ACE Music composition settings."));
    }
    payload.body["options"]["stop_after"] = json!(stop_after);
    if stop_after == "semantic" {
        payload.body["options"]["export_semantic"] = json!(true);
    }
    profile.prepare_render_assets(dl, &mut plan, payload.hissy_strength)
        .map_err(|_| unavailable("Install or repair the selected processing models."))?;
    profile.prepare_hoppou_v3(dl, &mut plan, &mut payload)
        .map_err(|_| unavailable("Install or repair the HoppouAI v3 Flash package."))?;
    Ok((plan, payload))
}

pub(super) async fn compose(
    state: &AppState,
    profile: &Profile,
    mut request: CreateMusicJobRequest,
    stop_after: &str,
) -> Result<Value, (StatusCode, Json<ApiError>)> {
    let unavailable = |message: &str| api_error(StatusCode::SERVICE_UNAVAILABLE, message.into());
    let build = audio_cpp_music::engine_build(state).await
        .map_err(|_| unavailable("No compatible audio.cpp device."))?;
    let dl = profile.downloader(state).clone();
    let (plan, payload) = prepare(profile, &mut request, stop_after, &dl, build)?;
    let exe = plan.exe.clone().ok_or_else(|| unavailable("Missing ACE Music runtime."))?;
    if !state.engine_runtime.missing(plan.shared_cuda).is_empty() {
        return Err(unavailable("Install the selected GPU runtime before composing."));
    }
    let mut session = payload.session;
    for (role, path) in &plan.paths {
        if role != &profile.recipe.primary {
            session.insert(role.clone(), json!(path));
        }
    }
    let entry = ModelEntry {
        id: profile.set.id.clone(),
        family: profile.recipe.route.clone(),
        path: plan.primary.clone(),
        task: "gen".into(),
        mode: Mode::Offline,
        session_options: session,
        load_options: Default::default(),
        default_request_options: Default::default(),
        busy_timeout_ms: None,
        output_rate: None,
    };

    let assets = plan.assets.clone();
    let (dl, exe, assets) = run_offline(move |stop| {
        check_installation(&dl, &exe, &assets, stop)?;
        Ok((dl, exe, assets))
    }).await?;
    state.ace_runtime.stop().await
        .map_err(|_| api_error(StatusCode::CONFLICT, "ACE-Step is busy.".into()))?;
    state.minimax.stop().await;
    evict_native_kept_models(state, "before ACE Music composition").await;
    let keep = models_kept(state).await;
    let idle = state.engine_idle_since.clone();
    let acpp = state.acpp.clone();
    let reply = run_offline(move |stop| {
        run_installed(&dl, &exe, &assets, stop, keep, &idle, || {
            acpp.music_task(build, entry, payload.body, stop, cached_engine_gpu, keep, || {}, Some((&exe, None)))
        })
    }).await?;
    artifacts(&reply, stop_after, profile, &plan, request)
        .map_err(|_| api_error(StatusCode::BAD_GATEWAY, "Invalid ACE Music composition result.".into()))
}

fn decode(artifact: &Value, mime: &str, max_bytes: usize) -> anyhow::Result<String> {
    ensure!(artifact["kind"] == "custom" && artifact["meta"]["mime"] == mime, "Unexpected artifact type");
    let payload = artifact["payload"].as_str().context("Missing artifact payload")?;
    ensure!(payload.len() <= max_bytes.div_ceil(3) * 4
        && payload.trim_end_matches('=').len() <= (max_bytes * 4).div_ceil(3), "Oversized artifact");
    Ok(String::from_utf8(STANDARD.decode(payload)?)?)
}

fn contains_local_path(abc: &str) -> bool {
    // Inspect the original text, including comments and fields ignored by the ABC parser.
    if abc.contains(r"\\") || abc.as_bytes().windows(3).any(|part|
        part[0].is_ascii_alphabetic() && part[1] == b':' && part[2] == b'\\')
    {
        return true;
    }
    abc.match_indices('/').any(|(index, _)| {
        let mut before = abc[..index].chars().rev();
        let boundary = match before.next() {
            None => true,
            Some(':' | '=' | '%' | '"' | '(' | '[' | '<' | ';') => true,
            Some('{') => {
                // A slash opens an acciaccatura only when the whole group contains grace notes.
                let mut has_note = false;
                for symbol in abc[index + 1..].chars() {
                    match symbol {
                        'A'..='G' | 'a'..='g' => has_note = true,
                        '^' | '_' | '=' | ' ' | '\t' => {}
                        ',' | '\'' | '/' | '0'..='9' if has_note => {}
                        '}' if has_note => return false,
                        _ => break,
                    }
                }
                true
            }
            // Apostrophes and commas also mark octave changes before a note duration.
            Some('\'' | ',') => !matches!(before.next(), Some('A'..='G' | 'a'..='g' | '\'' | ',')),
            Some(ch) => ch.is_whitespace(),
        };
        if !boundary {
            return false;
        }
        let tail = abc[index + 1..].trim_start_matches('/');
        let token = tail.split_whitespace().next();
        !tail.starts_with(char::is_whitespace) && token.is_some_and(|word|
            !word.bytes().all(|byte| byte.is_ascii_digit()))
    })
}

fn artifacts(
    reply: &Value,
    stop_after: &str,
    profile: &Profile,
    plan: &Plan,
    mut request: CreateMusicJobRequest,
) -> anyhow::Result<Value> {
    let entries = reply["artifacts"].as_array().context("Missing artifacts")?;
    let mut result = json!({});
    for artifact in entries {
        match artifact["id"].as_str() {
            Some("score") => {
                ensure!(result.get("abc").is_none(), "Duplicate score");
                ensure!(artifact["meta"]["format"] == "abc", "Unexpected score format");
                let abc = decode(artifact, "text/vnd.abc", MAX_SCORE_BYTES)?;
                ensure!(!abc.trim().is_empty(), "Empty score");
                ensure!(!contains_local_path(&abc), "Local path in score");
                // Apply the same Flash ABC grammar and marker checks as a manual score.
                request.abc = Some(abc.clone());
                profile.payload(&mut request, plan)?;
                result["abc"] = Value::String(abc);
            }
            Some("semantic") if stop_after == "semantic" => {
                ensure!(result.get("semantic_codes").is_none(), "Duplicate semantic codes");
                let frames = artifact["meta"]["frames"].as_str().context("Missing frames")?;
                ensure!(frames.bytes().all(|b| b.is_ascii_digit()), "Invalid frame count");
                let count = frames.parse::<usize>()?;
                ensure!((1..=MAX_FRAMES).contains(&count), "Invalid frame count");
                let data = decode(artifact, "application/vnd.ace-music.semantic+json", MAX_CODES_BYTES)?;
                let codes: Vec<u16> = serde_json::from_str(&data)?;
                ensure!(codes.len() == count && codes.iter().all(|&code| code <= 32767), "Invalid semantic codes");
                let csv = codes.iter().map(u16::to_string).collect::<Vec<_>>().join(",");
                result["semantic_codes"] = Value::String(csv);
            }
            _ => {}
        }
    }
    let required = if stop_after == "abc" { "abc" } else { "semantic_codes" };
    ensure!(result.get(required).is_some(), "Missing requested artifact");
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ABC: &str = "X:1\nT:Этюд\nK:C\nCDEF|";

    fn profile() -> Profile {
        let engine = audio_cpp_music::ENGINE;
        let mut table: Value = serde_json::from_str(include_str!(
            "../../../../distribution/components-src/ace-music.json"
        )).unwrap();
        let extras: Value = serde_json::from_str(include_str!(
            "../../../../distribution/components-src/flash-extras.json"
        )).unwrap();
        table["files"].as_object_mut().unwrap().extend(extras["files"].as_object().unwrap().clone());
        let snapshot = components::ModelSets::fixture(engine, table);
        let set = snapshot.sets().unwrap()[0].clone();
        let recipe = Recipe::decode(engine, &set, set.recipe.as_ref().unwrap()).unwrap();
        Profile { engine, set, recipe, snapshot }
    }

    fn request() -> CreateMusicJobRequest {
        serde_json::from_value(json!({
            "style":" Jazz ", "lyrics":" Hello ", "seed":42, "duration_seconds":120,
            "parameters":{"stream":false, "generate_score":true}
        })).unwrap()
    }

    #[test]
    fn installation_requires_runtime_file_and_every_asset_before_unload_and_at_launch() {
        let dir = tempfile::tempdir().unwrap();
        let dl = Downloader::new(dir.path().to_owned());
        let build = if cfg!(target_os = "macos") { Build::Metal } else { Build::Cpu };
        let plan = profile().resolve(&dl, build).unwrap();
        let model = Asset {
            id: "compose-test-model", relative_path: "model.bin", bytes: 1, url: "fixture:model",
            ..*plan.assets[0]
        };
        let extra = Asset {
            id: "compose-test-extra", relative_path: "extra.bin", url: "fixture:extra", ..model
        };
        let stop = AtomicBool::new(false);
        let exe = plan.exe.unwrap();
        let check = |path: &FsPath| check_installation(&dl, path, &[&model, &extra], &stop);
        let unavailable = |path: &FsPath| {
            let (status, Json(error)) = check(path).unwrap_err();
            assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
            let message = serde_json::to_string(&error).unwrap();
            assert!(!message.contains(dir.path().file_name().unwrap().to_str().unwrap()));
            assert!(!message.contains("extra.bin"));
        };
        std::fs::write(dl.path_of(&model), b"m").unwrap();
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::write(&exe, b"runtime").unwrap();
        unavailable(&exe);
        let idle = std::sync::Mutex::new(None);
        let launch = |keep| run_installed(&dl, &exe, &[&model, &extra], &stop, keep, &idle, || {
            assert!(idle.lock().unwrap().is_none());
            Ok(Value::Null)
        });
        assert!(matches!(launch(true), Err((StatusCode::SERVICE_UNAVAILABLE, _))));
        assert!(idle.lock().unwrap().is_none());
        std::fs::write(dl.path_of(&extra), b"a").unwrap();
        unavailable(dir.path());
        assert!(check(&exe).is_ok());
        assert!(launch(false).is_ok());
        assert!(idle.lock().unwrap().is_none());
        assert!(launch(true).is_ok());
        assert!(idle.lock().unwrap().is_some());
        std::fs::remove_file(dl.path_of(&model)).unwrap();
        unavailable(&exe);
        std::fs::write(dl.path_of(&model), b"m").unwrap();
        std::fs::remove_file(&exe).unwrap();
        unavailable(&exe);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn disconnect_holds_callers_lease_until_offline_cleanup_finishes() {
        let engine_use = Arc::new(tokio::sync::RwLock::new(()));
        let engine = engine_use.clone();
        let idle = Arc::new(std::sync::Mutex::new(None));
        let task_idle = idle.clone();
        let dir = tempfile::tempdir().unwrap();
        let dl = Downloader::new(dir.path().to_owned());
        let exe = dir.path().join("runtime");
        std::fs::write(&exe, b"runtime").unwrap();
        let (started, ready) = tokio::sync::oneshot::channel();
        let (stopping, cleanup) = tokio::sync::oneshot::channel();
        let (release, finish) = std::sync::mpsc::channel();
        let timeout = Duration::from_secs(5);
        let handler = tokio::spawn(async move {
            let _lease = engine.try_write_owned().unwrap();
            run_offline(move |stop| {
                run_installed(&dl, &exe, &[], stop, true, &task_idle, || {
                    started.send(()).unwrap();
                    let deadline = Instant::now() + timeout;
                    while !stop.load(Ordering::SeqCst) {
                        assert!(Instant::now() < deadline, "Missing cancellation");
                        std::thread::sleep(Duration::from_millis(1));
                    }
                    stopping.send(()).unwrap();
                    finish.recv_timeout(timeout).unwrap();
                    anyhow::bail!("Stopped.")
                })
            }).await
        });
        tokio::time::timeout(timeout, ready).await.unwrap().unwrap();
        handler.abort();
        tokio::time::timeout(timeout, cleanup).await.unwrap().unwrap();
        assert!(engine_use.try_write().is_err());
        assert!(idle.lock().unwrap().is_none());
        release.send(()).unwrap();
        assert!(matches!(handler.await, Err(error) if error.is_cancelled()));
        assert!(idle.lock().unwrap().is_some());
        assert!(engine_use.try_write().is_ok());
    }

    #[test]
    fn offline_request_preserves_recipe_session_and_manual_score_for_codes() {
        let profile = profile();
        let dir = tempfile::tempdir().unwrap();
        let dl = Downloader::new(dir.path().to_owned());
        let build = if cfg!(target_os = "macos") { Build::Metal } else { Build::Cpu };
        let original = profile.resolve(&dl, build).unwrap();
        let mut codes_only = request();
        codes_only.parameters.insert("generate_score".into(), json!(false));
        let (_, codes) = prepare(&profile, &mut codes_only, "semantic", &dl, build)
            .unwrap_or_else(|(status, _)| panic!("Unexpected status {status}"));
        assert_eq!(codes.body["options"]["generate_score"], false);
        assert_eq!(codes.body["options"]["export_semantic"], true);
        assert!(codes.body["options"].get("abc").is_none());
        for stage in ["abc", "semantic"] {
            let mut input = request();
            input.parameters.insert("hoppou_v3_scale".into(), json!(0.75));
            input.parameters.insert("stage_release".into(), json!(true));
            if stage == "semantic" {
                input.abc = Some(ABC.into());
            }
            let (plan, payload) = prepare(&profile, &mut input, stage, &dl, build)
                .unwrap_or_else(|(status, _)| panic!("Unexpected status {status}"));
            assert!(plan.exe.is_some() && plan.exe == original.exe);
            assert_eq!(plan.assets.len(), original.assets.len() + 2);
            assert_eq!(payload.session["lora"], json!(dl.path_of(plan.assets[original.assets.len()])));
            assert_eq!(payload.session["lora_scale"], 0.75);
            assert_eq!(payload.session["stage_release"], true);
            assert!(!payload.stream);
            assert_eq!(payload.body["text"], "Jazz");
            assert_eq!(payload.body["seed"], 42);
            let options = &payload.body["options"];
            assert_eq!(options["lyrics"], "Hello");
            assert_eq!(options["generate_score"], true);
            assert_eq!(options["stop_after"], stage);
            assert_eq!(options.get("abc").and_then(Value::as_str), input.abc.as_deref());
            assert_eq!(options.get("export_semantic"), (stage == "semantic").then_some(&Value::Bool(true)));
            for key in ["stream", "lora", "hoppou_v3_scale", "stage_release"] {
                assert!(options.get(key).is_none());
            }
            assert!(!input.parameters.contains_key("stop_after"));
            assert!(!input.parameters.contains_key("export_semantic"));
        }
    }

    #[test]
    fn composition_rejects_implicit_or_streamed_audio_and_wrong_profile() {
        let mut selected = profile();
        let dir = tempfile::tempdir().unwrap();
        let dl = Downloader::new(dir.path().to_owned());
        let build = if cfg!(target_os = "macos") { Build::Metal } else { Build::Cpu };
        let rejected = |profile: &Profile, mut input, stage: &str| {
            assert!(matches!(prepare(profile, &mut input, stage, &dl, build),
                Err((StatusCode::BAD_REQUEST, _))));
        };
        for stage in ["", "ABC", "semantic ", "audio"] {
            rejected(&selected, request(), stage);
        }
        for value in [None, Some(json!(true)), Some(json!("false")), Some(json!(null))] {
            let mut input = request();
            input.parameters.remove("stream");
            if let Some(value) = value {
                input.parameters.insert("stream".into(), value);
            }
            rejected(&selected, input, "semantic");
        }
        let mut input = request();
        input.abc = Some(ABC.into());
        rejected(&selected, input, "abc");
        let mut input = request();
        input.parameters.insert("generate_score".into(), json!(false));
        rejected(&selected, input, "abc");
        for key in ["stop_after", "export_semantic", "lora"] {
            let mut input = request();
            input.parameters.insert(key.into(), json!("injected"));
            rejected(&selected, input, "semantic");
        }
        selected.engine = ACEMUSIC;
        rejected(&selected, request(), "abc");
        selected.engine = audio_cpp_music::ENGINE;
        selected.recipe.route = "other".into();
        rejected(&selected, request(), "semantic");
        selected.recipe.route = "ace_music".into();
        selected.recipe.family = "other".into();
        rejected(&selected, request(), "abc");
        selected.recipe.family = "ace_music".into();
        selected.recipe.acpp_flash_score_v1 = false;
        rejected(&selected, request(), "semantic");
    }

    fn score() -> Value {
        json!({"id":"score", "kind":"custom", "payload":STANDARD.encode(ABC),
            "meta":{"mime":"text/vnd.abc", "format":"abc"}})
    }

    fn semantic(data: &str, frames: &str) -> Value {
        json!({"id":"semantic", "kind":"custom", "payload":STANDARD.encode(data),
            "meta":{"mime":"application/vnd.ace-music.semantic+json", "frames":frames}})
    }

    fn artifact_parser() -> impl Fn(&Value, &str) -> anyhow::Result<Value> {
        let profile = profile();
        let dir = tempfile::tempdir().unwrap();
        let dl = Downloader::new(dir.path().to_owned());
        let build = if cfg!(target_os = "macos") { Build::Metal } else { Build::Cpu };
        let plan = profile.resolve(&dl, build).unwrap();
        move |reply, stage| artifacts(reply, stage, &profile, &plan, request())
    }

    #[test]
    fn returns_only_requested_artifacts_without_audio() {
        let artifacts = artifact_parser();
        let other = json!({"id":"trace","kind":"custom","payload":"private","meta":{"path":"private"}});
        let codes = semantic("[0, 42, 32767]", "3");
        let both = json!({"artifacts":[other, codes, score()], "path":"private"});
        assert_eq!(artifacts(&both, "semantic").unwrap(), json!({"abc":ABC,"semantic_codes":"0,42,32767"}));
        assert_eq!(artifacts(&both, "abc").unwrap(), json!({"abc":ABC}));
        let only_score = json!({"artifacts":[score()]});
        let only_codes = json!({"artifacts":[codes]});
        assert_eq!(artifacts(&only_score, "abc").unwrap(), json!({"abc":ABC}));
        assert_eq!(artifacts(&only_codes, "semantic").unwrap(), json!({"semantic_codes":"0,42,32767"}));
        assert!(artifacts(&only_score, "semantic").is_err());
        assert!(artifacts(&only_codes, "abc").is_err());
        assert!(artifacts(&json!({"artifacts":[score(), score(), codes]}), "semantic").is_err());
        assert!(artifacts(&json!({"artifacts":[codes, codes]}), "semantic").is_err());
        assert!(artifacts(&json!({"artifacts":[score(), score()]}), "abc").is_err());
    }

    #[test]
    fn rejects_non_abc_even_with_valid_score_metadata_and_semantic_codes() {
        let artifacts = artifact_parser();
        for content in [
            r"C:\models\private.gguf", "/home/user/private", "[0,1,2]", "CDEF|", "K:C\nCDEF",
            "K:C\n% CDEF|", "K:C\n\"Am\"|", "K:C\n[Q:A]|", "K:C\nA|\0", "K:C\nA|<|end|>",
        ] {
            let mut bad = score();
            bad["payload"] = json!(STANDARD.encode(content));
            let reply = json!({"artifacts":[semantic("[1]", "1"), bad]});
            for stage in ["abc", "semantic"] {
                assert!(artifacts(&reply, stage).is_err(), "{stage}: {content:?}");
            }
        }
    }

    #[test]
    fn refuses_paths_in_valid_score_fields_and_comments_for_both_stages() {
        let artifacts = artifact_parser();
        for line in [
            r"T:C:\models\private.gguf", "T:D:/models/private.gguf", r"T:\\host\share\private.gguf",
            "T:/home/me/private.gguf", "T:From /Users/Me/My Music/song.abc",
            "% /tmp/local.wav", "%%source /var/lib/music/track", r"% file=C:\studio\secret.abc",
            "w:from '/home/me/song.abc'", "K:C % source: /opt/models/private",
        ] {
            let mut bad = score();
            bad["payload"] = json!(STANDARD.encode(format!("X:1\n{line}\nK:C\nCDEF|")));
            let reply = json!({"artifacts":[bad, semantic("[1]", "1")]});
            for stage in ["abc", "semantic"] {
                assert!(artifacts(&reply, stage).is_err(), "{stage}: {line}");
            }
        }
    }

    #[test]
    fn slashed_grace_notes_are_not_paths_in_either_stage() {
        let artifacts = artifact_parser();
        for (group, valid) in [
            ("{/g}", true), ("{/gag}", true), ("{/^g'a/b/}", true),
            ("{/tmp/music.wav}", false), ("{/a/b.wav}", false), ("{/home/user}", false),
        ] {
            let abc = format!("X:1\nK:C\n{group}cdef|");
            let mut entry = score();
            entry["payload"] = json!(STANDARD.encode(&abc));
            let reply = json!({"artifacts":[entry, semantic("[1]", "1")]});
            for stage in ["abc", "semantic"] {
                let result = artifacts(&reply, stage);
                if valid {
                    assert_eq!(result.unwrap()["abc"], abc, "{stage}: {group}");
                } else {
                    assert!(result.is_err(), "{stage}: {group}");
                }
            }
        }
    }

    #[test]
    fn preserves_musical_slashes_and_text_in_both_stages() {
        let artifacts = artifact_parser();
        let abc = "X:1\nT:AC/DC / Day/Night\nM:3/4\nL:1/8\nK:C/G\n\
            \"Am/G\"A/B/ c//d// [CEG]/2 C,/2 c'/2 E3/2| % verse / chorus 1/2\n\
            w:yes/no and/or you / me";
        let mut valid = score();
        valid["payload"] = json!(STANDARD.encode(abc));
        let reply = json!({"artifacts":[valid, semantic("[1]", "1")]});
        for stage in ["abc", "semantic"] {
            assert_eq!(artifacts(&reply, stage).unwrap()["abc"], abc);
        }
    }

    #[test]
    fn rejects_substituted_corrupt_and_oversized_artifacts() {
        let artifacts = artifact_parser();
        for (stage, valid, limit) in [
            ("abc", score(), MAX_SCORE_BYTES),
            ("semantic", semantic("[1]", "1"), MAX_CODES_BYTES),
        ] {
            for (pointer, replacement) in [
                ("/id", json!("other")), ("/kind", json!("audio")), ("/meta/mime", json!("text/plain")),
                ("/payload", Value::Null), ("/payload", json!("not base64")),
                ("/payload", json!(STANDARD.encode([0xff]))), ("/payload", json!(STANDARD.encode("  "))),
                ("/payload", json!("A".repeat(limit.div_ceil(3) * 4 + 4))),
            ] {
                let mut bad = valid.clone();
                *bad.pointer_mut(pointer).unwrap() = replacement;
                assert!(artifacts(&json!({"artifacts":[bad]}), stage).is_err(), "{stage}: {pointer}");
            }
        }
        let mut bad = score();
        bad["meta"]["format"] = json!("xml");
        assert!(artifacts(&json!({"artifacts":[bad, semantic("[1]", "1")]}), "semantic").is_err());
        let mut full = score();
        let limit = format!("K:C\n{}|", "A".repeat(MAX_SCORE_BYTES - 5));
        full["payload"] = json!(STANDARD.encode(&limit));
        assert!(artifacts(&json!({"artifacts":[full]}), "abc").is_ok());
        full["payload"] = json!(STANDARD.encode(format!("{limit}|")));
        assert!(artifacts(&json!({"artifacts":[full]}), "abc").is_err());
    }

    #[test]
    fn semantic_requires_matching_decimal_frames_and_bounded_integer_codes() {
        let artifacts = artifact_parser();
        for (data, frames) in [
            ("[]", "0"), ("[0]", "2"), ("[0]", "+1"), ("[0]", "1.0"), ("[0]", ""),
            ("[-1]", "1"), ("[32768]", "1"), ("[0.5]", "1"), ("[\"1\"]", "1"),
            ("[true]", "1"), ("{}", "1"), ("[1", "1"),
        ] {
            assert!(artifacts(&json!({"artifacts":[semantic(data, frames)]}), "semantic").is_err());
        }
        let mut numeric = semantic("[0]", "1");
        numeric["meta"]["frames"] = json!(1);
        assert!(artifacts(&json!({"artifacts":[numeric]}), "semantic").is_err());
        for count in [MAX_FRAMES, MAX_FRAMES + 1] {
            let csv = vec!["32767"; count].join(",");
            let codes = semantic(&format!("[{csv}]"), &count.to_string());
            let result = artifacts(&json!({"artifacts":[codes]}), "semantic");
            if count == MAX_FRAMES {
                assert_eq!(result.unwrap()["semantic_codes"], csv);
            } else {
                assert!(result.is_err());
            }
        }
    }
}
