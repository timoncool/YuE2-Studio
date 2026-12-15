//! A training checkpoint can be the exact GGUF already used for generation.
//! Only resolve catalogue names, never a path supplied by a training request.
//! Keep the model folder (including its relocation junction) live: re-check
//! the file on each listing, install and run, and verify its SHA before use.
use super::{ftw_model, Training, TrainingBaseIdentity};
#[cfg(test)]
use super::RUACH_FTW_BASE;
#[cfg(test)]
use crate::model_manager::FTW_MODEL;
use anyhow::{Context, Result, ensure};
use std::{collections::BTreeSet, path::{Path, PathBuf}};

pub(super) const PREFIX: &str = "gguf:";

pub(super) struct Gguf {
    pub(super) file: &'static str,
    pub(super) bytes: u64,
    pub(super) sha256: &'static str,
    pub(super) community: Option<&'static crate::community::Model>,
}

fn catalog() -> impl Iterator<Item = Gguf> {
    let stock = crate::model_manager::components().into_iter()
        .filter(|part| part.kind == "backbone" && part.filename.ends_with(".gguf"))
        .map(|part| Gguf { file: part.filename, bytes: part.bytes, sha256: part.sha256, community: None });
    let variants = crate::community::catalog().iter().flat_map(|model| {
        model.files.iter()
            .filter(|part| part.asset.relative_path.ends_with(".gguf") && matches!(part.quant, "Q6_K" | "Q8_0" | "BF16"))
            .map(move |part| Gguf {
                file: part.asset.relative_path, bytes: part.asset.bytes, sha256: part.sha256, community: Some(model),
            })
    });
    stock.chain(variants)
}

fn lookup(id: &str) -> Option<Gguf> {
    let file = id.strip_prefix(PREFIX)?;
    catalog().find(|part| part.file == file)
}

/// A manually copied or renamed ConvRot file has no catalogue id. Read
/// layer indices in exactly the two towers the joint trainer will load.
pub(super) fn custom_depth(header: &serde_json::Map<String, serde_json::Value>) -> Result<usize> {
    let layers = |tower: &str| -> BTreeSet<usize> {
        header.keys().filter_map(|key| {
            let (index, _) = key.strip_prefix(tower)?.split_once('.')?;
            index.parse().ok()
        }).collect()
    };
    let ar = layers("text_encoders.model.layers.");
    let nar = layers("model.diffusion_model.model.layers.");
    let depth = ar.len();
    ensure!(ar == nar && ar.iter().copied().eq(0..depth),
        "The custom YuE2 base has missing or unequal AR and NAR layers.");
    ensure!(matches!(depth, 28 | 38), "The custom YuE2 base needs 28 or 38 layers in both towers.");
    Ok(depth)
}

pub(super) fn custom_file_depth(file: &Path) -> Result<usize> {
    let header = crate::adapters::local_header(file).context("read the custom ConvRot header")?;
    let meta = header.get("__metadata__");
    ensure!(meta.and_then(|value| value.get("yue2_format")).and_then(serde_json::Value::as_str) == Some("1")
        && meta.and_then(|value| value.get("quantization")).and_then(serde_json::Value::as_str) == Some("convrot_int8")
        && header.contains_key("model.diffusion_model.llm2vae.weight_scale"),
        "the custom training base must be a YuE2 INT8 ConvRot Safetensors");
    custom_depth(&header)
}

pub(super) fn check_custom_pair(depth: usize, sha: &str) -> Result<()> {
    if let Some(base) = catalog().find(|part| part.sha256 == sha) {
        let layers = if base.community.is_some_and(|model| crate::model_manager::is_ftw(model.id)) { 38 } else { 28 };
        ensure!(depth == layers, "The selected generation GGUF has {layers} layers but the custom training base has {depth}.");
    }
    Ok(())
}

impl Gguf {
    fn installed_path(&self, studio: &Training) -> Option<PathBuf> {
        let root = &studio.generation_models;
        let path = if self.community.is_some() { root.join("own").join(self.file) } else { root.join(self.file) };
        std::fs::metadata(&path).is_ok_and(|info| info.is_file() && info.len() == self.bytes).then_some(path)
    }
}

impl Training {
    /// Resolve the saved decoder against the current models directory, not
    /// today's active song preset. Empty means no decoder was used; None
    /// preserves the previous selection path for runs without a known pin.
    pub(crate) fn resume_companion(&self, saved: &TrainingBaseIdentity) -> Option<PathBuf> {
        if !saved.needs_companion() {
            return Some(PathBuf::new());
        }
        crate::model_manager::components().into_iter()
            .find(|part| part.kind == "companion" && part.sha256 == saved.companion_sha256)
            .map(|part| self.generation_models.join(part.filename))
    }

    /// A community GGUF carries a complete tokenizer. It doesn't use the
    /// stock decoder, so the selected 3B generation set is not a prerequisite.
    /// For ConvRot prefer the same model's installed GGUF, if present.
    pub(crate) async fn standalone_tokenizer(&self, id: &str) -> Result<Option<PathBuf>> {
        if let Some(target) = ftw_model(id) {
            for part in catalog().filter(|part| part.community.is_some_and(|model| model.id == target)) {
                if let Some(path) = part.installed_path(self) {
                    let source = path.clone();
                    let sha = tokio::task::spawn_blocking(move || super::generation_model_sha(&source)).await??;
                    ensure!(sha == part.sha256, "The tokenizer {} differs from its published SHA-256.", part.file);
                    return Ok(Some(path));
                }
            }
        } else if id.starts_with(PREFIX) {
            // Here this exact file is also the checkpoint, hashed before use.
            let (path, part) = self.installed_gguf(id)?;
            return Ok(part.community.is_some().then_some(path));
        }
        Ok(None)
    }

    pub(super) fn installed_gguf_choices(&self) -> impl Iterator<Item = serde_json::Value> + '_ {
        catalog().filter_map(|part| {
            part.installed_path(self)?;
            Some(serde_json::json!({
                "id": format!("{PREFIX}{}", part.file),
                "label": format!("{} · GGUF", part.file.trim_end_matches(".gguf")),
                "bytes": part.bytes,
                "installed": true,
                "requires_native_bases": true,
                "note": part.community.map_or("", |model| model.license),
            }))
        })
    }

    pub(super) fn installed_gguf(&self, id: &str) -> Result<(PathBuf, Gguf)> {
        let part = lookup(id).context("Unknown YuE2 training GGUF")?;
        let path = part.installed_path(self)
            .with_context(|| format!("Install {} in Models before training.", part.file))?;
        Ok((path, part))
    }
}

/// A render can use another quantisation of the same model. Continuing a
/// run is stricter: resolve_training_base checks the original file's hash.
impl TrainingBaseIdentity {
    pub(crate) fn needs_companion(&self) -> bool {
        !self.companion_sha256.is_empty()
    }

    pub(crate) fn matches_render(&self, backbone: &str, companion: &str) -> bool {
        let no_companion = !self.needs_companion()
            && (ftw_model(&self.id).is_some() || self.own_backbone_sha256.is_some() || lookup(&self.id).is_some_and(|base| base.community.is_some()));
        self.matching_backbone(backbone) && (no_companion || self.companion_sha256 == companion)
    }

    pub(super) fn matches_native_family(&self, sha: &str) -> bool {
        let family = if let Some(target) = ftw_model(&self.id) {
            crate::community::catalog().iter().find(|model| model.id == target)
        } else {
            let Some(base) = lookup(&self.id) else { return false };
            if base.sha256 != self.checkpoint_sha256 { return false }
            if base.community.is_none() {
                return crate::model_manager::stock_backbone_sha(sha);
            }
            base.community
        };
        family.is_some_and(|model| model.files.iter().any(|file| file.sha256 == sha))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::training::{STOCK_BASE, TrainerIdentity};

    #[test]
    fn ftw_revisions_do_not_share_checkpoints_or_render_files() {
        let first = crate::community::file(FTW_MODEL, Some("BF16"), 24.0).unwrap();
        let second = crate::community::file(crate::model_manager::FTW_V2_MODEL, Some("BF16"), 24.0).unwrap();
        assert_ne!(first.asset.relative_path, second.asset.relative_path);
        assert_ne!(first.sha256, second.sha256);
        let trained = identity(crate::training::RUACH_FTW_V2_BASE, "v2");
        assert!(trained.matches_render(second.sha256, ""));
        assert!(!trained.matches_render(first.sha256, ""));
        assert!(!identity(RUACH_FTW_BASE, "v1").matches_render(second.sha256, ""));
    }

    fn identity(id: &str, sha: &str) -> TrainingBaseIdentity {
        TrainingBaseIdentity {
            id: id.into(), checkpoint_sha256: sha.into(), companion_sha256: String::new(), own_backbone_sha256: None,
        }
    }

    fn legacy() -> TrainerIdentity {
        TrainerIdentity {
            id: "legacy".into(), version: "a67f6cba".into(), generation: None,
            optimizer_format: "yue2-joint-state-v1".into(), weights_revision: "old".into(),
        }
    }

    fn convrot_header(ar: usize, nar: usize) -> serde_json::Map<String, serde_json::Value> {
        let mut header = serde_json::json!({
            "__metadata__": {"quantization": "convrot_int8", "yue2_format": "1"},
            "model.diffusion_model.llm2vae.weight_scale": {},
        }).as_object().unwrap().clone();
        for (tower, layers) in [("text_encoders.model.layers", ar), ("model.diffusion_model.model.layers", nar)] {
            for layer in 0..layers {
                header.insert(format!("{tower}.{layer}.self_attn.qkv_proj.weight"), serde_json::json!({}));
            }
        }
        header
    }

    #[test]
    fn custom_convrot_depth_matches_both_towers_and_the_selected_generation_gguf() {
        assert!(custom_depth(&convrot_header(38, 0)).is_err());
        let header = convrot_header(38, 38);
        let depth = custom_depth(&header).unwrap();
        assert_eq!(depth, 38);
        let ftw = crate::community::file(FTW_MODEL, Some("Q6_K"), 0.0).unwrap();
        let old = crate::community::file("rs-tw-2.0x0.75", Some("Q8_0"), 0.0).unwrap();
        assert!(check_custom_pair(depth, ftw.sha256).is_ok());
        assert!(check_custom_pair(depth, old.sha256).is_err());
        assert!(check_custom_pair(28, ftw.sha256).is_err());
        assert!(check_custom_pair(28, old.sha256).is_ok());
    }

    #[tokio::test]
    async fn custom_base_choices_use_both_towers_not_the_file_length() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), "yue2");
        let own = training.own_bases_directory();
        let write = |name: &str, mut header: Vec<u8>| {
            header.resize(8192, b' ');
            let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
            bytes.extend(header);
            bytes.push(42);
            std::fs::write(own.join(name), bytes).unwrap();
        };
        let mut incomplete = convrot_header(38, 38);
        incomplete.remove("text_encoders.model.layers.17.self_attn.qkv_proj.weight");
        incomplete.remove("model.diffusion_model.model.layers.17.self_attn.qkv_proj.weight");
        for (name, header) in [
            ("small.safetensors", convrot_header(28, 28)),
            ("large.safetensors", convrot_header(38, 38)),
            ("unequal.safetensors", convrot_header(28, 38)),
            ("incomplete.safetensors", incomplete),
        ] {
            write(name, serde_json::to_vec(&header).unwrap());
        }
        write("damaged.safetensors", b"{invalid".to_vec());
        let choices = training.base_choices();
        let choice = |id: &str| choices.iter().find(|entry| entry["id"].as_str() == Some(id));
        let small = choice("own:small.safetensors").unwrap();
        let large = choice("own:large.safetensors").unwrap();
        assert_eq!(small["bytes"], large["bytes"]);
        assert_eq!(small["requires_native_bases"], false);
        assert_eq!(large["requires_native_bases"], true);
        assert!(choice(STOCK_BASE).is_some());
        for id in ["own:damaged.safetensors", "own:unequal.safetensors", "own:incomplete.safetensors"] {
            assert!(choice(id).is_none());
            assert!(training.validate_base_install(id).is_err());
        }
        assert!(training.validate_base_install("own:small.safetensors").is_ok());
        let err = training.resolve_training_base(Some("own:large.safetensors"), None, root.path(), None, &legacy()).await.unwrap_err();
        assert!(err.to_string().contains("variable-depth trainer"));
    }

    #[test]
    fn ftw_training_covers_the_three_published_quants_but_not_a_3b_model() {
        let int8 = Training::training_base_asset(RUACH_FTW_BASE).unwrap();
        assert_eq!(int8.relative_path, "models/yue2_rs_ftw_4.6b_int8_convrot.safetensors");
        assert_eq!(int8.bytes, 4_969_432_504);
        let sha = crate::pin_sha::sha256(int8.url).unwrap();
        assert_eq!(sha, "32c533641b167e07fea60d5c7a78db996d68a37d4cf7e34d08d1927bf9d3b089");
        let convrot = identity(RUACH_FTW_BASE, sha);
        let tw = crate::community::file("rs-tw-2.0x0.75", Some("Q8_0"), 0.0).unwrap();
        assert!(!convrot.matches_render(tw.sha256, "stock-decoder"));
        for quant in ["Q6_K", "Q8_0", "BF16"] {
            let file = crate::community::file(FTW_MODEL, Some(quant), 0.0).unwrap();
            let id = format!("{PREFIX}YuE2-RS-FTW-4.6B-{quant}.gguf");
            let base = lookup(&id).unwrap();
            assert_eq!(base.sha256, file.sha256);
            assert_eq!(base.bytes, file.asset.bytes);
            assert!(convrot.matches_render(file.sha256, "stock-decoder"));
            let native = identity(&id, file.sha256);
            for other in &base.community.unwrap().files {
                assert!(native.matches_render(other.sha256, "stock-decoder"));
            }
            assert!(!native.matches_render(tw.sha256, "stock-decoder"));
            assert!(!identity(&id, tw.sha256).matches_render(file.sha256, "stock-decoder"));
        }
    }

    #[test]
    fn stock_gguf_keeps_the_decoder_and_does_not_match_ftw() {
        let base = catalog().find(|base| base.community.is_none()).unwrap();
        let mut stamp = identity(&format!("{PREFIX}{}", base.file), base.sha256);
        stamp.companion_sha256 = "stock-decoder".into();
        assert!(stamp.matches_render(base.sha256, "stock-decoder"));
        assert!(!stamp.matches_render(base.sha256, "other-decoder"));
        let other = crate::community::file(FTW_MODEL, Some("Q8_0"), 0.0).unwrap();
        assert!(!stamp.matches_render(other.sha256, "stock-decoder"));
    }

    #[tokio::test]
    async fn generation_files_are_resolved_in_place_and_rechecked_after_refresh() {
        let root = tempfile::tempdir().unwrap();
        let models = root.path().join("Модели");
        let training = Training::new(root.path(), "yue2").with_generation_models(models.clone());
        let mut base = lookup("gguf:YuE2-RS-FTW-4.6B-Q6_K.gguf").unwrap();
        std::fs::create_dir_all(models.join("own")).unwrap();
        let file = models.join("own").join(base.file);
        std::fs::write(&file, b"GGUF").unwrap();
        assert!(base.installed_path(&training).is_none(), "incomplete file");
        assert!(training.standalone_tokenizer(STOCK_BASE).await.unwrap().is_none());
        assert!(training.standalone_tokenizer(RUACH_FTW_BASE).await.unwrap().is_none());
        assert!(training.standalone_tokenizer("gguf:YuE2-RS-FTW-4.6B-Q6_K.gguf").await.is_err());
        assert!(training.validate_base_install("gguf:../out.gguf").is_err());
        assert!(training.validate_base_install("gguf:YuE2-RS-FTW-4.6B-Q6_K.gguf").is_err());
        base.bytes = 4;
        assert_eq!(base.installed_path(&training).unwrap(), file);
        let moved = root.path().join("Перенесены");
        std::fs::rename(&models, &moved).unwrap();
        assert!(base.installed_path(&training).is_none());
        let training = training.with_generation_models(moved.clone());
        assert_eq!(base.installed_path(&training).unwrap(), moved.join("own").join(base.file));
        let decoder = crate::model_manager::components().into_iter().find(|part| part.kind == "companion").unwrap();
        let mut saved = identity(STOCK_BASE, "checkpoint");
        saved.companion_sha256 = decoder.sha256.into();
        assert_eq!(training.resume_companion(&saved).unwrap(), moved.join(decoder.filename));
        let ftw = identity("gguf:YuE2-RS-FTW-4.6B-Q6_K.gguf", base.sha256);
        assert_eq!(training.resume_companion(&ftw).unwrap(), PathBuf::new());
    }

    #[tokio::test]
    async fn resume_uses_the_saved_base_not_the_current_choice_and_rejects_changed_bytes() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), "yue2");
        let checkpoint = training.own_bases_directory().join("private.safetensors");
        let paired = root.path().join("paired.gguf");
        let decoder = root.path().join("companion.safetensors");
        let other = root.path().join("other");
        // Only metadata and checksums are read here; the trainer is never started.
        let header = serde_json::to_vec(&convrot_header(28, 28)).unwrap();
        let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
        bytes.extend(header);
        bytes.push(42);
        std::fs::write(&checkpoint, &bytes).unwrap();
        std::fs::write(&paired, b"paired").unwrap();
        std::fs::write(&decoder, b"decoder").unwrap();
        std::fs::write(&other, b"unrelated").unwrap();
        let trainer = legacy();
        let (_, saved) = training.resolve_training_base(Some("own:private.safetensors"), None, &decoder, Some(&paired), &trainer).await.unwrap();
        let (path, identity) = training.resolve_training_base(Some(STOCK_BASE), Some(&saved), &decoder, Some(&other), &trainer).await.unwrap();
        assert_eq!(path, checkpoint);
        assert_eq!(identity, saved);
        assert!(training.resolve_training_base(None, Some(&saved), &other, None, &trainer).await.is_err());
        *bytes.last_mut().unwrap() = 43;
        std::fs::write(&checkpoint, bytes).unwrap();
        assert!(training.resolve_training_base(None, Some(&saved), &decoder, None, &trainer).await.is_err());
    }

    #[tokio::test]
    async fn unavailable_saved_trainer_cannot_be_replaced_by_the_current_selection() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), "yue2");
        let saved = TrainerIdentity {
            id: "retired-test-trainer".into(),
            weights_revision: music_engine::yue_train::WEIGHTS_REVISION.into(),
            optimizer_format: crate::training::YUE2_STATE_FORMAT.into(),
            ..legacy()
        };
        let result = training.select_trainer(Some(crate::training::BUILTIN_TRAINER), Some(&saved), true).await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn legacy_trainer_refuses_native_bases_before_reading_weights() {
        let root = tempfile::tempdir().unwrap();
        let training = Training::new(root.path(), "yue2");
        let legacy = legacy();
        for id in [RUACH_FTW_BASE, "gguf:YuE2-RS-FTW-4.6B-BF16.gguf", "gguf:YuE2-RS-FTW-4.6B-Q6_K.gguf"] {
            let err = training.resolve_training_base(Some(id), None, root.path(), None, &legacy).await.unwrap_err();
            assert!(err.to_string().contains("trainer with native GGUF"));
            let saved = identity(id, "saved");
            let err = training.resolve_training_base(Some(STOCK_BASE), Some(&saved), root.path(), None, &legacy).await.unwrap_err();
            assert!(err.to_string().contains("trainer with native GGUF"));
        }
    }
}
