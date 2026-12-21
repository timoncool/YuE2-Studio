//! YuE2's native HOT-Step request and its compatible published model files.
use super::*;
use anyhow::{Context, ensure};

pub(super) fn payload(request: &mut CreateMusicJobRequest) -> anyhow::Result<Value> {
    ensure!(!request.style.trim().is_empty(), "Enter a YuE2 style prompt.");
    ensure!(
        request.adapters.is_empty() && request.cover_of.is_none() && !request.abc_continue,
        "This HOT-Step YuE2 profile accepts style, lyrics, a complete ABC score or saved semantic tokens."
    );
    let duration = *request.duration_seconds.get_or_insert(30.0);
    let steps = *request.steps.get_or_insert(8);
    let seed = *request.seed.get_or_insert(1234);
    let cot = request.cot.as_deref().unwrap_or("full");
    ensure!((1.0..=300.0).contains(&duration) && (1..=100).contains(&steps) && seed >= 0,
        "Enter a duration from 1 to 300 seconds, 1–100 steps and a nonnegative seed.");
    ensure!(matches!(cot, "off" | "melody" | "full"), "Choose a valid YuE2 planning mode.");
    let cap = (duration * 25.0).round() as u32;
    let sampling = request.semantic_sampling.as_ref();
    let max = sampling.and_then(|sampling| sampling.max_tokens).unwrap_or(cap);
    let min = sampling.and_then(|sampling| sampling.min_tokens).unwrap_or(200.min(max));
    ensure!(min <= max && (1..=cap).contains(&max), "YuE2 semantic token limits must fit the duration.");
    let mut body = serde_json::json!({
        "style": request.style, "lyrics": request.lyrics, "seed": seed, "ode_steps": steps,
        "cot": cot, "semantic_min_tokens": min, "semantic_max_tokens": max
    });
    let abc = request.abc.as_deref().filter(|abc| !abc.trim().is_empty());
    if let Some(value) = request.parameters.get("plan_follow_tags") {
        if value.as_bool().context("YuE2 plan_follow_tags must be a boolean.")? {
            ensure!(cot != "off", "Choose melody or full mode to plan sections from lyrics tags.");
            ensure!(request.semantic_tokens.is_none(), "Remove saved semantic tokens to plan sections from lyrics tags.");
            ensure!(abc.is_none(), "Remove the ABC score to plan sections from lyrics tags.");
            body["plan_follow_tags"] = Value::Bool(true);
        }
    }
    if let Some(abc) = abc {
        ensure!(cot != "off", "ABC needs melody or full mode.");
        body["abc"] = Value::from(abc);
    }
    if let Some(tokens) = &request.semantic_tokens {
        let codes = tokens.split(',').map(|token| token.trim().parse::<u16>()).collect::<Result<Vec<_>, _>>()?;
        ensure!(codes.len() <= cap as usize && codes.iter().all(|&code| code < 32768),
            "YuE2 semantic tokens must fit the duration and the codec vocabulary.");
        body["codec_ids"] = serde_json::json!(codes);
    }
    if let Some(cfg) = request.cfg_scale {
        ensure!((0.0..=20.0).contains(&cfg), "YuE2 guidance must be between 0 and 20.");
        body["cfg_scale"] = Value::from(cfg);
    }
    if let Some(value) = request.parameters.get("cfg_lyrics") {
        ensure!(request.semantic_tokens.is_none(), "Saved music tokens bypass lyrics guidance.");
        ensure!(value.as_f64().is_some_and(|v| (0.0..=20.0).contains(&v)),
            "YuE2 lyrics guidance must be between 0 and 20.");
        body["cfg_lyrics"] = value.clone();
    }
    if let Some(sampling) = sampling {
        for (key, value) in [
            ("semantic_temperature", serde_json::json!(sampling.temperature)),
            ("semantic_top_p", serde_json::json!(sampling.top_p)),
            ("semantic_top_k", serde_json::json!(sampling.top_k)),
            ("semantic_repetition_penalty", serde_json::json!(sampling.repetition_penalty)),
            ("semantic_penalty_window", serde_json::json!(sampling.penalty_window)),
        ] {
            if !value.is_null() {
                body[key] = value;
            }
        }
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tag_planning_preserves_lyrics_guidance_and_replay_parameters() {
        for (cot, lyrics) in [("melody", "[Куплет]\nРассвет"), ("full", "Hold the light")] {
            let mut request: CreateMusicJobRequest = serde_json::from_value(serde_json::json!({
                "style":"piano", "lyrics":lyrics, "cot":cot, "abc":"  ", "cfg_scale":1.6,
                "parameters":{"plan_follow_tags":true, "cfg_lyrics":2.0}
            })).unwrap();
            let body = payload(&mut request).unwrap();
            assert_eq!(body["plan_follow_tags"], true);
            assert_eq!(body["cot"], cot);
            assert_eq!(body["lyrics"], lyrics);
            assert!(body.get("abc").is_none());
            assert_eq!(body["cfg_scale"], 1.6);
            assert_eq!(body["cfg_lyrics"], 2.0);
            assert_eq!(request.parameters["plan_follow_tags"], true);
        }
    }

    #[test]
    fn disabled_tag_planning_keeps_the_original_payload() {
        let mut request: CreateMusicJobRequest = serde_json::from_value(serde_json::json!({
            "style":"piano", "cot":"off", "semantic_tokens":"1,2"
        })).unwrap();
        let original = payload(&mut request).unwrap();
        assert!(original.get("plan_follow_tags").is_none());
        request.parameters.insert("plan_follow_tags".into(), Value::Bool(false));
        assert_eq!(payload(&mut request).unwrap(), original);
        assert_eq!(request.parameters["plan_follow_tags"], false);
    }

    #[test]
    fn tag_planning_requires_a_boolean() {
        let mut request: CreateMusicJobRequest = serde_json::from_value(serde_json::json!({
            "style":"piano"
        })).unwrap();
        for value in serde_json::json!([null, 0, 1, "true", "false", [], {}]).as_array().unwrap() {
            request.parameters.insert("plan_follow_tags".into(), value.clone());
            assert!(payload(&mut request).unwrap_err().to_string().contains("boolean"));
        }
    }

    #[test]
    fn tag_planning_rejects_requests_that_bypass_planning() {
        let mut request: CreateMusicJobRequest = serde_json::from_value(serde_json::json!({
            "style":"piano", "cot":"off", "parameters":{"plan_follow_tags":true}
        })).unwrap();
        assert!(payload(&mut request).unwrap_err().to_string().contains("melody or full"));
        request.cot = Some("melody".into());
        request.semantic_tokens = Some("1,2".into());
        assert!(payload(&mut request).unwrap_err().to_string().contains("semantic tokens"));
        request.semantic_tokens = None;
        request.abc = Some("X:1\nK:C\nCDEF|".into());
        assert!(payload(&mut request).unwrap_err().to_string().contains("ABC"));
    }

    #[test]
    fn dual_guidance_is_optional_and_does_not_replace_style_guidance() {
        let mut request: CreateMusicJobRequest = serde_json::from_value(serde_json::json!({
            "style":"piano", "lyrics":"Hold the light", "cfg_scale":1.6
        })).unwrap();
        assert!(payload(&mut request).unwrap().get("cfg_lyrics").is_none());
        request.parameters.insert("cfg_lyrics".into(), Value::from(0.0));
        let body = payload(&mut request).unwrap();
        assert_eq!(body["cfg_scale"], 1.6);
        assert_eq!(body["cfg_lyrics"], 0.0);
        request.parameters.insert("cfg_lyrics".into(), Value::from(21));
        assert!(payload(&mut request).is_err());
        request.parameters.insert("cfg_lyrics".into(), Value::from(2));
        request.semantic_tokens = Some("1,2".into());
        assert!(payload(&mut request).is_err());
    }

    #[test]
    fn accepts_a_short_score_and_uses_the_protocol_fields() {
        let mut request = serde_json::from_value(serde_json::json!({
            "style":"piano", "lyrics":"Hold the light", "abc":"X:1\nK:C\nCDEF|",
            "cot":"full", "steps":2, "duration_seconds":4, "seed":1221,
            "semantic_sampling":{"min_tokens":100,"max_tokens":100,"temperature":0.9}
        })).unwrap();
        let body = payload(&mut request).unwrap();
        assert_eq!(body["ode_steps"], 2);
        assert_eq!(body["semantic_min_tokens"], 100);
        assert_eq!(body["semantic_max_tokens"], 100);
        assert_eq!(body["abc"], "X:1\nK:C\nCDEF|");
        assert!(body.get("codec_ids").is_none());
    }
}
