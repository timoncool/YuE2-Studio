use super::*;
use axum::extract::rejection::JsonRejection;

type ComposeResult<T> = Result<T, (StatusCode, Json<ApiError>)>;

#[derive(Deserialize)]
#[serde(transparent)]
pub(crate) struct ComposeRequest(#[serde(deserialize_with = "named_fields")] ComposeFields);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ComposeFields {
    model: String,
    stop_after: String,
    #[serde(deserialize_with = "named_fields")]
    request: CreateMusicJobRequest,
}

// Derived structs also accept positional arrays. Forward only maps, without
// collecting into Value first, so duplicate field names still fail.
fn named_fields<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    struct Object<T>(std::marker::PhantomData<T>);

    impl<'de, T: Deserialize<'de>> serde::de::Visitor<'de> for Object<T> {
        type Value = T;

        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("a JSON object")
        }

        fn visit_map<A: serde::de::MapAccess<'de>>(self, map: A) -> Result<T, A::Error> {
            T::deserialize(serde::de::value::MapAccessDeserializer::new(map))
        }
    }

    deserializer.deserialize_map(Object(std::marker::PhantomData))
}

impl ComposeFields {
    fn engine(&self, engine: &str) -> Option<&'static str> {
        let request = &self.request;
        if !identifier(&self.model) || request.parameters.get("stream") != Some(&Value::Bool(false)) {
            return None;
        }
        match (engine, request.music_source.as_ref()?) {
            (hotstep_cover::ENGINE, MusicSource::Native { engine: source, model })
                if source == engine && model == &self.model && self.stop_after == "semantic" =>
            {
                Some(hotstep_cover::ENGINE)
            }
            (audio_cpp_music::ENGINE, MusicSource::AudioCpp { model }) if model == &self.model => {
                let score = self.stop_after == "abc"
                    && request.parameters.get("generate_score") == Some(&Value::Bool(true))
                    && request.abc.as_ref().is_none_or(|abc| abc.trim().is_empty());
                (score || self.stop_after == "semantic").then_some(audio_cpp_music::ENGINE)
            }
            _ => None,
        }
    }
}

fn supports_compose(profile: &Profile) -> bool {
    let recipe = &profile.recipe;
    recipe.family == "ace_music" && match profile.engine {
        audio_cpp_music::ENGINE => recipe.acpp_flash_score_v1,
        hotstep_cover::ENGINE => recipe.route == "flash" && recipe.hot_flash_native_v1,
        _ => false,
    }
}

fn invalid_request() -> (StatusCode, Json<ApiError>) {
    api_error(StatusCode::BAD_REQUEST, "Invalid ACE Flash composition request.".into())
}

fn unavailable() -> (StatusCode, Json<ApiError>) {
    api_error(StatusCode::CONFLICT, "Install the selected ACE Flash profile and runtime first.".into())
}

pub(crate) async fn compose(
    State(state): State<AppState>,
    Path(engine): Path<String>,
    body: Result<Json<ComposeRequest>, JsonRejection>,
) -> ComposeResult<Json<Value>> {
    let Json(ComposeRequest(body)) = body.map_err(|_| invalid_request())?;
    let engine = body.engine(&engine).ok_or_else(invalid_request)?;
    let profile = find(engine, &body.model).filter(supports_compose)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Unknown ACE Flash composition profile.".into()))?;
    let Ok(_lease) = state.engine_use.clone().try_write_owned() else {
        return Err(api_error(StatusCode::CONFLICT, "The local music engine is busy.".into()));
    };
    if engine_is_paused(&state) {
        return Err(api_error(StatusCode::CONFLICT, ENGINE_PAUSED_MESSAGE.into()));
    }
    if state.jobs.read().await.values().any(song_in_engine) || state.training.active_run().await.is_some() {
        return Err(api_error(StatusCode::CONFLICT, "Wait for active generation or training to finish.".into()));
    }
    if engine == audio_cpp_music::ENGINE {
        return ac_compose::compose(&state, &profile, body.request, &body.stop_after).await
            .map(Json)
            .map_err(|(status, error)| match status {
                StatusCode::SERVICE_UNAVAILABLE => unavailable(),
                StatusCode::BAD_REQUEST => invalid_request(),
                StatusCode::CONFLICT | StatusCode::GATEWAY_TIMEOUT => (status, error),
                _ => api_error(StatusCode::BAD_GATEWAY, "audio.cpp composition failed.".into()),
            });
    }
    hotstep(&state, profile, body.request).await.map(Json)
}

async fn hotstep(
    state: &AppState, mut profile: Profile, mut request: CreateMusicJobRequest,
) -> ComposeResult<Value> {
    let build = audio_cpp_music::engine_build(state).await.map_err(|_| unavailable())?;
    let dl = profile.downloader(state).clone();
    let runtime = state.engine_runtime.clone();
    let (profile, exe, models, mut payload) = tokio::task::spawn_blocking(move || {
        let mut plan = profile.resolve(&dl, build).map_err(|_| unavailable())?;
        let exe = plan.exe.as_ref().filter(|exe| exe.is_file()).cloned().ok_or_else(unavailable)?;
        if let Some((free, total)) = recipe_memory(build) {
            profile.apply_memory_defaults(build, free.unwrap_or(total));
        }
        let payload = profile.payload(&mut request, &plan).map_err(|_| invalid_request())?;
        profile.prepare_render_assets(&dl, &mut plan, payload.hissy_strength).map_err(|_| unavailable())?;
        if !runtime.missing(plan.shared_cuda).is_empty()
            || !plan.assets.iter().all(|asset| dl.is_installed(asset))
        {
            return Err(unavailable());
        }
        Ok((profile, exe, plan.model_dir, payload))
    }).await.map_err(|_| api_error(StatusCode::BAD_GATEWAY, "HOT-Step preparation failed.".into()))??;
    let _adapter_work = if payload.body.get("adapter").is_some() {
        let (_, work) = payload.prepare_adapter(&profile.recipe, &models).await.map_err(|_| invalid_request())?;
        work
    } else {
        None
    };
    state.ace_runtime.stop().await
        .map_err(|_| api_error(StatusCode::CONFLICT, "ACE-Step is busy.".into()))?;
    state.minimax.stop().await;
    evict_kept_models(state, "before ACE Flash composition").await;

    // Keep the kill-on-drop server in the request future, including during polling.
    let run = async {
        let stop = AtomicBool::new(false);
        let (_child, _, url, props) =
            hotstep_runtime::start_flash_with_plugins(&exe, &models, &payload.body, &stop).await?;
        jobs::validate_hotstep_props(&profile.recipe, &payload.body, &props)?;
        compose_only(&url, payload.body).await
    };
    let timeout = || api_error(StatusCode::GATEWAY_TIMEOUT, "HOT-Step composition timed out.".into());
    match tokio::time::timeout(Duration::from_secs(3600), run).await {
        Ok(Ok(result)) => Ok(result),
        Err(_) => Err(timeout()),
        Ok(Err(error)) if error.downcast_ref::<reqwest::Error>().is_some_and(reqwest::Error::is_timeout) =>
            Err(timeout()),
        Ok(Err(_)) => Err(api_error(StatusCode::BAD_GATEWAY, "HOT-Step composition failed.".into())),
    }
}

fn job_id(accepted: &Value) -> anyhow::Result<&str> {
    accepted.get("job_id").or_else(|| accepted.get("id"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_hexdigit()))
        .context("Invalid HOT-Step job ID")
}

async fn compose_only(url: &str, mut body: Value) -> anyhow::Result<Value> {
    let http = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()?;
    body["compose_only"] = json!(true);
    body["stream"] = json!(false);
    let accepted = hotstep_runtime::json_response(
        http.post(format!("{url}/flash/synth")).json(&body).send().await?,
    ).await?;
    let id = job_id(&accepted)?;
    let job = format!("{url}/job?id={id}");
    loop {
        let details = hotstep_runtime::json_response(http.get(&job).send().await?).await?;
        match details["status"].as_str() {
            Some("done" | "completed") => return composition(details),
            Some("queued" | "pending" | "running") => tokio::time::sleep(Duration::from_millis(300)).await,
            _ => anyhow::bail!("HOT-Step composition failed"),
        }
    }
}

fn abc_duration(before: &str, following: &str) -> bool {
    let note = |c: char| matches!(c, 'A'..='G' | 'a'..='g' | 'x' | 'X' | 'z' | 'Z');
    let base = before.trim_end_matches(|c: char| c.is_ascii_digit() || matches!(c, ',' | '\''));
    // The denominator and the next notes may be adjacent, including staccato
    // dots, accidentals and octave marks, without any intervening whitespace.
    base.ends_with(|c| note(c) || c == ']') && following.chars().all(|c| {
        note(c) || c.is_ascii_digit() || matches!(c, '.' | '^' | '_' | '=' | ',' | '\'' | '-' | '[' | ']' | '(' | ')' | '{' | '}')
    })
}

fn contains_path(text: &str, notation: bool) -> bool {
    if text.contains(r"\\") || text.as_bytes().windows(3).any(|part| {
        part[0].is_ascii_alphabetic() && part[1] == b':' && matches!(part[2], b'/' | b'\\')
    }) {
        return true;
    }
    text.match_indices(['/', '\\']).any(|(index, separator)| {
        let before = &text[..index];
        let after = &text[index + 1..];
        if before.ends_with(['/', '\\']) {
            return false;
        }
        let name = after.trim_start_matches('/');
        if name.is_empty() || name.starts_with(char::is_whitespace) {
            return false;
        }
        if before.ends_with(['.', '~']) {
            return true;
        }
        if separator == "\\" {
            return name.starts_with(|c: char| c.is_alphanumeric() || matches!(c, '.' | '_' | '-'));
        }
        // Spaces separate notes, not necessarily the words of a filename.
        let filename = name.split(['/', '\\', '"', '|', '\r', '\n']).next().unwrap();
        let component = filename.split(char::is_whitespace).next().unwrap();
        if notation && abc_duration(before, component) {
            return false;
        }
        if filename.split('.').skip(1).any(|suffix| suffix.starts_with(char::is_alphanumeric)) {
            return true;
        }
        let pitch = |c: char| matches!(c, 'A'..='G' | 'a'..='g');
        // A slash chord has a pitched root and bass, regardless of the
        // quality symbol immediately before the slash (C+/E, B°/D).
        let bass = component.strip_suffix(['#', 'b', '♯', '♭']).unwrap_or(component);
        if bass.len() == 1 && bass.starts_with(pitch) {
            let chord = before.rsplit(['"', ' ', '|', '/']).next().unwrap();
            if chord.starts_with(pitch) {
                return false;
            }
        }
        if name[component.len()..].starts_with('/')
            && component.chars().all(|c| c.is_alphanumeric() || matches!(c, '_' | '-'))
            && component.chars().any(|c| c.is_alphabetic() && !pitch(c) && !matches!(c, 'x' | 'X' | 'z' | 'Z'))
        {
            return true;
        }
        let prefix = before.trim_end_matches([',', '\'']);
        prefix.chars().next_back().is_none_or(|c| {
            !c.is_alphanumeric() && !matches!(c, ']' | ')' | '{' | '#' | '♯' | '♭' | '^' | '_')
        })
    })
}

fn abc_has_path(score: &str) -> bool {
    score.lines().any(|line| {
        let line = line.trim_start();
        if matches!(line.as_bytes(), [b'A'..=b'Z' | b'a'..=b'z', b':', ..]) {
            return contains_path(line, false);
        }
        let (music, comment) = line.split_once('%').unwrap_or((line, ""));
        contains_path(comment, false) || music.split('"').enumerate()
            .any(|(index, part)| contains_path(part, index % 2 == 0))
    })
}

fn has_local_path(value: &Value) -> bool {
    match value {
        Value::String(text) => contains_path(text, false),
        Value::Array(items) => items.iter().any(has_local_path),
        Value::Object(fields) => fields.iter().any(|(key, value)| contains_path(key, false) || has_local_path(value)),
        _ => false,
    }
}

fn composition(mut details: Value) -> anyhow::Result<Value> {
    use std::fmt::Write;

    let mut plan = details.get_mut("flash_plan").context("Missing Flash plan")?.take();
    let codes = plan.as_object_mut().and_then(|plan| plan.remove("music_codes"))
        .context("Missing music codes")?;
    ensure!(!has_local_path(&plan), "Invalid HOT-Step composition metadata");
    let codes = codes.as_array().filter(|codes| (1..=15000).contains(&codes.len()))
        .context("Invalid music codes")?;
    let mut csv = String::new();
    for value in codes {
        let code = value.as_u64().filter(|&n| n < 32768).context("Invalid music code")?;
        if !csv.is_empty() {
            csv.push(',');
        }
        write!(csv, "{code}")?;
    }
    let mut result = json!({"semantic_codes":csv, "plan":plan});
    if let Some(value) = details.get("abc") {
        let abc = value.as_str().filter(|s| s.len() <= 65536).context("Invalid ABC score")?;
        ensure!(!abc_has_path(abc), "Invalid ABC score");
        if !abc.trim().is_empty() {
            result["abc"] = value.clone();
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Router, extract::{FromRequest, Request}};
    use std::sync::{Arc, Mutex};

    fn input(source: Value) -> Value {
        json!({
            "model":"flash-1", "stop_after":"semantic",
            "request":{"music_source":source, "style":"rock", "seed":42, "parameters":{"stream":false}}
        })
    }

    fn accepted(engine: &str, body: &Value) -> bool {
        serde_json::from_value::<ComposeRequest>(body.clone())
            .is_ok_and(|ComposeRequest(body)| body.engine(engine) == Some(engine))
    }

    #[test]
    fn rejects_positional_composition_requests() {
        let body = input(json!({"kind":"native","engine":"hotstep","model":"flash-1"}));
        let positional = json!([body["model"], body["stop_after"], body["request"]]);
        assert!(serde_json::from_slice::<ComposeRequest>(&serde_json::to_vec(&positional).unwrap()).is_err());
        let mut nested = body;
        nested["request"] = json!([null, {"stream":false}, null, null, nested["request"]["music_source"]]);
        assert!(!accepted("hotstep", &nested));
    }

    #[test]
    fn requires_matching_local_source_and_explicit_non_streaming_request() {
        let hot = input(json!({"kind":"native","engine":"hotstep","model":"flash-1"}));
        let audio = input(json!({"kind":"audio_cpp","model":"flash-1"}));
        assert!(accepted("hotstep", &hot));
        assert!(accepted("audio.cpp", &audio));
        assert!(!accepted("hotstep", &audio));
        assert!(!accepted("audio.cpp", &hot));
        assert!(!accepted(ACEMUSIC, &hot));
        for (engine, body) in [("hotstep", hot), ("audio.cpp", audio)] {
            let mut missing = body.clone();
            missing["request"]["parameters"] = json!({});
            assert!(!accepted(engine, &missing));
            for stream in [json!(true), json!("false"), json!(0), Value::Null] {
                let mut bad = body.clone();
                bad["request"]["parameters"]["stream"] = stream;
                assert!(!accepted(engine, &bad));
            }
            for key in ["url", "path", "command", "engine"] {
                let mut bad = body.clone();
                bad[key] = json!("extra");
                assert!(!accepted(engine, &bad));
            }
            for model in ["", "../model", "https://example.invalid", r"C:\model"] {
                let mut bad = body.clone();
                bad["model"] = json!(model);
                bad["request"]["music_source"]["model"] = json!(model);
                assert!(!accepted(engine, &bad));
            }
            let mut bad = body;
            bad["request"]["music_source"]["model"] = json!("other");
            assert!(!accepted(engine, &bad));
            bad["request"]["music_source"] = Value::Null;
            assert!(!accepted(engine, &bad));
        }
    }

    #[test]
    fn only_audio_cpp_can_stop_after_a_new_score() {
        let mut hot = input(json!({"kind":"native","engine":"other","model":"flash-1"}));
        assert!(!accepted("hotstep", &hot));
        hot["request"]["music_source"]["engine"] = json!("hotstep");
        hot["request"]["parameters"]["generate_score"] = json!(true);
        hot["stop_after"] = json!("abc");
        assert!(!accepted("hotstep", &hot));
        let mut audio = input(json!({"kind":"audio_cpp","model":"flash-1"}));
        audio["stop_after"] = json!("audio");
        assert!(!accepted("audio.cpp", &audio));
        audio["stop_after"] = json!("abc");
        assert!(!accepted("audio.cpp", &audio));
        for generate in [json!("true"), json!(false), json!(true)] {
            audio["request"]["parameters"]["generate_score"] = generate.clone();
            assert_eq!(accepted("audio.cpp", &audio), generate == true);
        }
        audio["request"]["abc"] = json!("K:C\nCDEF|");
        assert!(!accepted("audio.cpp", &audio));
        audio["stop_after"] = json!("semantic");
        assert!(accepted("audio.cpp", &audio));
    }

    fn profile(engine: &'static str) -> Profile {
        let mut table: Value = serde_json::from_str(include_str!("../../../../distribution/components-src/ace-music.json")).unwrap();
        if engine == hotstep_cover::ENGINE {
            let mut fields = vec![json!({"key":"bpm","type":"number","group":"arrangement","label":{"en":"BPM"},
                "min":-1,"max":300,"step":0.01,"default":-1})];
            for key in ["keyscale", "timesignature", "language", "plan_trigger_2", "plan_trigger_1"] {
                fields.push(json!({"key":key,"type":"text","group":"arrangement","label":{"en":key},"default":""}));
            }
            fields.push(json!({"key":"plan_caption_prompt","type":"boolean","group":"arrangement",
                "label":{"en":"Prompt"},"default":false}));
            fields.push(json!({"key":"plan_caption","type":"multiline","group":"arrangement",
                "label":{"en":"Caption"},"default":""}));
            for key in ["adapter_plan", "adapter_attn", "adapter_delta", "adapter_mlp",
                "adapter_early", "adapter_mid", "adapter_late"] {
                let max = if key == "adapter_plan" { 1 } else { 2 };
                fields.push(json!({"key":key,"type":"number","group":"adapter_mix","label":{"en":key},
                    "control":"slider","min":0,"max":max,"step":0.01,"default":1}));
            }
            table["sets"][engine][0]["recipe"]["hot_flash_native_v1"] = json!({
                "groups":{"arrangement":{"en":"Plan"},"adapter_mix":{"en":"Mix"}}, "fields":fields
            });
        }
        let snapshot = components::ModelSets::fixture(engine, table);
        let set = snapshot.sets().unwrap()[0].clone();
        let recipe = Recipe::decode(engine, &set, set.recipe.as_ref().unwrap()).unwrap();
        Profile { engine, set, recipe, snapshot }
    }

    #[test]
    fn requires_the_matching_flash_extension() {
        let mut hot = profile(hotstep_cover::ENGINE);
        hot.recipe.hot_flash_native_v1 = false;
        assert!(!supports_compose(&hot));
        hot.recipe.hot_flash_native_v1 = true;
        assert!(supports_compose(&hot));
        hot.recipe.route = "other".into();
        assert!(!supports_compose(&hot));
        let mut audio = profile(audio_cpp_music::ENGINE);
        audio.recipe.acpp_flash_score_v1 = false;
        assert!(!supports_compose(&audio));
        audio.recipe.acpp_flash_score_v1 = true;
        assert!(supports_compose(&audio));
        audio.recipe.family = "other".into();
        assert!(!supports_compose(&audio));
    }

    #[test]
    fn only_hex_job_ids_can_reach_polling() {
        assert_eq!(job_id(&json!({"id":"ABCdef0123456789"})).unwrap(), "ABCdef0123456789");
        for id in [json!(""), json!("0x123"), json!("A&result=1"), json!("a?stream"), json!(42), Value::Null] {
            assert!(job_id(&json!({"id":id})).is_err());
            assert!(job_id(&json!({"job_id":id, "id":"abc"})).is_err());
        }
    }

    #[test]
    fn rejects_paths_in_plan_metadata_and_score_comments_but_not_notation() {
        for path in [r"C:\Users\artist\demo.wav", "D:/samples/file", r"\\host\share\clip",
            "/home/user/demo", "file:///tmp/test", "../private/model", "~/Music/demo",
            r"adapters\voice.safetensors", r"adapters\voice", "models/recipes/private.gguf",
            "samples/take.wav", "cache/声音.flac", "models/recipes/private", "weights/123.gguf",
            "samples/My Take.wav", "studio recordings/Part One Final.flac", "audio/A Take.wav"] {
            let mut details = json!({"flash_plan":{"music_codes":[1],"sections":[{"note":format!("from {path}")}]}});
            assert!(composition(details.clone()).is_err(), "{path}");
            details["flash_plan"]["sections"] = json!([]);
            details["abc"] = json!(format!("K:C\nCDEF| % source={path}"));
            assert!(composition(details.clone()).is_err(), "{path}");
            details["abc"] = json!("");
            details["flash_plan"][path] = json!(true);
            assert!(composition(details).is_err(), "{path}");
        }
        let abc = "X:1\nM:4/4\nL:1/8\nK:C\n\"C/E\"C/2 D// E3/2 F/G/ | \"F#/A#\"c'/2 C,/2 [CEG]/2 {/c}d | ^/C _/D |";
        let result = composition(json!({"flash_plan":{"music_codes":[1],"meter":"3/4"},"abc":abc})).unwrap();
        assert_eq!(result["abc"], abc);
        assert_eq!(result["plan"]["meter"], "3/4");
    }

    #[test]
    fn adjacent_staccato_notes_are_durations_only_in_music() {
        for abc in [
            "M:3/4\nL:1/4\nK:C\nC/2.D/2.EF|",
            "K:G\n\"C+/E\"[CEG]/4.^F'G.A/2.Bc|{/d}e//.fga|",
        ] {
            let result = composition(json!({"flash_plan":{"music_codes":[1,2]},"abc":abc})).unwrap();
            assert_eq!(result["abc"], abc);
            assert_eq!(result["semantic_codes"], "1,2");
        }
        for abc in ["T:samples/My Take.wav\nK:C\nCDEF|", "K:C\nCDEF| % samples/My Take.wav",
            "K:C\nCDEF| % source=C/2.EF"] {
            assert!(composition(json!({"flash_plan":{"music_codes":[1]},"abc":abc})).is_err());
        }
    }

    #[test]
    fn slash_chords_with_quality_symbols_preserve_the_completed_composition() {
        let abc = "K:C\n\"C+/E\"CDEF|\"B°/D\"DEFG|\"Cø/G\"GABc|\"A+/C#\"C/2.D/2 EF|";
        let result = composition(json!({
            "flash_plan":{"music_codes":[0,32767],"chords":["C+/E","B°/D","Cø/G"]},
            "abc":abc
        })).unwrap();
        assert_eq!(result["abc"], abc);
        assert_eq!(result["plan"]["chords"], json!(["C+/E","B°/D","Cø/G"]));
        assert_eq!(result["semantic_codes"], "0,32767");
    }

    #[test]
    fn validates_complete_codes_and_optional_abc() {
        let codes = vec![32767; 15000];
        let abc = "a".repeat(65536);
        let full = composition(json!({"flash_plan":{"music_codes":codes,"bpm":120},"abc":abc})).unwrap();
        assert_eq!(full["semantic_codes"], vec!["32767"; 15000].join(","));
        assert_eq!(full["plan"], json!({"bpm":120}));
        assert_eq!(full["abc"], abc);
        let one = composition(json!({"flash_plan":{"music_codes":[0]},"abc":""})).unwrap();
        assert_eq!(one, json!({"semantic_codes":"0","plan":{}}));
        for bad in [json!({}), json!({"flash_plan":[]}), json!({"flash_plan":{}})] {
            assert!(composition(bad).is_err());
        }
        for bad in [json!([]), json!(vec![0; 15001]), json!([1,-1]), json!([32768]),
            json!([1.0]), json!(["1"]), json!([false]), json!("1,2"), Value::Null] {
            assert!(composition(json!({"flash_plan":{"music_codes":bad}})).is_err());
        }
        for bad in [json!(true), json!("a".repeat(65537))] {
            assert!(composition(json!({"flash_plan":{"music_codes":[1]},"abc":bad})).is_err());
        }
    }

    #[derive(Default)]
    struct Mock {
        calls: Mutex<Vec<String>>,
        body: Mutex<Option<Value>>,
    }

    async fn flash(State(mock): State<Arc<Mock>>, request: Request) -> Json<Value> {
        let call = format!("{} {}", request.method(), request.uri());
        mock.calls.lock().unwrap().push(call.clone());
        Json(match call.as_str() {
            "POST /flash/synth" => {
                let Json(body) = Json::<Value>::from_request(request, &()).await.unwrap();
                *mock.body.lock().unwrap() = Some(body);
                json!({"job_id":"0123456789abcdef"})
            }
            "GET /job?id=0123456789abcdef" => json!({"status":"done",
                "flash_plan":{"music_codes":[0,9,32767],"bpm":128},"abc":"K:C","other":"private"}),
            _ => json!({"status":"failed"}),
        })
    }

    #[tokio::test]
    async fn preserves_recipe_body_and_polls_only_the_job() {
        let profile = profile(hotstep_cover::ENGINE);
        assert!(supports_compose(&profile) && profile.recipe.uses_flash_server());
        let root = tempfile::tempdir().unwrap();
        let build = if cfg!(target_os = "macos") { Build::Metal } else { Build::Cpu };
        let plan = profile.resolve(&Downloader::new(root.path().to_owned()), build).unwrap();
        let mut request: CreateMusicJobRequest = serde_json::from_value(json!({
            "style":"rock","lyrics":"test","seed":42,"abc":"K:C\nCDEF|",
            "parameters":{"stream":false,"sampler_mode":"ab3","music_sampling_top_k":37,
                "bpm":123.45,"language":" ENG ","plan_trigger_1":" first ","plan_trigger_2":"second"}
        })).unwrap();
        for key in ["url", "command", "lora", "dit_lora", "compose_only"] {
            let mut bad = request.clone();
            bad.parameters.insert(key.into(), json!("bad"));
            assert!(profile.payload(&mut bad, &plan).is_err());
        }
        let mut body = profile.payload(&mut request, &plan).unwrap().body;
        assert_eq!(body["bpm"], 123.45);
        assert_eq!(body["language"], "eng");
        assert_eq!(body["plan_triggers"], json!(["first","second"]));
        assert_eq!(body["sampler"], "ab3");
        assert_eq!(body["sampling"]["music"]["top_k"], 37);
        assert_eq!(body["score"], "K:C\nCDEF|");
        assert_eq!(body["seed"], 42);
        let mock = Arc::new(Mock::default());
        let app = Router::new().fallback(flash).with_state(mock.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let result = compose_only(&url, body.clone()).await.unwrap();
        server.abort();
        body["compose_only"] = json!(true);
        body["stream"] = json!(false);
        assert_eq!(*mock.body.lock().unwrap(), Some(body));
        assert_eq!(*mock.calls.lock().unwrap(), ["POST /flash/synth", "GET /job?id=0123456789abcdef"]);
        assert_eq!(result, json!({"semantic_codes":"0,9,32767","plan":{"bpm":128},"abc":"K:C"}));
    }
}
