use super::*;

fn table() -> Value {
    serde_json::from_str(include_str!("../../../../distribution/components-src/ace-music.json")).unwrap()
}

fn profile(snapshot: &components::ModelSets, engine: &'static str, set: &components::ModelSet) -> Profile {
    let recipe: Recipe = serde_json::from_value(set.recipe.clone().unwrap()).unwrap();
    recipe.validate(engine, set).unwrap();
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
            assert!(servers[0].url.ends_with(&format!("/server-a6aca20a/audiocpp-server-win-{suffix}-x64.zip")));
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
                    assert!(p.payload(&mut euler, &plan).is_err());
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
                // These stock servers compose their own score; neither accepts an input score.
                if engine == hotstep_cover::ENGINE {
                    assert_eq!(payload.body["abc"], true);
                    assert_eq!(payload.body["sampling"]["abc"]["penalty"], 1.005);
                    assert_eq!(payload.body["sampling"]["music"]["window"], 50);
                    assert_eq!(payload.body["steps"], if payload.body["sampler"] == "midpoint" { 16 } else { 15 });
                } else {
                    assert!(payload.body.get("abc").is_none());
                }
                request.abc = Some("X:1\nK:C\nCDEF|".into());
                assert!(p.payload(&mut request, &plan).is_err());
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
    assert_eq!(plan.adapter_slots(false), BTreeMap::from([("one".into(), "lm")]));
    assert_eq!(plan.adapter_slots(true), BTreeMap::from([("one".into(), "lm"), ("two".into(), "dit")]));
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
fn future_model_can_add_assets_and_controls_but_cannot_accept_arbitrary_options() {
    let mut data = table();
    let engine = hotstep_cover::ENGINE;
    let mut next = data["sets"][engine][0].clone();
    next["id"] = json!("future-quant");
    next["recipe"]["family"] = json!("future");
    next["recipe"]["route"] = json!("future");
    next["recipe"]["adapter_runtime"] = Value::Null;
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
    next["id"] = json!("new-engine-demo-v1");
    next["recipe"]["engine_title"] = json!("Test engine");
    next["recipe"]["engine_key"] = json!("new-engine");
    next["recipe"]["family"] = json!("new-model");
    next["recipe"]["route"] = json!("compose");
    next["recipe"]["adapter_runtime"] = Value::Null;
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
    let mut runtime = data["files"]["recipe-acpp-a6aca20a-windows-x86_64-cpu"].clone();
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
