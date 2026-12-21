use super::*;

fn table() -> Value {
    serde_json::from_str(include_str!("../../../../distribution/components-src/ace-music.json")).unwrap()
}

fn profile(snapshot: &components::ModelSets, engine: &'static str, set: &components::ModelSet) -> Profile {
    let recipe = Recipe::decode(engine, set, set.recipe.as_ref().unwrap()).unwrap();
    Profile {
        engine,
        set: set.clone(),
        recipe,
        snapshot: snapshot.clone(),
    }
}

fn song() -> CreateMusicJobRequest {
    serde_json::from_value(json!({"style":"Рок", "lyrics":"Мотор", "seed":42, "duration_seconds":120})).unwrap()
}

fn auto_control() -> Value {
    json!({"key":"auto_duration","type":"boolean","default":false,
        "label":{"en":"Automatic duration","ru":"Автодлительность"},
        "hint":{"en":"Let the model choose","ru":"Выбирает модель"}})
}

fn clear_flash_controls(recipe: &mut Value) {
    for key in ["auto_duration_control", "duration_mode_control", "hot_flash_score_v1", "acpp_flash_score_v1", "hissyfilter_control"] {
        recipe.as_object_mut().unwrap().remove(key);
    }
}

fn flash_fixture(mut data: Value, engine: &str, pin: &str) -> Value {
    data["sets"][engine].as_array_mut().unwrap().truncate(1);
    let mut runtimes = data["sets"][engine][0]["recipe"]["runtimes"].clone();
    for (platform, ids) in runtimes.as_object_mut().unwrap() {
        let runtime = ids[0].as_str().unwrap();
        let mut file = data["files"].get(runtime).unwrap().clone();
        let id = format!("recipe-{pin}-{platform}");
        file["unzip_into"] = json!(id);
        data["files"][&id] = file;
        *ids = json!([id]);
    }
    let recipe = &mut data["sets"][engine][0]["recipe"];
    clear_flash_controls(recipe);
    recipe["runtimes"] = runtimes;
    data
}

fn duration_profile(engine: &'static str, enabled: bool) -> Profile {
    duration_profile_from(table(), engine, enabled)
}

fn duration_profile_from(data: Value, engine: &'static str, enabled: bool) -> Profile {
    let pin = match engine {
        audio_cpp_music::ENGINE => "acpp-a6aca20a",
        ACEMUSIC => "acemusic-cpp-8f5717dc",
        hotstep_cover::ENGINE => "hotstep-d8a79c3e",
        _ => panic!("Unexpected Flash engine"),
    };
    let mut data = flash_fixture(data, engine, pin);
    if enabled {
        data["sets"][engine][0]["recipe"]["auto_duration_control"] = auto_control();
    }
    let sets = components::ModelSets::fixture(engine, data);
    profile(&sets, engine, &sets.sets().unwrap()[0])
}

fn managed_table(mut data: Value, engine: &str) -> Value {
    let package = if engine == audio_cpp_music::ENGINE { "acpp" } else { engine };
    let runtimes = &mut data["sets"][engine][0]["recipe"]["runtimes"];
    *runtimes = json!({(machine(Build::Cpu)):runtimes["windows-x86_64-cpu"]});
    flash_fixture(data, engine, &format!("{package}-0123abcd"))
}

fn add_duration_controls(recipe: &mut Value) {
    recipe["auto_duration_control"] = auto_control();
    recipe["duration_mode_control"] = json!({
        "key":"duration_mode","type":"select","options":["target","limit"],"default":"target",
        "label":{"en":"Duration mode","ru":"Режим длительности"},"when":{"auto_duration":false}
    });
}

fn mode_profile(engine: &'static str) -> Profile {
    let mut data = managed_table(table(), engine);
    add_duration_controls(&mut data["sets"][engine][0]["recipe"]);
    let snapshot = components::ModelSets::fixture(engine, data);
    profile(&snapshot, engine, &snapshot.sets().unwrap()[0])
}

fn hot_flash_score_profile() -> Profile {
    let engine = hotstep_cover::ENGINE;
    let mut data = managed_table(table(), engine);
    data["sets"][engine][0]["recipe"]["hot_flash_score_v1"] = json!(true);
    let snapshot = components::ModelSets::fixture(engine, data);
    profile(&snapshot, engine, &snapshot.sets().unwrap()[0])
}

#[test]
fn flash_runtime_fixtures_keep_legacy_requests_after_catalogue_repin() {
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    for (engine, package, old, next) in [
        (audio_cpp_music::ENGINE, "acpp", "a6aca20a", "1d8817c4"),
        (hotstep_cover::ENGINE, "hotstep", "d8a79c3e", "b31997c1"),
        (ACEMUSIC, "acemusic-cpp", "8f5717dc", "bec15d1a"),
    ] {
        let mut data = table();
        let mut recipe = data["sets"][engine][0]["recipe"].take();
        for (platform, ids) in recipe["runtimes"].as_object_mut().unwrap() {
            let source = ids[0].as_str().unwrap();
            let mut file = data["files"].as_object_mut().unwrap().remove(source).unwrap();
            let id = format!("recipe-{package}-{next}-{platform}");
            file["unzip_into"] = json!(id);
            data["files"][&id] = file;
            *ids = json!([id]);
        }
        add_duration_controls(&mut recipe);
        if engine == hotstep_cover::ENGINE {
            recipe["hot_flash_score_v1"] = json!(true);
            recipe["hissyfilter_control"] = json!(hissy_control());
        }
        data["sets"][engine][0]["recipe"] = recipe;

        let legacy = duration_profile_from(data.clone(), engine, false);
        let mut managed = managed_table(data, engine);
        let recipe = &mut managed["sets"][engine][0]["recipe"];
        for key in ["auto_duration_control", "duration_mode_control", "hot_flash_score_v1", "acpp_flash_score_v1", "hissyfilter_control"] {
            assert!(legacy.set.recipe.as_ref().unwrap().get(key).is_none(), "{engine} {key}");
            assert!(recipe.get(key).is_none(), "{engine} {key}");
        }
        for platform in ["windows-x86_64-cpu", "windows-x86_64-vulkan"] {
            let id = format!("recipe-{package}-{old}-{platform}");
            assert_eq!(legacy.recipe.runtimes[platform], [id.clone()]);
            assert_eq!(legacy.snapshot.asset(&id).unwrap().unzip_into, Some(id.as_str()));
        }
        let plan = legacy.resolve(&dl, Build::Cpu).unwrap();
        legacy.payload(&mut song(), &plan).unwrap();
        for mode in ["target", "limit"] {
            let mut request = song();
            request.parameters.insert("duration_mode".into(), json!(mode));
            assert!(legacy.payload(&mut request, &plan).is_err(), "{engine} {mode}");
        }
        let mut invalid = legacy.set.clone();
        add_duration_controls(invalid.recipe.as_mut().unwrap());
        assert!(validate_set(engine, &invalid).is_err(), "{engine}");

        add_duration_controls(recipe);
        let sets = components::ModelSets::fixture(engine, managed);
        let current = profile(&sets, engine, &sets.sets().unwrap()[0]);
        let platform = machine(Build::Cpu);
        let id = format!("recipe-{package}-0123abcd-{platform}");
        assert_eq!(current.recipe.runtimes[&platform], [id.clone()]);
        assert_eq!(current.snapshot.asset(&id).unwrap().unzip_into, Some(id.as_str()));
        let plan = current.resolve(&dl, Build::Cpu).unwrap();
        let mut request = song();
        request.parameters.insert("duration_mode".into(), json!("limit"));
        current.payload(&mut request, &plan).unwrap();
    }
}

#[test]
fn hot_flash_score_requires_explicit_opt_in_and_a_managed_flash_runtime() {
    let engine = hotstep_cover::ENGINE;
    let p = hot_flash_score_profile();
    let raw = p.set.recipe.as_ref().unwrap();
    assert_eq!(raw["abc"], false);
    assert_eq!(serde_json::to_value(&p.recipe).unwrap()["abc"], true);
    assert!(validate_set(BRIDGE, &p.set).is_err());
    let mut disabled = raw.clone();
    disabled["hot_flash_score_v1"] = json!(false);
    assert!(!Recipe::decode(engine, &p.set, &disabled).unwrap().abc);
    let legacy = duration_profile(engine, false);
    assert!(legacy.set.recipe.as_ref().unwrap().get("hot_flash_score_v1").is_none());
    assert!(!legacy.recipe.abc && !legacy.recipe.hot_flash_score_v1);
    let mut mixed = raw["runtimes"].clone();
    mixed["windows-x86_64-vulkan"] = json!(legacy.recipe.runtimes["windows-x86_64-vulkan"]);
    for (key, value) in [
        ("hot_flash_score_v1", json!("true")), ("abc", json!(true)),
        ("family", json!("other")), ("route", json!("other")), ("engine_key", json!("bridge")),
        ("runtimes", json!({})), ("runtimes", json!(legacy.recipe.runtimes)), ("runtimes", mixed),
        ("runtimes", json!({(machine(Build::Cpu)):["unmanaged"]})),
    ] {
        let mut set = p.set.clone();
        set.recipe.as_mut().unwrap()[key] = value;
        assert!(validate_set(engine, &set).is_err(), "{key}");
    }
    for original in [&p.set, &legacy.set] {
        let mut set = original.clone();
        set.roles.insert("score".into(), set.roles["lm"].clone());
        assert!(validate_set(engine, &set).is_err());
        for key in ["key", "wire"] {
            let mut set = original.clone();
            let mut field = json!({
                "key":"alternate", "wire":"alternate", "label":{"en":"Alternate"}, "type":"text", "default":""
            });
            field[key] = json!("score");
            set.recipe.as_mut().unwrap()["fields"].as_array_mut().unwrap().push(field);
            assert!(validate_set(engine, &set).is_err());
        }
    }
    let mut bypass = legacy.set.clone();
    let recipe = bypass.recipe.as_mut().unwrap();
    recipe["abc"] = json!(true);
    recipe["adapter_runtime"] = Value::Null;
    recipe["adapter_kinds"] = json!([]);
    recipe["dit_adapter_format"] = Value::Null;
    assert!(validate_set(engine, &bypass).is_err());
}

#[test]
fn acpp_flash_score_requires_opt_in_and_a_compatible_managed_runtime() {
    let engine = audio_cpp_music::ENGINE;
    let sets = components::ModelSets::fixture(engine, managed_table(table(), engine));
    let legacy = profile(&sets, engine, &sets.sets().unwrap()[0]);
    assert!(!legacy.recipe.abc && !legacy.recipe.acpp_flash_score_v1);
    assert!(json!(legacy.recipe).get("acpp_flash_score_v1").is_none());
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let plan = legacy.resolve(&dl, Build::Cpu).unwrap();
    let mut request = song();
    assert!(legacy.payload(&mut request, &plan).unwrap().body["options"].get("abc").is_none());
    request.abc = Some("K:C\nCDEF|".into());
    assert!(legacy.payload(&mut request, &plan).is_err());

    let mut raw = legacy.set.recipe.clone().unwrap();
    raw["acpp_flash_score_v1"] = json!(true);
    assert_eq!(raw["abc"], false);
    let recipe = Recipe::decode(engine, &legacy.set, &raw).unwrap();
    assert_eq!(json!(recipe)["abc"], true);
    for (key, value) in [
        ("acpp_flash_score_v1", json!("true")), ("abc", json!(true)),
        ("family", json!("other")), ("route", json!("other")), ("engine_key", json!("bridge")),
        ("adapters", json!(true)), ("runtimes", json!({})),
        ("runtimes", json!({(machine(Build::Cpu)):["unmanaged"]})),
    ] {
        let mut invalid = raw.clone();
        invalid[key] = value;
        assert!(Recipe::decode(engine, &legacy.set, &invalid).is_err(), "{key}");
    }
    let mut other = hot_flash_score_profile().set;
    other.recipe.as_mut().unwrap()["acpp_flash_score_v1"] = json!(true);
    assert!(validate_set(hotstep_cover::ENGINE, &other).is_err());
    let mut wrong_primary = legacy.set.clone();
    wrong_primary.roles.insert("other".into(), wrong_primary.roles["model"].clone());
    let mut invalid = raw.clone();
    invalid["primary"] = json!("other");
    assert!(Recipe::decode(engine, &wrong_primary, &invalid).is_err());
    for pin in ["acpp-a6aca20a", "acpp-ae9df7c0"] {
        let data = flash_fixture(table(), engine, pin);
        let mut invalid = raw.clone();
        invalid["runtimes"]["windows-x86_64-vulkan"] =
            data["sets"][engine][0]["recipe"]["runtimes"].get("windows-x86_64-vulkan").unwrap().clone();
        assert!(Recipe::decode(engine, &legacy.set, &invalid).is_err(), "{pin}");
    }
    for original in [legacy.set.recipe.as_ref().unwrap(), &raw] {
        for name in ["abc", "abc_file"] {
            let mut set = legacy.set.clone();
            set.roles.insert(name.into(), set.roles["model"].clone());
            assert!(Recipe::decode(engine, &set, original).is_err(), "{name}");
            for key in ["key", "wire"] {
                let mut invalid = original.clone();
                let mut field = json!({
                    "key":"alternate", "wire":"alternate", "label":{"en":"Alternate"}, "type":"text", "default":""
                });
                field[key] = json!(name);
                invalid["fields"].as_array_mut().unwrap().push(field);
                assert!(Recipe::decode(engine, &legacy.set, &invalid).is_err(), "{key} {name}");
            }
        }
    }
}

#[test]
fn acpp_flash_score_sends_only_validated_input_in_options_and_replays_it() {
    let engine = audio_cpp_music::ENGINE;
    let mut data = managed_table(table(), engine);
    data["sets"][engine][0]["recipe"]["acpp_flash_score_v1"] = json!(true);
    let sets = components::ModelSets::fixture(engine, data);
    let p = profile(&sets, engine, &sets.sets().unwrap()[0]);
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let mut plan = p.resolve(&dl, Build::Cpu).unwrap();
    let score = "X:1\nT:Вальс\nK:C\nCDEF|";
    for generate in [false, true] {
        let mut request = song();
        request.parameters.insert("generate_score".into(), json!(generate));
        request.abc = Some(" \t\n".into());
        let empty = p.payload(&mut request, &plan).unwrap();
        assert_eq!(empty.body["options"]["generate_score"], generate);
        assert!(empty.body["options"].get("abc").is_none());
        let input = format!("  {score}\n");
        request.abc = Some(input.clone());
        let supplied = p.payload(&mut request, &plan).unwrap();
        assert_eq!(request.abc.as_ref(), Some(&input));
        assert_eq!(request.parameters["generate_score"], generate);
        let mut expected = empty.body.clone();
        expected["options"]["abc"] = json!(score);
        assert_eq!(supplied.body, expected);
        assert_eq!(supplied.session, empty.session);
        for key in ["abc", "score", "abc_file"] {
            assert!(supplied.body.get(key).is_none());
            assert!(!supplied.session.contains_key(key));
        }
        for key in ["score", "abc_file"] {
            assert!(supplied.body["options"].get(key).is_none());
        }

        let mut settings = json!(request);
        settings["abc"] = json!("K:D\nDEFG|");
        for saved in [Value::Null, json!(input)] {
            settings["input_abc"] = saved.clone();
            let mut replay = serde_json::from_value(settings.clone()).unwrap();
            let result = p.replay_payload(&mut replay, &plan, &settings, None).unwrap();
            assert_eq!(json!(replay.abc), saved);
            assert_eq!(&result.body, if saved.is_null() { &empty.body } else { &supplied.body });
        }
    }
    let mut request = song();
    for invalid in [
        "CDEF|", "K:C\nCDEF", "K:C\n\"Am\"|", "K:C\nCDEF|<abc>", "K:C\nCDEF|</abc>",
        "K:C\nCDEF|<|end|>", "K:C\nCDEF|\0",
    ] {
        request.abc = Some(invalid.into());
        assert!(p.payload(&mut request, &plan).is_err(), "{invalid}");
    }
    request.abc = Some(format!("T:{}\nK:C\nCDEF|", "я".repeat(16384)));
    assert!(p.payload(&mut request, &plan).is_err());
    plan.exe = None;
    request.abc = Some(score.into());
    assert!(p.payload(&mut request, &plan).is_err());
}

#[test]
fn hot_flash_king_disables_automatic_scores_and_rejects_abc() {
    let engine = hotstep_cover::ENGINE;
    let mut data = managed_table(table(), engine);
    let recipe = &mut data["sets"][engine][0]["recipe"];
    recipe["needs"] = json!(["flash-no-abc-v1"]);
    recipe["fields"] = json!([]);
    recipe["presets"] = json!([]);
    recipe["groups"] = json!({});
    recipe["adapters"] = json!(false);
    recipe.as_object_mut().unwrap().retain(|key, _| !key.starts_with("adapter_")
        && !matches!(key.as_str(), "dit_adapter_format" | "trainer" | "hot_flash_score_v1"));

    let sets = components::ModelSets::fixture(engine, data);
    let p = profile(&sets, engine, &sets.sets().unwrap()[0]);
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let plan = p.resolve(&dl, Build::Cpu).unwrap();
    let mut request = song();
    let generated = p.payload(&mut request, &plan).unwrap();
    assert_eq!(generated.body["abc"], false);
    assert!(generated.body.get("score").is_none());

    let mut request = song();
    request.abc = Some("K:C\nCDEF|".into());
    assert!(p.payload(&mut request, &plan).is_err());
    let mut request = song();
    request.cover_of = Some("source".into());
    assert!(p.payload(&mut request, &plan).is_err());
    let mut request = song();
    request.parameters.insert("generate_score".into(), json!(true));
    assert!(p.payload(&mut request, &plan).is_err());

    let raw = p.set.recipe.as_ref().unwrap();
    let mut scored = raw.clone();
    scored["hot_flash_score_v1"] = json!(true);
    scored["needs"] = json!([]);
    Recipe::decode(engine, &p.set, &scored).unwrap();
    scored["needs"] = raw["needs"].clone();
    assert!(Recipe::decode(engine, &p.set, &scored).is_err());
    for name in ["abc", "score", "generate_score", "abc_sampling_temperature"] {
        for (key, wire) in [(name, "other"), ("other", name)] {
            let mut invalid = raw.clone();
            invalid["fields"] = json!([{"key":key,"wire":wire,"label":{"en":"ABC"},"type":"boolean","default":false}]);
            assert!(Recipe::decode(engine, &p.set, &invalid).is_err(), "{key} -> {wire}");
        }
    }
}

#[test]
fn hot_flash_score_keeps_generation_and_replay_inputs_separate() {
    let p = hot_flash_score_profile();
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let plan = p.resolve(&dl, Build::Cpu).unwrap();
    let score = "X:1\nT:Вальс\nK:C\nCDEF|";
    for generate in [false, true] {
        let mut request = song();
        request.abc = Some(" \t\n".into());
        request.parameters.insert("generate_score".into(), json!(generate));
        let generated = p.payload(&mut request, &plan).unwrap();
        assert_eq!(generated.body["abc"], generate);
        assert!(generated.body.get("score").is_none());
        request.abc = Some(format!("  {score}\n"));
        let supplied = p.payload(&mut request, &plan).unwrap();
        assert_eq!(supplied.body["abc"], true);
        assert_eq!(supplied.body["score"], score);
        assert_eq!(request.parameters["generate_score"], generate);

        let mut settings = json!(request);
        settings["abc"] = json!("K:D\nDEFG|");
        for input in [Value::Null, json!(score)] {
            settings["input_abc"] = input.clone();
            let mut replay = serde_json::from_value(settings.clone()).unwrap();
            let result = p.replay_payload(&mut replay, &plan, &settings, None).unwrap();
            assert_eq!(&result.body, if input.is_null() { &generated.body } else { &supplied.body });
        }
    }
    let legacy = duration_profile(hotstep_cover::ENGINE, false);
    let legacy_plan = legacy.resolve(&dl, Build::Cpu).unwrap();
    let mut request = song();
    assert_eq!(legacy.payload(&mut request, &legacy_plan).unwrap().body["abc"], true);
    request.abc = Some(score.into());
    assert!(legacy.payload(&mut request, &legacy_plan).is_err());
}

#[test]
fn hot_flash_score_checks_utf8_bytes_headers_bars_and_control_markers() {
    let p = hot_flash_score_profile();
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let plan = p.resolve(&dl, Build::Cpu).unwrap();
    let mut request = song();
    let score = format!("T:{}\nK:C\nCDEF|", "я".repeat((32768 - "T:\nK:C\nCDEF|".len()) / 2));
    assert_eq!(score.len(), 32768);
    request.abc = Some(format!("\n{score}  "));
    assert_eq!(p.payload(&mut request, &plan).unwrap().body["score"], score);
    request.abc = Some(format!("X{score}"));
    assert!(p.payload(&mut request, &plan).is_err());
    for invalid in [
        "CDEF|", "K:\nCDEF|", "K:C\nCDEF", "K:C\n|", "K:C\n% CDEF|", "K:C\nV: Vocal|",
        "K:C\n[K:G]|", "K:C\n\"Am\"|", "K:C\n[V:Vocal] !fermata! +accent+ |",
        "K:C\n\"^\\\"Am\\\"\"|", "K:C\nC\"^|\"", "K:C\nC[P:|]",
    ] {
        request.abc = Some(invalid.into());
        assert!(p.payload(&mut request, &plan).is_err(), "{invalid}");
    }
    for valid in ["K:C\n[K:G]\"Am\"[ACE]|", "K:C\n[V:Vocal] !fermata! z4|", "K:C\n\"^|\"G|"] {
        request.abc = Some(valid.into());
        assert_eq!(p.payload(&mut request, &plan).unwrap().body["score"], valid);
    }
    for marker in ["<|end|>", "<abc>", "</abc>", "\0"] {
        request.abc = Some(format!("K:C\nCDEF|{marker}"));
        assert!(p.payload(&mut request, &plan).is_err());
    }
}

#[test]
fn hot_flash_props_require_the_requested_model_in_each_role() {
    let p = hot_flash_score_profile();
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let plan = p.resolve(&dl, Build::Cpu).unwrap();
    let body = p.payload(&mut song(), &plan).unwrap().body;
    let mut props = json!({"backend":"flash", "synth_ready":true});
    for role in ["lm", "dit", "decoder"] {
        let name = plan.paths[role].file_name().unwrap().to_str().unwrap();
        assert_eq!(body[role], name);
        props[role] = json!(["other.gguf", name]);
    }
    jobs::validate_hotstep_props(&p.recipe, &body, &props).unwrap();
    for role in ["lm", "dit", "decoder"] {
        let mut missing = body.clone();
        missing.as_object_mut().unwrap().remove(role);
        assert!(jobs::validate_hotstep_props(&p.recipe, &missing, &props).is_err());
        for models in [json!([]), json!(["other.gguf"]), json!([{"name":body[role]}]), Value::Null] {
            let mut wrong = props.clone();
            wrong[role] = models;
            assert!(jobs::validate_hotstep_props(&p.recipe, &body, &wrong).is_err());
        }
    }
    for (key, value) in [("backend", json!("other")), ("synth_ready", json!(false))] {
        let mut wrong = props.clone();
        wrong["studio_abc"] = json!(true);
        wrong[key] = value;
        assert!(jobs::validate_hotstep_props(&p.recipe, &body, &wrong).is_err());
    }
    let mut other = p.recipe.clone();
    other.hot_flash_score_v1 = false;
    other.route = "other".into();
    assert!(jobs::validate_hotstep_props(&other, &body, &props).is_err());
    props["studio_abc"] = json!(true);
    jobs::validate_hotstep_props(&other, &body, &props).unwrap();
}

#[test]
fn duration_modes_require_the_paired_controls_and_a_managed_runtime() {
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    for engine in [audio_cpp_music::ENGINE, ACEMUSIC, hotstep_cover::ENGINE] {
        let p = mode_profile(engine);
        let recipe = serde_json::to_value(&p.recipe).unwrap();
        assert!(recipe.get("duration_mode_control").is_none());
        assert_eq!(recipe["fields"][0]["key"], "auto_duration");
        let raw = p.set.recipe.as_ref().unwrap();
        for (key, value) in raw["duration_mode_control"].as_object().unwrap() {
            assert_eq!(&recipe["fields"][1][key], value);
        }
        let mut set = p.set.clone();
        set.recipe.as_mut().unwrap().as_object_mut().unwrap().remove("auto_duration_control");
        assert!(validate_set(engine, &set).is_err());
        for key in ["route", "family"] {
            let mut set = p.set.clone();
            set.recipe.as_mut().unwrap()[key] = json!("other");
            assert!(validate_set(engine, &set).is_err());
        }
        let platform = machine(Build::Cpu);
        let id = &p.recipe.runtimes[&platform][0];
        let old = duration_profile(engine, false);
        let legacy = &old.recipe.runtimes["windows-x86_64-cpu"][0];
        for runtimes in [
            json!({}), json!({(platform.clone()):[]}),
            json!({"windows-x86_64-cpu":[legacy]}),
            json!({(platform.clone()):[id,legacy]}),
            json!({(platform.clone()):[id],"windows-x86_64-vulkan":[old.recipe.runtimes["windows-x86_64-vulkan"][0]]}),
            json!({(platform.clone()):[id],"other":[id]}),
            json!({(platform.clone()):[format!("recipe-other-0123abcd-{platform}")]}),
            json!({(platform.clone()):[id.replace("0123abcd","0123ABCD")]}),
            json!({(platform.clone()):[id.replace("0123abcd","0123abc")]}),
        ] {
            let mut set = p.set.clone();
            set.recipe.as_mut().unwrap()["runtimes"] = runtimes;
            assert!(validate_set(engine, &set).is_err());
        }
        let unsupported = p.resolve(&dl, Build::Vulkan).unwrap();
        assert!(unsupported.exe.is_none());
        assert!(p.payload(&mut song(), &unsupported).is_err());
    }
}

#[test]
fn duration_modes_reserve_request_seconds_in_fields_wires_and_roles() {
    for engine in [audio_cpp_music::ENGINE, ACEMUSIC, hotstep_cover::ENGINE] {
        let p = mode_profile(engine);
        for (key, wire) in [
            ("duration_seconds", None),
            ("duration_seconds", Some("other")),
            ("other", Some("duration_seconds")),
        ] {
            let mut set = p.set.clone();
            let mut field = json!({"key":key,"type":"number","default":120.5,"label":{"en":"Length"}});
            if let Some(wire) = wire {
                field["wire"] = json!(wire);
            }
            set.recipe.as_mut().unwrap()["fields"].as_array_mut().unwrap().push(field);
            assert!(validate_set(engine, &set).is_err(), "{engine} {key} {wire:?}");
        }
        let mut set = p.set.clone();
        set.roles.insert("duration_seconds".into(), p.set.roles[&p.recipe.primary].clone());
        assert!(validate_set(engine, &set).is_err(), "{engine}");
    }
}

#[test]
fn duration_modes_reject_invalid_controls_and_reserved_parameter_aliases() {
    let engine = hotstep_cover::ENGINE;
    let p = mode_profile(engine);
    for (key, value) in [
        ("key", json!("other")), ("type", json!("text")), ("default", json!("limit")),
        ("options", json!(["limit","target"])), ("options", json!(["target","limit","auto"])),
        ("label", json!({"en":" "})), ("wire", json!("duration_mode")), ("session", json!(true)),
        ("when", json!({})), ("when", json!({"auto_duration":true})),
        ("when", json!({"auto_duration":false,"stream":true})),
        ("default_when", json!({"key":"stream","equals":true,"value":"limit"})),
        ("omit_session_value", json!("target")),
    ] {
        let mut set = p.set.clone();
        set.recipe.as_mut().unwrap()["duration_mode_control"][key] = value;
        assert!(validate_set(engine, &set).is_err(), "{key}");
    }
    let legacy = duration_profile(engine, false);
    for key in ["duration_mode", "natural_duration", "target_duration_sec", "max_duration_sec"] {
        let mut set = p.set.clone();
        set.roles.insert(key.into(), p.set.roles["lm"].clone());
        assert!(validate_set(engine, &set).is_err(), "{key}");
        for field in [
            json!({"key":key,"wire":"other","type":"boolean","default":false,"label":{"en":"Other"}}),
            json!({"key":"other","wire":key,"type":"boolean","default":false,"label":{"en":"Other"}}),
        ] {
            let mut set = legacy.set.clone();
            set.recipe.as_mut().unwrap()["fields"].as_array_mut().unwrap().push(field);
            assert!(validate_set(engine, &set).is_err(), "{key}");
        }
        let mut set = p.set.clone();
        set.recipe.as_mut().unwrap()["presets"][0]["parameters"][key] = json!("limit");
        assert!(validate_set(engine, &set).is_err(), "{key}");
    }
}

#[test]
fn auto_duration_is_a_single_localized_control_only_for_supported_profiles() {
    for engine in [ACEMUSIC, hotstep_cover::ENGINE] {
        let p = duration_profile(engine, true);
        let recipe = serde_json::to_value(&p.recipe).unwrap();
        assert!(recipe.get("auto_duration_control").is_none());
        let fields = recipe["fields"].as_array().unwrap();
        assert_eq!(fields.iter().filter(|field| field["key"] == "auto_duration").count(), 1);
        for (key, value) in auto_control().as_object().unwrap() {
            assert_eq!(&fields[0][key], value);
        }
        let mut set = p.set.clone();
        for (key, value) in [
            ("key", json!("other")), ("type", json!("integer")), ("default", json!(true)),
            ("label", json!({"en":"  "})), ("wire", json!("stream")), ("session", json!(true)),
            ("when", json!({"stream":false})),
            ("default_when", json!({"key":"stream","equals":false,"value":true})),
        ] {
            let mut control = auto_control();
            control[key] = value;
            set.recipe.as_mut().unwrap()["auto_duration_control"] = control;
            assert!(validate_set(engine, &set).is_err(), "{key}");
        }
        for (key, value) in [("family", json!("other")), ("route", json!("other"))] {
            let mut set = p.set.clone();
            set.recipe.as_mut().unwrap()[key] = value;
            assert!(validate_set(engine, &set).is_err());
        }
        let mut set = p.set.clone();
        set.recipe.as_mut().unwrap()["fields"].as_array_mut().unwrap().push(auto_control());
        assert!(validate_set(engine, &set).is_err());
        set.recipe.as_mut().unwrap().as_object_mut().unwrap().remove("auto_duration_control");
        assert!(validate_set(engine, &set).is_err());
        let mut set = p.set.clone();
        set.recipe.as_mut().unwrap()["presets"][0]["parameters"]["auto_duration"] = json!(true);
        assert!(validate_set(engine, &set).is_err());
    }
    let mut set = duration_profile(audio_cpp_music::ENGINE, false).set;
    set.recipe.as_mut().unwrap()["auto_duration_control"] = auto_control();
    assert!(validate_set(audio_cpp_music::ENGINE, &set).is_err());
}

#[test]
fn duration_without_capability_keeps_defaults_and_rejects_the_switch() {
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    for engine in [ACEMUSIC, hotstep_cover::ENGINE, audio_cpp_music::ENGINE] {
        let p = duration_profile(engine, false);
        let plan = p.resolve(&dl, Build::Cpu).unwrap();
        let mut request = song();
        request.duration_seconds = None;
        let payload = p.payload(&mut request, &plan).unwrap();
        assert_eq!(request.duration_seconds, Some(120.0));
        assert!(!request.parameters.contains_key("auto_duration"));
        if engine == audio_cpp_music::ENGINE {
            assert_eq!(payload.body["options"]["duration_sec"], 120.0);
        } else {
            assert_eq!(payload.body["duration"], 120.0);
        }
        let mut invalid = request.clone();
        invalid.parameters.insert("duration_mode".into(), json!("target"));
        assert!(p.payload(&mut invalid, &plan).is_err());
        for value in [true, false] {
            request.duration_seconds = None;
            request.parameters.insert("auto_duration".into(), json!(value));
            assert!(p.payload(&mut request, &plan).is_err());
        }
    }
}

#[test]
fn flash_auto_duration_omits_runtime_duration_but_preserves_manual_limits() {
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    for engine in [ACEMUSIC, hotstep_cover::ENGINE] {
        let p = duration_profile(engine, true);
        let plan = p.resolve(&dl, Build::Cpu).unwrap();
        for seconds in [None, Some(1.0), Some(120.0), Some(600.0), Some(-1.0), Some(601.0)] {
            let mut request = song();
            request.duration_seconds = seconds;
            if seconds.is_some() {
                request.parameters.insert("auto_duration".into(), json!(false));
            }
            let result = p.payload(&mut request, &plan);
            if seconds.is_some_and(|n| !(1.0..=600.0).contains(&n)) {
                assert!(result.is_err());
                continue;
            }
            let payload = result.unwrap();
            assert_eq!(payload.body["duration"], seconds.unwrap_or(120.0));
            assert!(payload.body.get("duration_mode").is_none());
            assert_eq!(request.parameters["auto_duration"], false);
            assert!(payload.body.get("auto_duration").is_none());
        }
        let mut request = song();
        request.parameters.insert("auto_duration".into(), json!(true));
        assert!(p.payload(&mut request, &plan).is_err());
        request.duration_seconds = None;
        let payload = p.payload(&mut request, &plan).unwrap();
        assert!(payload.body.get("duration").is_none());
        assert!(payload.body.get("duration_mode").is_none());
        assert!(payload.body.get("auto_duration").is_none());
        assert!(!payload.session.contains_key("auto_duration"));
        assert_eq!(request.duration_seconds, None);
        assert_eq!(request.parameters["auto_duration"], true);
        for (key, value) in [("plan", json!("verse")), ("music_tokens", json!("1,2")),
            ("auto_duration", json!("true")), ("duration_mode", json!("limit"))] {
            let mut invalid = request.clone();
            invalid.parameters.insert(key.into(), value);
            assert!(p.payload(&mut invalid, &plan).is_err(), "{key}");
        }
    }
}

#[test]
fn flash_duration_modes_send_only_native_options_and_replay_the_saved_choice() {
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    for engine in [audio_cpp_music::ENGINE, ACEMUSIC, hotstep_cover::ENGINE] {
        let p = mode_profile(engine);
        let plan = p.resolve(&dl, Build::Cpu).unwrap();
        for mode in ["auto", "target", "limit"] {
            let auto = mode == "auto";
            let durations: &[Option<f64>] = if auto { &[None] } else { &[Some(1.0), Some(120.5), Some(600.0)] };
            for &seconds in durations {
                let mut request = song();
                request.duration_seconds = seconds;
                if auto {
                    request.parameters.insert("auto_duration".into(), json!(true));
                } else {
                    request.parameters.insert("duration_mode".into(), json!(mode));
                }
                let payload = p.payload(&mut request, &plan).unwrap();
                assert_eq!(request.duration_seconds, seconds);
                assert_eq!(request.parameters["auto_duration"], auto);
                assert_eq!(request.parameters.get("duration_mode").cloned(), (!auto).then(|| json!(mode)));
                let (body, options) = match (engine, mode) {
                    (audio_cpp_music::ENGINE, "auto") => (json!({}), json!({"natural_duration":true})),
                    (audio_cpp_music::ENGINE, "target") => (json!({}), json!({"target_duration_sec":seconds})),
                    (audio_cpp_music::ENGINE, "limit") => (json!({}), json!({"max_duration_sec":seconds})),
                    (ACEMUSIC, "auto") => (json!({"duration_mode":"auto"}), json!({})),
                    (hotstep_cover::ENGINE, "auto") => (json!({}), json!({})),
                    _ => (json!({"duration":seconds,"duration_mode":mode}), json!({})),
                };
                for key in ["duration", "duration_sec", "duration_seconds", "duration_mode", "auto_duration",
                    "natural_duration", "target_duration_sec", "max_duration_sec"]
                {
                    assert_eq!(payload.body.get(key), body.get(key), "{engine} {mode} {key}");
                    assert_eq!(payload.body["options"].get(key), options.get(key), "{engine} {mode} {key}");
                    assert!(!payload.session.contains_key(key));
                }
                let saved = jobs::stored_request(&request, None);
                let mut replay: CreateMusicJobRequest = serde_json::from_value(saved.clone()).unwrap();
                let rendered = p.replay_payload(&mut replay, &plan, &saved, None).unwrap();
                assert_eq!(rendered.body, payload.body);
                assert_eq!(rendered.session, payload.session);
                assert_eq!(replay.parameters, request.parameters);
                assert_eq!(replay.duration_seconds, seconds);
                if engine == ACEMUSIC {
                    let settings = json!({"plan":"verse"});
                    let codes = json!("1,2");
                    let rendered = p.replay_payload(&mut replay, &plan, &settings, Some(&codes)).unwrap();
                    assert_eq!(rendered.body["duration_mode"], mode);
                    assert_eq!(rendered.body.get("duration"), body.get("duration"));
                    assert_eq!(rendered.body["plan"], "verse");
                    assert_eq!(rendered.body["music_tokens"], codes);
                    if auto {
                        assert_eq!(replay.parameters, request.parameters);
                    }
                }
            }
        }
    }
}

#[test]
fn flash_duration_mode_defaults_to_target_and_rejects_conflicting_inputs() {
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    for engine in [audio_cpp_music::ENGINE, ACEMUSIC, hotstep_cover::ENGINE] {
        let p = mode_profile(engine);
        let plan = p.resolve(&dl, Build::Cpu).unwrap();
        let mut request = song();
        request.duration_seconds = None;
        let payload = p.payload(&mut request, &plan).unwrap();
        assert_eq!(request.duration_seconds, Some(120.0));
        assert_eq!(request.parameters["duration_mode"], "target");
        if engine == audio_cpp_music::ENGINE {
            assert_eq!(payload.body["options"]["target_duration_sec"], 120.0);
        } else {
            assert_eq!(payload.body["duration_mode"], "target");
            assert_eq!(payload.body["duration"], 120.0);
        }
        for invalid in [json!("auto"), json!("exact"), json!(false), json!(null)] {
            let mut request = song();
            request.parameters.insert("duration_mode".into(), invalid);
            assert!(p.payload(&mut request, &plan).is_err());
        }
        for mode in ["target", "limit"] {
            for seconds in [0.5, 600.1] {
                let mut request = song();
                request.duration_seconds = Some(seconds);
                request.parameters.insert("duration_mode".into(), json!(mode));
                assert!(p.payload(&mut request, &plan).is_err());
            }
            let mut request = song();
            request.parameters.insert("auto_duration".into(), json!(true));
            assert!(p.payload(&mut request, &plan).is_err());
            request.duration_seconds = None;
            request.parameters.insert("duration_mode".into(), json!(mode));
            assert!(p.payload(&mut request, &plan).is_err());
        }
    }
}

#[test]
fn auto_duration_normalizes_blank_plan_and_codes_without_sending_them() {
    let p = duration_profile(ACEMUSIC, true);
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let plan = p.resolve(&dl, Build::Cpu).unwrap();
    let mut request = song();
    request.duration_seconds = None;
    request.parameters.insert("auto_duration".into(), json!(true));
    request.parameters.insert("plan".into(), json!("  \r\n \t"));
    request.parameters.insert("music_tokens".into(), json!("\n  \n"));
    let payload = p.payload(&mut request, &plan).unwrap();
    for key in ["plan", "music_tokens"] {
        assert_eq!(request.parameters[key], "");
        assert!(payload.body.get(key).is_none());
    }
}

#[test]
fn stored_auto_replay_round_trips_the_source_and_render_options_only() {
    let mut request = song();
    request.duration_seconds = None;
    request.parameters.insert("auto_duration".into(), json!(true));
    request.steps = Some(23);
    request.seed = Some(1234);
    request.title = Some("Second take".into());
    request.output_format = Some("mp3".into());
    request.mp3_bitrate = Some(320);
    let stored = jobs::stored_request(&request, Some("original"));
    assert_eq!(stored, json!({"replay":{
        "song_id":"original","steps":23,"seed":1234,"title":"Second take",
        "output_format":"mp3","mp3_bitrate":320
    }}));
    let replay: ReplayMusicJobRequest = serde_json::from_value(stored["replay"].clone()).unwrap();
    assert_eq!(replay.song_id.as_deref(), Some("original"));
    assert!(replay.replay_request.is_none());
    assert_eq!(replay.steps, request.steps);
    assert_eq!(replay.seed, request.seed);
    assert_eq!(replay.title, request.title);
    assert_eq!(replay.output_format, request.output_format);
    assert_eq!(replay.mp3_bitrate, request.mp3_bitrate);
    assert_eq!(jobs::stored_request(&request, None), json!(request));
    request.duration_seconds = Some(120.0);
    request.parameters.insert("auto_duration".into(), json!(false));
    assert_eq!(jobs::stored_request(&request, Some("original")), json!(request));
    request.parameters.remove("auto_duration");
    assert_eq!(jobs::stored_request(&request, Some("original")), json!(request));
}

#[test]
fn acemusic_replays_explicit_codes_without_a_plan_but_not_generated_codes() {
    let p = duration_profile(ACEMUSIC, true);
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let plan = p.resolve(&dl, Build::Cpu).unwrap();
    let mut request = song();
    let fresh = p.payload(&mut request, &plan).unwrap();
    let generated = json!("3,4");
    let saved = jobs::stored_request(&request, None);
    let replayed = p.replay_payload(&mut request, &plan, &saved, Some(&generated)).unwrap();
    assert_eq!(replayed.body, fresh.body);

    request.parameters.insert("plan".into(), json!(" \n\t "));
    for invalid in ["32768", "1,,2"] {
        request.parameters.insert("music_tokens".into(), json!(invalid));
        assert!(p.payload(&mut request, &plan).is_err(), "{invalid}");
    }
    request.parameters.insert("music_tokens".into(), json!("0,123"));
    let submitted = p.payload(&mut request, &plan).unwrap();
    assert!(submitted.body.get("plan").is_none());
    assert_eq!(submitted.body["music_tokens"], "0,123");
    let saved = jobs::stored_request(&request, None);
    assert_eq!(saved["parameters"]["music_tokens"], "0,123");
    for codes in [None, Some(&generated)] {
        let mut replay = serde_json::from_value(saved.clone()).unwrap();
        let rendered = p.replay_payload(&mut replay, &plan, &saved, codes).unwrap();
        assert_eq!(rendered.body, submitted.body);
        assert_eq!(replay.parameters["music_tokens"], "0,123");
    }

    request.parameters.remove("music_tokens");
    request.parameters.insert("plan".into(), json!("one\ntwo"));
    let planned = p.payload(&mut request, &plan).unwrap();
    assert_eq!(planned.body["plan"], "one\ntwo");
    assert!(planned.body.get("music_tokens").is_none());
}

#[test]
fn auto_duration_only_accepts_saved_plan_and_codes_on_internal_replay() {
    let p = duration_profile(ACEMUSIC, true);
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let plan = p.resolve(&dl, Build::Cpu).unwrap();
    let mut request = song();
    request.duration_seconds = None;
    request.parameters.insert("auto_duration".into(), json!(true));
    let fresh = p.payload(&mut request, &plan).unwrap();
    let settings = json!({"plan":"verse","abc":"X:1\nK:C\nCDEF|",
        "duration_seconds":request.duration_seconds,"parameters":request.parameters,"style":request.style,
        "seed":request.seed,"lyrics":request.lyrics});
    assert!(settings["duration_seconds"].is_null());
    let mut replay: CreateMusicJobRequest = serde_json::from_value(settings.clone()).unwrap();
    let codes = json!("1,2");
    let rendered = p.replay_payload(&mut replay, &plan, &settings, Some(&codes)).unwrap();
    assert!(rendered.body.get("duration").is_none());
    assert_eq!(rendered.body["plan"], settings["plan"]);
    assert_eq!(rendered.body["music_tokens"], codes);
    assert_eq!(rendered.body["score"], settings["abc"]);
    assert_eq!(replay.parameters, request.parameters);
    assert!(replay.duration_seconds.is_none());
    assert!(p.replay_payload(&mut request.clone(), &plan, &settings, Some(&json!("32768"))).is_err());
    let no_codes = p.replay_payload(&mut request.clone(), &plan, &settings, None).unwrap();
    let no_plan = p.replay_payload(&mut request.clone(), &plan, &json!({}), Some(&codes)).unwrap();
    assert_eq!(no_codes.body, fresh.body);
    assert_eq!(no_plan.body, fresh.body);
    request.parameters.insert("plan".into(), settings["plan"].clone());
    request.parameters.insert("music_tokens".into(), codes);
    assert!(p.payload(&mut request, &plan).is_err());
}

#[cfg(windows)]
#[test]
fn classic_hotstep_uses_only_the_selected_server_not_flash_weights() {
    let sets = components::ModelSets::fixture(hotstep_cover::ENGINE, table());
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let mut providers = sets.sets().unwrap().iter()
        .filter(|s| profile(&sets, hotstep_cover::ENGINE, s).recipe.classic_server_revision.is_some());
    let selected = providers.next().unwrap();
    assert!(providers.next().is_none());
    for (build, cuda) in [(Build::Cpu, None), (Build::Vulkan, None),
        (Build::Cuda13, Some(hardware::CudaBuild::Cuda13))] {
        let p = profile(&sets, hotstep_cover::ENGINE, selected);
        let flash = p.resolve(&dl, build).unwrap();
        let server = classic_package(p, &dl, build).unwrap();
        assert_eq!(server.path, flash.exe);
        assert!(server.supports_lyrics_guidance());
        assert_eq!(server.files.len(), 1);
        assert_eq!(server.files[0].kind, AssetKind::Runtime);
        assert_eq!(server.files[0].marker, "ace-server.exe");
        assert_eq!(server.cuda, cuda);
    }
    let mut p = profile(&sets, hotstep_cover::ENGINE, selected);
    p.recipe.classic_lyrics_guidance = false;
    assert!(!classic_package(p, &dl, Build::Cpu).unwrap().supports_lyrics_guidance());
    let mut p = profile(&sets, hotstep_cover::ENGINE, selected);
    p.recipe.runtimes.remove(&machine(Build::Vulkan));
    assert!(classic_package(p, &dl, Build::Vulkan).is_err());
}

#[cfg(windows)]
#[test]
fn flash_audio_cpp_uses_one_server_and_the_matching_nvidia_libraries() {
    let sets = components::ModelSets::fixture(audio_cpp_music::ENGINE, table());
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    for set in sets.sets().unwrap() {
        let p = profile(&sets, audio_cpp_music::ENGINE, set);
        for (build, suffix, expected) in [
            (Build::Cpu, "cpu", &[][..]),
            (Build::Vulkan, "vulkan", &[][..]),
            (Build::Cuda12, "cuda12", &["cudart64_12.dll", "cublas64_12.dll", "cublasLt64_12.dll", "cufft64_11.dll"][..]),
            (Build::Cuda13, "cuda13", &["cufft64_12.dll"][..]),
        ] {
            let plan = p.resolve(&dl, build).unwrap();
            assert_eq!(plan.shared_cuda.is_some(), matches!(build, Build::Cuda13));
            let servers: Vec<_> = plan.assets.iter().filter(|a| a.marker == "audiocpp_server.exe").collect();
            assert_eq!(servers.len(), 1);
            let runtime = &p.recipe.runtimes[&plan.runtime_key][0];
            assert_eq!(servers[0].id, runtime.as_str());
            let revision = runtime.strip_prefix("recipe-acpp-").unwrap()
                .strip_suffix(&format!("-windows-x86_64-{suffix}")).unwrap();
            assert_eq!(revision, "9ffd5b13");
            assert!(servers[0].url.ends_with(&format!("/server-{revision}/audiocpp-server-win-{suffix}-x64.zip")));
            assert_eq!(servers[0].pick.iter().filter(|name| name.starts_with("ggml-cpu-")).count(), 9);
            let tools = crate::acpp::assets(build)[0];
            assert_eq!(tools.url, servers[0].url);
            assert_eq!(tools.bytes, servers[0].bytes);
            assert_eq!(tools.pick, servers[0].pick);
            assert_ne!(tools.relative_path, servers[0].relative_path);
            assert_ne!(tools.unzip_into, servers[0].unzip_into);
            assert_eq!(crate::pin_sha::sha256(tools.url), crate::pin_sha::sha256(servers[0].url));
            let dlls: Vec<_> = plan.assets.iter().filter(|a| a.kind == AssetKind::Runtime && a.marker != "audiocpp_server.exe")
                .flat_map(|a| a.pick.iter().copied()).collect();
            assert_eq!(dlls, expected);
        }
    }
}

#[test]
fn all_flash_presets_and_weights_resolve_from_one_snapshot() {
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let mut defaults = Vec::new();
    for engine in [audio_cpp_music::ENGINE, hotstep_cover::ENGINE, ACEMUSIC] {
        let sets = components::ModelSets::fixture(engine, table());
        assert_eq!(sets.sets().unwrap().len(), if engine == ACEMUSIC { 4 } else { 3 });
        let mut recommended = 0;
        for set in sets.sets().unwrap() {
            let p = profile(&sets, engine, set);
            if p.recipe.default_for_family {
                defaults.push((engine, set.id.clone()));
                assert!(p.recipe.recommended);
            }
            recommended += usize::from(p.recipe.recommended);
            assert_eq!(p.recipe.default_seconds, 120);
            assert_eq!(p.recipe.adapters, engine == hotstep_cover::ENGINE);
            assert_eq!(p.recipe.adapter_runtime.as_deref(), (engine == hotstep_cover::ENGINE).then_some("flash-corpus"));
            let plan = p.resolve(&dl, Build::Cuda13).unwrap();
            assert_eq!(p.snapshot.sequence(), 123);
            assert_eq!(plan.paths.len(), set.roles.len());
            for runtime in p.recipe.runtimes.values().flatten() {
                let asset = sets.asset(runtime).unwrap();
                assert_eq!(asset.kind, AssetKind::Runtime);
                assert!(!asset.marker.is_empty());
                assert!(components::asset_pin(asset.url).is_some());
            }
            for preset in &p.recipe.presets {
                let mut request = song();
                request.parameters = preset.parameters.clone();
                let payload = p.payload(&mut request, &plan).unwrap();
                assert_eq!(payload.body["seed"], 42);
                if engine == ACEMUSIC {
                    assert_eq!(plan.paths.len(), 3);
                    if preset.parameters["low_vram"] == "on" {
                        assert_eq!(payload.body["low_vram"], true);
                        assert_eq!(payload.body["decoder_tile"], preset.parameters["decoder_tile"]);
                    } else {
                        assert_eq!(payload.body["low_vram"], "auto");
                    }
                    assert_eq!(payload.body["lm_seed"], 42);
                    assert_eq!(payload.body["abc"], true);
                    assert_eq!(payload.body["sampler"], "ab3");
                    assert_eq!(payload.body["steps"], 15);
                    assert_eq!(payload.body["redo"], 16);
                    assert_eq!(payload.body["streaming"], true);
                    let mut offline = song();
                    offline.parameters.insert("stream".into(), json!(false));
                    let whole = p.payload(&mut offline, &plan).unwrap();
                    assert_eq!(whole.body["streaming"], false);
                    assert!(whole.body.get("redo").is_none());
                    assert_eq!(payload.body["abc_sampling"]["temperature"], 0.7);
                    assert_eq!(payload.body["music_sampling"]["top_k"], 100);
                    assert_eq!(payload.body["output_format"], "wav16");
                    let mut euler = song();
                    euler.lm_seed = Some(0);
                    euler.parameters.insert("sampler_mode".into(), json!("euler"));
                    euler.parameters.insert("low_vram".into(), json!(true));
                    let second = p.payload(&mut euler, &plan).unwrap();
                    assert_eq!(second.body["steps"], 16);
                    assert_eq!(second.body["seed"], 42);
                    assert_eq!(second.body["lm_seed"], 0);
                    assert_eq!(second.body["low_vram"], true);
                    euler.steps = Some(23);
                    euler.parameters.insert("music_tokens".into(), json!("0,123"));
                    let codes_only = p.payload(&mut euler, &plan).unwrap();
                    assert_eq!(codes_only.body["music_tokens"], "0,123");
                    assert!(codes_only.body.get("plan").is_none());
                    euler.parameters.insert("plan".into(), json!("one\ntwo"));
                    let rerender = p.payload(&mut euler, &plan).unwrap();
                    assert_eq!(rerender.body["steps"], 23);
                    assert_eq!(rerender.body["plan"], "one\ntwo");
                    assert_eq!(rerender.body["music_tokens"], "0,123");
                    request.abc = Some("X:1\nK:C\nCDEF|".into());
                    assert_eq!(p.payload(&mut request, &plan).unwrap().body["score"], "X:1\nK:C\nCDEF|");
                    continue;
                } else if engine == audio_cpp_music::ENGINE {
                    assert!(payload.body["options"]["loop_depth"].is_number());
                    assert!(payload.session["mem_saver"].is_boolean());
                    assert!(!payload.session.contains_key("kv_cache_alignment"));
                    assert_eq!(payload.session["decoder_implicit_gemm"], true);
                    assert_eq!(payload.session["decoder_direct_output_conv"], false);
                    let mut manual = song();
                    manual.parameters.insert("kv_cache_alignment".into(), json!(256));
                    let explicit = p.payload(&mut manual, &plan).unwrap();
                    assert_eq!(explicit.session["kv_cache_alignment"], 256);
                    assert!(explicit.body["options"].get("kv_cache_alignment").is_none());
                    manual.parameters.insert("kv_cache_alignment".into(), json!(24577));
                    assert!(p.payload(&mut manual, &plan).is_err());
                } else {
                    assert!(payload.body["lm"].as_str().unwrap().ends_with(".gguf"));
                    assert_eq!(payload.body["lyrics"], "Мотор");
                }
                if engine == hotstep_cover::ENGINE {
                    assert_eq!(payload.body["abc"], true);
                    assert_eq!(payload.body["sampling"]["abc"]["penalty"], 1.005);
                    assert_eq!(payload.body["sampling"]["music"]["window"], 50);
                    assert_eq!(payload.body["steps"], if payload.body["sampler"] == "midpoint" { 16 } else { 15 });
                } else {
                    assert!(payload.body.get("abc").is_none());
                }
                request.abc = Some("X:1\nK:C\nCDEF|".into());
                if engine == hotstep_cover::ENGINE && set.recipe.as_ref().unwrap()["hot_flash_score_v1"] == true {
                    assert_eq!(p.payload(&mut request, &plan).unwrap().body["score"], "X:1\nK:C\nCDEF|");
                } else if engine == audio_cpp_music::ENGINE && set.recipe.as_ref().unwrap()["acpp_flash_score_v1"] == true {
                    assert_eq!(p.payload(&mut request, &plan).unwrap().body["options"]["abc"], "X:1\nK:C\nCDEF|");
                } else {
                    assert!(p.payload(&mut request, &plan).is_err());
                }
            }
        }
        assert_eq!(recommended, 1);
    }
    assert_eq!(defaults, [(ACEMUSIC, "acemusic-flash-q8_0".to_owned())]);
}

#[test]
fn flash_slots_use_tensor_headers_and_an_offline_profile_can_replay() {
    let engine = hotstep_cover::ENGINE;
    let sets = components::ModelSets::fixture(engine, table());
    let mut p = profile(&sets, engine, &sets.sets().unwrap()[0]);
    let root = tempfile::tempdir().unwrap();
    let dl = Downloader::new(root.path().to_owned());
    let plan = p.resolve(&dl, Build::Cuda13).unwrap();
    let dir = plan.model_dir.join("adapters");
    std::fs::create_dir_all(&dir).unwrap();
    for (name, key) in [("one", "blk.0.attn_q"), ("two", "backbone.layer.1.gdn.qkv")] {
        let header = serde_json::to_vec(&json!({
            "lora.scale":{"shape":[1],"dtype":"F32","data_offsets":[0,4]},
            (format!("{key}.lora_a")):{"shape":[1,2],"dtype":"F32","data_offsets":[4,12]},
            (format!("{key}.lora_b")):{"shape":[2,1],"dtype":"F32","data_offsets":[12,20]}
        })).unwrap();
        let mut data = (header.len() as u64).to_le_bytes().to_vec();
        data.extend(header);
        data.extend([0;20]);
        std::fs::write(dir.join(format!("{name}.safetensors")), data).unwrap();
    }
    std::fs::write(dir.join("fake-lm.safetensors"), b"bad").unwrap();
    assert_eq!(plan.adapter_slots(false, &[]), BTreeMap::from([("one".into(), "lm")]));
    assert_eq!(plan.adapter_slots(true, &[]), BTreeMap::from([("one".into(), "lm"), ("two".into(), "dit")]));
    let mut request = song();
    request.parameters.insert("adapter".into(), json!("one"));
    let original_fields = p.recipe.fields.clone();
    for reverse in [false, true] {
        p.recipe.fields.clone_from(&original_fields);
        if reverse { p.recipe.fields.reverse(); }
        let offline = p.payload(&mut request.clone(), &plan).unwrap();
        assert!(!offline.stream && offline.body["stream"] == false && offline.body.get("redo").is_none());
        let mut streaming = request.clone();
        streaming.parameters.insert("stream".into(), json!(true));
        assert!(p.payload(&mut streaming, &plan).err().unwrap().to_string().contains("turn off streaming"));
        let mut redo = request.clone();
        redo.parameters.insert("redo".into(), json!("16"));
        assert!(p.payload(&mut redo, &plan).err().unwrap().to_string().contains("Option redo is inactive"));
    }
    p.recipe.fields.retain(|field| field.key != "stream" && !field.when.contains_key("stream"));
    for name in ["one", "two"] {
        let mut request = song();
        request.parameters.insert("adapter".into(), json!(name));
        let first = p.payload(&mut request, &plan).unwrap();
        assert!(!first.stream && !request.parameters.contains_key("stream"));
        let replay = p.payload(&mut request, &plan).unwrap();
        assert_eq!(first.body, replay.body);
    }
}

fn flash_bytes(base: &str, factors: adapter::fixtures::Factors<'_>, scale: f32, site_scale: f32) -> Vec<u8> {
    let (tensors, size) = adapter::fixtures::header(&[(base, factors)]);
    let header = serde_json::to_vec(&tensors).unwrap();
    let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
    bytes.extend(header);
    let start = bytes.len();
    bytes.resize(start + size as usize, 0);
    for (key, value) in tensors {
        let scalar = if key == "lora.scale" {
            scale
        } else if key.ends_with(".lokr_scale") {
            site_scale
        } else {
            continue;
        };
        let offset = start + value["data_offsets"][0].as_u64().unwrap() as usize;
        bytes[offset..offset + 4].copy_from_slice(&scalar.to_le_bytes());
    }
    bytes
}

#[test]
fn flash_hub_requires_one_profile_to_support_both_kind_and_slot() {
    use adapter::fixtures::*;
    let engine = hotstep_cover::ENGINE;
    let sets = components::ModelSets::fixture(engine, table());
    let make = |dit: bool, kinds: &[&str]| {
        let mut set = sets.sets().unwrap()[0].clone();
        let recipe = set.recipe.as_mut().unwrap();
        if !dit {
            recipe["dit_adapter_format"] = Value::Null;
        }
        recipe["adapter_kinds"] = json!(kinds);
        profile(&sets, engine, &set)
    };
    let legacy = [make(true, &[])];
    let separate = [make(true, &[]), make(false, &["dora", "lokr"])];
    let together = [make(true, &["dora", "lokr"])];
    let mut disabled = make(true, &[]);
    disabled.recipe.adapters = false;
    let mut other = make(true, &[]);
    other.recipe.route = "other".into();
    let unrelated = [disabled, other];
    for (base, dit) in [("blk.0.attn_q", false), ("backbone.layer.1.gdn.qkv", true)] {
        for (factors, kind) in [(LORA, "lora"), (DORA, "dora"), (LOKR, "lokr"), (SPLIT, "lokr")] {
            let (tensors, size) = header(&[(base, factors)]);
            let adapter = adapter::classify(&tensors, size).unwrap();
            let expected = (kind, dit);
            assert!(adapter.for_hub(&[]).is_err());
            assert!(adapter.for_hub(&unrelated).is_err());
            assert_eq!(adapter.for_hub(&legacy).ok(), (kind == "lora").then_some(expected));
            assert_eq!(adapter.for_hub(&separate).ok(), (!dit || kind == "lora").then_some(expected));
            assert_eq!(adapter.for_hub(&together).unwrap(), expected);
        }
    }
}

#[test]
fn flash_hub_header_and_file_enforce_catalogue_without_restricting_local_inspection() {
    use adapter::fixtures::*;
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("choice.safetensors");
    for (base, dit) in [("blk.0.attn_q", false), ("backbone.layer.1.gdn.qkv", true)] {
        for (factors, kind) in [(LORA, "lora"), (DORA, "dora"), (LOKR, "lokr"), (SPLIT, "lokr")] {
            let (tensors, size) = header(&[(base, factors)]);
            std::fs::write(&file, flash_bytes(base, factors, 1.0, 1.0)).unwrap();
            assert_eq!(adapter::validate(&tensors, size).unwrap(), dit);
            assert_eq!(flash_adapter_is_dit(&file).unwrap(), dit);
            assert_eq!(flash_hub_header(&tensors, size).unwrap(), (kind, dit));
            assert_eq!(flash_hub_file(&file).unwrap(), (kind, dit));
        }
    }
    let base = "blk.0.attn_q";
    let (mut tensors, size) = header(&[(base, LORA)]);
    tensors.remove("blk.0.attn_q.lora_b");
    assert!(flash_hub_header(&tensors, size).is_err());
    let mut broken = flash_bytes(base, LORA, 1.0, 1.0);
    broken[8] = b'!';
    std::fs::write(&file, broken).unwrap();
    assert!(flash_hub_file(&file).is_err());
    std::fs::write(&file, flash_bytes(base, LORA, f32::NAN, 1.0)).unwrap();
    assert!(flash_hub_file(&file).is_err());
}

#[test]
fn flash_local_checks_read_only_scalars_and_reject_truncation() {
    use adapter::fixtures::*;
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("adapter.safetensors");
    let base = "blk.0.attn_q";
    for factors in [LORA, DORA, LOKR, SPLIT] {
        let bytes = flash_bytes(base, factors, 1.0, -1.0);
        std::fs::write(&file, &bytes).unwrap();
        assert!(!flash_adapter_is_dit(&file).unwrap());
        for end in [7, 10, bytes.len() - 1] {
            std::fs::write(&file, &bytes[..end]).unwrap();
            assert!(adapter::check(&file).is_err());
        }
        for scale in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 0.0, -1.0] {
            std::fs::write(&file, flash_bytes(base, factors, scale, 1.0)).unwrap();
            assert_eq!(adapter::check(&file).is_ok(), scale.is_finite() && factors != DORA);
            if factors == LOKR || factors == SPLIT {
                std::fs::write(&file, flash_bytes(base, factors, 1.0, scale)).unwrap();
                assert_eq!(adapter::check(&file).is_ok(), scale.is_finite());
            }
        }
    }
}

#[test]
fn flash_catalogue_adapters_accept_lm_and_dit_on_all_hotstep_profiles() {
    use adapter::fixtures::*;
    let engine = hotstep_cover::ENGINE;
    let data = table();
    for (other, sets) in data["sets"].as_object().unwrap() {
        if other != engine {
            for set in sets.as_array().unwrap() {
                assert!(set["recipe"].get("adapter_kinds").is_none(), "{other} {}", set["id"]);
            }
        }
    }
    let sets = components::ModelSets::fixture(engine, data);
    let ids = ["hotstep-flash-q4_k_m", "hotstep-flash-q8_0", "hotstep-flash-bf16"];
    assert_eq!(sets.sets().unwrap().len(), ids.len());
    for id in ids {
        let set = sets.sets().unwrap().iter().find(|set| set.id == id).unwrap();
        let p = profile(&sets, engine, set);
        assert_eq!(p.recipe.adapter_kinds, ["dora", "lokr"], "{id}");
        let root = tempfile::tempdir().unwrap();
        let plan = p.resolve(&Downloader::new(root.path().to_owned()), Build::Cpu).unwrap();
        let dir = plan.model_dir.join("adapters");
        std::fs::create_dir_all(&dir).unwrap();
        for (base, slot) in [("blk.0.attn_q", "lm"), ("backbone.layer.1.gdn.qkv", "dit")] {
            for (factors, kind) in [(LORA, "lora"), (DORA, "dora"), (LOKR, "lokr"), (SPLIT, "split")] {
                std::fs::write(dir.join("choice.safetensors"), flash_bytes(base, factors, 1.0, 1.0)).unwrap();
                let slots = plan.adapter_slots_with_runtime(
                    p.recipe.dit_adapter_format.is_some(), &p.recipe.adapter_kinds, p.recipe.uses_flash_corpus(),
                );
                assert_eq!(slots.get("choice").copied(), Some(slot), "{id} {slot} {kind}");
                let mut request = song();
                request.parameters.insert("adapter".into(), json!("choice"));
                let payload = p.payload(&mut request, &plan).unwrap();
                assert!(!payload.stream);
                assert_eq!(payload.body["adapter"], "choice");
            }
        }
    }
}

#[test]
fn flash_discovery_and_submission_require_catalogue_opt_in_for_each_kind_and_slot() {
    use adapter::fixtures::*;
    let engine = hotstep_cover::ENGINE;
    let mut legacy = table();
    for set in legacy["sets"][engine].as_array_mut().unwrap() {
        set["recipe"].as_object_mut().unwrap().remove("adapter_kinds");
    }
    let sets = components::ModelSets::fixture(engine, legacy);
    let mut p = profile(&sets, engine, &sets.sets().unwrap()[0]);
    assert!(serde_json::to_value(&p.recipe).unwrap().get("adapter_kinds").is_none());
    let root = tempfile::tempdir().unwrap();
    let plan = p.resolve(&Downloader::new(root.path().to_owned()), Build::Cuda13).unwrap();
    let dir = plan.model_dir.join("adapters");
    std::fs::create_dir_all(&dir).unwrap();
    let dit_format = p.recipe.dit_adapter_format.clone().unwrap();
    for (base, slot) in [("blk.0.attn_q", "lm"), ("backbone.layer.1.gdn.qkv", "dit")] {
        for (factors, kind) in [(LORA, "lora"), (DORA, "dora"), (LOKR, "lokr"), (SPLIT, "lokr")] {
            let file = dir.join("choice.safetensors");
            std::fs::write(&file, flash_bytes(base, factors, 1.0, 1.0)).unwrap();
            assert_eq!(flash_adapter_is_dit(&file).unwrap(), slot == "dit");
            for allow_dit in [false, true] {
                p.recipe.dit_adapter_format = allow_dit.then(|| dit_format.clone());
                for kinds in [vec![], vec!["dora"], vec!["lokr"], vec!["lokr", "dora"]] {
                    p.recipe.adapter_kinds = kinds.iter().map(|kind| kind.to_string()).collect();
                    p.recipe.validate(engine, &p.set).unwrap();
                    let allowed = (kind == "lora" || kinds.contains(&kind)) && (slot == "lm" || allow_dit);
                    let slots = plan.adapter_slots(allow_dit, &p.recipe.adapter_kinds);
                    assert_eq!(slots.get("choice").copied(), allowed.then_some(slot));
                    let mut request = song();
                    request.parameters.insert("adapter".into(), json!("choice"));
                    let result = p.payload(&mut request, &plan);
                    assert_eq!(result.is_ok(), allowed, "{slot} {kind} with {kinds:?}");
                    if let Ok(payload) = result {
                        assert!(!payload.stream);
                        assert_eq!(payload.body["adapter"], "choice");
                    }
                }
            }
        }
    }
}

#[test]
fn flash_rejects_malformed_adapter_capabilities() {
    let engine = hotstep_cover::ENGINE;
    let sets = components::ModelSets::fixture(engine, table());
    let set = &sets.sets().unwrap()[0];
    for kinds in [
        json!(null), json!("dora"), json!([1]), json!([{"dora":null}]), json!(["lora"]),
        json!(["dora", "dora"]), json!(["lokr", "lokr"]), json!(["DoRA"]), json!(["unknown"]),
    ] {
        let mut invalid = set.clone();
        invalid.recipe.as_mut().unwrap()["adapter_kinds"] = kinds;
        assert!(validate_set(engine, &invalid).is_err());
    }
    let mut recipe = profile(&sets, engine, set).recipe;
    recipe.adapter_kinds = vec!["dora".into(), "lokr".into()];
    let raw = serde_json::to_value(&recipe).unwrap();
    assert_eq!(raw["adapter_kinds"], json!(["dora", "lokr"]));
    serde_json::from_value::<Recipe>(raw).unwrap().validate(engine, set).unwrap();
    recipe.dit_adapter_format = None;
    recipe.adapter_runtime = None;
    assert!(recipe.validate(engine, set).is_err());
    recipe.adapter_runtime = Some("flash-corpus".into());
    recipe.adapters = false;
    assert!(recipe.validate(engine, set).is_err());
}

#[test]
fn hot_flash_corpus_adapter_rejects_supplied_score_only() {
    let p = hot_flash_score_profile();
    let root = tempfile::tempdir().unwrap();
    let plan = p.resolve(&Downloader::new(root.path().to_owned()), Build::Cpu).unwrap();
    let dir = plan.model_dir.join("adapters");
    std::fs::create_dir_all(&dir).unwrap();
    let bytes = flash_bytes("blk.0.attn_q", adapter::fixtures::LORA, 1.0, 1.0);
    std::fs::write(dir.join("choice.safetensors"), bytes).unwrap();
    let mut request = song();
    request.parameters.insert("adapter".into(), json!("choice"));
    let offline = p.payload(&mut request, &plan).unwrap();
    assert!(!offline.stream && offline.body.get("score").is_none());
    request.abc = Some("K:C\nCDEF|".into());
    let error = p.payload(&mut request, &plan).err().unwrap();
    assert!(error.to_string().contains("Flash adapters do not support an input ABC score"));
}

#[test]
fn flash_lora_is_offline_and_never_passes_paths_to_the_server() {
    let engine = hotstep_cover::ENGINE;
    let sets = components::ModelSets::fixture(engine, table());
    let mut p = profile(&sets, engine, &sets.sets().unwrap()[0]);
    let root = tempfile::tempdir().unwrap();
    let dl = Downloader::new(root.path().to_owned());
    let plan = p.resolve(&dl, Build::Cuda13).unwrap();
    let mut request = song();
    let plain = p.payload(&mut request, &plan).unwrap();
    assert!(plain.stream);
    assert!(plain.body.get("adapter").is_none() && plain.body.get("adapter_scale").is_none());
    request.parameters.insert("adapter".into(), json!("../other"));
    assert!(p.payload(&mut request, &plan).is_err());
    request.parameters.insert("adapter".into(), json!("missing"));
    assert!(p.payload(&mut request, &plan).is_err());
    assert_eq!(p.recipe.dit_adapter_format.as_deref(), Some("flash-dit-lora-v1"));
    p.recipe.dit_adapter_format = Some("flash-lm-lora-v1".into());
    assert!(p.recipe.validate(engine, &p.set).is_err());
    p.recipe.dit_adapter_format = None;
    assert!(p.recipe.validate(engine, &p.set).is_ok());
    p.recipe.dit_adapter_format = Some("flash-dit-lora-v1".into());
    p.recipe.adapter_runtime = Some("external-program".into());
    assert!(p.recipe.validate(engine, &p.set).is_err());
    p.recipe.adapter_runtime = Some("flash-corpus".into());
    p.recipe.fields.iter_mut().find(|f| f.key == "depth").unwrap().wire = Some("adapter".into());
    assert!(p.recipe.validate(engine, &p.set).is_err());
}

#[test]
fn hissyfilter_requires_a_matching_flash_control() {
    let engine = hotstep_cover::ENGINE;
    let mut p = duration_profile(engine, false);
    p.recipe.needs.push("hissyfilter-v1".into());
    assert!(p.recipe.validate(engine, &p.set).is_err());
    p.recipe.fields.push(hissy_control());
    p.recipe.validate(engine, &p.set).unwrap();
    for other in [ACEMUSIC, audio_cpp_music::ENGINE, BRIDGE] {
        assert!(p.recipe.validate(other, &p.set).is_err());
    }
    let mut wrong_route = p.recipe.clone();
    wrong_route.route = "other".into();
    wrong_route.adapter_runtime = None;
    wrong_route.dit_adapter_format = None;
    wrong_route.adapter_kinds.clear();
    assert!(wrong_route.validate(engine, &p.set).is_err());
    for (key, value) in [
        ("type", json!("integer")), ("control", Value::Null), ("default", json!(0.1)),
        ("min", json!(-1)), ("max", json!(2)), ("step", json!(0.1)),
        ("wire", json!("other")), ("session", json!(true)),
        ("default_when", json!({"key":"stream","equals":true,"value":1})),
    ] {
        let mut invalid = p.recipe.clone();
        let field = invalid.fields.last_mut().unwrap();
        let mut raw = json!(field);
        raw[key] = value;
        *field = serde_json::from_value(raw).unwrap();
        assert!(invalid.validate(engine, &p.set).is_err(), "{key}");
    }
    let mut duplicate = p.recipe.clone();
    duplicate.fields.push(hissy_control());
    assert!(duplicate.validate(engine, &p.set).is_err());
    p.recipe.needs.pop();
    assert!(p.recipe.validate(engine, &p.set).is_err());
    let alias = p.recipe.fields.last_mut().unwrap();
    alias.key = "alias".into();
    alias.wire = Some("hissy_strength".into());
    assert!(p.recipe.validate(engine, &p.set).is_err());
}

fn hissy_control() -> Field {
    serde_json::from_value(json!({
        "key":"hissy_strength","type":"number","control":"slider","label":{"en":"Hissyfilter"},
        "default":0,"min":0,"max":1.5,"step":0.05
    })).unwrap()
}

fn hissyfilter_table() -> Value {
    let engine = hotstep_cover::ENGINE;
    let mut data = managed_table(table(), engine);
    let filter: Value = serde_json::from_str(include_str!("../../../../distribution/components-src/flash-filter.json")).unwrap();
    data["files"].as_object_mut().unwrap().extend(filter["files"].as_object().unwrap().clone());
    data["sets"][engine][0]["recipe"]["hissyfilter_control"] = json!(hissy_control());
    data
}

fn hissyfilter_profile(data: Value) -> Profile {
    let engine = hotstep_cover::ENGINE;
    let snapshot = components::ModelSets::fixture(engine, data);
    profile(&snapshot, engine, &snapshot.sets().unwrap()[0])
}

#[test]
fn hissyfilter_control_is_studio_only_and_requires_a_managed_flash_runtime() {
    let p = hissyfilter_profile(hissyfilter_table());
    let raw = p.set.recipe.as_ref().unwrap();
    let decode = |raw: &Value| Recipe::decode(p.engine, &p.set, raw);
    assert!(!raw["fields"].as_array().unwrap().iter().any(|field| field["key"] == "hissy_strength"));
    assert!(p.recipe.managed_hissyfilter);
    assert!(p.recipe.needs.iter().any(|need| need == "hissyfilter-v1"));
    assert_eq!(p.recipe.fields.iter().filter(|field| field.key == "hissy_strength").count(), 1);
    assert!(json!(p.recipe).get("hissyfilter_control").is_none());
    for (key, value) in [
        ("key", json!("other")), ("wire", json!("hissy_strength")), ("wire", json!("other")),
        ("label", json!({"en":"  "})), ("label", json!({"ru":"Фильтр"})),
        ("when", json!({"stream":true})), ("session", json!(true)),
        ("default_when", json!({"key":"stream","equals":true,"value":1})),
        ("type", json!("integer")), ("control", Value::Null), ("default", json!(0.5)),
        ("step", json!(0.1)), ("min", json!(-1)), ("max", json!(2)),
    ] {
        let mut invalid = raw.clone();
        invalid["hissyfilter_control"][key] = value;
        assert!(decode(&invalid).is_err(), "{key}");
    }
    for (key, value) in [
        ("family", json!("other")), ("route", json!("other")), ("engine_key", json!("other")),
        ("runtimes", json!({})), ("runtimes", json!({"cpu":["recipe-hotstep-d8a79c3e-cpu"]})),
        ("runtimes", json!({"cpu":["recipe-hotstep-0123abcd-other"]})),
    ] {
        let mut invalid = raw.clone();
        invalid[key] = value;
        assert!(decode(&invalid).is_err(), "{key}");
    }
    let mut mixed = raw.clone();
    mixed["needs"] = json!(["hissyfilter-v1"]);
    assert!(decode(&mixed).is_err());
    mixed["fields"].as_array_mut().unwrap().push(json!(hissy_control()));
    assert!(decode(&mixed).is_err());
    mixed.as_object_mut().unwrap().remove("hissyfilter_control");
    mixed["runtimes"] = json!({"cpu":["recipe-hotstep-d8a79c3e-cpu"]});
    assert!(!decode(&mixed).unwrap().managed_hissyfilter);
    let mut alias = raw.clone();
    alias["fields"].as_array_mut().unwrap().push(json!({
        "key":"alias","type":"number","wire":"hissy_strength","label":{"en":"Alias"},"default":0
    }));
    assert!(decode(&alias).is_err());
}

#[test]
fn hissyfilter_package_is_separate_from_base_and_synth() {
    let p = hissyfilter_profile(hissyfilter_table());
    let root = tempfile::tempdir().unwrap();
    let dl = Downloader::new(root.path().to_owned());
    let mut plan = p.resolve(&dl, Build::Cpu).unwrap();
    let base = plan.assets.len();
    let files = p.hissyfilter_assets(&dl, &plan).unwrap();
    assert_eq!(files.iter().map(|asset| asset.id).collect::<Vec<_>>(),
        ["flash-hissyfilter-f16", "flash-hissyfilter-notice", "flash-hissyfilter-license"]);
    assert_eq!(files.iter().map(|asset| asset.bytes).collect::<Vec<_>>(), [481600, 601, 14145]);
    assert!(files.iter().all(|file| !plan.assets.iter().any(|base| base.id == file.id)));
    let missing = hissyfilter_missing_bytes(&dl, &files);
    assert_eq!(missing, 496346);
    let mut published = p.recipe.clone();
    assert_eq!(published.publish_hissyfilter(Some(missing)), Some(json!({"ready":false,"missing_bytes":496346})));
    assert!(!published.fields.iter().any(|field| field.key == "hissy_strength"));
    assert!(!published.needs.iter().any(|need| need == "hissyfilter-v1"));
    let plain = p.payload(&mut song(), &plan).unwrap();
    p.prepare_render_assets(&dl, &mut plan, plain.hissy_strength).unwrap();
    assert_eq!(plan.assets.len(), base);
    let mut request = song();
    request.parameters.insert("hissy_strength".into(), json!(0.5));
    let filtered = p.payload(&mut request, &plan).unwrap();
    assert_eq!(filtered.body, plain.body);
    p.prepare_render_assets(&dl, &mut plan, filtered.hissy_strength).unwrap();
    assert_eq!(plan.assets.len(), base + 3);
    assert!(plan.assets[base..].iter().zip(files).all(|(checked, file)| checked.id == file.id));
}

#[tokio::test]
async fn hissyfilter_availability_tracks_all_three_installed_files() {
    let mut data = hissyfilter_table();
    for (id, _) in HISSYFILTER_FILES {
        data["files"][id]["bytes"] = json!(3);
        data["files"][id]["sha256"] = json!("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
    let p = hissyfilter_profile(data);
    let root = tempfile::tempdir().unwrap();
    let dl = Downloader::new(root.path().to_owned());
    let plan = p.resolve(&dl, Build::Cpu).unwrap();
    std::fs::create_dir_all(&plan.model_dir).unwrap();
    let files = p.hissyfilter_assets(&dl, &plan).unwrap();
    for (index, file) in files.iter().enumerate() {
        let Ok(Some(pending)) = p.pending_hissyfilter(&dl, &plan).await else {
            panic!("Expected an installable Hissyfilter package");
        };
        assert_eq!(pending.len(), 3);
        assert!(pending.iter().zip(&files).all(|(queued, expected)| queued.id == expected.id));
        assert_eq!(hissyfilter_missing_bytes(&dl, &files), 9 - index as u64 * 3);
        std::fs::write(dl.path_of(file), b"abc").unwrap();
    }
    assert!(matches!(p.pending_hissyfilter(&dl, &plan).await, Ok(None)));
    let missing = hissyfilter_missing_bytes(&dl, &files);
    assert_eq!(missing, 0);
    let mut published = p.recipe.clone();
    assert_eq!(published.publish_hissyfilter(Some(missing)), Some(json!({"ready":true,"missing_bytes":0})));
    assert!(published.fields.iter().any(|field| field.key == "hissy_strength"));
    assert!(published.needs.iter().any(|need| need == "hissyfilter-v1"));
}

#[test]
fn hissyfilter_invalid_or_missing_snapshot_package_blocks_only_filtering() {
    let root = tempfile::tempdir().unwrap();
    let dl = Downloader::new(root.path().to_owned());
    let complete = hissyfilter_table();
    let p = hissyfilter_profile(complete.clone());
    let mut plan = p.resolve(&dl, Build::Cpu).unwrap();
    assert!(p.hissyfilter_assets(&dl, &plan).is_ok());
    let mut oversized = complete.clone();
    oversized["files"]["flash-hissyfilter-f16"]["bytes"] = json!(u64::MAX);
    assert!(hissyfilter_profile(oversized).hissyfilter_assets(&dl, &plan).is_err());
    for path in [None, Some("models/recipes/other/flash-hissyfilter-NOTICE"),
        Some("models/recipes/hotstep-flash/other-NOTICE")] {
        let mut data = complete.clone();
        if let Some(path) = path {
            data["files"]["flash-hissyfilter-notice"]["path"] = json!(path);
        } else {
            data["files"].as_object_mut().unwrap().remove("flash-hissyfilter-notice");
        }
        let invalid = hissyfilter_profile(data);
        let mut base = invalid.resolve(&dl, Build::Cpu).unwrap();
        assert!(invalid.hissyfilter_assets(&dl, &base).is_err());
        let mut published = invalid.recipe.clone();
        assert!(published.publish_hissyfilter(None).is_none());
        assert!(!published.fields.iter().any(|field| field.key == "hissy_strength"));
        invalid.prepare_render_assets(&dl, &mut base, 0.0).unwrap();
        assert!(invalid.prepare_render_assets(&dl, &mut base, 0.1).is_err());
    }
    let mut other = hissyfilter_profile(complete.clone());
    other.recipe.family = "other".into();
    assert!(other.hissyfilter_assets(&dl, &plan).is_err());
    other.recipe.family = p.recipe.family.clone();
    other.set.roles.insert("extra".into(), "flash-hissyfilter-f16".into());
    assert!(other.hissyfilter_assets(&dl, &plan).is_err());
    let mut legacy = complete;
    legacy["sets"][p.engine][0]["recipe"].as_object_mut().unwrap().remove("hissyfilter_control");
    assert!(hissyfilter_profile(legacy).hissyfilter_assets(&dl, &plan).is_err());
    assert!(p.hissyfilter_assets(&dl, &p.resolve(&dl, Build::Vulkan).unwrap()).is_err());
    plan.assets.push(p.snapshot.asset("flash-hissyfilter-license").unwrap());
    assert!(p.hissyfilter_assets(&dl, &plan).is_err());
    plan.assets.pop();
    plan.model_dir = root.path().join("models/recipes/other");
    assert!(p.hissyfilter_assets(&dl, &plan).is_err());
}

#[test]
fn hissyfilter_install_query_requires_explicit_true() {
    let parse = |suffix: &str| axum::extract::Query::<HotstepInstall>::try_from_uri(
        &format!("/install{suffix}").parse().unwrap());
    assert!(parse("?hissyfilter=true").unwrap().hissyfilter);
    for suffix in ["", "?hissyfilter=false", "?other=true"] {
        assert!(!parse(suffix).unwrap().hissyfilter);
    }
    for suffix in ["?hissyfilter", "?hissyfilter=1", "?hissyfilter=True", "?hissyfilter=true&hissyfilter=false"] {
        assert!(parse(suffix).is_err());
    }
}

#[test]
fn hissyfilter_is_saved_and_replayed_outside_synth() {
    let mut p = mode_profile(hotstep_cover::ENGINE);
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let plan = p.resolve(&dl, Build::Cpu).unwrap();
    let mut legacy = song();
    let plain = p.payload(&mut legacy, &plan).unwrap();
    assert_eq!(plain.hissy_strength, 0.0);
    assert!(!legacy.parameters.contains_key("hissy_strength"));
    legacy.parameters.insert("hissy_strength".into(), json!(1));
    assert!(p.payload(&mut legacy, &plan).is_err());

    p.recipe.needs.push("hissyfilter-v1".into());
    p.recipe.fields.push(hissy_control());
    p.recipe.validate(p.engine, &p.set).unwrap();
    assert_eq!(p.payload(&mut song(), &plan).unwrap().hissy_strength, 0.0);
    for strength in [0.0, 0.55, 1.5] {
        let mut request = song();
        request.parameters.insert("hissy_strength".into(), json!(strength));
        let payload = p.payload(&mut request, &plan).unwrap();
        assert_eq!(payload.hissy_strength, strength);
        assert_eq!(payload.body, plain.body);
        assert_eq!(payload.stream, plain.stream);
        assert!(!payload.session.contains_key("hissy_strength"));
        let saved = jobs::stored_request(&request, None);
        assert_eq!(saved["parameters"]["hissy_strength"], strength);
        let mut replay = serde_json::from_value(saved.clone()).unwrap();
        let repeated = p.replay_payload(&mut replay, &plan, &saved, None).unwrap();
        assert_eq!(repeated.hissy_strength, strength);
        assert_eq!(repeated.body, plain.body);
    }
    for value in [json!(-0.01), json!(1.51), json!("1")] {
        let mut request = song();
        request.parameters.insert("hissy_strength".into(), value);
        assert!(p.payload(&mut request, &plan).is_err());
    }
}

#[test]
fn hissyfilter_checks_http_status_and_complete_wav_frames() {
    jobs::hissyfilter_status(200).unwrap();
    for (status, hint) in [(501, "Install"), (404, "Update HOT-Step"), (500, "500"), (302, "302")] {
        assert!(jobs::hissyfilter_status(status).unwrap_err().to_string().contains(hint));
    }
    let wav = |sample_rate: u32, channels: u16, frames: usize| {
        let mut cursor = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(&mut cursor, hound::WavSpec {
            channels, sample_rate, bits_per_sample: 32, sample_format: hound::SampleFormat::Float,
        }).unwrap();
        for _ in 0..frames * usize::from(channels) {
            writer.write_sample(0.25_f32).unwrap();
        }
        writer.finalize().unwrap();
        cursor.into_inner()
    };
    let mut audio = wav(48000, 2, 16);
    let original = jobs::hissyfilter_wav(&audio, false).unwrap();
    assert_eq!(original, (48000, 2, 16));
    jobs::check_filtered_wav(&audio, original).unwrap();
    for bad in [wav(44100, 2, 16), wav(48000, 1, 16), wav(48000, 2, 15), b"invalid".to_vec()] {
        assert!(jobs::check_filtered_wav(&bad, original).is_err());
    }
    audio.pop();
    assert!(jobs::check_filtered_wav(&audio, original).is_err());
    let size = (audio.len() as u32 - 8).to_le_bytes();
    audio[4..8].copy_from_slice(&size);
    assert!(jobs::check_filtered_wav(&audio, original).is_err());
}

#[test]
fn future_model_can_add_assets_and_controls_but_cannot_accept_arbitrary_options() {
    let mut data = table();
    let engine = hotstep_cover::ENGINE;
    let mut next = data["sets"][engine][0].clone();
    clear_flash_controls(&mut next["recipe"]);
    next["id"] = json!("future-quant");
    next["recipe"]["family"] = json!("future");
    next["recipe"]["route"] = json!("future");
    next["recipe"]["adapter_runtime"] = Value::Null;
    next["recipe"]["adapter_kinds"] = json!([]);
    next["recipe"]["dit_adapter_format"] = Value::Null;
    next["recipe"]["trainer"] = Value::Null;
    next["recipe"]["abc"] = json!(true);
    next["recipe"]["fields"].as_array_mut().unwrap().push(json!({
        "key":"guidance","type":"number","control":"slider","step":0.1,"label":{"en":"Guidance"},"min":0,"max":10,"default":2.5
    }));
    for i in 0..12 {
        let key = format!("extra_{i}");
        let mut file = data["files"][next["roles"]["lm"].as_str().unwrap()].clone();
        file["path"] = json!(format!("models/recipes/hotstep-flash/{key}.gguf"));
        data["files"][&key] = file;
        next["roles"][&key] = json!(key);
    }
    data["sets"][engine] = json!([next]);
    let sets = components::ModelSets::fixture(engine, data);
    let mut p = profile(&sets, engine, &sets.sets().unwrap()[0]);
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let plan = p.resolve(&dl, Build::Cpu).unwrap();
    let mut request = song();
    request.abc = Some("X:1\nK:C\nCDEF|".into());
    let result = p.payload(&mut request, &plan).unwrap();
    assert_eq!(result.body["abc"], "X:1\nK:C\nCDEF|");
    assert!(result.stream);
    assert_eq!(result.body["extra_11"], "extra_11.gguf");
    assert_eq!(result.body["guidance"], 2.5);
    let mut unsupported = p.recipe.clone();
    unsupported.needs.push("unavailable-control".into());
    assert!(unsupported.validate(engine, &p.set).is_err());
    unsupported.needs = vec!["slider".into()];
    unsupported.fields.last_mut().unwrap().step = Some(0.);
    assert!(unsupported.validate(engine, &p.set).is_err());
    for (key, value) in [
        ("guidance", json!(11.0)),
        ("adapter", json!("../bad")),
        ("path", json!("/bin")),
        ("lm", json!("evil.gguf")),
    ] {
        let mut request = song();
        request.parameters.insert(key.to_owned(), value);
        assert!(p.payload(&mut request, &plan).is_err());
    }
    p.recipe.route = "../other".into();
    assert!(p.recipe.validate(engine, &p.set).is_err());
}

#[test]
fn runtime_selection_uses_the_music_device_and_preserves_turing() {
    let engine = hotstep_cover::ENGINE;
    let sets = components::ModelSets::fixture(engine, table());
    let mut p = profile(&sets, engine, &sets.sets().unwrap()[0]);
    let regular = machine(Build::Cuda12);
    let volta = format!("{regular}-volta");
    p.recipe.runtimes.insert(volta.clone(), vec!["separate-v100".into()]);
    assert_eq!(p.runtime_key(Build::Cuda12, Some((7, 0))), volta);
    assert_eq!(p.runtime_key(Build::Cuda12, Some((7, 5))), regular);
    assert_eq!(p.runtime_key(Build::Cuda12, Some((5, 2))), regular);
    assert_eq!(p.runtime_key(Build::Cpu, None), machine(Build::Cpu));
}

#[test]
fn another_engine_and_model_are_resolved_from_catalogue_data_only() {
    let mut data = table();
    let mut next = data["sets"]["hotstep"][0].clone();
    clear_flash_controls(&mut next["recipe"]);
    next["id"] = json!("new-engine-demo-v1");
    next["recipe"]["engine_title"] = json!("Test engine");
    next["recipe"]["engine_key"] = json!("new-engine");
    next["recipe"]["family"] = json!("new-model");
    next["recipe"]["route"] = json!("compose");
    next["recipe"]["adapter_runtime"] = Value::Null;
    next["recipe"]["adapter_kinds"] = json!([]);
    next["recipe"]["dit_adapter_format"] = Value::Null;
    next["recipe"]["trainer"] = Value::Null;
    next["recipe"]["adapters"] = json!(false);
    next["recipe"]["fields"] = json!([
        {"key":"mode","type":"select","label":{"en":"Mode"},"options":["song","remix"],"default":"song"},
        {"key":"width","type":"number","min":0,"max":1,"default":0.75,"label":{"en":"Width"},
         "group":"fx","when":{"mode":"remix"}}
    ]);
    next["recipe"]["groups"] = json!({"fx":{"en":"Effects","ru":"Эффекты"}});
    let mut extra = data["files"][next["roles"]["lm"].as_str().unwrap()].clone();
    extra["path"] = json!("models/recipes/hotstep-flash/extras/melody.gguf");
    data["files"]["extra-melody"] = extra;
    next["roles"]["melody"] = json!("extra-melody");
    next["recipe"]["presets"] = json!([{"label":{"en":"Wide"},"parameters":{"mode":"remix","width":1}}]);
    let cpu = data["sets"][audio_cpp_music::ENGINE][0]["recipe"]["runtimes"]["windows-x86_64-cpu"][0].as_str().unwrap();
    let mut runtime = data["files"].get(cpu).unwrap().clone();
    runtime["marker"] = json!("new-engine.exe");
    runtime["pick"] = json!(["new-engine.exe"]);
    runtime["unzip_into"] = json!("recipe-new-engine");
    data["files"]["new-engine"] = runtime;
    next["recipe"]["runtimes"] = json!({(machine(Build::Cpu)):["new-engine"]});
    data["sets"][BRIDGE] = json!([next]);
    let snapshot = components::ModelSets::fixture(BRIDGE, data);
    let profile = profile(&snapshot, BRIDGE, &snapshot.sets().unwrap()[0]);
    let dl = Downloader::new(std::env::temp_dir().join(uuid_suffix()));
    let plan = profile.resolve(&dl, Build::Cpu).unwrap();
    assert!(plan.exe.as_ref().unwrap().ends_with("recipe-new-engine/new-engine.exe"));
    let mut request = song();
    request.parameters = profile.recipe.presets[0].parameters.clone();
    let payload = profile.payload(&mut request, &plan).unwrap();
    assert_eq!(payload.body["mode"], "remix");
    assert_eq!(payload.body["width"], 1);
    assert_eq!(payload.body["melody"], "extras/melody.gguf");
    request.parameters.insert("mode".into(), json!("song"));
    assert!(profile.payload(&mut request, &plan).is_err());
    request.parameters.remove("width");
    let payload = profile.payload(&mut request, &plan).unwrap();
    assert!(!request.parameters.contains_key("width"));
    assert!(payload.body.get("width").is_none());
    assert!(profile.resolve(&dl, Build::Vulkan).unwrap().exe.is_none());
}

#[test]
fn flash_device_defaults_match_author_memory_modes() {
    for (total, free, variant) in [
        (32., 29., "BF16"), (24., 21., "BF16"), (16., 14., "BF16"),
        (16., 11., "Q8_0"), (12., 10., "Q8_0"), (10., 8.9, "Q6_K"),
        (8., 7., "Q8_0"), (6., 5., "Q8_0"), (4., 3.5, "Q5_K_M"),
    ] {
        let mut rows = table()["sets"][ACEMUSIC].as_array().unwrap().clone();
        for p in &mut rows { p["installable"] = json!(true); }
        acemusic::recommend(&mut rows, Some(free), total);
        let picked: Vec<_> = rows.iter().filter(|p| p["recipe"]["default_for_family"] == true).collect();
        assert_eq!(picked.len(), 1);
        assert_eq!(picked[0]["recipe"]["variant"], variant);
    }
    for engine in [audio_cpp_music::ENGINE, hotstep_cover::ENGINE] {
        let mut rows = table()["sets"][engine].as_array().unwrap().clone();
        flash_recommendations(engine, &mut rows, 7.6);
        assert_eq!(rows.iter().filter(|p| p["recommended"] == true).count(), 1);
    }
}

#[test]
fn flash_card_and_sparse_request_share_memory_defaults_without_overriding_explicit_values() {
    let root = tempfile::tempdir().unwrap();
    let dl = Downloader::new(root.path().to_owned());
    for engine in [hotstep_cover::ENGINE, audio_cpp_music::ENGINE] {
        let sets = components::ModelSets::fixture(engine, table());
        let mut p = profile(&sets, engine, &sets.sets().unwrap()[0]);
        let original = serde_json::to_value(&p.recipe).unwrap();
        p.apply_memory_defaults(Build::Cpu, 7.6);
        p.apply_memory_defaults(Build::Cuda13, 30.);
        assert_eq!(serde_json::to_value(&p.recipe).unwrap(), original);
        let plan = p.resolve(&dl, Build::Cuda13).unwrap();
        p.apply_memory_defaults(Build::Cuda13, 7.6);
        let fields = serde_json::to_value(&p.recipe).unwrap()["fields"].as_array().unwrap().clone();
        let card = |key: &str| fields.iter().find(|field| field["key"] == key).unwrap()["default"].clone();
        let mut sparse = song();
        let payload = p.payload(&mut sparse, &plan).unwrap();
        if engine == hotstep_cover::ENGINE {
            assert_eq!(card("stream"), json!(false));
            assert_eq!(payload.body["stream"], card("stream"));
            assert!(!payload.stream && payload.body.get("redo").is_none());
            let mut explicit = song();
            explicit.parameters.insert("stream".into(), json!(true));
            assert!(p.payload(&mut explicit, &plan).unwrap().stream);
        } else {
            assert_eq!(card("mem_saver"), json!(true));
            assert_eq!(card("decoder_tile_frames"), json!(64));
            for key in ["mem_saver", "decoder_tile_frames"] {
                assert_eq!(payload.session[key], card(key));
            }
            assert!(payload.stream);
            let mut explicit = song();
            explicit.parameters.extend([("mem_saver".into(), json!(false)), ("decoder_tile_frames".into(), json!(96))]);
            let payload = p.payload(&mut explicit, &plan).unwrap();
            assert_eq!(payload.session["mem_saver"], false);
            assert_eq!(payload.session["decoder_tile_frames"], 96);
        }
        assert!(flash_field_default(BRIDGE, &p.recipe.route, 7.6, 8000, "stream").is_none());
        assert!(flash_field_default(BRIDGE, &p.recipe.route, 7.6, 8000, "mem_saver").is_none());
    }
}

#[test]
fn flash_stream_and_redo_do_not_depend_on_catalogue_field_order() {
    let engine = hotstep_cover::ENGINE;
    let sets = components::ModelSets::fixture(engine, table());
    let mut p = profile(&sets, engine, &sets.sets().unwrap()[0]);
    let root = tempfile::tempdir().unwrap();
    let plan = p.resolve(&Downloader::new(root.path().to_owned()), Build::Cuda13).unwrap();
    let original = p.recipe.fields.clone();
    for requested in [None, Some(true), Some(false)] {
        let mut request = song();
        if let Some(value) = requested {
            request.parameters.insert("stream".into(), json!(value));
        }
        p.recipe.fields.clone_from(&original);
        let expected = p.payload(&mut request.clone(), &plan).unwrap();
        p.recipe.fields.reverse();
        let reversed = p.payload(&mut request, &plan).unwrap();
        assert_eq!(reversed.body, expected.body);
        assert_eq!(reversed.session, expected.session);
        assert_eq!(reversed.stream, requested.unwrap_or(true));
        assert_eq!(reversed.stream, expected.stream);
        assert_eq!(reversed.body.get("redo").cloned(), reversed.stream.then(|| json!(16)));
    }
}
