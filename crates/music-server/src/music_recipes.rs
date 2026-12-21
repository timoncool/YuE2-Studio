//! Declarative music profiles. Resolve weights and programs from ONE verified
//! catalogue; a request can select a profile, never a path, URL or command.
use super::*;
use crate::downloads::{Asset, AssetKind, Downloader};
use acpp_server::asset::Build;
use anyhow::{Context, ensure};
use serde_json::json;
use std::path::Path as FsPath;
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

pub(crate) mod adapter;
mod acemusic;
mod flash_plugins;
mod ac_compose;
mod compose;
mod jobs;
mod stream;
#[cfg(test)]
mod tests;
pub(super) use acemusic::tokenize_recording;
pub(super) use compose::compose;
pub(super) use jobs::{replay, submit, supports_replay};
pub(super) use stream::{Preview, preview};
pub(super) const ACEMUSIC: &str = "acemusic-cpp";
/// Stable transport for engines shipped after this client. The adapter lives
/// in a signed runtime package, not in a script supplied by the catalogue.
pub(super) const BRIDGE: &str = "recipe-v1";

pub(super) fn native_engine(engine: &str) -> Option<&'static str> {
    match engine {
        hotstep_cover::ENGINE => Some(hotstep_cover::ENGINE),
        ACEMUSIC => Some(ACEMUSIC),
        BRIDGE => Some(BRIDGE),
        _ => None,
    }
}

#[derive(Deserialize, Serialize, Clone, Debug)]
struct ConditionalDefault {
    key: String,
    equals: Value,
    value: Value,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
struct Field {
    key: String,
    label: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    hint: BTreeMap<String, String>,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    control: Option<String>,
    default: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    default_when: Option<ConditionalDefault>,
    #[serde(default)]
    options: Vec<String>,
    #[serde(default)]
    min: Option<f64>,
    #[serde(default)]
    max: Option<f64>,
    #[serde(default)]
    step: Option<f64>,
    #[serde(default)]
    wire: Option<String>,
    #[serde(default)]
    session: bool,
    /// Omit an explicit auto sentinel so the runtime can use its backend-specific default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    omit_session_value: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    group: Option<String>,
    /// Conditions refer only to unconditional controls. No expression evaluation.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    when: BTreeMap<String, Value>,
}

fn identifier(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && s.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

impl Field {
    fn accepts(&self, v: &Value) -> bool {
        match self.kind.as_str() {
            "boolean" => v.is_boolean(),
            "integer" | "number" => v.as_f64().is_some_and(|n| {
                (self.kind != "integer" || v.is_i64())
                    && n.is_finite()
                    && self.min.is_none_or(|min| n >= min)
                    && self.max.is_none_or(|max| n <= max)
            }),
            "select" if self.key == "adapter" => v.as_str().is_some_and(|s| s.is_empty() || identifier(s)),
            "select" => v.as_str().is_some_and(|s| self.options.iter().any(|o| o == s)),
            "text" => v.as_str().is_some_and(|s| s.len() <= 4096 && !s.contains('\0')),
            "multiline" => v.as_str().is_some_and(|s| s.len() <= 98304 && !s.contains('\0')),
            _ => false,
        }
    }
}

#[derive(Deserialize, Serialize, Clone, Debug)]
struct Recipe {
    schema: u8,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    needs: Vec<String>,
    family: String,
    title: String,
    variant: String,
    /// Peak with all modules resident (decimal MB, supplied by the model author).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    resident_peak_mb: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    low_peak_mb: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    compact_tile: Option<u32>,
    engine_title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    engine_key: Option<String>,
    #[serde(default)]
    attribution: Option<BTreeMap<String, String>>,
    lyrics: bool,
    abc: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    hot_flash_score_v1: bool,
    #[serde(skip)]
    hot_flash_native_v1: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    acpp_flash_score_v1: bool,
    #[serde(skip)]
    managed_hissyfilter: bool,
    adapters: bool,
    #[serde(default)]
    adapter_format: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    dit_adapter_format: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    adapter_runtime: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    adapter_kinds: Vec<String>,
    min_seconds: u32,
    max_seconds: u32,
    default_seconds: u32,
    fields: Vec<Field>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    groups: BTreeMap<String, BTreeMap<String, String>>,
    #[serde(default)]
    presets: Vec<Preset>,
    #[serde(default)]
    hf_queries: Vec<String>,
    /// Declarative examples and writing hints travel with the model, not the application.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    prompt_guide: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    examples: Vec<Example>,
    #[serde(default)]
    trainer: Option<String>,
    /// 'audio.cpp' task family or HOT-Step-compatible route prefix.
    route: String,
    primary: String,
    #[serde(default)]
    runtimes: BTreeMap<String, Vec<String>>,
    /// Some server packages use the studio's shared cuBLAS instead of
    /// bundling a separate copy for each model and quantization.
    #[serde(default)]
    shared_cuda: bool,
    /// Only a full ace-server build may also serve the classic HOT-Step routes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    classic_server_revision: Option<String>,
    #[serde(default)]
    classic_lyrics_guidance: bool,
    #[serde(default)]
    recommended: bool,
    /// First selection in this model family, not the application's global music source.
    #[serde(default)]
    default_for_family: bool,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
struct Example {
    label: BTreeMap<String, String>,
    style: String,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
struct Preset {
    label: BTreeMap<String, String>,
    parameters: BTreeMap<String, Value>,
}

fn duration_option(key: &str) -> bool {
    matches!(key, "auto_duration" | "duration_mode" | "natural_duration" | "target_duration_sec" | "max_duration_sec")
}

fn flash_native_group(key: &str) -> Option<&'static str> {
    match key {
        "bpm" | "keyscale" | "timesignature" | "language" | "plan_caption" | "plan_caption_prompt"
            | "plan_trigger_1" | "plan_trigger_2" => Some("arrangement"),
        "adapter_plan" | "adapter_attn" | "adapter_delta" | "adapter_mlp" | "adapter_early"
            | "adapter_mid" | "adapter_late" => Some("adapter_mix"),
        _ => None,
    }
}

impl Recipe {
    fn flash_no_abc(&self) -> bool {
        self.needs.iter().any(|feature| feature == "flash-no-abc-v1")
    }

    fn offline_flash_adapter(&self) -> bool {
        self.adapter_runtime.as_deref() == Some("flash-corpus")
    }

    fn uses_flash_server(&self) -> bool {
        self.adapter_runtime.as_deref() == Some("flash-server")
    }

    // Adapter::for_hub uses this capability for Hoppou conversion, not executable selection.
    fn uses_flash_corpus(&self) -> bool {
        self.offline_flash_adapter() || self.uses_flash_server()
    }

    fn has_duration_mode(&self) -> bool {
        self.fields.iter().any(|field| field.key == "duration_mode")
    }

    fn add_flash_native_controls(&mut self, extension: &Value) -> anyhow::Result<()> {
        ensure!(self.hot_flash_score_v1 && self.uses_flash_corpus() && self.dit_adapter_format.is_some(),
            "Native Flash controls require a managed HOT-Step Flash adapter profile");
        ensure!(extension.as_object().is_some_and(|object| object.len() == 2),
            "Invalid hot_flash_native_v1 extension");
        let groups: BTreeMap<String, BTreeMap<String, String>> = serde_json::from_value(extension["groups"].clone())?;
        ensure!(groups.len() == 2 && ["arrangement", "adapter_mix"].iter().all(|key|
            !self.groups.contains_key(*key) && groups.get(*key).is_some_and(|labels|
                labels.contains_key("en") && labels.values().all(|label| !label.trim().is_empty()))),
            "Invalid or duplicate native Flash groups");
        let fields = extension["fields"].as_array().context("Missing native Flash fields")?;
        ensure!(fields.len() == 15, "Expected 15 native Flash controls");
        self.adapter_runtime = Some("flash-server".into());
        for field in &mut self.fields {
            if let Some(condition) = field.when.remove("adapter") {
                ensure!(condition == "", "Invalid Flash adapter condition");
            }
            if field.key == "adapter" {
                for label in field.label.values_mut() {
                    *label = "LoRA".into();
                }
            }
        }
        self.groups.extend(groups);
        for raw in fields {
            ensure!(raw.as_object().is_some_and(|object| object.keys().all(|key|
                matches!(key.as_str(), "key" | "type" | "group" | "label" | "hint" | "default"
                    | "control" | "min" | "max" | "step"))), "Invalid native Flash field properties");
            let field: Field = serde_json::from_value(raw.clone())?;
            let key = field.key.as_str();
            let group = flash_native_group(key).context("Unknown native Flash control")?;
            let valid = match key {
                "bpm" => field.kind == "number" && field.control.is_none()
                    && field.default.as_f64() == Some(-1.0) && field.min == Some(-1.0)
                    && field.max == Some(300.0) && field.step == Some(0.01),
                _ if group == "adapter_mix" => field.kind == "number" && field.control.as_deref() == Some("slider")
                    && field.default.as_f64() == Some(1.0) && field.min == Some(0.0)
                    && field.max == Some(if key == "adapter_plan" { 1.0 } else { 2.0 }) && field.step == Some(0.01),
                _ => field.control.is_none() && field.min.is_none() && field.max.is_none() && field.step.is_none()
                    && match key {
                        "plan_caption_prompt" => field.kind == "boolean" && field.default == false,
                        "plan_caption" => field.kind == "multiline" && field.default == "",
                        _ => field.kind == "text" && field.default == "",
                    },
            };
            ensure!(valid && field.group.as_deref() == Some(group)
                && field.label.values().all(|label| !label.trim().is_empty()), "Invalid native Flash control {key}");
            self.fields.push(field);
        }
        Ok(())
    }

    fn decode(engine: &str, set: &components::ModelSet, raw: &Value) -> anyhow::Result<Self> {
        let mut recipe: Self = serde_json::from_value(raw.clone())?;
        // Older clients treat abc as a string on the wire and require studio_abc.
        if engine == hotstep_cover::ENGINE && recipe.route == "flash" {
            ensure!(!recipe.abc, "HOT-Step Flash must declare score support via hot_flash_score_v1");
            recipe.abc = recipe.hot_flash_score_v1;
        } else if engine == audio_cpp_music::ENGINE {
            ensure!(!recipe.abc, "audio.cpp must declare score support via acpp_flash_score_v1");
            recipe.abc = recipe.acpp_flash_score_v1;
        }
        if let Some(control) = raw.get("hissyfilter_control") {
            let field: Field = serde_json::from_value(control.clone())?;
            ensure!(recipe.family == "ace_music" && recipe.engine_key.is_none()
                && field.key == "hissy_strength" && field.when.is_empty()
                && field.label.get("en").is_some_and(|label| !label.trim().is_empty())
                && !recipe.needs.iter().any(|feature| feature == "hissyfilter-v1")
                && !recipe.fields.iter().any(|field| field.key == "hissy_strength"),
                "Invalid or duplicate hissyfilter_control for this profile");
            recipe.managed_hissyfilter = true;
            recipe.needs.push("hissyfilter-v1".into());
            recipe.fields.push(field);
        }
        ensure!(!recipe.fields.iter().any(|field| duration_option(&field.key)
            || field.wire.as_deref().is_some_and(duration_option)),
            "Declare duration controls separately from runtime parameters");
        // Older clients must not see Studio-only controls among runtime parameters.
        let mode = raw.get("duration_mode_control");
        if let Some(control) = raw.get("auto_duration_control") {
            let field: Field = serde_json::from_value(control.clone())?;
            ensure!(recipe.family == "ace_music"
                && (matches!((engine, recipe.route.as_str()), (ACEMUSIC, "synth") | (hotstep_cover::ENGINE, "flash"))
                    || (engine == audio_cpp_music::ENGINE && recipe.route == "ace_music" && mode.is_some()))
                && field.key == "auto_duration" && field.kind == "boolean" && field.default == false
                && field.label.get("en").is_some_and(|label| !label.trim().is_empty())
                && field.wire.is_none() && !field.session && field.when.is_empty() && field.default_when.is_none(),
                "Invalid auto_duration_control for this profile");
            recipe.fields.insert(0, field);
        }
        if let Some(control) = mode {
            let field: Field = serde_json::from_value(control.clone())?;
            ensure!(raw.get("auto_duration_control").is_some()
                && field.key == "duration_mode" && field.kind == "select"
                && field.options == ["target", "limit"] && field.default == "target"
                && field.label.get("en").is_some_and(|label| !label.trim().is_empty())
                && field.when == BTreeMap::from([("auto_duration".into(), json!(false))])
                && field.wire.is_none() && !field.session && field.default_when.is_none()
                && field.omit_session_value.is_none(),
                "Invalid duration_mode_control for this profile");
            recipe.fields.insert(1, field);
        }
        if let Some(extension) = raw.get("hot_flash_native_v1") {
            ensure!(engine == hotstep_cover::ENGINE && recipe.route == "flash",
                "hot_flash_native_v1 requires HOT-Step Flash");
            ensure!(!set.roles.keys().any(|key| flash_native_group(key).is_some())
                && !recipe.fields.iter().any(|field| flash_native_group(&field.key).is_some()
                    || field.wire.as_deref().and_then(flash_native_group).is_some()),
                "Declare native Flash controls only in hot_flash_native_v1");
            recipe.add_flash_native_controls(extension)?;
            recipe.hot_flash_native_v1 = true;
            flash_plugins::add_controls(&mut recipe)?;
        }
        recipe.validate(engine, set)?;
        Ok(recipe)
    }

    fn validate(&self, engine: &str, set: &components::ModelSet) -> anyhow::Result<()> {
        for feature in &self.needs {
            ensure!(matches!(feature.as_str(), "slider" | "groups" | "when" | "default_when" | "presets"
                | "recipe-v1" | "hissyfilter-v1" | "flash-no-abc-v1"),
                "Unsupported recipe capability: {feature}");
        }
        ensure!(self.compact_tile.is_none_or(|n| matches!(n, 64 | 80 | 96))
            && self.low_peak_mb != Some(0), "Invalid decoder memory profile");
        ensure!(self.resident_peak_mb != Some(0), "Invalid resident memory estimate");
        ensure!(!self.classic_lyrics_guidance || self.classic_server_revision.is_some(),
            "Lyric guidance requires a classic HOT-Step server");
        if let Some(revision) = &self.classic_server_revision {
            ensure!(engine == hotstep_cover::ENGINE && (8..=40).contains(&revision.len())
                && revision.bytes().all(|b| b.is_ascii_hexdigit()), "Invalid HOT-Step server revision");
        }
        ensure!(
            self.schema == 1 && identifier(&self.family) && identifier(&self.route) && identifier(&set.id),
            "Unknown recipe format"
        );
        ensure!(
            self.min_seconds > 0
                && self.max_seconds <= 3600
                && (self.min_seconds..=self.max_seconds).contains(&self.default_seconds),
            "Invalid duration range"
        );
        ensure!(
            set.roles.contains_key(&self.primary) && set.roles.keys().all(|k| identifier(k)),
            "Invalid file roles"
        );
        let hot_flash = engine == hotstep_cover::ENGINE && self.route == "flash";
        let hissyfilter = self.needs.iter().any(|feature| feature == "hissyfilter-v1");
        let strength = self.fields.iter().find(|field| field.key == "hissy_strength");
        ensure!(hissyfilter == strength.is_some() && !set.roles.contains_key("hissy_strength")
            && !self.fields.iter().any(|field| field.wire.as_deref() == Some("hissy_strength")),
            "hissy_strength is reserved for hissyfilter-v1");
        if let Some(field) = strength {
            ensure!(hot_flash && field.kind == "number" && field.control.as_deref() == Some("slider")
                && field.default.as_f64() == Some(0.0) && field.min == Some(0.0)
                && field.max == Some(1.5) && field.step == Some(0.05)
                && field.wire.is_none() && !field.session && field.default_when.is_none(),
                "Invalid HOT-Step Flash hissy_strength control");
        }
        if self.hot_flash_score_v1 {
            ensure!(hot_flash && self.family == "ace_music" && self.engine_key.is_none()
                && ["lm", "dit", "decoder"].iter().all(|role| set.roles.contains_key(*role)),
                "Invalid hot_flash_score_v1 profile");
        }
        if self.flash_no_abc() {
            ensure!(hot_flash && self.family == "ace_music" && self.engine_key.is_none()
                && ["lm", "dit", "decoder"].iter().all(|role| set.roles.contains_key(*role))
                && !self.abc && !self.hot_flash_score_v1
                && self.trainer.is_none() && !self.adapters && self.adapter_format.is_none()
                && self.adapter_runtime.is_none(),
                "Invalid flash-no-abc-v1 profile");
            let conflicts = |key: &str| matches!(key, "abc" | "score" | "generate_score")
                || key.starts_with("abc_sampling_");
            ensure!(!set.roles.keys().any(|role| conflicts(role))
                && !self.fields.iter().any(|field| conflicts(&field.key) || field.wire.as_deref().is_some_and(conflicts)),
                "ABC controls are incompatible with flash-no-abc-v1");
        }
        if hot_flash {
            if self.hot_flash_native_v1 {
                let reserved = |key: &str| matches!(key, "infer_method" | "scheduler" | "flow_shift" | "plugin_params");
                ensure!(!set.roles.keys().any(|key| reserved(key))
                    && !self.fields.iter().any(|field| reserved(&field.key) || field.wire.as_deref().is_some_and(reserved)),
                    "Flash plugin parameters are reserved for the Studio renderer");
            }
            ensure!(self.abc == self.hot_flash_score_v1 && !set.roles.contains_key("score")
                && !self.fields.iter().any(|field| field.key == "score" || field.wire.as_deref() == Some("score")),
                "HOT-Step Flash score is reserved for the Studio request");
            let reserved = |key: &str| matches!(key, "lora" | "dit_lora" | "lora_scale" | "dit_lora_scale"
                | "lora_file" | "dit_lora_file" | "adapter_file" | "path" | "paths")
                || (self.hot_flash_native_v1 && (key == "plan_triggers"
                    || key.starts_with("lora_") || key.starts_with("dit_lora_")))
                || key.ends_with("_path") || key.ends_with("_paths")
                || (self.uses_flash_server() && key.ends_with("_scale") && key != "adapter_scale");
            ensure!(!set.roles.contains_key("adapter_scale") && !set.roles.keys().any(|key| reserved(key))
                && !self.fields.iter().any(|field| reserved(&field.key) || field.wire.as_deref().is_some_and(reserved)),
                "Flash adapter paths and scales are reserved for the Studio renderer");
        }
        if self.acpp_flash_score_v1 {
            ensure!(engine == audio_cpp_music::ENGINE && self.family == "ace_music" && self.route == "ace_music"
                && self.primary == "model" && self.engine_key.is_none(),
                "Invalid acpp_flash_score_v1 profile");
        }
        if engine == audio_cpp_music::ENGINE {
            ensure!(!set.roles.contains_key("abc_file")
                && !self.fields.iter().any(|field| matches!(field.key.as_str(), "abc" | "abc_file")
                    || field.wire.as_deref() == Some("abc_file")),
                "audio.cpp accepts ABC only through the Studio request");
        }
        ensure!(
            engine == hotstep_cover::ENGINE
                || (engine == BRIDGE && self.engine_key.as_deref().is_some_and(identifier) && !self.engine_title.trim().is_empty())
                || (engine == ACEMUSIC && !self.adapters && ["lm", "dit", "decoder"].iter().all(|k| set.roles.contains_key(*k)))
                || (engine == audio_cpp_music::ENGINE && self.abc == self.acpp_flash_score_v1 && !self.adapters),
            "Invalid engine capabilities"
        );
        ensure!(
            !self.adapters || self.adapter_format.as_deref() == Some("flash-lm-lora-v1"),
            "Unknown adapter layout"
        );
        if let Some(format) = &self.dit_adapter_format {
            ensure!(format == "flash-dit-lora-v1" && self.uses_flash_corpus(),
                "Unknown DiT adapter layout");
        }
        if self.adapter_runtime.is_some() {
            ensure!(self.uses_flash_corpus() && self.adapters && hot_flash
                && self.trainer.as_deref() == Some("flash-lm-train")
                && ["lm", "dit", "decoder"].iter().all(|k| set.roles.contains_key(*k)),
                "Invalid adapter runtime");
        }
        if self.uses_flash_server() {
            ensure!(self.hot_flash_score_v1 && ["adapter", "adapter_scale", "generate_score"].iter().all(|key|
                self.fields.iter().any(|field| field.key == *key && field.when.is_empty()
                    && field.wire.as_deref().is_none_or(|wire| wire == *key)
                    && (*key != "generate_score" || field.kind == "boolean"))),
                "Flash server adapters require managed score support and unconditional adapter and score controls");
        }
        for (index, kind) in self.adapter_kinds.iter().enumerate() {
            ensure!(self.uses_flash_corpus()
                && matches!(kind.as_str(), "dora" | "lokr")
                && !self.adapter_kinds[..index].contains(kind), "Invalid additional adapter kind: {kind}");
        }
        ensure!(
            self.runtimes
                .values()
                .all(|ids| !ids.is_empty() && ids.iter().all(|id| identifier(id))),
            "Invalid runtime IDs"
        );
        let duration_modes = self.has_duration_mode();
        if duration_modes {
            ensure!(!set.roles.contains_key("duration_seconds")
                && !self.fields.iter().any(|field| field.key == "duration_seconds"
                    || field.wire.as_deref() == Some("duration_seconds")),
                "duration_seconds is reserved for the Studio request");
        }
        if duration_modes || self.hot_flash_score_v1 || self.acpp_flash_score_v1 || self.managed_hissyfilter {
            let package = if engine == audio_cpp_music::ENGINE { "acpp" } else { engine };
            let prefix = format!("recipe-{package}-");
            ensure!(!self.runtimes.is_empty(), "This profile requires a managed runtime");
            for (platform, ids) in &self.runtimes {
                let [id] = ids.as_slice() else {
                    anyhow::bail!("Expected one managed runtime for {platform}");
                };
                let (revision, target) = id.strip_prefix(&prefix).and_then(|rest| rest.split_once('-'))
                    .context("Invalid managed runtime ID")?;
                ensure!(identifier(platform) && target == platform && revision.len() == 8
                    && revision.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
                    && revision != "d8a79c3e"
                    && (!duration_modes || !matches!(revision, "a6aca20a" | "8f5717dc"))
                    && (!self.acpp_flash_score_v1 || !matches!(revision, "a6aca20a" | "ae9df7c0")),
                    "Unsupported managed runtime for {platform}");
            }
        }
        ensure!(
            set.roles.keys().all(|role| !duration_option(role) && !matches!(
                role.as_str(),
                "path" | "duration" | "duration_sec" | "caption" | "abc" | "seed" | "lyrics" | "stream" | "adapter"
            )),
            "Reserved role name"
        );
        for example in &self.examples {
            ensure!(example.label.contains_key("en") && !example.style.trim().is_empty()
                && example.style.len() <= 4096, "Invalid example");
        }
        for preset in &self.presets {
            ensure!(
                preset.label.contains_key("en")
                    && !preset.parameters.keys().any(|key| duration_option(key))
                    && preset.parameters.iter().all(|(key, value)| self
                        .fields
                        .iter()
                        .any(|field| field.key == *key && field.accepts(value))),
                "Invalid recipe preset"
            );
        }
        let mut keys = std::collections::BTreeSet::new();
        let mut names = std::collections::BTreeSet::new();
        for field in &self.fields {
            if let Some(control) = &field.control {
                ensure!(control == "slider" && matches!(field.kind.as_str(), "number" | "integer")
                    && field.min.zip(field.max).is_some_and(|(lo, hi)| lo < hi &&
                        (field.kind != "integer" || (lo.fract() == 0. && hi.fract() == 0.)))
                    && field.step.is_some_and(|step| step > 0. && (field.kind != "integer" || step.fract() == 0.)),
                    "Invalid slider specification for {}", field.key);
            }
            let wire = field.wire.as_ref().unwrap_or(&field.key);
            if let Some(rule) = &field.default_when {
                ensure!(field.accepts(&rule.value) && self.fields.iter().any(|source|
                    source.key == rule.key && source.key != field.key && source.key != "adapter" && !duration_option(&source.key)
                    && (source.when.is_empty() || source.when == field.when) && source.default_when.is_none()
                    && matches!(source.kind.as_str(), "select" | "boolean") && source.accepts(&rule.equals)),
                    "Invalid conditional default for {}", field.key);
            }
            ensure!(
                field.group.as_ref().is_none_or(|group| identifier(group)
                    && self.groups.get(group).is_some_and(|labels| labels.contains_key("en")))
                    && field.when.iter().all(|(key, option)| self.fields.iter().any(|source|
                        source.key == *key && (source.key != "auto_duration" || field.key == "duration_mode")
                            && source.when.is_empty() && source.default_when.is_none() && (source.key != "adapter" || (option == "" && self.adapters))
                            && matches!(source.kind.as_str(), "select" | "boolean")
                            && source.accepts(option))),
                "Invalid field group or condition for {}", field.key
            );
            ensure!(
                identifier(&field.key)
                    && identifier(wire)
                    && keys.insert(&field.key)
                    && names.insert((field.session, wire))
                    && field.label.contains_key("en")
                    && field.accepts(&field.default)
                    && field.omit_session_value.as_ref().is_none_or(|v| field.session && field.accepts(v))
                    && field.step.is_none_or(|s| s.is_finite() && s > 0.)
                    && (!field.session || engine == audio_cpp_music::ENGINE)
                    && !matches!(
                        wire.as_str(),
                        "duration" | "duration_sec" | "seed" | "lyrics" | "caption" | "abc" | "path" | "model"
                    )
                    && !set.roles.contains_key(wire)
                    && (!matches!(wire.as_str(), "adapter" | "adapter_scale") || wire == &field.key)
                    && (field.key != "stream" || field.kind == "boolean")
                    && (field.key != "adapter" || (wire == "adapter" && field.kind == "select" && field.default == ""))
                    && (field.key != "adapter_scale" || (wire == "adapter_scale" && field.kind == "number"))
                    && (!matches!(field.key.as_str(), "adapter" | "adapter_scale") || self.adapters),
                "Invalid recipe field {}",
                field.key
            );
        }
        Ok(())
    }
}

pub(super) struct Profile {
    engine: &'static str,
    set: components::ModelSet,
    recipe: Recipe,
    snapshot: components::ModelSets,
}

pub(super) fn validate_set(engine: &str, set: &components::ModelSet) -> anyhow::Result<()> {
    if let Some(raw) = &set.recipe {
        Recipe::decode(engine, set, raw)?;
    }
    Ok(())
}

fn candidates(engine: &'static str) -> Vec<Profile> {
    let Ok(snapshot) = components::model_sets(engine) else {
        return vec![];
    };
    snapshot
        .sets()
        .unwrap_or_default()
        .iter()
        .filter_map(|set| {
            let recipe = Recipe::decode(engine, set, set.recipe.as_ref()?).ok()?;
            Some(Profile {
                engine,
                set: set.clone(),
                recipe,
                snapshot: snapshot.clone(),
            })
        })
        .collect()
}

/// Check all targets during catalogue signing, not just the signing host's GPU.
#[cfg(test)]
pub(super) fn check_catalogue(catalogue: &components::Catalogue) -> anyhow::Result<()> {
    for (engine, sets) in &catalogue.sets {
        for set in sets {
            let Some(raw) = &set.recipe else { continue };
            let recipe = Recipe::decode(engine, set, raw)
                .with_context(|| format!("Invalid recipe {engine}/{}", set.id))?;
            for (target, files) in &recipe.runtimes {
                let mut directory = None;
                for id in files {
                    let file = catalogue.files.get(id)
                        .with_context(|| format!("{engine}/{}: missing {target} runtime {id}", set.id))?;
                    let dir = file.unzip_into.as_deref().context("Missing runtime directory")?;
                    ensure!(file.kind == AssetKind::Runtime && file.bytes > 0
                        && identifier(dir) && dir.starts_with("recipe-")
                        && directory.is_none_or(|d| d == dir)
                        && file.marker.as_ref().is_some_and(|name| !name.is_empty()
                            && (file.pick.is_empty() || file.pick.contains(name))),
                        "Invalid runtime {id} for {target}");
                    directory = Some(dir);
                    if !file.contents.is_empty() {
                        ensure!(file.pick.iter().all(|name| file.contents.contains_key(name)),
                            "Incomplete contents for {id}");
                    }
                }
            }
        }
    }
    Ok(())
}

pub(super) fn find(engine: &'static str, id: &str) -> Option<Profile> {
    candidates(engine).into_iter().find(|p| p.set.id == id)
}

/// Resolve the same archive as Flash, never the Flash weights. An unsupported
/// device must not turn into a successful installation of the old CPU build.
pub(super) async fn classic_server(state: &AppState) -> anyhow::Result<Option<hotstep_cover_assets::Server>> {
    let mut providers = candidates(hotstep_cover::ENGINE).into_iter()
        .filter(|p| p.recipe.classic_server_revision.is_some());
    let Some(profile) = providers.next() else { return Ok(None) };
    ensure!(providers.next().is_none(), "Multiple classic HOT-Step servers in the catalogue");
    classic_package(profile, &state.hotstep_cover, audio_cpp_music::engine_build(state).await?).map(Some)
}

fn classic_package(profile: Profile, dl: &Downloader, build: Build) -> anyhow::Result<hotstep_cover_assets::Server> {
    ensure!(profile.engine == hotstep_cover::ENGINE && profile.recipe.classic_server_revision.is_some(),
        "Not a classic HOT-Step server");
    let plan = profile.resolve(dl, build)?;
    let path = plan.exe.context("No HOT-Step server for the selected platform and device")?;
    ensure!(path.file_stem().is_some_and(|s| s == "ace-server"), "Unexpected HOT-Step executable");
    Ok(hotstep_cover_assets::Server {
        path: Some(path),
        revision: profile.recipe.classic_server_revision,
        lyrics_guidance: profile.recipe.classic_lyrics_guidance,
        files: plan.assets.into_iter().filter(|a| a.kind == AssetKind::Runtime).collect(),
        cuda: plan.shared_cuda,
    })
}

pub(crate) fn flash_training_models(dl: &Downloader, id: &str, dit: bool) -> anyhow::Result<[PathBuf; 3]> {
    let profile = find(hotstep_cover::ENGINE, id).context("Unknown HOT-Step model set")?;
    ensure!(profile.recipe.trainer.as_deref() == Some("flash-lm-train") && profile.recipe.route == "flash",
        "Select an ACE Music Flash model set for HOT-Step");
    ensure!(!dit || profile.recipe.dit_adapter_format.is_some(), "This profile does not support DiT training");
    // The training pack provides its own executable and backend. Only the
    // model roles are shared with generation, all from one catalogue snapshot.
    let plan = profile.resolve(dl, Build::Cpu)?;
    for asset in plan.assets.iter().filter(|asset| asset.kind == AssetKind::Model) {
        ensure!(dl.is_installed(asset), "Install {} before training", asset.label);
    }
    let role = |name: &str| plan.paths.get(name).cloned().with_context(|| format!("Missing Flash role: {name}"));
    Ok([role("lm")?, role("dit")?, role("decoder")?])
}

pub(super) fn flash_hub_root(state: &AppState) -> anyhow::Result<PathBuf> {
    let mut roots = std::collections::BTreeSet::new();
    for profile in candidates(hotstep_cover::ENGINE).into_iter()
        .filter(|p| p.recipe.route == "flash" && p.recipe.adapters)
    {
        roots.insert(profile.resolve(&state.hotstep_cover, Build::Cpu)?.model_dir.join("adapters"));
    }
    ensure!(roots.len() == 1, "Select a catalogue with a single Flash adapter directory");
    Ok(roots.pop_first().unwrap())
}

pub(crate) fn flash_hub_header(
    tensors: &BTreeMap<String, Value>,
    payload: u64,
) -> anyhow::Result<(&'static str, bool)> {
    adapter::classify(tensors, payload)?.for_hub(&candidates(hotstep_cover::ENGINE))
}

pub(crate) fn flash_hub_file(path: &FsPath) -> anyhow::Result<(&'static str, bool)> {
    adapter::inspect(path)?.for_hub(&candidates(hotstep_cover::ENGINE))
}

pub(crate) fn flash_adapter_is_dit(file: &FsPath) -> anyhow::Result<bool> {
    adapter::check(file)
}

pub(crate) fn publish_flash_adapter(lm: &FsPath, file: &FsPath, id: &str, dit: bool) -> anyhow::Result<String> {
    let name = if dit { format!("flash-dit-{id}") } else { format!("flash-{id}") };
    ensure!(identifier(&name) && flash_adapter_is_dit(file)? == dit, "Unexpected Flash adapter type");
    let folder = lm.parent().context("Missing Flash LM directory")?.join("adapters");
    std::fs::create_dir_all(&folder)?;
    ensure!(!folder.symlink_metadata()?.file_type().is_symlink(), "Invalid Flash adapter directory");
    let mut tmp = tempfile::NamedTempFile::new_in(&folder)?;
    std::io::copy(&mut std::fs::File::open(file)?, tmp.as_file_mut())?;
    tmp.persist_noclobber(folder.join(format!("{name}.safetensors")))?;
    Ok(name)
}

fn machine(build: Build) -> String {
    let device = match build {
        Build::Cpu => "cpu",
        Build::Cuda12 => "cuda12",
        Build::Cuda13 => "cuda13",
        Build::Vulkan => "vulkan",
        Build::Metal => "metal",
    };
    format!("{}-{}-{device}", std::env::consts::OS, std::env::consts::ARCH)
}

struct Plan {
    build: Build,
    runtime_key: String,
    shared_cuda: Option<hardware::CudaBuild>,
    assets: Vec<&'static Asset>,
    paths: BTreeMap<String, PathBuf>,
    model_dir: PathBuf,
    primary: PathBuf,
    exe: Option<PathBuf>,
}

const HISSYFILTER_FILES: [(&str, &str); 3] = [
    ("flash-hissyfilter-f16", "flash-hissyfilter-f16.gguf"),
    ("flash-hissyfilter-notice", "flash-hissyfilter-NOTICE"),
    ("flash-hissyfilter-license", "flash-hissyfilter-LICENSE"),
];

struct FlashExtra {
    id: &'static str,
    files: &'static [(&'static str, &'static str)],
}

const HOPPOU_V3: FlashExtra = FlashExtra {
    id: "hoppou_v3",
    files: &[
        ("ace-flash-hoppouai-v3", "hoppouai-v3/hoppouai-flash-lm-lora.safetensors"),
        ("ace-flash-hoppouai-notice", "hoppouai-v3/NOTICE"),
    ],
};

const TOKENIZER: FlashExtra = FlashExtra {
    id: "tokenizer",
    files: &[
        ("ace-flash-am-encoder-bf16", "ACE-Music-V1-Flash-encoder-BF16.gguf"),
        ("ace-flash-am-tokenizer-f32", "ACE-Music-V1-Flash-tokenizer-F32.gguf"),
        ("ace-flash-am-notice", "NOTICE"),
        ("ace-flash-am-apache", "LICENSE-APACHE-2.0.txt"),
    ],
};

enum InstallPackage<'a> {
    Base,
    Hissyfilter,
    FlashExtra(&'a str),
}

struct InstallProgress {
    download: Option<downloads::DownloadProgress>,
    flash_extra: bool,
}

impl InstallProgress {
    fn installing(&self) -> bool {
        self.download.as_ref().is_some_and(|download| !download.done)
    }

    fn base_ready(&self, missing: &[&str]) -> bool {
        missing.is_empty() && (!self.installing() || self.flash_extra)
    }

    fn flash_extra_status(&self, id: &str, missing_bytes: u64) -> Value {
        json!({
            "id":id, "ready":missing_bytes == 0, "missing_bytes":missing_bytes,
            "installing":self.flash_extra && self.installing()
        })
    }
}

#[cfg(test)]
use optional_missing_bytes as hissyfilter_missing_bytes;

fn optional_missing_bytes(dl: &Downloader, files: &[&'static Asset]) -> u64 {
    files.iter().filter(|asset| !dl.is_installed(asset)).map(|asset| asset.bytes).sum()
}

async fn pending_optional(
    dl: &Downloader, files: anyhow::Result<Vec<&'static Asset>>,
) -> Result<Option<Vec<&'static Asset>>, (StatusCode, Json<ApiError>)> {
    let files = files.map_err(|e| api_error(StatusCode::BAD_REQUEST, e.to_string()))?;
    let check = dl.clone();
    tokio::task::spawn_blocking(move || {
        (optional_missing_bytes(&check, &files) > 0).then_some(files)
    }).await.map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

impl Plan {
    #[cfg(test)]
    fn adapter_slots(&self, allow_dit: bool, kinds: &[String]) -> BTreeMap<String, &'static str> {
        self.adapter_slots_with_runtime(allow_dit, kinds, false)
    }

    fn adapter_slots_with_runtime(
        &self, allow_dit: bool, kinds: &[String], allow_conversion: bool,
    ) -> BTreeMap<String, &'static str> {
        let dir = self.model_dir.join("adapters");
        if dir.is_symlink() {
            return BTreeMap::new();
        }
        std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|f| f.file_type().is_ok_and(|t| t.is_file()))
            .filter_map(|f| {
                let name = f.file_name();
                let id = name.to_str()?.strip_suffix(".safetensors")?;
                if !identifier(id) { return None; }
                let slot = adapter::compatible_with_runtime(&f.path(), allow_dit, kinds, allow_conversion).ok()?;
                Some((id.to_owned(), slot))
            })
            .collect()
    }
}

impl Profile {
    fn runtime_key(&self, build: Build, compute: Option<(u32, u32)>) -> String {
        let key = machine(build);
        if build == Build::Cuda12 && compute == Some((7, 0)) {
            let volta = format!("{key}-volta");
            if self.recipe.runtimes.contains_key(&volta) {
                return volta;
            }
        }
        key
    }

    fn scope(&self) -> String {
        format!("recipe-{}-{}", self.engine, self.set.id)
    }

    fn extra_scope(&self) -> String {
        format!("{}:flash-extra", self.scope())
    }

    fn downloader<'a>(&self, state: &'a AppState) -> &'a Downloader {
        if self.engine == audio_cpp_music::ENGINE {
            state.acpp.downloader()
        } else if matches!(self.engine, ACEMUSIC | BRIDGE) {
            &state.native_music_downloads
        } else {
            &state.hotstep_cover
        }
    }

    fn resolve(&self, dl: &Downloader, build: Build) -> anyhow::Result<Plan> {
        let mut assets = Vec::new();
        let mut paths = BTreeMap::new();
        for (role, id) in &self.set.roles {
            let asset = self.snapshot.asset(id)?;
            let path = FsPath::new(asset.relative_path);
            ensure!(
                asset.kind == AssetKind::Model
                    && path.starts_with("models/recipes")
                    && path.components().all(|p| matches!(p, std::path::Component::Normal(_)))
                    && asset.unzip_into.is_none()
                    && asset.pick.is_empty(),
                "Invalid model file {id}"
            );
            paths.insert(role.clone(), dl.path_of(asset));
            if !assets.iter().any(|a: &&Asset| a.id == asset.id) {
                assets.push(asset);
            }
        }
        let primary = paths[&self.recipe.primary].clone();
        let mut model_dir = primary.parent().context("Missing model directory")?.to_owned();
        if self.engine == BRIDGE {
            // Keep existing HOT-Step basenames unchanged. A bridge can consume
            // nested folders and files shared between several profiles.
            let root = dl.root().join("models/recipes");
            for path in paths.values() {
                while !path.starts_with(&model_dir) {
                    ensure!(model_dir != root && model_dir.pop(), "Role outside model storage");
                }
            }
            ensure!(model_dir.starts_with(&root), "Invalid model root");
        }
        let mut exe = None;
        // The GPU configured for music, not necessarily the first adapter.
        let compute = if build == Build::Cuda12 && self.recipe.runtimes.contains_key(&format!("{}-volta", machine(build))) {
            Some(cached_engine_gpu().map_err(anyhow::Error::msg)?.resolved_cuda_gpu.context("Missing CUDA device")?.compute)
        } else {
            None
        };
        let runtime_key = self.runtime_key(build, compute);
        if let Some(files) = self.recipe.runtimes.get(&runtime_key) {
            let mut folder = None;
            for id in files {
                let asset = self.snapshot.asset(id)?;
                let dir = asset.unzip_into.context("Runtime requires an isolated folder")?;
                ensure!(
                    asset.kind == AssetKind::Runtime
                        && identifier(dir)
                        && dir.starts_with("recipe-")
                        && folder.is_none_or(|other| dir == other)
                        && !asset.marker.is_empty()
                        && !asset.marker.contains(['/', '\\', ':'])
                        && !asset.marker.starts_with('.')
                        && !asset.relative_path.contains(['/', '\\', ':'])
                        && !asset.relative_path.starts_with('.'),
                    "Invalid runtime {id}"
                );
                if folder.is_none() {
                    exe = Some(dl.picked_into(asset).join(asset.marker));
                }
                folder = Some(dir);
                assets.push(asset);
            }
        }
        let shared = self.recipe.shared_cuda && exe.is_some();
        let acpp = self.engine == audio_cpp_music::ENGINE;
        if shared && acpp {
            assets.extend(crate::acpp::cuda_dependencies(build));
        }
        Ok(Plan {
            build,
            runtime_key,
            shared_cuda: match build {
                // On Windows audio.cpp gets cuBLAS 12 through acpp::cuda_dependencies above.
                Build::Cuda12 if shared && !(cfg!(windows) && acpp) => Some(hardware::CudaBuild::Cuda12),
                Build::Cuda13 if shared => Some(hardware::CudaBuild::Cuda13),
                _ => None,
            },
            assets,
            paths,
            model_dir,
            primary,
            exe,
        })
    }

    fn flash_extra(&self) -> Option<FlashExtra> {
        if self.recipe.family != "ace_music" {
            return None;
        }
        match self.engine {
            audio_cpp_music::ENGINE if self.recipe.route == "ace_music" => Some(HOPPOU_V3),
            ACEMUSIC => Some(TOKENIZER),
            _ => None,
        }
    }

    fn flash_extra_assets(&self, dl: &Downloader, plan: &Plan, extra: &str) -> anyhow::Result<Vec<&'static Asset>> {
        let package = self.flash_extra().filter(|package| package.id == extra && plan.exe.is_some())
            .context("Unknown or incompatible Flash extra for this profile or runtime.")?;
        self.optional_assets(dl, plan, package.id, "models/recipes/ace-music-native/extras", package.files)
    }

    fn hissyfilter_assets(&self, dl: &Downloader, plan: &Plan) -> anyhow::Result<Vec<&'static Asset>> {
        ensure!(self.engine == hotstep_cover::ENGINE && self.recipe.route == "flash"
            && self.recipe.family == "ace_music" && self.recipe.engine_key.is_none()
            && self.recipe.needs.iter().any(|feature| feature == "hissyfilter-v1")
            && plan.exe.is_some() && plan.model_dir == dl.root().join("models/recipes/hotstep-flash"),
            "Hissyfilter is unavailable for this profile or runtime.");
        self.optional_assets(dl, plan, "Hissyfilter", "models/recipes/hotstep-flash", &HISSYFILTER_FILES)
    }

    fn optional_assets(
        &self, dl: &Downloader, plan: &Plan, package: &str, directory: &str, components: &[(&str, &str)],
    ) -> anyhow::Result<Vec<&'static Asset>> {
        let mut files = Vec::with_capacity(components.len());
        let mut total = 0u64;
        for &(id, name) in components {
            let asset = self.snapshot.asset(id)?;
            let relative = format!("{directory}/{name}");
            let path = dl.root().join(&relative);
            ensure!(asset.id == id && asset.kind == AssetKind::Model && asset.bytes > 0
                && asset.unzip_into.is_none() && asset.pick.is_empty()
                && asset.relative_path == relative
                && dl.path_of(asset) == path
                && !self.set.roles.values().any(|component| component == id)
                && !plan.assets.iter().any(|base| base.id == id || dl.path_of(base) == path
                    || base.relative_path.eq_ignore_ascii_case(asset.relative_path)),
                "Invalid or duplicate {package} component {id}");
            total = total.checked_add(asset.bytes).with_context(|| format!("Invalid {package} package size"))?;
            files.push(asset);
        }
        Ok(files)
    }

    async fn pending_hissyfilter(
        &self, dl: &Downloader, plan: &Plan,
    ) -> Result<Option<Vec<&'static Asset>>, (StatusCode, Json<ApiError>)> {
        pending_optional(dl, self.hissyfilter_assets(dl, plan)).await
    }

    pub(super) async fn cancel(&self, state: &AppState) -> Json<Value> {
        let scope = self.scope();
        let dl = self.downloader(state);
        let cancelled = state.engine_runtime.downloader().cancel_for(&scope).await
            || dl.cancel_for(&scope).await
            || dl.cancel_for(&self.extra_scope()).await;
        Json(json!({"cancelled":cancelled}))
    }

    async fn cancel_flash_extra(
        &self, dl: &Downloader, extra: &str,
    ) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
        if self.flash_extra().is_none_or(|package| package.id != extra) {
            return Err(api_error(StatusCode::BAD_REQUEST, "Unknown Flash extra for this profile.".into()));
        }
        let cancelled = dl.cancel_for(&self.extra_scope()).await;
        Ok(Json(json!({"cancelled":cancelled})))
    }

    async fn progress(&self, shared: &Downloader, dl: &Downloader) -> InstallProgress {
        let scope = self.scope();
        let shared = shared.active_for(&scope).await;
        let base = if shared.as_ref().is_some_and(|d| !d.done || d.error.is_some()) {
            shared
        } else {
            dl.active_for(&scope).await.or(shared)
        };
        if base.as_ref().is_none_or(|d| d.done)
            && let Some(mut extra) = dl.active_for(&self.extra_scope()).await
        {
            // Keep the public model scope while retaining the package source for flash_extra.
            extra.scope = Some(scope);
            return InstallProgress { download: Some(extra), flash_extra: true };
        }
        InstallProgress { download: base, flash_extra: false }
    }

    pub(super) async fn install(&self, state: &AppState) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
        self.install_package(state, InstallPackage::Base).await
    }

    async fn install_package(
        &self, state: &AppState, package: InstallPackage<'_>,
    ) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
        let dl = self.downloader(state);
        let plan = audio_cpp_music::engine_build(state)
            .await
            .and_then(|b| self.resolve(dl, b))
            .map_err(|e| api_error(StatusCode::BAD_REQUEST, e.to_string()))?;
        if plan.exe.is_none() && !matches!(package, InstallPackage::FlashExtra(_)) {
            return Err(api_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "No compatible runtime on this platform.".into(),
            ));
        }
        let pending = match package {
            InstallPackage::Base => Some(plan.assets),
            InstallPackage::Hissyfilter => self.pending_hissyfilter(dl, &plan).await?,
            InstallPackage::FlashExtra(extra) => {
                pending_optional(dl, self.flash_extra_assets(dl, &plan, extra)).await?
            }
        };
        let shared = state.engine_runtime.downloader();
        if self.progress(shared, dl).await.installing() {
            return Ok(Json(json!({"started":false, "installing":true})));
        }
        let scope = self.scope();
        let extra_scope = self.extra_scope();
        shared.clear_finished(&scope).await;
        dl.clear_finished(&scope).await;
        dl.clear_finished(&extra_scope).await;
        let Some(files) = pending else {
            return Ok(Json(json!({"started":false, "installing":false})));
        };
        let (scope, common) = match package {
            InstallPackage::Base => (scope, state.engine_runtime.missing(plan.shared_cuda)),
            InstallPackage::Hissyfilter => (scope, Vec::new()),
            InstallPackage::FlashExtra(_) => (extra_scope, Vec::new()),
        };
        if common.is_empty() {
            tokio::spawn(dl.queue_set(scope, files));
        } else {
            let libraries = shared.queue_set_checked(scope.clone(), common);
            let models = dl.clone();
            tokio::spawn(async move {
                if libraries.await {
                    models.queue_set(scope, files).await;
                }
            });
        }
        Ok(Json(json!({"started":true, "installing":true})))
    }
}

fn managed_engine(engine: &str) -> Result<&'static str, (StatusCode, Json<ApiError>)> {
    if engine == audio_cpp_music::ENGINE {
        Ok(audio_cpp_music::ENGINE)
    } else {
        native_engine(engine).ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Unknown music runtime.".into()))
    }
}

fn source(engine: &str, model: &Value) -> Value {
    if engine == audio_cpp_music::ENGINE {
        json!({"kind":"audio_cpp","model":model})
    } else {
        json!({"kind":"native","engine":engine,"model":model})
    }
}

/// Keep discovery small: the MCP transport truncates long responses. A single
/// profile, including all localized field definitions, is fetched separately.
pub(super) async fn index(State(state): State<AppState>) -> Json<Value> {
    let mut rows = Vec::new();
    for engine in [hotstep_cover::ENGINE, audio_cpp_music::ENGINE, ACEMUSIC, BRIDGE] {
        for p in profiles(&state, engine).await {
            let r = &p["recipe"];
            rows.push(json!({
                "engine":engine, "engine_key":r["engine_key"], "engine_title":r["engine_title"],
                "family":r["family"], "title":r["title"], "model":p["id"], "variant":r["variant"],
                "music_source":source(engine, &p["id"]), "default_for_family":r["default_for_family"],
                "ready":p["ready"], "installable":p["installable"], "missing_bytes":p["missing_bytes"],
                "abc":r["abc"], "lyrics":r["lyrics"], "adapters":r["adapters"],
                "catalogue_sequence":p["catalogue_sequence"]
            }));
        }
    }
    Json(json!({"profiles":rows}))
}

pub(super) async fn describe(
    State(state): State<AppState>, Path((engine, model)): Path<(String, String)>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let engine = managed_engine(&engine)?;
    let mut item = profiles(&state, engine).await.into_iter()
        .find(|profile| profile["id"] == model)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Unknown music profile.".into()))?;
    item["music_source"] = source(engine, &item["id"]);
    Ok(Json(item))
}

pub(super) async fn native_profiles(
    State(state): State<AppState>, Path(engine): Path<String>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let profiles = profiles(&state, managed_engine(&engine)?).await;
    Ok(Json(json!({"engine":engine,"engine_installed":profiles.iter().any(|p| p["runtime_installed"] == true),"profiles":profiles})))
}

#[derive(Deserialize)]
pub(super) struct NativeInstall {
    extra: Option<String>,
}

pub(super) async fn install_native(
    State(state): State<AppState>,
    Path(engine): Path<String>,
    axum::extract::Query(query): axum::extract::Query<NativeInstall>,
    Json(body): Json<audio_cpp_music::InstallModel>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let profile = find(managed_engine(&engine)?, &body.model)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Unknown music profile.".into()))?;
    match query.extra.as_deref() {
        Some(extra) => profile.install_package(&state, InstallPackage::FlashExtra(extra)).await,
        None => profile.install(&state).await,
    }
}

pub(super) async fn cancel_native(
    State(state): State<AppState>,
    Path(engine): Path<String>,
    axum::extract::Query(query): axum::extract::Query<NativeInstall>,
    Json(body): Json<audio_cpp_music::InstallModel>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let profile = find(managed_engine(&engine)?, &body.model)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Unknown music profile.".into()))?;
    match query.extra.as_deref() {
        Some(extra) => profile.cancel_flash_extra(profile.downloader(&state), extra).await,
        None => Ok(profile.cancel(&state).await),
    }
}

pub(super) async fn install_named(
    state: State<AppState>,
    Json(body): Json<audio_cpp_music::InstallModel>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    install_hotstep(state, Path(body.model), axum::extract::Query(HotstepInstall::default())).await
}

#[derive(Default, Deserialize)]
pub(super) struct HotstepInstall {
    #[serde(default)]
    hissyfilter: bool,
}

pub(super) async fn install_hotstep(
    State(state): State<AppState>,
    Path(model): Path<String>,
    axum::extract::Query(query): axum::extract::Query<HotstepInstall>,
) -> Result<Json<Value>, (StatusCode, Json<ApiError>)> {
    let package = if query.hissyfilter { InstallPackage::Hissyfilter } else { InstallPackage::Base };
    find(hotstep_cover::ENGINE, &model)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Unknown music profile.".into()))?
        .install_package(&state, package)
        .await
}

impl Recipe {
    fn publish_hissyfilter(&mut self, missing_bytes: Option<u64>) -> Option<Value> {
        if missing_bytes != Some(0) {
            self.fields.retain(|field| field.key != "hissy_strength");
            self.needs.retain(|feature| feature != "hissyfilter-v1");
            for preset in &mut self.presets {
                preset.parameters.remove("hissy_strength");
            }
        }
        missing_bytes.map(|bytes| json!({"ready":bytes == 0, "missing_bytes":bytes}))
    }
}

pub(super) async fn profiles(state: &AppState, engine: &'static str) -> Vec<Value> {
    let mut profiles = Vec::new();
    let Ok(build) = audio_cpp_music::engine_build(state).await else {
        return profiles;
    };
    let memory = recipe_memory(build);
    for mut p in candidates(engine) {
        let dl = p.downloader(state);
        let Ok(plan) = p.resolve(dl, build) else { continue };
        let progress = p.progress(state.engine_runtime.downloader(), dl).await;
        let installing = progress.installing();
        // Polling, setup and generation must agree even for a wrong quant of
        // exactly the expected size. Hash manual installs once off the async pool.
        let check = dl.clone();
        let shared = state.engine_runtime.missing(plan.shared_cuda);
        let shared_bytes = shared.iter().map(|asset| asset.bytes).sum::<u64>();
        let allow_dit = p.recipe.dit_adapter_format.is_some();
        let adapter_kinds = p.recipe.adapter_kinds.clone();
        let allow_conversion = p.recipe.uses_flash_corpus();
        let adapters = p.recipe.adapters && (!p.recipe.offline_flash_adapter()
            || jobs::corpus_available(state, &plan));
        let filter = p.hissyfilter_assets(dl, &plan).ok();
        let extra = p.flash_extra().and_then(|package| {
            p.flash_extra_assets(dl, &plan, package.id).ok().map(|files| (package.id, files))
        });
        let status = tokio::task::spawn_blocking(move || {
            let mut weights_installed = true;
            let mut runtime_installed = shared.is_empty() && plan.exe.as_ref().is_some_and(|p| p.is_file());
            let mut missing: Vec<_> = shared.iter().map(|asset| asset.label).collect();
            let mut bytes = shared_bytes;
            for asset in &plan.assets {
                if !check.is_installed(asset) {
                    if asset.kind == AssetKind::Runtime {
                        runtime_installed = false;
                    } else if asset.kind == AssetKind::Model {
                        weights_installed = false;
                    }
                    missing.push(asset.label);
                    bytes += asset.bytes;
                }
            }
            let names = if adapters {
                plan.adapter_slots_with_runtime(allow_dit, &adapter_kinds, allow_conversion)
            } else {
                BTreeMap::new()
            };
            let filter_bytes = filter.map(|files| optional_missing_bytes(&check, &files));
            let flash_extra = extra.map(|(id, files)| (id, optional_missing_bytes(&check, &files)));
            (plan, missing, bytes, names, runtime_installed, weights_installed, filter_bytes, flash_extra)
        }).await;
        let Ok((plan, mut missing, bytes, adapters, runtime_installed, weights_installed, filter_bytes, flash_extra)) = status else {
            continue;
        };
        if plan.exe.as_ref().is_none_or(|e| !e.is_file()) && !plan.assets.iter().any(|a| a.kind == AssetKind::Runtime) {
            missing.push("Compatible runtime");
        }
        let install = plan.exe.as_ref().map(|_| {
            if engine == audio_cpp_music::ENGINE {
                "/v1/music/audio-cpp/models/install".to_string()
            } else if matches!(engine, ACEMUSIC | BRIDGE) {
                format!("/v1/music/recipes/{engine}/install")
            } else {
                format!("/v1/music/native/hotstep/{}/install", p.set.id)
            }
        });
        if let Some((free, total)) = memory {
            p.apply_memory_defaults(build, free.unwrap_or(total));
        }
        let hissyfilter = p.recipe.publish_hissyfilter(filter_bytes);
        let label = p.set.label.get("en").unwrap_or(&p.recipe.title);
        let ready = progress.base_ready(&missing);
        let mut profile = json!({
            "id":p.set.id,"label":label,"labels":p.set.label,"roles":p.set.roles,"recipe":p.recipe,
            "hissyfilter":hissyfilter,
            "runtime_installed":runtime_installed,"runtime":plan.runtime_key,
            "weights_installed":weights_installed, "runtime_files":p.recipe.runtimes.get(&plan.runtime_key),
            "model_directory":plan.model_dir,"adapters":adapters.keys().collect::<Vec<_>>(),"adapter_slots":adapters,
            "ready":ready, "installable":install.is_some(), "install_path":install,
            "missing":missing, "missing_bytes":bytes, "total_bytes":shared_bytes + plan.assets.iter().map(|a| a.bytes).sum::<u64>(),
            "vram_gb":p.set.vram_gb, "recommended":p.recipe.recommended, "advanced":p.set.advanced,
            "catalogue_sequence":p.snapshot.sequence(),"download":progress.download,"installing":installing
        });
        if let Some((id, missing_bytes)) = flash_extra {
            profile["flash_extra"] = progress.flash_extra_status(id, missing_bytes);
        }
        profiles.push(profile);
    }
    if let Some((free, total)) = memory {
        if engine == ACEMUSIC {
            acemusic::recommend(&mut profiles, free, total);
        } else {
            flash_recommendations(engine, &mut profiles, free.unwrap_or(total));
        }
    }
    profiles
}

fn recipe_memory(build: Build) -> Option<(Option<f64>, f64)> {
    if matches!(build, Build::Cpu) {
        return None;
    }
    let gpu = cached_engine_gpu().ok()?;
    let (free, total) = (gpu.card_free_gib(), gpu.card_total_gib());
    (free.is_some() || total > 0.0).then_some((free, total))
}

#[derive(Clone, Copy)]
enum FlashMode { Hotstep, AudioCpp }

fn flash_mode(engine: &str, route: &str) -> Option<FlashMode> {
    match (engine, route) {
        (hotstep_cover::ENGINE, "flash") => Some(FlashMode::Hotstep),
        (audio_cpp_music::ENGINE, "ace_music") => Some(FlashMode::AudioCpp),
        _ => None,
    }
}

fn flash_budget_mb(available: f64) -> f64 {
    (available - TRACKS_RESERVE_GIB) * 1073.741824
}

// HOT-Step releases its stages in offline mode; audio.cpp keeps streaming
// while its memory saver uses CPU text encoding and 64-frame decoder tiles.
fn flash_field_default(engine: &str, route: &str, available: f64, peak: u32, key: &str) -> Option<Value> {
    if flash_budget_mb(available) >= f64::from(peak) {
        return None;
    }
    match (flash_mode(engine, route)?, key) {
        (FlashMode::Hotstep, "stream") => Some(json!(false)),
        (FlashMode::AudioCpp, "mem_saver") => Some(json!(true)),
        (FlashMode::AudioCpp, "decoder_tile_frames") => Some(json!(64)),
        _ => None,
    }
}

impl Profile {
    fn apply_memory_defaults(&mut self, build: Build, available: f64) {
        if matches!(build, Build::Cpu) {
            return;
        }
        let Some(peak) = self.recipe.resident_peak_mb else { return };
        for field in &mut self.recipe.fields {
            if let Some(default) = flash_field_default(self.engine, &self.recipe.route, available, peak, &field.key) {
                field.default = default;
            }
        }
    }
}

fn flash_recommendations(engine: &str, profiles: &mut [Value], available: f64) {
    for p in profiles {
        let r = &mut p["recipe"];
        let Some(mode) = r["route"].as_str().and_then(|route| flash_mode(engine, route)) else { continue };
        if !r["resident_peak_mb"].is_number() { continue; }
        let small = match mode {
            FlashMode::Hotstep => available <= 8.0,
            FlashMode::AudioCpp => flash_budget_mb(available) < 6506.0 * 1.048576,
        };
        let recommend = match r["variant"].as_str() {
            Some("Q4_K_M" | "Q4_0") => small,
            Some("Q8_0") => !small,
            _ => false,
        };
        r["recommended"] = json!(recommend);
        p["recommended"] = json!(recommend);
    }
}

#[cfg(test)]
mod flash_extra_tests {
    use super::*;

    fn table() -> Value {
        serde_json::from_str(include_str!("../../../distribution/components-src/ace-music.json")).unwrap()
    }

    fn with_extras() -> Value {
        let mut data = table();
        let extras: Value = serde_json::from_str(include_str!("../../../distribution/components-src/flash-extras.json")).unwrap();
        data["files"].as_object_mut().unwrap().extend(extras["files"].as_object().unwrap().clone());
        data
    }

    fn profile(engine: &'static str, mut data: Value) -> Profile {
        // Resolve a CPU test plan even on hosts where the catalogue only offers Metal.
        let target = machine(Build::Cpu);
        let package = if engine == audio_cpp_music::ENGINE { "acpp" } else { engine };
        let id = format!("recipe-{package}-0123abcd-{target}");
        let source = data["sets"][engine][0]["recipe"]["runtimes"]["windows-x86_64-cpu"][0].as_str().unwrap();
        let mut runtime = data["files"][source].clone();
        runtime["unzip_into"] = json!(id);
        data["files"][&id] = runtime;
        data["sets"][engine][0]["recipe"]["runtimes"] = json!({(target): [id]});
        let snapshot = components::ModelSets::fixture(engine, data);
        let set = snapshot.sets().unwrap()[0].clone();
        let recipe = Recipe::decode(engine, &set, set.recipe.as_ref().unwrap()).unwrap();
        Profile { engine, set, recipe, snapshot }
    }

    #[test]
    fn extras_resolve_exact_files_without_changing_base_cost() {
        let root = tempfile::tempdir().unwrap();
        let dl = Downloader::new(root.path().to_owned());
        let directory = root.path().join("models/recipes/ace-music-native/extras");
        let base = |plan: &Plan| plan.assets.iter().map(|file| (file.id, file.bytes)).collect::<Vec<_>>();
        for (engine, id, expected) in [
            (audio_cpp_music::ENGINE, "hoppou_v3", vec![
                ("ace-flash-hoppouai-v3", "hoppouai-v3/hoppouai-flash-lm-lora.safetensors"),
                ("ace-flash-hoppouai-notice", "hoppouai-v3/NOTICE"),
            ]),
            (ACEMUSIC, "tokenizer", vec![
                ("ace-flash-am-encoder-bf16", "ACE-Music-V1-Flash-encoder-BF16.gguf"),
                ("ace-flash-am-tokenizer-f32", "ACE-Music-V1-Flash-tokenizer-F32.gguf"),
                ("ace-flash-am-notice", "NOTICE"),
                ("ace-flash-am-apache", "LICENSE-APACHE-2.0.txt"),
            ]),
        ] {
            let legacy = profile(engine, table());
            let original = legacy.resolve(&dl, Build::Cpu).unwrap();
            assert!(legacy.flash_extra_assets(&dl, &original, id).is_err());
            let current = profile(engine, with_extras());
            let plan = current.resolve(&dl, Build::Cpu).unwrap();
            let files = current.flash_extra_assets(&dl, &plan, id).unwrap();
            assert_eq!(base(&plan), base(&original));
            assert_eq!(plan.paths, original.paths);
            assert_eq!(files.len(), expected.len());
            for (asset, (component, name)) in files.iter().zip(expected) {
                assert_eq!(asset.id, component);
                assert_eq!(dl.path_of(asset), directory.join(name));
                assert!(!plan.assets.iter().any(|base| base.id == component));
            }
            assert_eq!(optional_missing_bytes(&dl, &files), files.iter().map(|file| file.bytes).sum::<u64>());
        }
    }

    #[test]
    fn missing_or_misplaced_notice_disables_only_the_extra() {
        let root = tempfile::tempdir().unwrap();
        let dl = Downloader::new(root.path().to_owned());
        for (engine, id, notice) in [
            (audio_cpp_music::ENGINE, "hoppou_v3", "ace-flash-hoppouai-notice"),
            (ACEMUSIC, "tokenizer", "ace-flash-am-notice"),
        ] {
            let mut data = with_extras();
            data["files"][notice]["path"] = json!("models/recipes/ace-music-native/extras/other-NOTICE");
            let misplaced = profile(engine, data.clone());
            data["files"].as_object_mut().unwrap().remove(notice);
            for p in [misplaced, profile(engine, data)] {
                let plan = p.resolve(&dl, Build::Cpu).unwrap();
                assert!(plan.exe.is_some());
                assert!(p.flash_extra_assets(&dl, &plan, id).is_err());
            }
        }
    }

    #[tokio::test]
    async fn queued_base_reinstall_blocks_readiness_but_flash_extra_does_not() {
        let root = tempfile::tempdir().unwrap();
        let dl = Downloader::new(root.path().join("models"));
        let shared = Downloader::new(root.path().join("shared"));
        for (engine, id, other) in [
            (audio_cpp_music::ENGINE, "hoppou_v3", "tokenizer"),
            (ACEMUSIC, "tokenizer", "hoppou_v3"),
        ] {
            let p = profile(engine, with_extras());
            let plan = p.resolve(&dl, Build::Cpu).unwrap();
            assert_eq!(plan.runtime_key, machine(Build::Cpu));
            let files = p.flash_extra_assets(&dl, &plan, id).unwrap();
            let bytes = optional_missing_bytes(&dl, &files);
            let idle = p.progress(&shared, &dl).await;
            assert!(idle.base_ready(&[]));
            assert_eq!(idle.flash_extra_status(id, bytes)["installing"], false);

            // Registration is synchronous; leaving the futures unpolled keeps both checks offline.
            let reinstall = dl.queue_set(p.scope(), plan.assets);
            let base = p.progress(&shared, &dl).await;
            assert!(base.installing());
            assert!(!base.base_ready(&[]));
            assert_eq!(base.flash_extra_status(id, bytes)["installing"], false);
            assert!(matches!(p.cancel_flash_extra(&dl, id).await,
                Ok(Json(result)) if result == json!({"cancelled":false})));
            assert!(dl.active_for(&p.scope()).await.is_some_and(|d| !d.done));
            drop(reinstall);

            let install = dl.queue_set(p.extra_scope(), files);
            let extra = p.progress(&shared, &dl).await;
            assert!(extra.installing());
            assert!(extra.base_ready(&[]));
            assert!(!extra.base_ready(&["Missing weight"]));
            assert_eq!(extra.flash_extra_status(id, bytes),
                json!({"id":id, "ready":false, "missing_bytes":bytes, "installing":true}));
            assert_eq!(extra.flash_extra_status(id, 0)["installing"], true);
            assert_eq!(extra.download.unwrap().scope, Some(p.scope()));
            for invalid in ["", "unknown", other] {
                assert!(matches!(p.cancel_flash_extra(&dl, invalid).await,
                    Err((StatusCode::BAD_REQUEST, _))));
                assert!(dl.active_for(&p.extra_scope()).await.is_some_and(|d| !d.done));
            }
            assert!(matches!(p.cancel_flash_extra(&dl, id).await,
                Ok(Json(result)) if result == json!({"cancelled":true})));
            drop(install);
            let finished = p.progress(&shared, &dl).await;
            assert!(finished.download.as_ref().is_some_and(|d| d.done));
            assert!(!finished.installing());
            assert_eq!(finished.flash_extra_status(id, bytes)["installing"], false);
        }
    }

    #[tokio::test]
    async fn pending_extra_checks_pinned_bytes_and_skips_complete_packages() {
        let mut data = with_extras();
        for id in ["ace-flash-hoppouai-v3", "ace-flash-hoppouai-notice"] {
            data["files"][id]["bytes"] = json!(3);
            data["files"][id]["sha256"] = json!("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        }
        let p = profile(audio_cpp_music::ENGINE, data);
        for (notice, missing) in [(b"bad", 3), (b"abc", 0)] {
            let root = tempfile::tempdir().unwrap();
            let dl = Downloader::new(root.path().to_owned());
            let plan = p.resolve(&dl, Build::Cpu).unwrap();
            let files = p.flash_extra_assets(&dl, &plan, "hoppou_v3").unwrap();
            std::fs::create_dir_all(dl.path_of(files[0]).parent().unwrap()).unwrap();
            std::fs::write(dl.path_of(files[0]), b"abc").unwrap();
            std::fs::write(dl.path_of(files[1]), notice).unwrap();
            assert_eq!(optional_missing_bytes(&dl, &files), missing);
            let Ok(pending) = pending_optional(&dl, Ok(files)).await else { panic!("Invalid Flash extra") };
            assert_eq!(pending.is_some(), missing != 0);
        }
    }

    #[tokio::test]
    async fn extra_requires_explicit_compatible_selection_and_separate_roles() {
        let parse = |suffix: &str| axum::extract::Query::<NativeInstall>::try_from_uri(
            &format!("/install{suffix}").parse().unwrap());
        assert!(parse("").unwrap().extra.is_none());
        assert!(parse("?extra=tokenizer&extra=hoppou_v3").is_err());
        let root = tempfile::tempdir().unwrap();
        let dl = Downloader::new(root.path().to_owned());
        for (engine, id, other) in [
            (audio_cpp_music::ENGINE, "hoppou_v3", "tokenizer"),
            (ACEMUSIC, "tokenizer", "hoppou_v3"),
        ] {
            let mut p = profile(engine, with_extras());
            let mut plan = p.resolve(&dl, Build::Cpu).unwrap();
            let files = p.flash_extra_assets(&dl, &plan, id).unwrap();
            assert_eq!(parse(&format!("?extra={id}")).unwrap().extra.as_deref(), Some(id));
            for invalid in ["", "unknown", other] {
                let query = parse(&format!("?extra={invalid}")).unwrap();
                let requested = query.extra.as_deref().unwrap();
                assert!(matches!(pending_optional(&dl, p.flash_extra_assets(&dl, &plan, requested)).await,
                    Err((StatusCode::BAD_REQUEST, _))));
            }
            p.set.roles.insert("conflict".into(), files[0].id.into());
            assert!(p.flash_extra_assets(&dl, &plan, id).is_err());
            p.set.roles.remove("conflict");
            plan.assets.push(files[0]);
            assert!(p.flash_extra_assets(&dl, &plan, id).is_err());
            plan.assets.pop();
            if engine == audio_cpp_music::ENGINE {
                p.recipe.route = "other".into();
                assert!(p.flash_extra_assets(&dl, &plan, id).is_err());
                p.recipe.route = "ace_music".into();
            }
            p.recipe.family = "other".into();
            assert!(p.flash_extra_assets(&dl, &plan, id).is_err());
            assert!(matches!(p.cancel_flash_extra(&dl, id).await, Err((StatusCode::BAD_REQUEST, _))));
            p.recipe.family = "ace_music".into();
            plan.exe = None;
            assert!(p.flash_extra_assets(&dl, &plan, id).is_err());
        }
    }
}
