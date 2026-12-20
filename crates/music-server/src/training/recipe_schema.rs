//! Signed catalogue extensions to the YuE2 recipe. Catalogue text never becomes process arguments.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub(super) const ABI: &str = "ums-yue2-training-v1";
pub(super) const ENV: &str = "UMS_TRAINING_RECIPE_V1";
type Labels = BTreeMap<String, String>;
type Values = BTreeMap<String, Value>;

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
pub struct Recipe {
    #[serde(flatten)]
    pub(super) base: super::yue_train::Recipe,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) extension: Option<Extension>,
}

impl From<super::yue_train::Recipe> for Recipe {
    fn from(base: super::yue_train::Recipe) -> Self { Self { base, extension: None } }
}

impl std::ops::Deref for Recipe {
    type Target = super::yue_train::Recipe;
    fn deref(&self) -> &Self::Target { &self.base }
}

impl std::ops::DerefMut for Recipe {
    fn deref_mut(&mut self) -> &mut Self::Target { &mut self.base }
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Extension {
    schema: u8,
    id: String,
    revision: String,
    values: Values,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Schema {
    schema: u8,
    pub(super) id: String,
    pub(super) trainer_id: String,
    pub(super) trainer_version: String,
    #[serde(default)]
    pub(super) runtime: Option<Runtime>,
    #[serde(default)]
    fields: Vec<Field>,
    #[serde(default)]
    presets: Vec<Preset>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Runtime {
    pub(super) abi: String,
    pub(super) optimizer_format: String,
    pub(super) weights_revision: String,
    #[serde(default)]
    pub(super) supports_native_bases: bool,
    pub(super) assets: BTreeMap<String, Package>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Package { pub(super) id: String, pub(super) sha256: String }

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Field {
    key: String,
    kind: Kind,
    label: Labels,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    hint: Labels,
    default: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    step: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    choices: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Kind { Number, Integer, Toggle, Choice }

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Preset { id: String, label: Labels, values: Values }

fn key(value: &str) -> bool {
    !value.is_empty() && value.len() <= 48
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_' || c == b'-')
}

fn digest(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn labels(value: &Labels, required: bool) -> bool {
    (!required || value.contains_key("en")) && value.iter().all(|(lang, text)| {
        matches!(lang.as_str(), "en" | "ru" | "de" | "pt" | "hu" | "zh" | "ja" | "ko" | "sl")
            && !text.trim().is_empty() && text.len() <= 512 && !text.chars().any(char::is_control)
    })
}

impl Field {
    fn accepts(&self, value: &Value) -> bool {
        match self.kind {
            Kind::Number | Kind::Integer => self.min.zip(self.max).is_some_and(|(min, max)| {
                value.as_f64().is_some_and(|n| (min..=max).contains(&n)
                    && (self.kind != Kind::Integer || n.fract() == 0.0))
            }),
            Kind::Toggle => value.is_boolean(),
            Kind::Choice => value.as_str().is_some_and(|id| self.choices.iter().any(|choice| choice == id)),
        }
    }

    fn valid(&self) -> bool {
        if !key(&self.key) || !labels(&self.label, true) || !labels(&self.hint, false) || !self.accepts(&self.default) {
            return false;
        }
        match self.kind {
            Kind::Number | Kind::Integer => self.choices.is_empty()
                && self.min.zip(self.max).is_some_and(|(min, max)|
                    (-1e12..=1e12).contains(&min) && (-1e12..=1e12).contains(&max)
                    && (self.kind != Kind::Integer || (min.fract() == 0.0 && max.fract() == 0.0)))
                && self.step.is_none_or(|step| step.is_finite() && step > 0.0 && step <= 1e12
                    && (self.kind != Kind::Integer || step.fract() == 0.0)),
            Kind::Choice => self.min.is_none() && self.max.is_none() && self.step.is_none()
                && (1..=16).contains(&self.choices.len()) && self.choices.iter().all(|id| key(id))
                && self.choices.iter().collect::<BTreeSet<_>>().len() == self.choices.len(),
            Kind::Toggle => self.min.is_none() && self.max.is_none() && self.step.is_none() && self.choices.is_empty(),
        }
    }
}

impl Schema {
    fn valid(&self) -> bool {
        let defaults = serde_json::to_value(super::yue_train::Recipe::default()).expect("serializable trainer defaults");
        let known = defaults.as_object().expect("trainer recipe object");
        let package_ok = match &self.runtime {
            Some(runtime) => self.trainer_id.starts_with("catalogue-") && runtime.abi == ABI
                && runtime.optimizer_format == super::YUE2_STATE_FORMAT && runtime.weights_revision == super::yue_train::WEIGHTS_REVISION
                && !runtime.assets.is_empty() && runtime.assets.iter().all(|(platform, package)| {
                    matches!(platform.as_str(), "windows-x86_64-cuda12" | "windows-x86_64-cuda13" | "linux-x86_64-cuda12" | "linux-x86_64-cuda13")
                        && key(&package.id) && digest(&package.sha256)
                }),
            None => matches!(self.trainer_id.as_str(), super::BUILTIN_TRAINER | super::RETAINED_TRAINER) && self.fields.is_empty(),
        };
        self.schema == 1 && key(&self.id) && key(&self.trainer_id) && key(&self.trainer_version)
            && self.fields.len() <= 32 && self.presets.len() <= 12
            && self.fields.iter().all(|field| field.valid() && !known.contains_key(&field.key) && field.key != "extension")
            && self.fields.iter().map(|field| &field.key).collect::<BTreeSet<_>>().len() == self.fields.len()
            && self.presets.iter().map(|preset| &preset.id).collect::<BTreeSet<_>>().len() == self.presets.len()
            && self.presets.iter().all(|preset| {
                key(&preset.id) && labels(&preset.label, true) && !preset.values.is_empty()
                    && preset.values.keys().all(|name| known.contains_key(name))
                    && serde_json::from_value::<super::yue_train::Recipe>(serde_json::json!(preset.values))
                        .is_ok_and(|recipe| recipe.check().is_ok())
            }) && package_ok
    }

    fn revision(&self) -> String {
        Sha256::digest(serde_json::to_vec(self).expect("valid training schema"))
            .iter().map(|byte| format!("{byte:02x}")).collect()
    }

    pub(super) fn describe(&self, row: &mut Value) {
        if !self.fields.is_empty() {
            row["recipe_schema"] = serde_json::json!({"schema":1, "id":self.id, "revision":self.revision(), "fields":self.fields});
        }
        if !self.presets.is_empty() {
            row["recipe_presets"] = serde_json::json!(self.presets);
        }
    }

    pub(super) fn validate_extension(&self, input: Option<&Extension>) -> Result<Option<Extension>> {
        if self.fields.is_empty() && input.is_none() { return Ok(None); }
        ensure!(!self.fields.is_empty() && self.runtime.is_some(), "This trainer does not support extra recipe settings.");
        let revision = self.revision();
        if let Some(input) = input {
            ensure!(input.schema == 1 && input.id == self.id && input.revision == revision,
                "The training settings changed. Refresh the trainer and try again.");
            ensure!(input.values.keys().all(|key| self.fields.iter().any(|field| &field.key == key)),
                "Unknown setting in the trainer recipe.");
        }
        let mut values = Values::new();
        for field in &self.fields {
            let value = input.and_then(|input| input.values.get(&field.key)).unwrap_or(&field.default);
            ensure!(field.accepts(value), "Invalid value for trainer setting {}.", field.key);
            values.insert(field.key.clone(), value.clone());
        }
        Ok(Some(Extension { schema: 1, id: self.id.clone(), revision, values }))
    }
}

fn parse(value: Value) -> Vec<Schema> {
    let Value::Array(rows) = value else { return Vec::new() };
    if rows.len() > 32 { return Vec::new(); }
    let definitions: Vec<_> = rows.into_iter().filter_map(|value| serde_json::from_value::<Schema>(value).ok()).collect();
    // Ambiguous selectors are not accepted: a refresh must not change which package the same definition means.
    let mut counts = BTreeMap::new();
    for definition in &definitions {
        *counts.entry(definition.trainer_id.clone()).or_insert(0) += 1;
    }
    definitions.into_iter().filter(|schema| counts.get(&schema.trainer_id) == Some(&1) && schema.valid()).collect()
}

pub(super) fn valid_catalogue(value: &Value) -> bool {
    value.as_array().is_some_and(|rows| rows.len() <= 32 && parse(value.clone()).len() == rows.len())
}

pub(super) fn catalogue() -> Vec<Schema> {
    crate::components::training_schemas().map_or_else(Vec::new, parse)
}

pub(super) fn package(schema: &Schema) -> Result<(crate::downloads::DownloadAsset<'static>, &'static str)> {
    use crate::hardware::CudaBuild;
    let cuda = match crate::trainer_cuda_build() {
        Some(CudaBuild::Cuda12) => "cuda12",
        Some(CudaBuild::Cuda13) => "cuda13",
        None => anyhow::bail!("No compatible CUDA build for this trainer."),
    };
    let platform = format!("{}-{}-{cuda}", std::env::consts::OS, std::env::consts::ARCH);
    let pin = schema.runtime.as_ref().and_then(|runtime| runtime.assets.get(&platform))
        .context("No signed trainer package for this platform and CUDA build.")?;
    let asset = crate::components::asset(&pin.id)?;
    let sha256 = validate_package(schema, asset, pin)?;
    Ok((crate::downloads::DownloadAsset::pinned(asset, sha256), sha256))
}

fn validate_package(schema: &Schema, asset: &crate::downloads::Asset, pin: &Package) -> Result<&'static str> {
    let generation = pin.sha256.get(..12).context("Invalid trainer package digest.")?;
    let expected_folder = format!("training-{}-{generation}", schema.trainer_id);
    let marker = if cfg!(windows) { "music-train.exe" } else { "music-train" };
    ensure!(asset.kind == crate::downloads::AssetKind::Runtime && asset.marker == marker && asset.pick.is_empty()
        && asset.unzip_into == Some(expected_folder.as_str()), "Invalid layout for the signed trainer package.");
    let actual = crate::components::asset_pin(asset.url)
        .filter(|actual| actual.sha256 == pin.sha256 && actual.bytes == asset.bytes)
        .context("The trainer package does not match its signed recipe pin.")?;
    Ok(actual.sha256)
}

pub(super) fn supports_abi(body: &[u8], expected_version: &str) -> bool {
    if body.len() > 4096 { return false; }
    serde_json::from_slice::<Value>(body).is_ok_and(|info|
        info["schema"] == 1 && info["abi"] == ABI && info["version"] == expected_version)
}

pub(super) fn stage_settings(stage: &super::yue_train::TrainingStage, trainer: Option<&super::TrainerIdentity>, recipe: &Recipe) -> Result<Option<String>> {
    if stage.id != "train" || stage.args.first().is_none_or(|arg| arg.as_os_str() != "yue2-joint-train")
        || !trainer.is_some_and(|identity| identity.generation.is_some() && super::is_catalogue_trainer(Some(&identity.id)))
    {
        return Ok(None);
    }
    recipe.extension.as_ref().map(serde_json::to_string).transpose().map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn schema() -> Value {
        json!({
            "schema": 1, "id":"joint-extras", "trainer_id":"catalogue-joint", "trainer_version":"feature-123",
            "runtime": {
                "abi":ABI, "optimizer_format":super::super::YUE2_STATE_FORMAT,
                "weights_revision":super::super::yue_train::WEIGHTS_REVISION,
                "assets":{"windows-x86_64-cuda13":{"id":"trainer-generation-123", "sha256":"7".repeat(64)}}
            },
            "fields":[
                {"key":"planner_beta", "kind":"number", "label":{"en":"Planner beta"}, "default":0.25, "min":0, "max":1, "step":0.05},
                {"key":"position_mode", "kind":"choice", "label":{"en":"Position mode"}, "default":"learned", "choices":["fixed","learned"]},
                {"key":"capture_stats", "kind":"toggle", "label":{"en":"Capture statistics"}, "default":true},
                {"key":"clip_layers", "kind":"integer", "label":{"en":"Clip layers"}, "default":2, "min":0, "max":4}
            ]
        })
    }

    #[test]
    fn accepts_slovenian_field_labels_hints_and_preset_labels() {
        let mut definition = schema();
        definition["fields"][2]["hint"] = json!({"en":"Record statistics during training"});
        definition["presets"] = json!([{
            "id":"lr", "label":{"en":"Slow learning"}, "values":{"learning_rate":0.00001}
        }]);
        assert!(valid_catalogue(&json!([definition])));
        assert_eq!(parse(json!([definition])).len(), 1);

        definition["fields"][2]["label"]["sl"] = json!("Beleži statistiko");
        definition["fields"][2]["hint"]["sl"] = json!("Beleži statistiko med učenjem");
        definition["presets"][0]["label"]["sl"] = json!("Počasno učenje");
        assert!(valid_catalogue(&json!([definition])));
        let parsed = parse(json!([definition])).pop().unwrap();
        assert_eq!(parsed.fields[2].label["sl"], "Beleži statistiko");
        assert_eq!(parsed.fields[2].hint["sl"], "Beleži statistiko med učenjem");
        assert_eq!(parsed.presets[0].label["sl"], "Počasno učenje");

        for (path, invalid) in [
            ("/fields/2/label", json!({"sl":"Beleži statistiko"})),
            ("/presets/0/label", json!({"sl":"Počasno učenje"})),
            ("/fields/2/hint", json!({"xx":"Unknown"})),
            ("/fields/2/label/sl", json!("")),
            ("/fields/2/hint/sl", json!("Beleži\nstatistiko")),
        ] {
            let mut rejected = definition.clone();
            *rejected.pointer_mut(path).unwrap() = invalid;
            assert!(!valid_catalogue(&json!([rejected])), "accepted {path}");
            assert!(parse(json!([rejected])).is_empty(), "parsed {path}");
        }
    }

    #[test]
    fn signed_training_schema_validates_types_and_only_passes_settings_to_the_joint_stage() {
        let schema = parse(json!([schema()])).pop().unwrap();
        let mut payload = schema.validate_extension(None).unwrap().unwrap();
        assert_eq!(payload.values["planner_beta"], 0.25);
        payload.values.insert("planner_beta".into(), json!(0.75));
        payload.values.insert("capture_stats".into(), json!(false));
        assert_eq!(schema.validate_extension(Some(&payload)).unwrap().unwrap(), payload);

        let mut recipe: Recipe = serde_json::from_value(json!({"preset":"tuned", "seed":19, "extension":payload})).unwrap();
        assert_eq!(recipe.seed, 19);
        let saved: Recipe = serde_json::from_value(serde_json::to_value(&recipe).unwrap()).unwrap();
        assert_eq!(saved, recipe);
        let mut identity = super::super::catalogue_identity(&schema, &"7".repeat(64));
        let joint = super::super::yue_train::TrainingStage { id:"train", args:vec!["yue2-joint-train".into()] };
        let prepare = super::super::yue_train::TrainingStage { id:"prepare", args:vec!["prepare".into()] };
        let encoded = stage_settings(&joint, Some(&identity), &recipe).unwrap().unwrap();
        assert_eq!(serde_json::from_str::<Extension>(&encoded).unwrap(), payload);
        assert!(stage_settings(&prepare, Some(&identity), &recipe).unwrap().is_none());

        identity.id = super::super::BUILTIN_TRAINER.into();
        identity.generation = None;
        assert!(super::super::resolve_recipe_extension(&mut recipe, &identity, false).is_err());
        assert!(stage_settings(&joint, Some(&identity), &recipe).unwrap().is_none());
        let mut legacy: Recipe = serde_json::from_value(json!({"seed":19})).unwrap();
        assert!(super::super::resolve_recipe_extension(&mut legacy, &identity, false).is_ok());
        assert!(serde_json::to_value(legacy).unwrap().get("extension").is_none());
    }

    #[test]
    fn rejects_script_options_invalid_values_and_stale_schema() {
        let definition = schema();
        assert!(valid_catalogue(&json!([definition])));
        let schema = parse(json!([definition])).pop().unwrap();
        let valid = schema.validate_extension(None).unwrap().unwrap();
        for (key, invalid) in [
            ("planner_beta", json!(1.5)), ("planner_beta", json!("0.5")), ("capture_stats", json!(0)),
            ("position_mode", json!("--output")), ("clip_layers", json!(2.5)), ("--script", json!("arbitrary")),
        ] {
            let mut payload = valid.clone();
            payload.values.insert(key.into(), invalid);
            assert!(schema.validate_extension(Some(&payload)).is_err(), "accepted {key}");
        }
        let mut payload = valid.clone();
        payload.revision = "previous".into();
        assert!(schema.validate_extension(Some(&payload)).is_err());

        let mut command = definition.clone();
        command["fields"][0]["args"] = json!(["--output", "elsewhere"]);
        assert!(!valid_catalogue(&json!([command])));
        assert!(!valid_catalogue(&json!([definition, definition])));
        let no_abi = { let mut value = definition; value.as_object_mut().unwrap().remove("runtime"); value };
        assert!(!valid_catalogue(&json!([no_abi])));
    }

    #[test]
    fn builtins_accept_known_presets_but_not_extension_fields_and_probe_requires_exact_abi() {
        let mut built_in = json!({"schema":1, "id":"presets", "trainer_id":super::super::BUILTIN_TRAINER,
            "trainer_version":"legacy123", "presets":[{"id":"lr", "label":{"en":"Slow learning"}, "values":{"learning_rate":0.00001}}]});
        assert!(valid_catalogue(&json!([built_in])));
        let schema = parse(json!([built_in])).pop().unwrap();
        assert!(schema.validate_extension(None).unwrap().is_none());
        built_in["presets"][0]["values"]["untrusted"] = json!("anything");
        assert!(!valid_catalogue(&json!([built_in])));

        let answer = serde_json::to_vec(&json!({"schema":1, "abi":ABI, "version":"feature-123"})).unwrap();
        assert!(supports_abi(&answer, "feature-123"));
        assert!(!supports_abi(&answer, "feature-124"));
        assert!(!supports_abi(b"existing trainer help", "feature-123"));
    }
}
