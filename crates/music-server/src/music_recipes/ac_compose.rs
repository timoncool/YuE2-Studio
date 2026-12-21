use super::*;
use acpp_server::{Mode, ModelEntry};
use base64::{Engine as Base64Engine, engine::general_purpose::STANDARD};

const MAX_SCORE_BYTES: usize = 32768;
const MAX_FRAMES: usize = 15000;
const MAX_CODES_BYTES: usize = 128 * 1024;

struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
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
    let exe = plan.exe.ok_or_else(|| unavailable("Missing ACE Music runtime."))?;
    if !state.engine_runtime.missing(plan.shared_cuda).is_empty() {
        return Err(unavailable("Install the selected GPU runtime before composing."));
    }
    let mut session = payload.session;
    for (role, path) in plan.paths {
        if role != profile.recipe.primary {
            session.insert(role, json!(path));
        }
    }
    let entry = ModelEntry {
        id: profile.set.id.clone(),
        family: profile.recipe.route.clone(),
        path: plan.primary,
        task: "gen".into(),
        mode: Mode::Offline,
        session_options: session,
        load_options: Default::default(),
        default_request_options: Default::default(),
        busy_timeout_ms: None,
        output_rate: None,
    };

    state.ace_runtime.stop().await
        .map_err(|_| api_error(StatusCode::CONFLICT, "ACE-Step is busy.".into()))?;
    state.minimax.stop().await;
    evict_native_kept_models(state, "before ACE Music composition").await;
    let keep = models_kept(state).await;
    let acpp = state.acpp.clone();
    let stop = Arc::new(AtomicBool::new(false));
    // Dropping a JoinHandle does not stop a blocking task.
    let _cancel = CancelOnDrop(stop.clone());
    let reply = tokio::task::spawn_blocking(move || {
        for asset in plan.assets {
            if stop.load(Ordering::SeqCst) || !dl.is_installed(asset) {
                return Err(unavailable("Install or repair the selected ACE Music package."));
            }
        }
        acpp.music_task(plan.build, entry, payload.body, &stop, cached_engine_gpu, keep, || {}, Some((&exe, None)))
            .map_err(|_| api_error(StatusCode::BAD_GATEWAY, "ACE Music composition failed.".into()))
    }).await.map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Composition task failed.".into()))??;
    artifacts(&reply, stop_after)
        .map_err(|_| api_error(StatusCode::BAD_GATEWAY, "Invalid ACE Music composition result.".into()))
}

fn decode(artifact: &Value, mime: &str, max_bytes: usize) -> anyhow::Result<String> {
    ensure!(artifact["kind"] == "custom" && artifact["meta"]["mime"] == mime, "Unexpected artifact type");
    let payload = artifact["payload"].as_str().context("Missing artifact payload")?;
    ensure!(payload.len() <= max_bytes.div_ceil(3) * 4
        && payload.trim_end_matches('=').len() <= (max_bytes * 4).div_ceil(3), "Oversized artifact");
    Ok(String::from_utf8(STANDARD.decode(payload)?)?)
}

fn artifacts(reply: &Value, stop_after: &str) -> anyhow::Result<Value> {
    let entries = reply["artifacts"].as_array().context("Missing artifacts")?;
    let mut result = json!({});
    for artifact in entries {
        match artifact["id"].as_str() {
            Some("score") => {
                ensure!(result.get("abc").is_none(), "Duplicate score");
                ensure!(artifact["meta"]["format"] == "abc", "Unexpected score format");
                let abc = decode(artifact, "text/vnd.abc", MAX_SCORE_BYTES)?;
                ensure!(!abc.trim().is_empty() && !abc.contains('\0'), "Invalid score");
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

    #[test]
    fn returns_only_requested_artifacts_without_audio() {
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
    fn rejects_substituted_corrupt_and_oversized_artifacts() {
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
        full["payload"] = json!(STANDARD.encode("A".repeat(MAX_SCORE_BYTES)));
        assert!(artifacts(&json!({"artifacts":[full]}), "abc").is_ok());
        full["payload"] = json!(STANDARD.encode("A".repeat(MAX_SCORE_BYTES + 1)));
        assert!(artifacts(&json!({"artifacts":[full]}), "abc").is_err());
    }

    #[test]
    fn semantic_requires_matching_decimal_frames_and_bounded_integer_codes() {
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
