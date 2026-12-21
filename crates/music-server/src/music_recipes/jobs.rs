use super::*;
use crate::training::flash::AdapterRuntime;
use acpp_server::{Mode, ModelEntry};
use native_music_jobs::RecipeFailure;

const HOPPOU_SCALE: &str = "hoppou_v3_scale";

// Adapted from Code-Explode-Studios' Flash submission and replay (#701).
fn submitted_lyrics(request: &CreateMusicJobRequest) -> &str {
    if request.instrumental_only == Some(true) {
        ""
    } else {
        request.lyrics.trim()
    }
}

pub(super) struct Payload {
    pub(super) body: Value,
    recording: Option<Vec<u8>>,
    adapter_slot: Option<&'static str>,
    pub(super) session: serde_json::Map<String, Value>,
    pub(super) stream: bool,
    pub(super) hissy_strength: f64,
    hoppou_v3_scale: f64,
}

impl Recipe {
    fn duration(&self, request: &CreateMusicJobRequest) -> anyhow::Result<Option<f64>> {
        if request.parameters.get("auto_duration").is_some_and(|value| value == true) {
            ensure!(self.fields.iter().any(|field| field.key == "auto_duration"),
                "This profile does not support auto_duration.");
            ensure!(request.duration_seconds.is_none(), "Do not set duration_seconds with auto_duration.");
            return Ok(None);
        }
        let duration = request.duration_seconds.unwrap_or(f64::from(self.default_seconds));
        ensure!(
            (f64::from(self.min_seconds)..=f64::from(self.max_seconds)).contains(&duration),
            "Duration outside the selected profile's range."
        );
        Ok(Some(duration))
    }

    fn field_setting<'a>(&'a self, parameters: &'a BTreeMap<String, Value>, key: &str) -> Option<&'a Value> {
        parameters.get(key).or_else(|| self.fields.iter().find(|field| field.key == key).map(|field| &field.default))
    }

    fn field_enabled(&self, field: &Field, parameters: &BTreeMap<String, Value>) -> bool {
        if self.hot_flash_native_v1 && field.key == flash_plugins::SHIFT {
            return self.field_setting(parameters, flash_plugins::SCHEDULER)
                .is_some_and(|scheduler| scheduler != flash_plugins::NATIVE);
        }
        field.when.iter().all(|(key, expected)| self.field_setting(parameters, key) == Some(expected))
    }

    fn field_default<'a>(&'a self, field: &'a Field, parameters: &BTreeMap<String, Value>) -> &'a Value {
        field.default_when.as_ref()
            .filter(|rule| self.field_setting(parameters, &rule.key) == Some(&rule.equals))
            .map_or(&field.default, |rule| &rule.value)
    }
}

impl Profile {
    pub(super) fn replay_payload(
        &self,
        request: &mut CreateMusicJobRequest,
        plan: &Plan,
        settings: &Value,
        audio_codes: Option<&Value>,
    ) -> anyhow::Result<Payload> {
        // Only the original input preserves the RNG sequence for a fresh composition.
        request.abc = settings["input_abc"].as_str().map(str::to_owned);
        if request.parameters.contains_key("source_song_id") {
            return self.payload(request, plan);
        }
        let saved_plan = settings["plan"].as_str().filter(|s| !s.trim().is_empty());
        let codes = audio_codes.and_then(Value::as_str).filter(|s| !s.trim().is_empty());
        let Some((saved_plan, codes)) = saved_plan.zip(codes).filter(|_| self.engine == ACEMUSIC
            && self.recipe.fields.iter().any(|f| f.key == "music_tokens")) else {
            return self.payload(request, plan);
        };
        if let Some(abc) = settings["abc"].as_str().filter(|s| !s.is_empty()) {
            request.abc = Some(abc.to_owned());
        }
        if !request.parameters.get("auto_duration").is_some_and(|value| value == true) {
            request.parameters.insert("plan".into(), json!(saved_plan));
            request.parameters.insert("music_tokens".into(), json!(codes));
            return self.payload(request, plan);
        }

        // Validate the original auto request before adding the saved LM output for this render only.
        let mut payload = self.payload(request, plan)?;
        for (key, value) in [("plan", json!(saved_plan)), ("music_tokens", json!(codes))] {
            ensure!(request.parameters.contains_key(key) && self.recipe.fields.iter().any(|field|
                field.key == key && field.wire.as_deref().unwrap_or(key) == key && field.accepts(&value)),
                "Invalid saved {key} for this profile");
            acemusic::parameter(&mut payload.body, key, &value)?;
        }
        Ok(payload)
    }

    pub(super) fn payload(&self, request: &mut CreateMusicJobRequest, plan: &Plan) -> anyhow::Result<Payload> {
        let recipe = &self.recipe;
        let acpp = self.engine == audio_cpp_music::ENGINE;
        let hot_flash = self.engine == hotstep_cover::ENGINE && recipe.route == "flash";
        let flash_score = if acpp { recipe.acpp_flash_score_v1 } else { recipe.hot_flash_score_v1 };
        let duration_modes = recipe.has_duration_mode();
        if duration_modes || flash_score || recipe.managed_hissyfilter {
            ensure!(plan.exe.is_some() && recipe.runtimes.contains_key(&plan.runtime_key),
                "No managed runtime for the selected platform and device.");
        }
        request.lyrics = submitted_lyrics(request).into();
        request.style = request.style.trim().into();
        ensure!(
            !request.style.is_empty() && request.style.len() <= 4096,
            "Enter a style description (up to 4096 bytes)."
        );
        ensure!(
            (recipe.lyrics || request.lyrics.is_empty()) && request.lyrics.len() <= 16384,
            "Invalid lyrics for this profile."
        );
        let score = request.abc.as_deref().unwrap_or("").trim();
        let supports_score = if hot_flash || acpp { flash_score } else { recipe.abc };
        ensure!(
            score.len() <= 65536
                && (score.is_empty() || supports_score)
                && !score.contains("<|")
                && !score.contains("</abc>"),
            "Invalid or unsupported ABC score."
        );
        if flash_score && !score.is_empty() {
            ensure!(score.len() <= 32768 && !score.contains('\0') && !score.contains("<abc>"),
                "Invalid Flash ABC score (up to 32768 UTF-8 bytes, without control markers).");
            let mut lines = score.lines().map(|line| line.split('%').next().unwrap().trim());
            ensure!(lines.any(|line| line.strip_prefix("K:").is_some_and(|key| !key.trim().is_empty())),
                "Flash ABC requires a K: header.");
            let complete_bar = lines.any(|line| {
                if matches!(line.as_bytes(), [b'A'..=b'Z' | b'a'..=b'z', b':', ..]) {
                    return false;
                }
                let mut symbols = line.chars();
                let mut annotation_end = None;
                let mut has_note_or_rest = false;
                while let Some(symbol) = symbols.next() {
                    if let Some(end) = annotation_end {
                        if symbol == '\\' {
                            symbols.next();
                        } else if symbol == end {
                            annotation_end = None;
                        }
                        continue;
                    }
                    match symbol {
                        '"' | '!' | '+' => annotation_end = Some(symbol),
                        '[' if matches!(symbols.as_str().as_bytes(), [key, b':', ..] if key.is_ascii_alphabetic()) => {
                            annotation_end = Some(']');
                        }
                        'A'..='G' | 'a'..='g' | 'z' | 'Z' | 'x' | 'X' => has_note_or_rest = true,
                        '|' if has_note_or_rest => return true,
                        _ => {}
                    }
                }
                false
            });
            ensure!(complete_bar, "Flash ABC requires a complete bar after K:.");
        }
        ensure!(
            request.cover_of.is_none() || !score.is_empty(),
            "Covers need an ABC score from the source song."
        );
        ensure!(
            request.semantic_tokens.is_none()
                && request.backing_song_id.is_none()
                && request.artist_reference.is_none()
                && !request.abc_continue
                && request.adapters.is_empty()
                && !request.vocals_only
                && request.cfg_scale.is_none()
                && (request.lm_seed.is_none() || self.engine == ACEMUSIC)
                && request.lm_batch_size.is_none_or(|n| n == 1)
                && request.synth_batch_size.is_none_or(|n| n == 1),
            "Choose one song and only the controls offered by this profile."
        );
        let seed = request.seed.filter(|seed| *seed >= 0).unwrap_or_else(drawn_seed);
        ensure!(
            seed <= i64::from(u32::MAX),
            "Seed must fit in an unsigned 32-bit integer."
        );
        request.seed = Some(seed);
        request.duration_seconds = recipe.duration(request)?;
        if let Some(lm_seed) = request.lm_seed.take() {
            ensure!(request.parameters.get("lm_seed").is_none_or(|v| v.as_i64() == Some(lm_seed)),
                "Conflicting token sampling seeds");
            request.parameters.insert("lm_seed".into(), json!(lm_seed));
        }
        if let Some(steps) = request.steps {
            request.parameters.insert("steps".into(), json!(steps));
        }
        let acpp_ace = acpp && recipe.family == "ace_music" && recipe.route == "ace_music";
        if acpp_ace {
            let reserved = |name: &str| {
                matches!(name, HOPPOU_SCALE | "lora" | "lora_scale") || name.starts_with("ace_music.lora")
            };
            ensure!(
                !self.set.roles.keys().chain(plan.paths.keys()).any(|role| reserved(role))
                    && !recipe.fields.iter().any(|field| reserved(&field.key)
                        || field.wire.as_deref().is_some_and(reserved)),
                "Flash LoRA options are reserved for the managed HoppouAI v3 package."
            );
        }
        let mut hoppou_v3_scale = 0.0;
        let reserved = |name: &str| matches!(name, "source_song_id" | "source_start" | "source_end"
            | "source_tokens" | "src_latents")
            || (self.engine == ACEMUSIC && (name.starts_with("source_")
                || matches!(name, "latents" | "audio" | "path" | "url")));
        ensure!(!recipe.fields.iter().any(|field| reserved(&field.key)
            || field.wire.as_deref().is_some_and(reserved)), "Recording options are reserved.");
        for (key, value) in &request.parameters {
            if matches!(key.as_str(), "source_song_id" | "source_start" | "source_end") {
                ensure!(request.parameters.contains_key("source_song_id"), "Select a library recording.");
                continue;
            }
            if key == HOPPOU_SCALE {
                ensure!(acpp_ace && recipe.acpp_flash_score_v1, "Unsupported profile option {key}");
                let scale = value.as_f64().context("Expected a number for hoppou_v3_scale")?;
                ensure!((0.0..=f64::from(f32::MAX)).contains(&scale) && (scale == 0.0 || scale as f32 > 0.0),
                    "hoppou_v3_scale must be zero or a positive finite float32 value.");
                hoppou_v3_scale = scale;
                continue;
            }
            ensure!(
                recipe.fields.iter().any(|f| &f.key == key),
                "Unknown profile option {key}"
            );
        }
        let mut body = if acpp {
            let mut body = json!({"text":request.style,"seed":seed,"options":{"lyrics":request.lyrics}});
            if !score.is_empty() {
                body["options"]["abc"] = json!(score);
            }
            body
        } else if self.engine == ACEMUSIC {
            json!({"caption":request.style,"lyrics":request.lyrics,
                "seed":seed,"lm_seed":seed,"abc":true,"output_format":"wav16"})
        } else {
            let mut body = json!({"caption":request.style,"seed":seed,"lyrics":request.lyrics});
            if recipe.flash_no_abc() {
                // Omitting abc lets HOT-Step automatically generate a score.
                body["abc"] = json!(false);
            } else if !hot_flash && !score.is_empty() {
                body["abc"] = json!(score);
            }
            for (name, path) in &plan.paths {
                ensure!(
                    self.engine == BRIDGE || path.parent() == Some(plan.model_dir.as_path()),
                    "Role {name} is outside the runtime's model folder"
                );
                let relative = path.strip_prefix(&plan.model_dir)?.to_str().context("Invalid model filename")?;
                body[name] = json!(relative.replace('\\', "/"));
            }
            body
        };
        let adapter = match request.parameters.get("adapter") {
            Some(value) if recipe.uses_flash_server() => value.as_str().context("Invalid adapter")?,
            value => value.and_then(Value::as_str).unwrap_or(""),
        };
        let adapter_slot = if adapter.is_empty() {
            None
        } else {
            ensure!(recipe.adapters && identifier(adapter), "Select a local adapter compatible with this profile");
            let slots = plan.adapter_slots_with_runtime(recipe.dit_adapter_format.is_some(),
                &recipe.adapter_kinds, recipe.uses_flash_corpus());
            Some(*slots.get(adapter).context("Select a local adapter compatible with this profile")?)
        };
        let offline_adapter = adapter_slot.is_some() && recipe.offline_flash_adapter();
        if offline_adapter {
            ensure!(score.is_empty(), "Flash adapters do not support an input ABC score.");
            ensure!(request.parameters.get("stream").is_none_or(|value| value == false),
                "Flash adapters produce a complete song; turn off streaming.");
        }
        let stream = if let Some(field) = recipe.fields.iter().find(|field| field.key == "stream")
            .filter(|field| recipe.field_enabled(field, &request.parameters))
        {
            let value = if offline_adapter {
                Value::Bool(false)
            } else {
                request.parameters.get("stream")
                    .unwrap_or_else(|| recipe.field_default(field, &request.parameters)).clone()
            };
            ensure!(field.accepts(&value), "Invalid value for stream");
            let stream = value == true;
            request.parameters.insert("stream".into(), value);
            stream
        } else {
            false
        };
        let mut session = serde_json::Map::new();
        let mut hissy_strength = 0.0;
        let mut plan_triggers = [None, None];
        for field in &recipe.fields {
            if !recipe.field_enabled(field, &request.parameters) {
                ensure!(!request.parameters.contains_key(&field.key),
                    "Option {} is inactive for the selected mode", field.key);
                continue;
            }
            if adapter_slot.is_none() && matches!(field.key.as_str(), "adapter" | "adapter_scale") {
                request.parameters.remove(&field.key);
                continue;
            }
            let default = recipe.field_default(field, &request.parameters);
            let value = request
                .parameters
                .entry(field.key.clone())
                .or_insert_with(|| default.clone());
            if self.engine == ACEMUSIC && field.key == "low_vram" && field.kind == "select"
                && let Some(old) = value.as_bool()
            {
                *value = json!(if old { "on" } else { "off" });
            }
            ensure!(field.accepts(value), "Invalid value for {}", field.key);
            if recipe.hot_flash_native_v1 && field.group.as_deref() == Some(flash_plugins::GROUP) {
                flash_plugins::parameter(&mut body, field, value)?;
                continue;
            }
            if field.key == "hissy_strength" {
                hissy_strength = value.as_f64().context("Invalid Hissyfilter strength")?;
                ensure!(!offline_adapter || hissy_strength == 0.0,
                    "Hissyfilter is unavailable with offline Flash adapters.");
                continue;
            }
            if matches!(field.key.as_str(), "auto_duration" | "duration_mode") {
                continue;
            }
            let wire = field.wire.as_ref().unwrap_or(&field.key);
            if request.duration_seconds.is_none() && matches!(wire.as_str(), "plan" | "music_tokens") {
                ensure!(value.as_str().is_some_and(|text| text.trim().is_empty()),
                    "Do not supply {wire} with auto_duration.");
                *value = json!("");
                continue;
            }
            if field.session {
                if field.omit_session_value.as_ref() == Some(&*value) {
                    continue;
                }
                if wire == "decoder_direct_output_conv" && value == true {
                    ensure!(matches!(plan.build, Build::Cuda12 | Build::Cuda13),
                        "Direct decoder output requires CUDA with the GGML decoder.");
                }
                session.insert(wire.clone(), value.clone());
            } else if acpp {
                if field.key != "stream" {
                    body["options"][wire] = value.clone();
                }
            } else if self.engine == ACEMUSIC {
                if wire == "plan" && value.as_str().is_some_and(|text| text.trim().is_empty()) {
                    continue;
                }
                acemusic::parameter(&mut body, wire, value)?;
            } else if hot_flash {
                match (recipe.hot_flash_native_v1, wire.as_str()) {
                    (true, "bpm") => {
                        let bpm = value.as_f64().context("Invalid tempo")?;
                        if bpm != -1.0 {
                            ensure!((0.08..=300.0).contains(&bpm), "Invalid tempo");
                            body[wire] = value.clone();
                        }
                    }
                    (true, "plan_trigger_1" | "plan_trigger_2") => {
                        let text = value.as_str().context("Invalid Flash trigger")?.trim();
                        if !text.is_empty() {
                            let index = if wire == "plan_trigger_1" { 0 } else { 1 };
                            plan_triggers[index] = Some(text.to_owned());
                        }
                    }
                    (true, "keyscale" | "timesignature" | "language" | "plan_caption") => {
                        let text = value.as_str().context("Invalid Flash plan text")?.trim();
                        if text.is_empty() {
                            continue;
                        }
                        ensure!(!text.contains("<think>") && !text.contains("</think>") && !text.contains("<|"),
                            "Model markers are not allowed in {wire}");
                        let lower = text.to_ascii_lowercase();
                        match wire.as_str() {
                            "plan_caption" => {
                                ensure!(text.chars().count() <= 2048
                                    && !matches!(lower.as_str(), "n/a" | "none" | "null" | "~" | "-1"),
                                    "Invalid Flash plan caption");
                                body[wire] = json!(text);
                            }
                            _ => {
                                ensure!(text.len() <= 512 && !text.chars().any(|c|
                                    c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')),
                                    "Expected a single line up to 512 bytes for {wire}");
                                if wire == "language" {
                                    ensure!((2..=3).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphabetic()),
                                        "Expected a two- or three-letter language code");
                                    body[wire] = json!(lower);
                                } else {
                                    body[wire] = json!(text);
                                }
                            }
                        }
                    }
                    (true, key) if flash_native_group(key) == Some("adapter_mix") => {
                        let Some(slot) = adapter_slot else {
                            request.parameters.remove(key);
                            continue;
                        };
                        if key == "adapter_plan" {
                            if slot == "lm" {
                                body["lora_plan_scale"] = value.clone();
                            }
                        } else {
                            let prefix = if slot == "dit" { "dit_lora" } else { "lora" };
                            let dial = key.strip_prefix("adapter_").context("Invalid adapter control")?;
                            body[format!("{prefix}_scale_{dial}")] = value.clone();
                        }
                    }
                    (_, "generate_score") => body["abc"] = value.clone(),
                    (_, "redo") => {
                        let frames = value.as_str().and_then(|s| s.parse::<u32>().ok());
                        ensure!(matches!(frames, Some(12 | 16 | 32)), "Invalid seam overlap");
                        if stream { body["redo"] = json!(frames); }
                    }
                    _ if wire.contains("_sampling_") => {
                        let (stage, key) = wire.split_once("_sampling_").unwrap();
                        ensure!(matches!(stage, "plan" | "abc" | "music"), "Invalid Flash stage");
                        let name = match key {
                            "repetition_penalty" => "penalty",
                            "penalty_window" => "window",
                            "temperature" | "top_k" | "top_p" => key,
                            _ => anyhow::bail!("Invalid Flash sampling parameter"),
                        };
                        body["sampling"][stage][name] = value.clone();
                    }
                    _ => body[wire] = value.clone(),
                }
            } else {
                body[wire] = value.clone();
            }
        }
        if acpp && recipe.route == "ace_music" {
            ensure!(
                !(session.get("pipeline_overlap").is_some_and(|value| value == "on")
                    && session.get("stage_release").is_some_and(|value| value == true)),
                "Cannot use pipeline_overlap=on with stage_release=true."
            );
        }
        if recipe.hot_flash_native_v1 {
            ensure!(body["plan_caption_prompt"] != true || body["plan_caption"].is_string(),
                "Enter a plan caption to use it as a prompt.");
            let mut triggers: Vec<_> = plan_triggers.into_iter().flatten().collect();
            triggers.dedup();
            if !triggers.is_empty() {
                body["plan_triggers"] = json!(triggers);
            }
        }
        if let Some(seconds) = request.duration_seconds {
            let mode = request.parameters.get("duration_mode");
            if acpp {
                let key = match mode.and_then(Value::as_str) {
                    Some("target") => "target_duration_sec",
                    Some("limit") => "max_duration_sec",
                    None if !duration_modes => "duration_sec",
                    _ => anyhow::bail!("Invalid audio.cpp duration mode"),
                };
                body["options"][key] = json!(seconds);
            } else {
                body["duration"] = json!(seconds);
                if duration_modes {
                    body["duration_mode"] = mode.context("Missing duration mode")?.clone();
                }
            }
        } else if acpp {
            body["options"]["natural_duration"] = json!(true);
        } else if self.engine == ACEMUSIC && duration_modes {
            body["duration_mode"] = json!("auto");
        }
        if self.engine == ACEMUSIC && body["streaming"] == false {
            body.as_object_mut().context("Invalid Flash request")?.remove("redo");
        }
        if (self.engine == ACEMUSIC || recipe.hot_flash_score_v1) && !score.is_empty() {
            body["abc"] = json!(true);
            body["score"] = json!(score);
        }
        if request.parameters.contains_key("source_song_id") {
            ensure!(stream && body["streaming"] == true, "Recording continuation requires streaming.");
            acemusic::set_source(self, plan, &mut request.parameters, &mut body)?;
        }
        request.steps = request
            .parameters
            .get("steps")
            .and_then(Value::as_u64)
            .and_then(|n| n.try_into().ok());
        Ok(Payload { body, recording: None, adapter_slot, session, stream, hissy_strength, hoppou_v3_scale })
    }
}

pub(crate) fn supports_replay(song: &library::Song) -> bool {
    (song.engine_id == audio_cpp_music::ENGINE || native_engine(&song.engine_id).is_some())
        && song.generation_settings["recipe"]["schema"] == 1
        && song.generation_settings["profile_id"].is_string()
}

pub(crate) async fn replay(
    state: AppState,
    song: library::Song,
    options: ReplayMusicJobRequest,
    attempt: u32,
) -> Result<(StatusCode, Json<MusicJob>), (StatusCode, Json<ApiError>)> {
    if options.extend_seconds.is_some() || options.solver.is_some() || options.synth_batch_size.is_some_and(|n| n != 1)
    {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Replay one song with its saved profile.".into(),
        ));
    }
    let mut request: CreateMusicJobRequest = serde_json::from_value(song.generation_settings.clone())
        .map_err(|e| api_error(StatusCode::BAD_REQUEST, e.to_string()))?;
    let engine = match song.engine_id.as_str() {
        audio_cpp_music::ENGINE => audio_cpp_music::ENGINE,
        id => native_engine(id).ok_or_else(|| api_error(StatusCode::CONFLICT, "Unknown music engine.".into()))?,
    };
    let id = song.generation_settings["profile_id"].as_str().unwrap_or_default();
    let profile = find(engine, id).ok_or_else(|| {
        api_error(
            StatusCode::CONFLICT,
            "This recipe is no longer in the installed catalogue.".into(),
        )
    })?;
    if song.generation_settings["recipe"]["family"] != profile.recipe.family ||
        song.generation_settings["recipe"]["engine_key"].as_str() != profile.recipe.engine_key.as_deref() {
        return Err(api_error(
            StatusCode::CONFLICT,
            "The saved model and installed recipe do not match.".into(),
        ));
    }
    request.music_source = Some(if engine == audio_cpp_music::ENGINE {
        MusicSource::AudioCpp { model: id.into() }
    } else {
        MusicSource::Native {
            engine: engine.into(),
            model: id.into(),
        }
    });
    request.style = song.caption.clone();
    request.lyrics = song.lyrics.clone();
    request.title = options.title.or_else(|| Some(song.title.clone()));
    request.client_ref = options.client_ref;
    request.steps = options.steps.or(request.steps);
    request.seed = options.seed.or(request.seed);
    request.output_format = options.output_format.or(request.output_format);
    request.mp3_bitrate = options.mp3_bitrate.or(request.mp3_bitrate);
    request.cover_of = None;
    Ok(submit(state, request, attempt, Some(&song), profile).await)
}

pub(super) fn stored_request(request: &CreateMusicJobRequest, source_id: Option<&str>) -> Value {
    if let Some(song_id) = source_id
        && !request.parameters.contains_key("source_song_id")
        && request.parameters.get("auto_duration").is_some_and(|value| value == true)
    {
        // Resume through replay so the saved plan and codes come from the source song.
        return json!({"replay":{
            "song_id":song_id, "steps":request.steps, "seed":request.seed, "title":request.title,
            "output_format":request.output_format, "mp3_bitrate":request.mp3_bitrate
        }});
    }
    json!(request)
}

pub(crate) async fn submit(
    state: AppState,
    mut request: CreateMusicJobRequest,
    attempt: u32,
    source: Option<&library::Song>,
    mut profile: Profile,
) -> (StatusCode, Json<MusicJob>) {
    let engine = profile.engine;
    let reject = |request: &CreateMusicJobRequest, status, reason: String| {
        (status, Json(failed_request_job(request.clone(), engine.into(), reason)))
    };
    let dl = profile.downloader(&state);
    let plan = match audio_cpp_music::engine_build(&state)
        .await
        .and_then(|b| profile.resolve(dl, b))
    {
        Ok(plan) if plan.exe.is_some() => plan,
        _ => {
            return reject(
                &request,
                StatusCode::SERVICE_UNAVAILABLE,
                format!("No compatible runtime for {}.", profile.recipe.title),
            );
        }
    };
    if let Some((free, total)) = recipe_memory(plan.build) {
        profile.apply_memory_defaults(plan.build, free.unwrap_or(total));
    }
    let payload = match source {
        Some(song) => profile.replay_payload(&mut request, &plan, &song.generation_settings, song.audio_codes.as_ref()),
        None => profile.payload(&mut request, &plan),
    };
    let mut payload = match payload {
        Ok(body) => body,
        Err(error) => return reject(&request, StatusCode::BAD_REQUEST, error.to_string()),
    };
    let adapter_runtime = if payload.adapter_slot.is_some() && profile.recipe.offline_flash_adapter() {
        let check = state.clone();
        let shared_cuda = plan.shared_cuda;
        match tokio::task::spawn_blocking(move || AdapterRuntime::for_plan(&check, shared_cuda)).await {
            Ok(Ok(runtime)) => Some(runtime),
            Ok(Err(error)) => return reject(&request, StatusCode::CONFLICT, format!("{error:#}")),
            Err(error) => return reject(&request, StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        }
    } else {
        None
    };
    let derived = match (source, request.cover_of.as_ref()) {
        (Some(song), _) => Some(derivation(
            song,
            "replay",
            json!({"seed":request.seed,"steps":request.steps}),
        )),
        (_, Some(id)) => match cover_source(&state.library, id, attempt > 0) {
            Ok(song) => Some(derivation(&song, "cover", json!({"style":request.style}))),
            Err((status, reason)) => return reject(&request, status, reason),
        },
        _ => None,
    };
    if engine_is_paused(&state) {
        return reject(&request, StatusCode::CONFLICT, ENGINE_PAUSED_MESSAGE.into());
    }
    let format = request.output_format.as_deref().unwrap_or("flac").to_owned();
    if let Err(error) = validate_output_format(&format) {
        return reject(&request, StatusCode::BAD_REQUEST, error);
    }
    let Ok(lease) = state.engine_use.clone().try_write_owned() else {
        return reject(&request, StatusCode::CONFLICT, "The local music engine is busy.".into());
    };
    if state.jobs.read().await.values().any(song_in_engine) || state.training.active_run().await.is_some() {
        return reject(
            &request,
            StatusCode::CONFLICT,
            "Wait for active generation or training to finish.".into(),
        );
    }
    let (profile, plan) = if let Some(id) = request.parameters.get("source_song_id").and_then(Value::as_str) {
        let id = id.to_owned();
        let library = state.library.clone();
        let dl = dl.clone();
        let prepared = tokio::task::spawn_blocking(move || {
            let mut plan = plan;
            acemusic::add_tokenizer_models(&profile, &dl, &mut plan).map_err(|_| {
                api_error(StatusCode::CONFLICT, "Install the ACE Music tokenizer package first.".into())
            })?;
            let recording = acemusic::recording_audio(&library, &id)?;
            Ok::<_, (StatusCode, Json<ApiError>)>((profile, plan, recording))
        }).await;
        match prepared {
            Ok(Ok((profile, plan, recording))) => {
                payload.recording = Some(recording);
                (profile, plan)
            }
            Ok(Err((status, Json(error)))) => return reject(&request, status, error.error),
            Err(_) => return reject(&request, StatusCode::INTERNAL_SERVER_ERROR, "Recording preparation failed.".into()),
        }
    } else {
        (profile, plan)
    };
    if let Err(error) = state.ace_runtime.stop().await {
        return reject(&request, StatusCode::CONFLICT, format!("ACE-Step is busy: {error:#}"));
    }
    state.minimax.stop().await;
    if engine == audio_cpp_music::ENGINE {
        evict_native_kept_models(&state, "before recipe").await;
    } else {
        evict_kept_models(&state, "before recipe").await;
    }
    let name = &profile.recipe.title;
    let selected_runtime = profile.recipe.adapter_runtime.as_deref().filter(|_| payload.adapter_slot.is_some());
    let job = MusicJob {
        id: format!("{}-{}", profile.set.id, uuid_suffix()),
        client_ref: request.client_ref.clone(),
        submitted_at: unix_millis(),
        engine_id: engine.into(),
        title: Some(titled(&request, &state.adapters)),
        cover_prompt: request.cover_prompt.clone(),
        status: MusicJobStatus::Running,
        dispatch: MusicJobDispatch::Local,
        phase: MusicJobPhase::Running,
        style: request.style.clone(),
        lyrics: request.lyrics.clone(),
        duration_seconds: request.duration_seconds.unwrap_or_default(),
        generation_settings: json!({"music_source": request.music_source, "family":profile.recipe.family, "recipe":profile.recipe,
            "parameters":request.parameters, "profile_id":profile.set.id,"model":name,"output_format":format,
            "roles":profile.set.roles,"runtime":plan.runtime_key,"catalogue_sequence":profile.snapshot.sequence(),
            "adapter_runtime":selected_runtime,
            "duration_seconds":request.duration_seconds, "seed":request.seed,"steps":request.steps,
            "abc":request.abc,"input_abc":request.abc,"instrumental_only":request.instrumental_only,
            "fade_in":request.fade_in,"fade_out":request.fade_out,"mp3_bitrate":request.mp3_bitrate}),
        song: None,
        songs: vec![],
        message: format!("{name} · {}", profile.recipe.variant),
        code: None,
        params: None,
        playlist_id: request.playlist_id.clone(),
        laid: None,
        card_memory_short: false,
        tracks_asked: None,
        derived,
    };
    if let Err(error) = state
        .library
        .save_music_job(&stored_job(&job, stored_request(&request, source.map(|song| song.id.as_str())), attempt))
    {
        return reject(&request, StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    let stop = Arc::new(AtomicBool::new(false));
    state
        .audio_cpp_music_stops
        .write()
        .await
        .insert(job.id.clone(), stop.clone());
    state.jobs.write().await.insert(job.id.clone(), job.clone());
    let accepted = job.clone();
    let preview = payload.stream.then(|| Preview::start(&job.id));
    tokio::spawn(async move {
        let _lease = lease;
        let started = Instant::now();
        let rendered = render(&state, &profile, &job, &request, plan, payload, adapter_runtime, preview, &stop).await;
        let (outcome, backend) = match rendered {
            Ok((output, backend)) => (Ok(output), backend),
            Err(error) => (Err(error), None),
        };
        let component = profile
            .snapshot
            .asset(&profile.set.roles[&profile.recipe.primary])
            .expect("resolved model")
            .id;
        audio_cpp_music::complete_recipe(
            &state,
            &job.id,
            &profile.recipe.title,
            &profile.set.id,
            audio_cpp_music::RecipeRun { engine, set: component, elapsed: started.elapsed(), backend },
            outcome,
            &stop,
        )
        .await;
        state.audio_cpp_music_stops.write().await.remove(&job.id);
    });
    (StatusCode::ACCEPTED, Json(accepted))
}

impl Profile {
    pub(super) fn prepare_hoppou_v3(&self, dl: &Downloader, plan: &mut Plan, payload: &mut Payload) -> anyhow::Result<()> {
        if payload.hoppou_v3_scale == 0.0 {
            return Ok(());
        }
        let files = self.flash_extra_assets(dl, plan, HOPPOU_V3.id)
            .context("Install or repair the HoppouAI v3 Flash package before generating.")?;
        let lora = files.iter().copied().find(|asset| asset.id == "ace-flash-hoppouai-v3")
            .context("Missing HoppouAI v3 LoRA in the Flash package.")?;
        let path = dl.path_of(lora);
        payload.session.insert("lora".into(), json!(path.to_str().context("Invalid HoppouAI v3 path")?));
        payload.session.insert("lora_scale".into(), json!(payload.hoppou_v3_scale));
        plan.assets.extend(files);
        Ok(())
    }

    pub(super) fn prepare_render_assets(&self, dl: &Downloader, plan: &mut Plan, strength: f64) -> anyhow::Result<()> {
        if strength > 0.0 {
            let files = self.hissyfilter_assets(dl, plan)?;
            plan.assets.extend(files);
        }
        Ok(())
    }
}

fn adapter_work_dir(root: &FsPath) -> std::io::Result<tempfile::TempDir> {
    let root = root.canonicalize()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tempfile::Builder::new().permissions(std::fs::Permissions::from_mode(0o700)).tempdir_in(root)
    }
    #[cfg(not(unix))]
    tempfile::tempdir_in(root)
}

#[cfg(target_os = "linux")]
fn open_native_adapter(path: &FsPath) -> anyhow::Result<std::fs::File> {
    use std::ffi::CString;
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::OsStrExt;

    // O_NOFOLLOW protects only the last component of each openat lookup.
    let mut components = path.components().peekable();
    let mut parent: Option<std::fs::File> = None;
    while let Some(component) = components.next() {
        let name = CString::new(component.as_os_str().as_bytes())?;
        let dir = parent.as_ref().map_or(libc::AT_FDCWD, AsRawFd::as_raw_fd);
        let flags = if components.peek().is_some() {
            libc::O_PATH | libc::O_DIRECTORY
        } else {
            libc::O_RDONLY | libc::O_NONBLOCK
        };
        let fd = unsafe { libc::openat(dir, name.as_ptr(), flags | libc::O_NOFOLLOW | libc::O_CLOEXEC) };
        if fd < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        // openat returned a new descriptor owned by this File.
        parent = Some(unsafe { std::fs::File::from_raw_fd(fd) });
    }
    parent.context("Missing Flash adapter path")
}

#[cfg(target_os = "macos")]
fn open_native_adapter(path: &FsPath) -> anyhow::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    const O_NOFOLLOW_ANY: i32 = 0x20000000;
    const O_NONBLOCK: i32 = 0x0004;
    Ok(std::fs::File::options().read(true).custom_flags(O_NOFOLLOW_ANY | O_NONBLOCK).open(path)?)
}

#[cfg(windows)]
fn open_native_adapter(path: &FsPath) -> anyhow::Result<std::fs::File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_SHARE_READ,
    };

    // Pin every ancestor against replacement until the leaf handle is open.
    let absolute = std::path::absolute(path)?;
    let parents: Vec<_> = absolute.ancestors().skip(1).collect();
    let mut guards = Vec::new();
    for parent in parents.into_iter().rev() {
        let directory = std::fs::File::options().read(true).share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).open(parent)?;
        let metadata = directory.metadata()?;
        ensure!(metadata.is_dir() && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
            "Invalid or linked Flash adapter directory");
        guards.push(directory);
    }
    let file = std::fs::File::options().read(true).share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(absolute)?;
    ensure!(file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
        "Linked Flash adapter file");
    Ok(file)
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn open_native_adapter(_: &FsPath) -> anyhow::Result<std::fs::File> {
    anyhow::bail!("Cannot securely open a Flash adapter without following links on this platform")
}

impl Payload {
    pub(super) async fn prepare_adapter(
        &mut self, recipe: &Recipe, models: &FsPath,
    ) -> anyhow::Result<(PathBuf, Option<tempfile::TempDir>)> {
        let name = self.body["adapter"].as_str().context("Invalid adapter")?;
        ensure!(identifier(name), "Invalid adapter name");
        let models = models.to_owned();
        let filename = format!("{name}.safetensors");
        let allow_dit = recipe.dit_adapter_format.is_some();
        let kinds = recipe.adapter_kinds.clone();
        let offline = recipe.offline_flash_adapter();
        let native = recipe.uses_flash_server();
        let expected = self.adapter_slot.context("Missing Flash adapter slot")?;
        let (path, work) = tokio::task::spawn_blocking(move || {
            // Studio relocates only the hotstep root. Keep every descendant subject to no-follow checks.
            let relative = FsPath::new("models/recipes/hotstep-flash");
            let models = if native && models.ends_with(relative)
                && let Some(root) = models.ancestors().nth(relative.components().count())
                && let Some(target) = crate::model_storage::link_target(root)
            {
                ensure!(root.ends_with("hotstep") && target.is_absolute(), "Unexpected HOT-Step storage link");
                let metadata = target.symlink_metadata()?;
                ensure!(metadata.is_dir() && !metadata.is_symlink(), "Invalid HOT-Step storage target");
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
                    ensure!(metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
                        "Linked HOT-Step storage target");
                }
                let resolved = root.canonicalize()?;
                let home = resolved.parent().context("Missing HOT-Step storage home")?;
                ensure!(resolved.ends_with("hotstep") && crate::model_storage::home_in(home) == home
                    && resolved == target.canonicalize()?, "Unexpected HOT-Step storage target");
                resolved.join(relative)
            } else {
                models
            };
            let dir = models.join("adapters");
            let file = dir.join(filename);
            ensure!(file.is_file() && !file.is_symlink() && !dir.is_symlink(),
                "Flash adapter changed or disappeared");
            let (path, work) = if native {
                let work = adapter_work_dir(&std::env::temp_dir())?;
                let (prepared, dit) = adapter::prepare_for_render(file.clone(), work.path())?;
                ensure!(dit == (expected == "dit"), "Flash adapter slot changed");
                // Hoppou conversion already writes a private file. Native Hub IDs can be
                // replaced while HOT-Step starts, so validate and serve the same snapshot.
                let snapshot = if prepared == file {
                    let snapshot = work.path().join("adapter.safetensors");
                    let mut source = open_native_adapter(&file)?;
                    ensure!(source.metadata()?.is_file(), "Expected a regular Flash adapter file");
                    let mut target = std::fs::File::create_new(&snapshot)?;
                    std::io::copy(&mut source, &mut target)?;
                    snapshot
                } else {
                    prepared
                };
                (std::path::absolute(snapshot)?, Some(work))
            } else {
                (file, None)
            };
            // The server must receive a native file, never an unconverted Hoppou source.
            let slot = adapter::compatible_with_runtime(&path, allow_dit, &kinds, offline)
                .context("Flash adapter changed or disappeared")?;
            ensure!(!native || slot == expected, "Prepared Flash adapter slot changed");
            Ok::<_, anyhow::Error>((path, work))
        }).await??;
        if native {
            let (key, scale_key) = if expected == "dit" {
                ("dit_lora", "dit_lora_scale")
            } else {
                ("lora", "lora_scale")
            };
            let body = self.body.as_object_mut().context("Invalid Flash request")?;
            let scale = body.remove("adapter_scale").filter(Value::is_number).context("Invalid adapter scale")?;
            body.remove("adapter");
            body.insert(key.into(), json!(path.to_str().context("Invalid Flash adapter path")?));
            body.insert(scale_key.into(), scale);
        }
        Ok((path, work))
    }
}

async fn render(
    state: &AppState,
    profile: &Profile,
    job: &MusicJob,
    request: &CreateMusicJobRequest,
    mut plan: Plan,
    mut payload: Payload,
    adapter_runtime: Option<AdapterRuntime>,
    preview: Option<Preview>,
    stop: &Arc<AtomicBool>,
) -> anyhow::Result<(native_music_jobs::ShapedOutput, Option<&'static str>)> {
    let dl = profile.downloader(state).clone();
    if !state.engine_runtime.missing(plan.shared_cuda).is_empty() {
        return Err(anyhow::anyhow!("Install the selected GPU runtime before generating.")
            .context(RecipeFailure::Runtime));
    }
    profile.prepare_render_assets(&dl, &mut plan, payload.hissy_strength).context(RecipeFailure::Model)?;
    profile.prepare_hoppou_v3(&dl, &mut plan, &mut payload).context(RecipeFailure::Model)?;
    let assets = plan.assets;
    let cancelled = stop.clone();
    tokio::task::spawn_blocking(move || {
        for asset in assets {
            ensure!(!cancelled.load(Ordering::SeqCst), "Stopped.");
            ensure!(
                dl.is_installed(asset),
                "Install or repair {} before generating.",
                asset.label
            );
        }
        Ok::<_, anyhow::Error>(())
    })
    .await?.context(RecipeFailure::Model)?;
    let exe = plan.exe.context("Missing runtime").context(RecipeFailure::Runtime)?;
    let settings = job.generation_settings.clone();
    if profile.engine == audio_cpp_music::ENGINE {
        let acpp = state.acpp.clone();
        let stop = stop.clone();
        let keep = models_kept(state).await;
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
            task: "gen".to_string(),
            mode: if payload.stream { Mode::Streaming } else { Mode::Offline },
            session_options: session,
            load_options: Default::default(),
            default_request_options: Default::default(),
            busy_timeout_ms: None,
            output_rate: None,
        };
        return tokio::task::spawn_blocking(move || {
            let reply = acpp.music_task(
                plan.build,
                entry,
                payload.body,
                &stop,
                cached_engine_gpu,
                keep,
                || {},
                Some((&exe, preview.as_ref())),
            ).context(RecipeFailure::Render)?;
            let output = audio_cpp_music::shape(&reply, &settings).context(RecipeFailure::Output)?;
            // A selected audio.cpp build (or a DLL in its log) is not a job's compute device.
            Ok((output, None))
        })
        .await?;
    }
    let run = async {
        // The server opens a converted adapter after accepting the synth request.
        let _adapter_work = if payload.body.get("adapter").is_some() {
            let (file, work) = payload.prepare_adapter(&profile.recipe, &plan.model_dir).await?;
            if let Some(runtime) = adapter_runtime {
                let (audio, details) = state.training.render_flash_adapter(
                    &plan.paths, &file, payload.body, state.engine_runtime.library_dir(), runtime
                ).await?;
                return Ok((audio, details, None));
            }
            work
        } else {
            None
        };
        if profile.engine == ACEMUSIC {
            acemusic::render(&profile.recipe, &exe, &plan.paths, plan.build, payload.body,
                payload.recording, preview.as_ref(), stop).await
        } else {
            hotstep(&exe, &plan.model_dir, &profile.recipe,
                payload.body, payload.hissy_strength, preview.as_ref(), stop).await
        }
    };
    let (bytes, details, backend) = tokio::select! {
        outcome=tokio::time::timeout(Duration::from_secs(3600),run)=> outcome.context(RecipeFailure::Timeout)??,
        _=stream::cancelled(stop)=>anyhow::bail!("Stopped."),
    };
    if let Some(active) = state.jobs.write().await.get_mut(&job.id) {
        if let Some(score) = details["abc"].as_str().filter(|s| !s.is_empty() && s.len() <= 65536) {
            active.generation_settings["abc"] = json!(score);
        }
        if let Some(plan) = details.get("flash_plan") {
            active.generation_settings["plan"] = plan.clone();
        }
        if let Some(codes) = details.get("music_tokens") {
            active.generation_settings["audio_codes"] = codes.clone();
        }
    }
    let format = settings["output_format"].as_str().unwrap_or("flac").to_string();
    let fades = (
        request.fade_in.unwrap_or_default(),
        request.fade_out.unwrap_or_default(),
    );
    let bitrate = request.mp3_bitrate;
    let output = tokio::task::spawn_blocking(move || {
        native_music_jobs::shape_output(bytes, &format, bitrate, fades)
    }).await?.context(RecipeFailure::Output)?;
    Ok((output, backend))
}

pub(super) fn corpus_available(state: &AppState, plan: &Plan) -> bool {
    let check = || AdapterRuntime::for_plan(state, plan.shared_cuda).is_ok();
    if tokio::runtime::Handle::try_current().is_ok_and(|handle|
        handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
    {
        tokio::task::block_in_place(check)
    } else {
        check()
    }
}

pub(super) fn validate_hotstep_props(recipe: &Recipe, body: &Value, props: &Value) -> anyhow::Result<()> {
    if let Some(key) = &recipe.engine_key {
        ensure!(props["studio_protocol"] == "recipe-v1" && props["engine_key"].as_str() == Some(key.as_str()),
            "Installed runtime does not match this engine profile.");
    }
    ensure!(
        props["synth_ready"] == true,
        "Incompatible {} model files.",
        recipe.title
    );
    if recipe.hot_flash_score_v1 {
        ensure!(props["backend"] == "flash", "Expected a HOT-Step Flash backend.");
        for role in ["lm", "dit", "decoder"] {
            let name = body[role].as_str().with_context(|| format!("Missing Flash model: {role}"))?;
            ensure!(!name.trim().is_empty() && !name.contains(['/', '\\', ':'])
                && props[role].as_array().is_some_and(|models|
                    models.iter().all(Value::is_string) && models.contains(&body[role])),
                "Flash runtime does not offer the requested {role} model: {name}");
        }
    } else {
        ensure!(!recipe.abc || props["studio_abc"] == true, "Update the runtime for ABC support.");
    }
    ensure!(
        !recipe.adapters || recipe.adapter_runtime.is_some() || props["studio_adapters"] == true,
        "Update the runtime for adapter support."
    );
    Ok(())
}

pub(super) fn hissyfilter_status(status: u16) -> anyhow::Result<()> {
    match status {
        200..=299 => Ok(()),
        501 => anyhow::bail!("Install the Hissyfilter model before filtering HOT-Step Flash songs."),
        404 => anyhow::bail!("Update HOT-Step to a runtime with Hissyfilter support."),
        _ => anyhow::bail!("Hissyfilter failed (HTTP {status})."),
    }
}

pub(super) fn hissyfilter_wav(bytes: &[u8], filtered: bool) -> anyhow::Result<(u32, u16, u32)> {
    let size = bytes.get(4..8).context("Missing WAV header")?;
    ensure!(u64::from(u32::from_le_bytes(size.try_into()?)) + 8 == bytes.len() as u64,
        "Invalid Hissyfilter WAV length");
    let mut data = bytes;
    let (spec, frames, samples) = {
        let reader = hound::WavReader::new(&mut data).context("Invalid Hissyfilter WAV")?;
        (reader.spec(), reader.duration(), reader.len())
    };
    ensure!(spec.sample_rate > 0 && frames > 0 && samples == frames * u32::from(spec.channels)
        && u64::from(samples) * u64::from(spec.bits_per_sample.div_ceil(8)) <= data.len() as u64,
        "Empty or truncated Hissyfilter WAV");
    if filtered {
        ensure!(spec.sample_format == hound::SampleFormat::Float && spec.bits_per_sample == 32,
            "Expected float32 WAV from Hissyfilter");
    }
    Ok((spec.sample_rate, spec.channels, frames))
}

pub(super) fn check_filtered_wav(bytes: &[u8], original: (u32, u16, u32)) -> anyhow::Result<()> {
    ensure!(hissyfilter_wav(bytes, true)? == original,
        "Hissyfilter changed the sample rate, channel count or frame count.");
    Ok(())
}

async fn hotstep(
    exe: &FsPath,
    models: &FsPath,
    recipe: &Recipe,
    body: Value,
    hissy_strength: f64,
    preview: Option<&Preview>,
    stop: &AtomicBool,
) -> anyhow::Result<(Vec<u8>, Value, Option<&'static str>)> {
    let route = &recipe.route;
    let (child, http, url, props) = if route == "flash" && recipe.hot_flash_native_v1 {
        hotstep_runtime::start_flash_with_plugins(exe, models, &body, stop).await
    } else {
        hotstep_runtime::start(exe, models, &format!("/{route}/props"), stop).await
    }.context(RecipeFailure::Runtime)?;
    validate_hotstep_props(recipe, &body, &props)?;
    let accepted =
        hotstep_runtime::json_response(http.post(format!("{url}/{route}/synth")).json(&body).send().await?).await?;
    let id = accepted["job_id"]
        .as_str()
        .or_else(|| accepted["id"].as_str())
        .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .context("Invalid native job ID")?;
    let listen = async {
        if let Some(preview) = preview {
            let response = http
                .get(format!("{url}/{route}/stream"))
                .query(&[("id", id)])
                .timeout(Duration::from_secs(3600))
                .send()
                .await?
                .error_for_status()?;
            preview.hotstep(response).await?;
        }
        Ok::<_, anyhow::Error>(())
    };
    let wait = async {
        loop {
            let details =
                hotstep_runtime::json_response(http.get(format!("{url}/job")).query(&[("id", id)]).send().await?)
                    .await?;
            match details["status"].as_str() {
                Some("done" | "completed") => return Ok::<_, anyhow::Error>(details),
                Some("failed" | "error" | "cancelled") => anyhow::bail!("{}: {}", recipe.title, details["error"]),
                _ => tokio::time::sleep(Duration::from_millis(300)).await,
            }
        }
    };
    let ((), details) = tokio::try_join!(listen, wait)?;
    let reply = http
        .get(format!("{url}/job"))
        .query(&[("id", id), ("result", "1")])
        .send()
        .await?
        .error_for_status()?;
    let mut wav = reply.bytes().await?;
    if hissy_strength > 0.0 {
        ensure!(!stop.load(Ordering::SeqCst), "Stopped.");
        let original = hissyfilter_wav(&wav, false)?;
        let response = http.post(format!("{url}/hissyfilter"))
            .query(&[("strength", hissy_strength.to_string()), ("out_fmt", "f32".into())])
            .header("Content-Type", "audio/wav")
            .timeout(Duration::from_secs(3600))
            .body(wav)
            .send().await?;
        hissyfilter_status(response.status().as_u16())?;
        wav = response.bytes().await?;
        check_filtered_wav(&wav, original)?;
    }
    Ok((wav.to_vec(), details, child.dit_backend()))
}

#[cfg(test)]
mod audio_overlap_tests {
    use super::*;

    fn profile(engine: &'static str, with_extras: bool) -> Profile {
        let mut table: Value = serde_json::from_str(include_str!("../../../../distribution/components-src/ace-music.json")).unwrap();
        if with_extras {
            let extras: Value = serde_json::from_str(include_str!("../../../../distribution/components-src/flash-extras.json")).unwrap();
            table["files"].as_object_mut().unwrap().extend(extras["files"].as_object().unwrap().clone());
        }
        let fields = table["sets"]["audio.cpp"][0]["recipe"]["fields"].as_array_mut().unwrap();
        if !fields.iter().any(|field| field["key"] == "pipeline_overlap") {
            let release = fields.iter().position(|field| field["key"] == "stage_release").unwrap();
            fields.insert(release + 1, json!({
                "key":"pipeline_overlap","type":"select","options":["auto","on","off"],
                "default":"auto","omit_session_value":"auto","session":true,
                "label":{"en":"Pipeline overlap"},"when":{"stream":false}
            }));
        }
        let snapshot = components::ModelSets::fixture(engine, table);
        let set = snapshot.sets().unwrap()[0].clone();
        let recipe = Recipe::decode(engine, &set, set.recipe.as_ref().unwrap()).unwrap();
        Profile { engine, set, recipe, snapshot }
    }

    fn request() -> CreateMusicJobRequest {
        serde_json::from_value(json!({"style":"Rock","lyrics":"Hello","seed":42,"duration_seconds":120})).unwrap()
    }

    fn fixture_plan(profile: &Profile, dl: &Downloader) -> Plan {
        let build = if cfg!(target_os = "macos") { Build::Metal } else { Build::Cpu };
        let plan = profile.resolve(dl, build).unwrap();
        assert!(plan.exe.is_some(), "Missing fixture runtime: {}", plan.runtime_key);
        plan
    }

    #[test]
    fn recording_replay_and_resume_keep_source_and_original_inputs_on_all_four_profiles() {
        let temp = tempfile::tempdir().unwrap();
        let dl = Downloader::new(temp.path().to_owned());
        let table = serde_json::from_str(include_str!("../../../../distribution/components-src/ace-music.json")).unwrap();
        let snapshot = components::ModelSets::fixture(ACEMUSIC, table);
        let sets = snapshot.sets().unwrap();
        assert_eq!(sets.len(), 4);
        for set in sets {
            let recipe = Recipe::decode(ACEMUSIC, set, set.recipe.as_ref().unwrap()).unwrap();
            let profile = Profile { engine: ACEMUSIC, set: set.clone(), recipe, snapshot: snapshot.clone() };
            let plan = fixture_plan(&profile, &dl);
            for auto in [false, true] {
                let mut song = request();
                song.parameters.insert("source_song_id".into(), json!("recording-1"));
                if auto {
                    song.duration_seconds = None;
                    song.parameters.insert("auto_duration".into(), json!(true));
                } else {
                    song.parameters.insert("source_start".into(), json!(1.25));
                    song.parameters.insert("source_end".into(), json!(6));
                    song.parameters.insert("plan".into(), json!("input plan"));
                }
                let submitted = profile.payload(&mut song, &plan).unwrap();
                assert!(submitted.stream && submitted.recording.is_none());
                assert_eq!(submitted.body["streaming"], true);
                assert_eq!(submitted.body["source_start"], if auto { json!(0) } else { json!(1.25) });
                assert_eq!(submitted.body["source_end"], if auto { json!(-1) } else { json!(6) });
                assert_eq!(submitted.body.get("duration").is_none(), auto);
                if auto {
                    assert_eq!(submitted.body["duration_mode"], "auto");
                }
                for key in ["source_song_id", "music_tokens", "source_tokens", "src_latents"] {
                    assert!(submitted.body.get(key).is_none());
                }
                let saved = stored_request(&song, Some("finished-song"));
                assert_eq!(saved["parameters"]["source_song_id"], "recording-1");
                for key in ["source_start", "source_end"] {
                    assert_eq!(saved["parameters"][key], submitted.body[key]);
                }
                for key in ["source_tokens", "src_latents", "path"] {
                    assert!(saved["parameters"].get(key).is_none());
                }
                let mut resumed = serde_json::from_value(saved.clone()).unwrap();
                assert_eq!(profile.payload(&mut resumed, &plan).unwrap().body, submitted.body);
                let mut replay = serde_json::from_value(saved).unwrap();
                let finished = json!({"abc":"final score","plan":"final plan"});
                let replayed = profile.replay_payload(&mut replay, &plan, &finished, Some(&json!("123,456"))).unwrap();
                assert_eq!(replayed.body, submitted.body);
                assert_eq!(replay.parameters, song.parameters);
            }
        }
    }

    #[test]
    fn recording_rejects_untrusted_parameters_and_incompatible_profiles() {
        let temp = tempfile::tempdir().unwrap();
        let dl = Downloader::new(temp.path().to_owned());
        let mut ace = profile(ACEMUSIC, true);
        let plan = fixture_plan(&ace, &dl);
        let mut recording = request();
        recording.parameters.insert("source_song_id".into(), json!("recording-1"));
        for (key, value) in [
            ("source_song_id", json!("")), ("source_song_id", json!("../sample")),
            ("source_song_id", json!(42)), ("source_song_id", json!("https://example.org/song")),
            ("source_start", json!(-1)), ("source_start", json!("0")), ("source_start", json!(600)),
            ("source_end", json!(null)), ("source_end", json!(-2)), ("source_end", json!(600.01)),
            ("source_end", json!(0)), ("source_end", json!(0.07)), ("source_end", json!(false)),
            ("stream", json!(false)), ("music_tokens", json!("123,456")), ("source_tokens", json!("1,2")),
            ("src_latents", json!([1,2])), ("source_path", json!("track.wav")), ("path", json!("track.wav")),
        ] {
            let mut invalid = recording.clone();
            invalid.parameters.insert(key.into(), value);
            assert!(ace.payload(&mut invalid, &plan).is_err(), "{key}");
        }
        for key in ["source_start", "source_end"] {
            let mut missing = request();
            missing.parameters.insert(key.into(), json!(1));
            assert!(ace.payload(&mut missing, &plan).is_err());
        }
        let other = profile(audio_cpp_music::ENGINE, false);
        assert!(other.payload(&mut recording.clone(), &fixture_plan(&other, &dl)).is_err());
        let original = ace.set.id.clone();
        ace.set.id = "unknown".into();
        assert!(ace.payload(&mut recording.clone(), &plan).is_err());
        ace.set.id = original;
        let runtime = ace.recipe.runtimes.remove(&plan.runtime_key).unwrap();
        ace.recipe.runtimes.insert(plan.runtime_key.clone(), vec!["old-server".into()]);
        assert!(ace.payload(&mut recording.clone(), &plan).is_err());
        ace.recipe.runtimes.insert(plan.runtime_key.clone(), runtime);
        let codes = ace.recipe.fields.iter().position(|field| field.key == "music_tokens").unwrap();
        ace.recipe.fields[codes].wire = Some("source_tokens".into());
        assert!(ace.payload(&mut request(), &plan).is_err());
        ace.recipe.fields[codes].wire = None;
        ace.recipe.fields[codes].key = "source_song_id".into();
        assert!(ace.payload(&mut request(), &plan).is_err());
        ace.recipe.fields.remove(codes);
        assert!(ace.payload(&mut recording, &plan).is_err());
    }

    #[test]
    fn plain_music_codes_still_work_offline_with_or_without_a_plan() {
        let temp = tempfile::tempdir().unwrap();
        let dl = Downloader::new(temp.path().to_owned());
        let ace = profile(ACEMUSIC, false);
        let plan = fixture_plan(&ace, &dl);
        for supplied in [false, true] {
            let mut song = request();
            song.parameters.insert("stream".into(), json!(false));
            song.parameters.insert("music_tokens".into(), json!("1,2"));
            if supplied {
                song.parameters.insert("plan".into(), json!("saved"));
            }
            let payload = ace.payload(&mut song, &plan).unwrap();
            assert!(!payload.stream && payload.recording.is_none());
            assert_eq!(payload.body["streaming"], false);
            assert_eq!(payload.body["music_tokens"], "1,2");
            assert_eq!(payload.body.get("plan").is_some(), supplied);
            assert!(payload.body.get("source_start").is_none() && payload.body.get("redo").is_none());
        }
    }

    #[test]
    fn hoppou_v3_uses_managed_session_only_on_submit_and_replay() {
        let temp = tempfile::tempdir().unwrap();
        let dl = Downloader::new(temp.path().to_owned());
        for scale in [None, Some(0.0), Some(0.75), Some(1.5), Some(f64::from(f32::from_bits(1))), Some(f64::from(f32::MAX))] {
            let enabled = scale.is_some_and(|value| value > 0.0);
            let profile = profile(audio_cpp_music::ENGINE, enabled);
            for stream in [false, true] {
                let mut song = request();
                song.parameters.insert("stream".into(), json!(stream));
                if let Some(scale) = scale {
                    song.parameters.insert(HOPPOU_SCALE.into(), json!(scale));
                }
                let mut plan = fixture_plan(&profile, &dl);
                let submitted = profile.payload(&mut song, &plan).unwrap();
                let saved = stored_request(&song, None);
                assert_eq!(saved["parameters"].get(HOPPOU_SCALE), scale.map(Value::from).as_ref());
                let mut replay = serde_json::from_value(saved.clone()).unwrap();
                let mut replay_plan = fixture_plan(&profile, &dl);
                let replayed = profile.replay_payload(&mut replay, &replay_plan, &saved, None).unwrap();
                assert_eq!(replay.parameters, song.parameters);
                for (mut payload, plan) in [(submitted, &mut plan), (replayed, &mut replay_plan)] {
                    let base = plan.assets.len();
                    profile.prepare_hoppou_v3(&dl, plan, &mut payload).unwrap();
                    assert_eq!(payload.stream, stream);
                    for key in [HOPPOU_SCALE, "lora", "lora_scale", "ace_music.lora", "ace_music.lora_scale"] {
                        assert!(payload.body["options"].get(key).is_none());
                        if key != HOPPOU_SCALE {
                            assert!(saved["parameters"].get(key).is_none());
                        }
                    }
                    assert!(!payload.session.contains_key(HOPPOU_SCALE));
                    if enabled {
                        let extra = &plan.assets[base..];
                        assert_eq!(extra.iter().map(|asset| asset.id).collect::<Vec<_>>(),
                            ["ace-flash-hoppouai-v3", "ace-flash-hoppouai-notice"]);
                        assert!(extra.iter().all(|asset| !dl.is_installed(asset)));
                        assert_eq!(payload.session["lora"], json!(dl.path_of(extra[0])));
                        assert_eq!(payload.session["lora_scale"], json!(scale.unwrap()));
                    } else {
                        assert_eq!(plan.assets.len(), base);
                        assert!(!payload.session.contains_key("lora") && !payload.session.contains_key("lora_scale"));
                    }
                }
            }
        }
    }

    #[test]
    fn hoppou_v3_rejects_json_scales_that_underflow_float32() {
        let profile = profile(audio_cpp_music::ENGINE, false);
        let temp = tempfile::tempdir().unwrap();
        let plan = fixture_plan(&profile, &Downloader::new(temp.path().to_owned()));
        for literal in ["1e-300", "-1e-300"] {
            let input = format!(r#"{{"style":"Rock","parameters":{{"hoppou_v3_scale":{literal}}}}}"#);
            let mut song: CreateMusicJobRequest = serde_json::from_str(&input).unwrap();
            let error = profile.payload(&mut song, &plan).err().expect("Underflow accepted");
            assert!(error.to_string().contains(HOPPOU_SCALE), "{error}");
        }
    }

    #[test]
    fn hoppou_v3_rejects_invalid_requests_and_missing_package() {
        let mut profile = profile(audio_cpp_music::ENGINE, false);
        let temp = tempfile::tempdir().unwrap();
        let dl = Downloader::new(temp.path().to_owned());
        let mut plan = fixture_plan(&profile, &dl);
        for value in [json!(-1), json!(1e-50), json!(3.5e38), json!("0.5"), json!(null), json!(false),
            json!("../adapter.safetensors"), json!("ace-flash-hoppouai-v3"), json!({"path":"file"}), json!([])] {
            let mut song = request();
            song.parameters.insert(HOPPOU_SCALE.into(), value);
            assert!(profile.payload(&mut song.clone(), &plan).is_err());
            assert!(profile.replay_payload(&mut song, &plan, &json!({}), None).is_err());
        }
        for key in ["lora", "lora_scale", "ace_music.lora", "ace_music.lora_scale", "lora_path", "hoppou_v3", "adapter"] {
            let mut song = request();
            song.parameters.insert(key.into(), json!("ace-flash-hoppouai-v3"));
            assert!(profile.payload(&mut song, &plan).is_err(), "{key}");
        }
        let mut song = request();
        song.parameters.insert(HOPPOU_SCALE.into(), json!(1));
        let mut payload = profile.payload(&mut song, &plan).unwrap();
        let error = profile.prepare_hoppou_v3(&dl, &mut plan, &mut payload).unwrap_err();
        assert!(error.to_string().contains("Install or repair"));
        assert!(!payload.session.contains_key("lora") && !payload.session.contains_key("lora_scale"));
        profile.recipe.acpp_flash_score_v1 = false;
        for scale in [0, 1] {
            song.parameters.insert(HOPPOU_SCALE.into(), json!(scale));
            assert!(profile.payload(&mut song.clone(), &plan).is_err());
            assert!(profile.replay_payload(&mut song.clone(), &plan, &json!({}), None).is_err());
        }
    }

    #[test]
    fn hoppou_v3_rejects_other_flash_engines() {
        let temp = tempfile::tempdir().unwrap();
        let dl = Downloader::new(temp.path().to_owned());
        for engine in [hotstep_cover::ENGINE, ACEMUSIC] {
            let profile = profile(engine, true);
            let plan = fixture_plan(&profile, &dl);
            let mut song = request();
            profile.payload(&mut song, &plan).unwrap();
            song.parameters.insert(HOPPOU_SCALE.into(), json!(0.75));
            assert!(profile.payload(&mut song.clone(), &plan).is_err(), "{engine}");
            assert!(profile.replay_payload(&mut song, &plan, &json!({}), None).is_err(), "{engine}");
        }
    }

    #[test]
    fn hoppou_v3_reserves_catalogue_and_runtime_names_even_when_off() {
        let mut profile = profile(audio_cpp_music::ENGINE, true);
        let temp = tempfile::tempdir().unwrap();
        let mut plan = fixture_plan(&profile, &Downloader::new(temp.path().to_owned()));
        for name in [HOPPOU_SCALE, "lora", "lora_scale", "ace_music.lora", "ace_music.lora_scale"] {
            plan.paths.insert(name.into(), plan.primary.clone());
            assert!(profile.payload(&mut request(), &plan).is_err(), "{name}");
            plan.paths.remove(name);
            let mut field = profile.recipe.fields[0].clone();
            field.wire = Some(name.into());
            profile.recipe.fields.push(field);
            assert!(profile.payload(&mut request(), &plan).is_err(), "{name}");
            let mut field = profile.recipe.fields.pop().unwrap();
            field.wire = None;
            field.key = name.into();
            profile.recipe.fields.push(field);
            assert!(profile.payload(&mut request(), &plan).is_err(), "{name}");
            profile.recipe.fields.pop();
        }
    }

    #[test]
    fn offline_overlap_is_session_only_on_submit_and_replay() {
        let profile = profile(audio_cpp_music::ENGINE, false);
        let temp = tempfile::tempdir().unwrap();
        let plan = fixture_plan(&profile, &Downloader::new(temp.path().to_owned()));
        for (mode, release, expected) in [
            (None, false, None),
            (Some("auto"), true, None),
            (Some("on"), false, Some("on")),
            (Some("off"), false, Some("off")),
            (Some("off"), true, Some("off")),
        ] {
            let mut song = request();
            song.parameters.insert("stream".into(), json!(false));
            song.parameters.insert("stage_release".into(), json!(release));
            if let Some(mode) = mode {
                song.parameters.insert("pipeline_overlap".into(), json!(mode));
            }
            let submitted = profile.payload(&mut song, &plan).unwrap();
            let replayed = profile.replay_payload(&mut song, &plan, &json!({}), None).unwrap();
            for payload in [submitted, replayed] {
                assert_eq!(payload.session.get("pipeline_overlap"), expected.map(Value::from).as_ref());
                assert!(payload.body["options"].get("pipeline_overlap").is_none());
            }
        }
    }

    #[test]
    fn forced_overlap_rejects_stage_release_and_streaming_on_submit_and_replay() {
        let profile = profile(audio_cpp_music::ENGINE, false);
        let temp = tempfile::tempdir().unwrap();
        let plan = fixture_plan(&profile, &Downloader::new(temp.path().to_owned()));
        for stream in [false, true] {
            let mut song = request();
            song.parameters.insert("stream".into(), json!(stream));
            song.parameters.insert("pipeline_overlap".into(), json!("on"));
            if !stream {
                song.parameters.insert("stage_release".into(), json!(true));
            }
            for result in [
                profile.payload(&mut song.clone(), &plan),
                profile.replay_payload(&mut song, &plan, &json!({}), None),
            ] {
                let message = result.err().expect("Invalid overlap accepted").to_string();
                assert!(message.contains("pipeline_overlap"), "{message}");
                if !stream {
                    assert!(message.contains("stage_release"), "{message}");
                }
            }
        }
    }
}

#[cfg(test)]
mod native_adapter_tests {
    use super::*;
    use super::super::adapter::fixtures;

    fn flash_profile(king: bool, native: bool) -> Profile {
        let engine = hotstep_cover::ENGINE;
        let mut table: Value = serde_json::from_str(include_str!("../../../../distribution/components-src/ace-music.json")).unwrap();
        let raw = &mut table["sets"][engine][0]["recipe"];
        raw.as_object_mut().unwrap().remove("hot_flash_native_v1");
        if king {
            raw["adapter_runtime"] = json!("flash-server");
            for field in raw["fields"].as_array_mut().unwrap() {
                if let Some(when) = field.get_mut("when").and_then(Value::as_object_mut) {
                    when.remove("adapter");
                }
                if field["key"] == "generate_score" {
                    field["default"] = json!(false);
                }
            }
        }
        if native {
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
            raw["hot_flash_native_v1"] = json!({"groups":{"arrangement":{"en":"Plan"},"adapter_mix":{"en":"Mix"}},
                "fields":fields});
        }
        let snapshot = components::ModelSets::fixture(engine, table);
        let set = snapshot.sets().unwrap()[0].clone();
        let recipe = Recipe::decode(engine, &set, set.recipe.as_ref().unwrap()).unwrap();
        Profile { engine, set, recipe, snapshot }
    }

    fn king() -> Profile {
        flash_profile(true, false)
    }

    fn request(parameters: Value) -> CreateMusicJobRequest {
        serde_json::from_value(json!({"style":"rock","lyrics":"test","seed":42,"parameters":parameters})).unwrap()
    }

    fn render_fixture() -> (Profile, Plan, tempfile::TempDir) {
        let profile = king();
        let root = adapter_work_dir(&std::env::temp_dir()).unwrap();
        let build = if cfg!(target_os = "macos") { Build::Metal } else { Build::Cpu };
        let plan = profile.resolve(&Downloader::new(root.path().to_owned()), build).unwrap();
        (profile, plan, root)
    }

    fn write_adapter(plan: &Plan, base: &str, factors: fixtures::Factors<'_>) -> PathBuf {
        let dir = plan.model_dir.join("adapters");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("choice.safetensors");
        let (tensors, size) = fixtures::header(&[(base, factors)]);
        let header = serde_json::to_vec(&tensors).unwrap();
        let mut data = (header.len() as u64).to_le_bytes().to_vec();
        data.extend(header);
        data.extend(1.0f32.to_le_bytes().repeat(size as usize / 4));
        std::fs::write(&path, data).unwrap();
        path
    }

    #[test]
    fn flash_plugin_fields_and_payloads_match_the_embedded_catalogue() {
        let profile = flash_profile(false, true);
        let (_, plan, _root) = render_fixture();
        let catalogue: Value = serde_json::from_str(include_str!("../../../../app/services/hotFlashPlugins.json")).unwrap();
        let fields: Vec<_> = profile.recipe.fields.iter()
            .filter(|field| field.group.as_deref() == Some("flash_plugins")).collect();
        assert_eq!(fields.len(), 3 + 61);
        assert!(fields.iter().all(|field| field.wire.is_none() && !field.session));
        for (field, key) in fields.iter().zip(["flash_solver", "flash_scheduler", "flash_shift"]) {
            assert_eq!(field.key, key);
            for lang in ["en", "ru", "zh", "ja", "ko", "de", "pt", "hu", "sl"] {
                assert!(!profile.recipe.groups["flash_plugins"][lang].trim().is_empty());
                assert!(!field.label[lang].trim().is_empty() && !field.hint[lang].trim().is_empty());
            }
        }
        assert_eq!(fields[2].default, 1);
        assert_eq!((fields[2].min, fields[2].max), (Some(0.01), Some(20.0)));
        let mut controls = fields[3..].iter();
        for (selector, list, count, prefix, wire) in [
            (fields[0], "solvers", 21, "s", "infer_method"),
            (fields[1], "schedulers", 9, "t", "scheduler"),
        ] {
            let plugins = catalogue[list].as_array().unwrap();
            assert_eq!(plugins.len(), count);
            assert_eq!(selector.default, "native");
            assert_eq!(selector.options.len(), count + 1);
            assert_eq!(selector.options[0], "native");
            for (index, plugin) in plugins.iter().enumerate() {
                let name = plugin["name"].as_str().unwrap();
                assert_eq!(selector.options[index + 1], name);
                let mut song = request(json!({}));
                song.parameters.insert(selector.key.clone(), json!(name));
                let body = profile.payload(&mut song, &plan).unwrap().body;
                assert_eq!(body[wire], name);
                assert_eq!(body.get("flow_shift"), (list == "schedulers").then(|| json!(1)).as_ref());
                assert!(!body.as_object().unwrap().keys().any(|key| key.starts_with("flash_")));
                let mut expected = json!({});
                for param in plugin["params"].as_array().unwrap() {
                    let field = controls.next().unwrap();
                    let key = param["key"].as_str().unwrap();
                    assert_eq!(field.key, format!("flash_{prefix}{index}_{key}"));
                    assert_eq!(field.when, BTreeMap::from([(selector.key.clone(), json!(name))]));
                    assert_eq!(field.label["en"], param["label"].as_str().unwrap());
                    assert_eq!(field.hint["en"], param["hint"].as_str().unwrap());
                    assert_eq!(field.default, param["default"]);
                    assert_eq!(song.parameters[&field.key], field.default);
                    expected[format!("{name}:{key}")] = field.default.clone();
                }
                if expected == json!({}) {
                    assert!(body.get("plugin_params").is_none());
                } else {
                    assert_eq!(body["plugin_params"], expected);
                }
            }
        }
        assert!(controls.next().is_none());
    }

    #[test]
    fn flash_plugins_leave_native_and_legacy_requests_unchanged() {
        let (_, plan, _root) = render_fixture();
        for king in [false, true] {
            for native in [false, true] {
                let profile = flash_profile(king, native);
                assert_eq!(profile.recipe.groups.contains_key("flash_plugins"), native);
                let mut song = request(json!({"sampler_mode":"ab3"}));
                let body = profile.payload(&mut song, &plan).unwrap().body;
                assert_eq!(body["sampler"], "ab3");
                assert_eq!(body["steps"], 15);
                assert!(!body.as_object().unwrap().keys().any(|key| key.starts_with("flash_")
                    || matches!(key.as_str(), "infer_method" | "scheduler" | "flow_shift" | "plugin_params")));
                assert!(!song.parameters.contains_key("flash_shift"));
                if native {
                    let mut explicit = request(json!({"sampler_mode":"ab3","flash_solver":"native",
                        "flash_scheduler":"native"}));
                    assert_eq!(profile.payload(&mut explicit, &plan).unwrap().body, body);
                    assert_eq!(profile.replay_payload(&mut explicit, &plan, &json!({}), None).unwrap().body, body);
                    assert_eq!(explicit.parameters, song.parameters);
                } else {
                    assert!(!song.parameters.keys().any(|key| key.starts_with("flash_")));
                    assert!(profile.payload(&mut request(json!({"flash_solver":"heun"})), &plan).is_err());
                }
            }
        }
    }

    #[test]
    fn flash_plugins_replay_exact_values_with_adapter_offline_and_streaming() {
        let profile = flash_profile(false, true);
        let (_, plan, _root) = render_fixture();
        write_adapter(&plan, "blk.0.attn_q", fixtures::LORA);
        for stream in [false, true] {
            let mut song = request(json!({
                "stream":stream,"sampler_mode":"ab3","steps":21,"adapter":"choice","adapter_scale":0.6,
                "flash_solver":"md_confluence_v3","flash_scheduler":"md_ht_scheduler v5.1","flash_shift":1.23456,
                "flash_s12_seed":7,"flash_s12_rk_order":"4","flash_s12_concept_lock":false,
                "flash_s12_verbose":true,"flash_t6_verbose":false,"flash_t6_shift":2.34567
            }));
            song.duration_seconds = Some(120.0);
            let body = profile.payload(&mut song, &plan).unwrap().body;
            assert_eq!(body["infer_method"], "md_confluence_v3");
            assert_eq!(body["scheduler"], "md_ht_scheduler v5.1");
            assert_eq!(body["flow_shift"], 1.23456);
            assert_eq!(body["plugin_params"]["md_confluence_v3:seed"], 7);
            assert_eq!(body["plugin_params"]["md_confluence_v3:rk_order"], "4");
            assert_eq!(body["plugin_params"]["md_confluence_v3:concept_lock"], false);
            assert_eq!(body["plugin_params"]["md_confluence_v3:verbose"], true);
            assert_eq!(body["plugin_params"]["md_ht_scheduler v5.1:verbose"], false);
            assert_eq!(body["plugin_params"]["md_ht_scheduler v5.1:shift"], 2.34567);
            assert_eq!(body["sampler"], "ab3");
            assert_eq!(body["steps"], 21);
            assert_eq!(body["duration"], 120.0);
            assert_eq!(body["seed"], 42);
            assert_eq!(body["stream"], stream);
            assert_eq!(body["adapter"], "choice");
            assert_eq!(body["adapter_scale"], 0.6);
            let saved = stored_request(&song, None);
            let mut replay = serde_json::from_value(saved.clone()).unwrap();
            let repeated = flash_profile(true, true).replay_payload(&mut replay, &plan, &saved, None).unwrap();
            assert_eq!(repeated.body, body);
            assert_eq!(replay.parameters, song.parameters);
            assert!(king().replay_payload(&mut replay, &plan, &saved, None).is_err());
        }
    }

    #[test]
    fn flash_plugins_reject_unknown_inactive_and_invalid_options_before_render() {
        let profile = flash_profile(true, true);
        let (_, plan, _root) = render_fixture();
        for invalid in [
            json!({"flash_solver":"Heun"}), json!({"flash_scheduler":"heun"}),
            json!({"flash_scheduler":"md_ht_scheduler  v5.1"}), json!({"flash_solver":"../heun.lua"}),
            json!({"flash_solver":"stork2","flash_s18_substeps":12}), json!({"flash_t7_exponent":2}),
            json!({"flash_solver":"stork4","flash_s18_substeps":51}),
            json!({"flash_solver":"md_confluence_v3","flash_s12_concept_lock":1}),
            json!({"flash_solver":"md_confluence_v3","flash_s12_rk_order":4}),
            json!({"flash_scheduler":"power","flash_t7_exponent":0.49}),
            json!({"flash_shift":2}), json!({"flash_scheduler":"native","flash_shift":2}),
            json!({"flash_shift":1}), json!({"flash_scheduler":"native","flash_shift":1}),
            json!({"flash_scheduler":"linear","flash_shift":0}), json!({"flash_scheduler":"linear","flash_shift":20.1}),
            json!({"infer_method":"heun"}), json!({"scheduler":"power"}), json!({"flow_shift":1}),
            json!({"plugin_params":{"power:exponent":2}}),
        ] {
            let mut song = request(invalid.clone());
            assert!(profile.payload(&mut song.clone(), &plan).is_err(), "{invalid}");
            assert!(profile.replay_payload(&mut song, &plan, &json!({}), None).is_err(), "{invalid}");
        }
    }

    #[test]
    fn flash_plugins_reserve_generated_and_runtime_fields() {
        let profile = flash_profile(false, true);
        let raw = profile.set.recipe.as_ref().unwrap();
        for name in ["infer_method", "scheduler", "flow_shift", "plugin_params", "flash_solver",
            "flash_scheduler", "flash_shift", "flash_s10_beat_stability", "flash_t7_exponent"] {
            let mut set = profile.set.clone();
            set.roles.insert(name.into(), "other".into());
            assert!(Recipe::decode(profile.engine, &set, raw).is_err(), "{name}");
            for (key, wire) in [(name, "other"), ("other", name)] {
                let mut invalid = raw.clone();
                invalid["fields"].as_array_mut().unwrap().push(json!({
                    "key":key,"wire":wire,"type":"text","default":"","label":{"en":"extra"}
                }));
                assert!(Recipe::decode(profile.engine, &profile.set, &invalid).is_err(), "{key} -> {wire}");
            }
        }
        let mut invalid = raw.clone();
        invalid["groups"]["flash_plugins"] = json!({"en":"Duplicate"});
        assert!(Recipe::decode(profile.engine, &profile.set, &invalid).is_err());
    }

    #[test]
    fn native_controls_upgrade_only_opted_in_profiles_and_keep_score_defaults() {
        let legacy = flash_profile(false, false);
        let (_, plan, _root) = render_fixture();
        assert!(legacy.recipe.offline_flash_adapter());
        assert!(legacy.payload(&mut request(json!({"bpm":123})), &plan).is_err());
        assert!(king().payload(&mut request(json!({"adapter_plan":0.5})), &plan).is_err());
        for king in [false, true] {
            let profile = flash_profile(king, true);
            assert!(profile.recipe.uses_flash_server());
            assert!(profile.recipe.fields.iter().all(|field| !field.when.contains_key("adapter")));
            let adapter = profile.recipe.fields.iter().find(|field| field.key == "adapter").unwrap();
            assert!(adapter.label.values().all(|label| label == "LoRA"));
            let payload = profile.payload(&mut request(json!({"adapter_attn":0.2})), &plan).unwrap();
            assert_eq!(payload.body["abc"], !king);
            assert_eq!(payload.body["plan_caption_prompt"], false);
            for key in ["bpm", "keyscale", "timesignature", "language", "plan_caption", "plan_triggers"] {
                assert!(payload.body.get(key).is_none(), "{key}");
            }
            assert!(!payload.body.as_object().unwrap().keys().any(|key|
                key.starts_with("adapter") || key.contains("lora")));
        }
    }

    #[test]
    fn native_controls_leave_legacy_fields_and_wire_names_unchanged() {
        let (_, plan, _root) = render_fixture();
        for king in [false, true] {
            let mut profile = flash_profile(king, false);
            let mut raw = profile.set.recipe.as_ref().unwrap().clone();
            let fields = raw["fields"].as_array_mut().unwrap();
            for key in ["language", "plan_trigger_1", "plan_triggers", "lora_style"] {
                fields.push(json!({"key":key,"type":"text","label":{"en":key},"default":""}));
            }
            fields.push(json!({"key":"plan_caption_prompt","type":"boolean","label":{"en":"Prompt"},"default":true}));
            for key in ["bpm", "adapter_plan"] {
                fields.push(json!({"key":key,"type":"number","label":{"en":key},"default":-1}));
            }
            profile.recipe = Recipe::decode(profile.engine, &profile.set, &raw).unwrap();
            let mut song = request(json!({"language":" French ","plan_trigger_1":" first ",
                "plan_triggers":"legacy","lora_style":"jazz"}));
            let body = profile.payload(&mut song, &plan).unwrap().body;
            assert_eq!(body["language"], " French ");
            assert_eq!(body["plan_trigger_1"], " first ");
            assert_eq!(body["plan_triggers"], "legacy");
            assert_eq!(body["lora_style"], "jazz");
            assert_eq!(body["plan_caption_prompt"], true);
            assert_eq!(body["bpm"], -1);
            assert_eq!(body["adapter_plan"], -1);
        }
    }

    #[test]
    fn native_controls_allow_comparisons_and_angle_bracket_triggers_but_not_plan_markers() {
        let profile = flash_profile(false, true);
        let (_, plan, _root) = render_fixture();
        let caption = "intro < 10 seconds, chorus > 30 seconds";
        let mut song = request(json!({"plan_caption":caption,"plan_trigger_1":" <think>artist</think> ",
            "plan_trigger_2":"<|voice|>"}));
        let body = profile.payload(&mut song, &plan).unwrap().body;
        assert_eq!(body["plan_caption"], caption);
        assert_eq!(body["plan_triggers"], json!(["<think>artist</think>", "<|voice|>"]));
        for key in ["plan_caption", "keyscale", "timesignature"] {
            let literal = "<abc>intro</abc> <THINK> <verse>";
            let mut song = request(json!({}));
            song.parameters.insert(key.into(), json!(literal));
            assert_eq!(profile.payload(&mut song, &plan).unwrap().body[key], literal);
            for marker in ["<|", "<think>", "</think>"] {
                let mut song = request(json!({}));
                song.parameters.insert(key.into(), json!(format!("before {marker} after")));
                assert!(profile.payload(&mut song, &plan).is_err(), "{key}: {marker}");
            }
        }
    }

    #[test]
    fn native_controls_validate_plan_and_normalize_the_wire_request() {
        let profile = flash_profile(false, true);
        let (_, plan, _root) = render_fixture();
        let mut song = request(json!({"bpm":123.45,"keyscale":" F minor ","timesignature":" 3/4 ",
            "language":" ENG ","plan_caption":" intro\nverse ","plan_caption_prompt":true,
            "plan_trigger_1":" first ","plan_trigger_2":"second "}));
        let body = profile.payload(&mut song, &plan).unwrap().body;
        assert_eq!(body["bpm"], 123.45);
        assert_eq!(body["keyscale"], "F minor");
        assert_eq!(body["timesignature"], "3/4");
        assert_eq!(body["language"], "eng");
        assert_eq!(body["plan_caption"], "intro\nverse");
        assert_eq!(body["plan_caption_prompt"], true);
        assert_eq!(body["plan_triggers"], json!(["first", "second"]));
        assert!(body.get("plan_trigger_1").is_none() && body.get("plan_trigger_2").is_none());
        song.parameters.insert("plan_trigger_2".into(), json!("first"));
        song.parameters.insert("plan_caption".into(), json!("я".repeat(2048)));
        assert_eq!(profile.payload(&mut song, &plan).unwrap().body["plan_triggers"], json!(["first"]));
        for invalid in [
            json!({"bpm":0.079}), json!({"bpm":-0.5}), json!({"bpm":301}), json!({"language":"e1"}),
            json!({"language":"рус"}), json!({"timesignature":"3\n4"}), json!({"keyscale":"я".repeat(257)}),
            json!({"keyscale":"<|end|>"}), json!({"plan_caption":"</think>"}), json!({"plan_caption":" N/A "}),
            json!({"plan_caption":"я".repeat(2049)}), json!({"plan_caption_prompt":true,"plan_caption":" "}),
            json!({"plan_trigger_2":"я".repeat(2049)}), json!({"plan_triggers":["bad"]}),
            json!({"adapter_plan":1.01}), json!({"adapter_late":2.01}), json!({"lora_scale_attn":0.5}),
            json!({"dit_lora_scale_mid":0.5}), json!({"lora_plan_scale":0.5}), json!({"adapter_path":"bad"}),
        ] {
            assert!(profile.payload(&mut request(invalid.clone()), &plan).is_err(), "{invalid}");
        }
    }

    #[tokio::test]
    async fn native_controls_target_only_the_selected_snapshot_with_stream_and_score() {
        let (_, plan, _root) = render_fixture();
        for (base, prefix, other) in [
            ("blk.0.attn_q", "lora", "dit_lora"),
            ("backbone.layer.1.gdn.qkv", "dit_lora", "lora"),
        ] {
            write_adapter(&plan, base, fixtures::LORA);
            for king in [false, true] {
                let profile = flash_profile(king, true);
                let mut song = request(json!({"adapter":"choice","adapter_scale":0.7,"stream":true,
                    "adapter_plan":0.25,"adapter_attn":0,"adapter_delta":0.2,"adapter_mlp":0.4,
                    "adapter_early":0.6,"adapter_mid":1.5,"adapter_late":2,
                    "hissy_strength":0.5,"music_sampling_top_k":37}));
                song.abc = Some("K:C\nCDEF|".into());
                let mut payload = profile.payload(&mut song, &plan).unwrap();
                let (path, _work) = payload.prepare_adapter(&profile.recipe, &plan.model_dir).await.unwrap();
                let body = &payload.body;
                assert!(path.is_file() && body[prefix] == json!(path));
                assert!(payload.stream && body["stream"] == true && body["abc"] == true);
                assert_eq!(body["score"], "K:C\nCDEF|");
                assert_eq!(payload.hissy_strength, 0.5);
                assert_eq!(body["sampling"]["music"]["top_k"], 37);
                assert_eq!(body[format!("{prefix}_scale")], 0.7);
                for (dial, expected) in [("attn", 0.0), ("delta", 0.2), ("mlp", 0.4),
                    ("early", 0.6), ("mid", 1.5), ("late", 2.0)] {
                    assert_eq!(body[format!("{prefix}_scale_{dial}")].as_f64(), Some(expected));
                }
                assert_eq!(body["lora_plan_scale"].as_f64(), (prefix == "lora").then_some(0.25));
                assert!(body.get("dit_lora_plan_scale").is_none());
                assert!(!body.as_object().unwrap().keys().any(|key|
                    key.starts_with("adapter") || key.starts_with(other)));
            }
        }
    }

    #[test]
    fn native_controls_survive_managed_runtime_repin() {
        let profile = flash_profile(false, true);
        let mut raw = profile.set.recipe.as_ref().unwrap().clone();
        for (platform, ids) in raw["runtimes"].as_object_mut().unwrap().iter_mut() {
            let mut next = format!("recipe-hotstep-1a2b3c4d-{platform}");
            if ids[0] == next {
                next = format!("recipe-hotstep-2b3c4d5e-{platform}");
            }
            ids[0] = json!(next);
        }
        let recipe = Recipe::decode(profile.engine, &profile.set, &raw).unwrap();
        assert_ne!(recipe.runtimes, profile.recipe.runtimes);
        assert!(recipe.runtimes.keys().eq(profile.recipe.runtimes.keys()));
        assert!(recipe.hot_flash_native_v1 && recipe.uses_flash_server());
        assert!(recipe.fields.iter().any(|field| field.key == "adapter_plan"));
    }

    #[test]
    fn native_controls_reject_malformed_extensions_and_wire_injection() {
        let profile = flash_profile(false, true);
        let raw = profile.set.recipe.as_ref().unwrap();
        let rejected = |raw: &Value| Recipe::decode(profile.engine, &profile.set, raw).is_err();
        assert!(Recipe::decode(ACEMUSIC, &profile.set, raw).is_err());
        for (key, value) in [("trainer", Value::Null), ("hot_flash_score_v1", json!(false)),
            ("runtimes", json!({})),
            ("runtimes", json!({"linux-x86_64-cpu":["recipe-hotstep-12345678-windows-x86_64-cpu"]})),
            ("runtimes", json!({"linux-x86_64-cpu":["recipe-hotstep-d8a79c3e-linux-x86_64-cpu"]})),
            ("route", json!("other")), ("adapter_runtime", json!("other"))] {
            let mut invalid = raw.clone();
            invalid[key] = value;
            assert!(rejected(&invalid), "{key}");
        }
        for (index, key, value) in [
            (0, "step", json!(1)), (0, "type", json!("integer")), (0, "wire", json!("bpm")),
            (1, "key", json!("language")), (1, "key", json!("custom")), (1, "session", json!(true)),
            (2, "when", json!({"adapter":""})), (6, "default", json!(true)), (7, "type", json!("text")),
            (8, "max", json!(2)), (9, "group", json!("arrangement")), (10, "control", Value::Null),
        ] {
            let mut invalid = raw.clone();
            invalid["hot_flash_native_v1"]["fields"][index][key] = value;
            assert!(rejected(&invalid), "{index}: {key}");
        }
        let mut invalid = raw.clone();
        invalid["hot_flash_native_v1"]["fields"].as_array_mut().unwrap().pop();
        assert!(rejected(&invalid));
        let mut invalid = raw.clone();
        invalid["groups"]["arrangement"] = json!({"en":"Duplicate"});
        assert!(rejected(&invalid));
        for wire in ["plan_triggers", "dit_lora_scale_mid", "lora_scale_attn", "lora_plan_scale", "lora_path"] {
            let mut invalid = raw.clone();
            invalid["fields"].as_array_mut().unwrap().push(json!({
                "key":"extra","wire":wire,"label":{"en":"extra"},"type":"text","default":""
            }));
            assert!(rejected(&invalid), "{wire}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn king_native_work_dir_is_private_under_a_canonical_temp_root() {
        use std::os::unix::fs::{PermissionsExt, symlink};

        let root = tempfile::tempdir().unwrap();
        let real = root.path().join("real");
        let alias = root.path().join("alias");
        std::fs::create_dir(&real).unwrap();
        symlink(&real, &alias).unwrap();
        let work = adapter_work_dir(&alias).unwrap();
        assert_eq!(work.path().parent().unwrap(), real.canonicalize().unwrap());
        assert_eq!(work.path().metadata().unwrap().permissions().mode() & 0o777, 0o700);
    }

    #[test]
    fn king_native_snapshot_open_rejects_replaced_directory_and_leaf() {
        let root = adapter_work_dir(&std::env::temp_dir()).unwrap();
        let dir = root.path().join("adapters");
        let moved = root.path().join("moved");
        let file = dir.join("choice.safetensors");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(&file, b"original").unwrap();
        open_native_adapter(&file).unwrap();
        std::fs::rename(&dir, &moved).unwrap();
        #[cfg(windows)]
        junction::create(&moved, &dir).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&moved, &dir).unwrap();
        assert!(open_native_adapter(&file).is_err());
        #[cfg(windows)]
        std::fs::remove_dir(&dir).unwrap();
        #[cfg(unix)]
        {
            std::fs::remove_file(&dir).unwrap();
            std::fs::create_dir(&dir).unwrap();
            std::os::unix::fs::symlink(moved.join("choice.safetensors"), &file).unwrap();
            assert!(open_native_adapter(&file).is_err());
        }
    }

    #[tokio::test]
    async fn king_native_allows_only_managed_hotstep_relocation() {
        let profile = king();
        let build = if cfg!(target_os = "macos") { Build::Metal } else { Build::Cpu };
        for (managed, linked_models) in [(true, false), (false, false), (true, true)] {
            let temp = adapter_work_dir(&std::env::temp_dir()).unwrap();
            let root = temp.path().join("data").join("hotstep");
            let home = if managed {
                crate::model_storage::home_in(temp.path())
            } else {
                temp.path().join("unmanaged")
            };
            let target = home.join("hotstep");
            std::fs::create_dir_all(&target).unwrap();
            std::fs::create_dir(root.parent().unwrap()).unwrap();
            #[cfg(windows)]
            junction::create(&target, &root).unwrap();
            #[cfg(unix)]
            std::os::unix::fs::symlink(&target, &root).unwrap();
            let plan = profile.resolve(&Downloader::new(root.clone()), build).unwrap();
            let file = write_adapter(&plan, "blk.0.attn_q", fixtures::LORA);
            let mut payload = profile.payload(&mut request(json!({"adapter":"choice"})), &plan).unwrap();
            let models = target.join("models");
            if linked_models {
                let moved = temp.path().join("other-models");
                std::fs::rename(&models, &moved).unwrap();
                #[cfg(windows)]
                junction::create(&moved, &models).unwrap();
                #[cfg(unix)]
                std::os::unix::fs::symlink(&moved, &models).unwrap();
            }
            let prepared = payload.prepare_adapter(&profile.recipe, &plan.model_dir).await;
            if managed && !linked_models {
                let (snapshot, work) = prepared.unwrap();
                assert_eq!(snapshot.parent(), Some(work.as_ref().unwrap().path()));
                assert_eq!(std::fs::read(snapshot).unwrap(), std::fs::read(file).unwrap());
                assert_eq!(payload.body["abc"], false);
            } else {
                assert!(prepared.is_err(), "managed={managed}, linked_models={linked_models}");
            }
            #[cfg(windows)]
            {
                if linked_models {
                    std::fs::remove_dir(&models).unwrap();
                }
                std::fs::remove_dir(&root).unwrap();
            }
        }
    }

    #[tokio::test]
    async fn king_native_maps_lm_and_dit_without_enabling_abc() {
        let (profile, plan, _root) = render_fixture();
        assert!(!profile.recipe.offline_flash_adapter() && profile.recipe.uses_flash_corpus());
        let plain = profile.payload(&mut request(json!({})), &plan).unwrap();
        assert!(plain.adapter_slot.is_none() && plain.body["abc"] == false);
        assert!(plain.body.get("adapter").is_none() && plain.body.get("adapter_scale").is_none());
        for (base, factors, key, other) in [
            ("blk.0.attn_q", fixtures::DORA, "lora", "dit_lora"),
            ("backbone.layer.1.gdn.qkv", fixtures::LOKR, "dit_lora", "lora"),
        ] {
            let file = write_adapter(&plan, base, factors);
            let mut song = request(json!({"adapter":"choice","adapter_scale":0.75,"stream":true,
                "hissy_strength":0.5,"music_sampling_top_k":37}));
            let mut payload = profile.payload(&mut song, &plan).unwrap();
            assert_eq!(payload.body["adapter"], "choice");
            assert!(payload.body.get(key).is_none());
            let (_, work) = payload.prepare_adapter(&profile.recipe, &plan.model_dir).await.unwrap();
            let work = work.unwrap();
            assert_eq!(song.parameters["adapter"], "choice");
            let sent = FsPath::new(payload.body[key].as_str().unwrap());
            assert!(sent.is_absolute());
            assert_eq!(sent.parent(), Some(work.path()));
            let original = std::fs::read(&file).unwrap();
            write_adapter(&plan, base, fixtures::LORA);
            assert_ne!(std::fs::read(&file).unwrap(), original);
            assert_eq!(std::fs::read(sent).unwrap(), original);
            drop(work);
            assert!(!sent.exists());
            assert_eq!(payload.body[format!("{key}_scale")], 0.75);
            assert!(payload.body.get(other).is_none() && payload.body.get(format!("{other}_scale")).is_none());
            assert!(payload.body.get("adapter").is_none() && payload.body.get("adapter_scale").is_none());
            assert!(payload.stream && payload.body["stream"] == true && payload.body["redo"] == 16);
            assert_eq!(payload.hissy_strength, 0.5);
            assert_eq!(payload.body["sampling"]["music"]["top_k"], 37);
            assert!(payload.body["abc"] == false && payload.body.get("score").is_none());
        }
    }

    #[tokio::test]
    async fn king_native_streams_with_generated_or_manual_score() {
        let (profile, plan, _root) = render_fixture();
        write_adapter(&plan, "blk.0.attn_q", fixtures::LORA);
        for manual in [false, true] {
            let mut song = request(json!({"adapter":"choice","stream":true,"generate_score":!manual}));
            song.abc = manual.then(|| "K:C\nCDEF|".into());
            let mut payload = profile.payload(&mut song, &plan).unwrap();
            let _prepared = payload.prepare_adapter(&profile.recipe, &plan.model_dir).await.unwrap();
            assert!(payload.stream && payload.body["abc"] == true);
            assert_eq!(payload.body.get("score").and_then(Value::as_str), song.abc.as_deref());
            assert_eq!(payload.body["lora_scale"], 1);
        }
    }

    #[test]
    fn king_native_requires_managed_flash_and_reserves_adapter_paths() {
        let profile = king();
        let raw = profile.set.recipe.as_ref().unwrap();
        for (key, value) in [
            ("hot_flash_score_v1", json!(false)), ("abc", json!(true)), ("runtimes", json!({})),
            ("route", json!("other")), ("trainer", Value::Null), ("adapters", json!(false)),
            ("adapter_format", json!("other")), ("adapter_kinds", json!(["unknown"])),
        ] {
            let mut invalid = raw.clone();
            invalid[key] = value;
            assert!(Recipe::decode(profile.engine, &profile.set, &invalid).is_err(), "{key}");
        }
        for name in ["lora", "dit_lora", "lora_scale", "dit_lora_scale", "lm_lora_scale", "gain_scale",
            "adapter_scale", "path", "lora_path", "adapter_path"] {
            let mut set = profile.set.clone();
            set.roles.insert(name.into(), "other".into());
            assert!(profile.recipe.validate(profile.engine, &set).is_err(), "{name}");
            for (key, wire) in [(name, "other"), ("other", name)] {
                let mut invalid = raw.clone();
                invalid["fields"].as_array_mut().unwrap().push(json!({
                    "key":key,"wire":wire,"label":{"en":"extra"},"type":"text","default":""
                }));
                assert!(Recipe::decode(profile.engine, &profile.set, &invalid).is_err(), "{key} -> {wire}");
            }
        }
    }

    #[tokio::test]
    async fn king_native_rejects_injection_and_rechecks_slot_at_render() {
        let (profile, plan, _root) = render_fixture();
        write_adapter(&plan, "blk.0.attn_q", fixtures::LORA);
        for params in [
            json!({"adapter":"../choice"}), json!({"adapter":"missing"}), json!({"adapter":42}),
            json!({"adapter":"choice","adapter_scale":3}), json!({"lora":"bad"}), json!({"dit_lora":"bad"}),
        ] {
            assert!(profile.payload(&mut request(params), &plan).is_err());
        }
        let mut payload = profile.payload(&mut request(json!({"adapter":"choice"})), &plan).unwrap();
        write_adapter(&plan, "backbone.layer.1.gdn.qkv", fixtures::LORA);
        assert!(payload.prepare_adapter(&profile.recipe, &plan.model_dir).await.is_err());
    }
}
