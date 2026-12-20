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
        body["options"] = serde_json::json!({
            "style": request.style, "cot": "off", "semantic_codes": serde_json::to_string(&codes)?
        });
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
    let mut options =
        serde_json::json!({"style":request.style,"cot":cot,"semantic_max_tokens":cap.to_string()});
    if let Some(abc) = request.abc.as_deref().filter(|abc| !abc.trim().is_empty()) {
        ensure!(cot != "off", "ABC needs melody or full mode.");
        options["abc"] = serde_json::json!(abc);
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
        for (name, setting) in [
            (
                "semantic_temperature",
                sampling.temperature.map(|value| value.to_string()),
            ),
            (
                "semantic_top_p",
                sampling.top_p.map(|value| value.to_string()),
            ),
            (
                "semantic_top_k",
                sampling.top_k.map(|value| value.to_string()),
            ),
            (
                "semantic_repetition_penalty",
                sampling.repetition_penalty.map(|value| value.to_string()),
            ),
            (
                "semantic_penalty_window",
                sampling.penalty_window.map(|value| value.to_string()),
            ),
        ] {
            if let Some(value) = setting {
                options[name] = Value::from(value);
            }
        }
        let minimum = sampling.min_tokens.unwrap_or(0);
        let maximum = sampling.max_tokens.unwrap_or(cap);
        ensure!(
            minimum <= maximum && maximum <= cap,
            "YuE2 semantic token limits must fit the duration."
        );
        options["semantic_min_tokens"] = serde_json::json!(minimum.to_string());
        options["semantic_max_tokens"] = serde_json::json!(maximum.to_string());
    }
    body["options"] = options;
    Ok(body)
}
