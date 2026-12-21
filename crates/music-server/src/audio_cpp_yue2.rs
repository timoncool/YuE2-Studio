//! Packed YuE2 with the tested V9 NAR companion on audio.cpp.
use super::*;
use acpp_server::{Mode, ModelEntry};
use anyhow::ensure;
use std::path::Path as FsPath;

pub(super) const FAMILY: &str = "yue2";
pub(super) const PROFILE: &str = "yue2-3b-q8_0-nar-v9";
const DIRECTORY: &str = "Yue2-3B-GGUF";
const NAR: &str = "nar_lora_joint_v9.safetensors";

/// The packed model, its sidecars and the V9 NAR companion: the component catalogue's YuE2 set.
fn files() -> Vec<(&'static downloads::Asset, &'static str)> {
    crate::audio_cpp_music::set_files(FAMILY).expect("the component catalogue has the YuE2 set")
}

pub(super) fn model_dir(root: &FsPath) -> PathBuf {
    root.join("audiocpp/models").join(DIRECTORY)
}

pub(super) fn missing_files(directory: &FsPath) -> Vec<&'static str> {
    files()
        .into_iter()
        .filter(|(asset, sha)| !matches_pin(&directory.join(crate::audio_cpp_music::set_name(asset)), asset.bytes, sha))
        .map(|(asset, _)| crate::audio_cpp_music::set_name(asset))
        .collect()
}

fn matches_pin(path: &FsPath, size: u64, sha: &str) -> bool {
    fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() == size)
        && crate::pin_sha::holds(path, sha)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn complete_request() -> CreateMusicJobRequest {
        CreateMusicJobRequest {
            style: "rock".into(),
            lyrics: "one line".into(),
            parameters: [("semantic_mode".into(), Value::from("complete"))].into(),
            semantic_tokens: Some("0, 32767".into()),
            ..Default::default()
        }
    }

    #[test]
    fn sparse_abc_keeps_checkpoint_defaults_and_only_forwards_lyrics_guidance() {
        let request = CreateMusicJobRequest {
            style: "rock".into(),
            abc: Some("   ".into()),
            abc_sampling: Some(SamplingPreset {
                temperature: Some(0.0),
                min_tokens: Some(900),
                ..Default::default()
            }),
            parameters: [
                ("lyrics_guidance_scale".into(), Value::from(0)),
                ("abc_top_k".into(), Value::from(77)),
            ].into(),
            cfg_scale: Some(3.5),
            ..Default::default()
        };
        let body = task(&request).unwrap();
        assert_eq!(body["guidance_scale"], 3.5);
        assert_eq!(body["options"], serde_json::json!({
            "style":"rock", "cot":"full", "semantic_max_tokens":"750",
            "abc_temperature":"0", "abc_min_tokens":"900", "lyrics_guidance_scale":"0"
        }));
    }

    #[test]
    fn score_and_semantic_sampling_have_independent_options_and_limits() {
        let request = CreateMusicJobRequest {
            style: "rock".into(),
            cot: Some("melody".into()),
            duration_seconds: Some(1.0),
            abc_sampling: Some(SamplingPreset {
                temperature: Some(5.0),
                top_p: Some(1.0),
                top_k: Some(1),
                repetition_penalty: Some(0.5),
                penalty_window: Some(101),
                min_tokens: Some(1000),
                max_tokens: Some(1000),
            }),
            semantic_sampling: Some(SamplingPreset {
                temperature: Some(0.75),
                top_p: Some(0.9),
                top_k: Some(50),
                repetition_penalty: Some(1.25),
                penalty_window: Some(8),
                min_tokens: Some(10),
                max_tokens: Some(25),
            }),
            ..Default::default()
        };
        assert_eq!(task(&request).unwrap()["options"], serde_json::json!({
            "style":"rock", "cot":"melody",
            "abc_temperature":"5", "abc_top_p":"1", "abc_top_k":"1",
            "abc_repetition_penalty":"0.5", "abc_penalty_window":"101",
            "abc_min_tokens":"1000", "abc_max_tokens":"1000",
            "semantic_temperature":"0.75", "semantic_top_p":"0.9", "semantic_top_k":"50",
            "semantic_repetition_penalty":"1.25", "semantic_penalty_window":"8",
            "semantic_min_tokens":"10", "semantic_max_tokens":"25"
        }));
    }

    #[test]
    fn score_sampling_rejects_invalid_values_before_rendering() {
        for sampling in [
            SamplingPreset { temperature: Some(-0.1), ..Default::default() },
            SamplingPreset { temperature: Some(5.1), ..Default::default() },
            SamplingPreset { temperature: Some(f64::NAN), ..Default::default() },
            SamplingPreset { top_p: Some(0.0), ..Default::default() },
            SamplingPreset { top_p: Some(1.1), ..Default::default() },
            SamplingPreset { top_p: Some(f64::NAN), ..Default::default() },
            SamplingPreset { top_k: Some(0), ..Default::default() },
            SamplingPreset { repetition_penalty: Some(0.0), ..Default::default() },
            SamplingPreset { repetition_penalty: Some(f64::INFINITY), ..Default::default() },
            SamplingPreset { penalty_window: Some(0), ..Default::default() },
            SamplingPreset { min_tokens: Some(3), max_tokens: Some(2), ..Default::default() },
        ] {
            let request = CreateMusicJobRequest {
                style: "rock".into(),
                abc_sampling: Some(sampling),
                ..Default::default()
            };
            assert!(task(&request).is_err(), "{:?}", request.abc_sampling);
        }
    }

    #[test]
    fn lyrics_guidance_must_be_numeric_and_in_range_with_or_without_complete_codes() {
        for mut request in [complete_request(), CreateMusicJobRequest {
            style: "rock".into(),
            ..Default::default()
        }] {
            request.parameters.insert("lyrics_guidance_scale".into(), Value::from(20));
            assert_eq!(task(&request).unwrap()["options"]["lyrics_guidance_scale"], "20");
            for invalid in [Value::Null, Value::from("1"), Value::from(true), Value::from(-0.1), Value::from(20.1)] {
                request.parameters.insert("lyrics_guidance_scale".into(), invalid);
                assert!(task(&request).is_err());
            }
        }
    }

    #[test]
    fn complete_renders_only_supplied_frames_while_prefix_continues() {
        let mut request = complete_request();
        let body = task(&request).unwrap();
        assert_eq!(body["options"], serde_json::json!({
            "style":"rock", "cot":"off", "semantic_codes":"[0,32767]"
        }));
        assert_eq!(body["lyrics"], "one line");
        assert_eq!(body["duration_seconds"], 0.08);
        request.parameters.clear();
        let prefix = task(&request).unwrap();
        assert_eq!(prefix["options"], serde_json::json!({
            "style":"rock", "cot":"full", "semantic_prefix":"[0,32767]", "semantic_max_tokens":"750"
        }));
    }

    #[test]
    fn complete_requires_valid_csv_and_at_most_7500_frames() {
        let mut request = complete_request();
        request.semantic_tokens = None;
        assert!(task(&request).is_err());
        for invalid in ["", " ", ",0", "0,", "0, ,1", "0,,1", "-1", "+1", "32768", "65536", "1.5"] {
            request.semantic_tokens = Some(invalid.into());
            assert!(task(&request).is_err(), "{invalid:?}");
        }
        request.semantic_tokens = Some(vec!["0"; 7500].join(","));
        assert_eq!(task(&request).unwrap()["duration_seconds"], 300.0);
        request.semantic_tokens.as_mut().unwrap().push_str(",0");
        assert!(task(&request).is_err());
    }

    #[test]
    fn complete_rejects_composition_and_unknown_modes() {
        for request in [
            CreateMusicJobRequest { abc: Some("X:1".into()), ..complete_request() },
            CreateMusicJobRequest { abc_continue: true, ..complete_request() },
            CreateMusicJobRequest { abc_sampling: Some(Default::default()), ..complete_request() },
            CreateMusicJobRequest { semantic_sampling: Some(Default::default()), ..complete_request() },
            CreateMusicJobRequest { cot: Some("melody".into()), ..complete_request() },
            CreateMusicJobRequest { cfg_scale: Some(21.0), ..complete_request() },
            CreateMusicJobRequest { steps: Some(0), ..complete_request() },
            CreateMusicJobRequest { seed: Some(-1), ..complete_request() },
        ] {
            assert!(task(&request).is_err());
        }
        for mode in [Value::Null, Value::from("prefix"), Value::from(true)] {
            let mut request = complete_request();
            request.parameters.insert("semantic_mode".into(), mode);
            assert!(task(&request).is_err());
        }
    }

    #[test]
    fn right_size_and_gguf_magic_do_not_adopt_corrupt_weights() {
        let directory = tempfile::tempdir().unwrap();
        let original = directory.path().join("original");
        fs::write(&original, b"GGUFgood").unwrap();
        let pin = crate::install_record::sha256_of(&original).unwrap();
        let corrupt = directory.path().join("model.gguf");
        fs::write(&corrupt, b"GGUFjunk").unwrap();
        assert!(matches_pin(&original, 8, &pin));
        assert!(!matches_pin(&corrupt, 8, &pin));
        let companion = directory.path().join(NAR);
        fs::write(&companion, b"bad data").unwrap();
        assert!(!matches_pin(&companion, 8, &pin));
    }
}

pub(super) fn catalog(root: Option<&FsPath>, runtime_ready: bool) -> Value {
    let mut missing = root.map_or_else(
        || vec!["Studio data folder"],
        |root| missing_files(&model_dir(root)),
    );
    let files = files();
    let missing_bytes = files
        .iter()
        .filter(|(asset, _)| missing.contains(&crate::audio_cpp_music::set_name(asset)) || root.is_none())
        .map(|(asset, _)| asset.bytes)
        .sum::<u64>();
    if !runtime_ready {
        missing.push("audio.cpp runtime");
    }
    serde_json::json!({"id":FAMILY,"name":"YuE2","profile_id":PROFILE,"quantization":"Q8_0",
        "status":"experimental","ready":missing.is_empty(),"missing":missing,"missing_bytes":missing_bytes,
        "bytes":files.iter().map(|(asset, _)| asset.bytes).sum::<u64>(),"installable":true,
        "license_url":"https://huggingface.co/Mothersuperior/yue2-mothersuperior-realaudio-tokenizer-v4/tree/e2e63d859f3af879baf1b4d4e9f22d1eeda6fde5"})
}

pub(super) fn entry(path: PathBuf) -> ModelEntry {
    let companion = path.join(NAR);
    ModelEntry {
        id: FAMILY.into(),
        family: FAMILY.into(),
        task: "gen".into(),
        mode: Mode::Offline,
        path,
        load_options: Default::default(),
        default_request_options: Default::default(),
        session_options: serde_json::Map::from_iter([
            ("yue2.nar_lora".into(), serde_json::json!(companion)),
            ("yue2.nar_lora_scale".into(), serde_json::json!("1.0")),
        ]),
        busy_timeout_ms: None,
        output_rate: None,
    }
}

pub(super) fn complete_codes(tokens: &str) -> anyhow::Result<Vec<u16>> {
    let mut codes = Vec::new();
    for token in tokens.split(',') {
        ensure!(codes.len() < 7500, "YuE2 accepts at most 7500 complete frames.");
        let token = token.trim();
        let code = token.parse::<u16>().ok()
            .filter(|&code| code < 32768 && !token.starts_with('+'))
            .context("Enter comma-separated YuE2 codes from 0 to 32767 without gaps.")?;
        codes.push(code);
    }
    Ok(codes)
}

fn sampling_options(options: &mut Value, stage: &str, sampling: &SamplingPreset) {
    for (name, setting) in [
        ("temperature", sampling.temperature.map(|value| value.to_string())),
        ("top_p", sampling.top_p.map(|value| value.to_string())),
        ("top_k", sampling.top_k.map(|value| value.to_string())),
        ("repetition_penalty", sampling.repetition_penalty.map(|value| value.to_string())),
        ("penalty_window", sampling.penalty_window.map(|value| value.to_string())),
        ("min_tokens", sampling.min_tokens.map(|value| value.to_string())),
        ("max_tokens", sampling.max_tokens.map(|value| value.to_string())),
    ] {
        if let Some(value) = setting {
            options[format!("{stage}_{name}")] = Value::from(value);
        }
    }
}

pub(super) fn task(request: &CreateMusicJobRequest) -> anyhow::Result<Value> {
    ensure!(
        !request.style.trim().is_empty(),
        "Enter a YuE2 style prompt."
    );
    ensure!(
        request.adapters.is_empty() && request.cover_of.is_none() && !request.abc_continue,
        "This YuE2 audio.cpp profile does not support adapters, covers or ABC continuation."
    );
    let seed = request.seed.unwrap_or(1234);
    let steps = request.steps.unwrap_or(8);
    ensure!(
        seed >= 0 && (1..=100).contains(&steps),
        "Enter a nonnegative seed and 1–100 steps."
    );
    let mut body = serde_json::json!({"lyrics":request.lyrics,"seed":seed,"num_inference_steps":steps});
    if let Some(cfg) = request.cfg_scale {
        ensure!(
            (0.0..=20.0).contains(&cfg),
            "YuE2 guidance must be between 0 and 20."
        );
        body["guidance_scale"] = serde_json::json!(cfg);
    }
    let mut options = serde_json::json!({"style": request.style});
    if let Some(value) = request.parameters.get("lyrics_guidance_scale") {
        let scale = value.as_f64()
            .filter(|scale| (0.0..=20.0).contains(scale))
            .context("YuE2 lyrics_guidance_scale must be a number between 0 and 20.")?;
        options["lyrics_guidance_scale"] = Value::from(scale.to_string());
    }
    if let Some(mode) = request.parameters.get("semantic_mode") {
        ensure!(mode == "complete", "Unknown YuE2 semantic_mode.");
        ensure!(
            request.abc.is_none() && request.abc_sampling.is_none()
                && request.semantic_sampling.is_none()
                && request.cot.as_deref().is_none_or(|cot| cot == "off"),
            "Complete YuE2 codes require cot=off and no ABC or sampling settings."
        );
        let codes = complete_codes(request.semantic_tokens.as_deref()
            .context("Complete YuE2 rendering requires semantic tokens.")?)?;
        body["duration_seconds"] = Value::from(codes.len() as f64 / SEMANTIC_FRAMES_PER_SECOND);
        options["cot"] = Value::from("off");
        options["semantic_codes"] = Value::from(serde_json::to_string(&codes)?);
        body["options"] = options;
        return Ok(body);
    }
    let duration = request.duration_seconds.unwrap_or(30.0);
    ensure!((1.0..=300.0).contains(&duration), "Enter a duration between 1 and 300 seconds.");
    let cot = request.cot.as_deref().unwrap_or("full");
    ensure!(
        matches!(cot, "off" | "melody" | "full"),
        "Choose a valid YuE2 planning mode."
    );
    let cap = (duration * 25.0).round() as u32;
    options["cot"] = Value::from(cot);
    options["semantic_max_tokens"] = Value::from(cap.to_string());
    if let Some(abc) = request.abc.as_deref().filter(|abc| !abc.trim().is_empty()) {
        ensure!(cot != "off", "ABC needs melody or full mode.");
        options["abc"] = serde_json::json!(abc);
    } else if cot != "off" && let Some(sampling) = &request.abc_sampling {
        // audio.cpp does not impose yue-server's 100-token penalty window or a frame budget on ABC.
        ensure!(sampling.temperature.is_none_or(|value| (0.0..=5.0).contains(&value)),
            "YuE2 abc_temperature must be between 0 and 5.");
        ensure!(sampling.top_p.is_none_or(|value| value > 0.0 && value <= 1.0),
            "YuE2 abc_top_p must be above 0 and at most 1.");
        ensure!(sampling.top_k != Some(0), "YuE2 abc_top_k must be at least 1.");
        ensure!(sampling.repetition_penalty.is_none_or(|value| value.is_finite() && value > 0.0),
            "YuE2 abc_repetition_penalty must be positive and finite.");
        ensure!(sampling.penalty_window != Some(0), "YuE2 abc_penalty_window must be at least 1.");
        if let (Some(minimum), Some(maximum)) = (sampling.min_tokens, sampling.max_tokens) {
            ensure!(minimum <= maximum, "YuE2 abc_min_tokens cannot exceed abc_max_tokens.");
        }
        sampling_options(&mut options, "abc", sampling);
    }
    if let Some(tokens) = &request.semantic_tokens {
        let codes = tokens
            .split(',')
            .map(|token| token.trim().parse::<u16>())
            .collect::<Result<Vec<_>, _>>()?;
        ensure!(
            !codes.is_empty()
                && codes.len() <= cap as usize
                && codes.iter().all(|&code| code < 32768),
            "Enter a semantic prefix within the duration and YuE2 vocabulary."
        );
        options["semantic_prefix"] = serde_json::json!(serde_json::to_string(&codes)?);
    }
    if let Some(sampling) = &request.semantic_sampling {
        let minimum = sampling.min_tokens.unwrap_or(0);
        let maximum = sampling.max_tokens.unwrap_or(cap);
        ensure!(
            minimum <= maximum && maximum <= cap,
            "YuE2 semantic token limits must fit the duration."
        );
        if sampling.min_tokens.is_none() {
            options["semantic_min_tokens"] = Value::from("0");
        }
        sampling_options(&mut options, "semantic", sampling);
    }
    body["options"] = options;
    Ok(body)
}
