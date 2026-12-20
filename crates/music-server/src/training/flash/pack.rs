use super::{Target, Training};
use crate::{
    components::{self, ModelSets},
    downloads::{Asset, AssetKind, Downloader},
    hardware::CudaBuild,
    install_record,
    training::TrainerIdentity,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::{
    env::consts::{ARCH, EXE_SUFFIX, OS},
    fs,
    path::{Path, PathBuf},
};

pub(in crate::training) const TRAINER_ID: &str = "flash-tools-v1";
const MERT: &str = "yue2-semantic-tokenizer";
const HEAD: &str = "flash-token-head-f16";
const ENCODER: &str = "flash-latent-encoder-ms2-f16";

const COMMON: &[(&str, &str)] = &[
    (MERT, "models/yue2-tok-f16.gguf"),
    (HEAD, "models/flash-training/flash-token-head-f16.gguf"),
    ("flash-training-license", "models/flash-training/LICENSE"),
    ("flash-training-notice", "models/flash-training/NOTICE"),
];
const MS2: &[(&str, &str)] = &[
    (ENCODER, "models/flash-training/flash-latent-encoder-ms2-f16.gguf"),
    ("flash-ms2-encoder-notice", "models/flash-training/flash-ms2-encoder-NOTICE"),
];

pub(super) struct Resolved {
    pub(super) trainer: PathBuf,
    pub(super) identity: TrainerIdentity,
    pub(super) mert: PathBuf,
    pub(super) head: PathBuf,
    pub(super) encoder: Option<PathBuf>,
}

pub(super) fn resolve(training: &Training, target: Target) -> Result<Resolved> {
    Catalogue::current()?.resolve(training.downloader(), target)
}

pub(super) struct Catalogue {
    sets: ModelSets,
    runtime: &'static Asset,
    generation: &'static str,
}

fn runtime_id(os: &str, arch: &str, cuda: Option<CudaBuild>, local: bool) -> Result<String> {
    ensure!(!local, "Flash recording tools cannot use YUE_TRAIN_BIN");
    ensure!(
        matches!(os, "windows" | "linux") && arch == "x86_64",
        "Unsupported Flash recording platform"
    );
    let build = cuda.context("Flash recording tools require CUDA")?;
    Ok(format!("{TRAINER_ID}-{os}-{arch}-{}", build.folder()))
}

fn pinned_sha(asset: &Asset) -> Result<&'static str> {
    let pin = components::asset_pin(asset.url)
        .with_context(|| format!("Missing Flash pin for {}", asset.id))?;
    ensure!(
        asset.url.starts_with("https://")
            && reqwest::Url::parse(asset.url).is_ok_and(|url| url.has_host())
            && pin.bytes > 0
            && pin.bytes == asset.bytes
            && pin.sha256.len() == 64
            && pin.sha256.bytes().all(|b| b.is_ascii_hexdigit()),
        "Invalid Flash pin for {}",
        asset.id
    );
    Ok(pin.sha256)
}

pub(super) fn verified(downloader: &Downloader, asset: &Asset) -> bool {
    if asset.kind == AssetKind::Runtime {
        return downloader.flash_tools_ready(asset).unwrap_or(false);
    }
    if !downloader.is_verified_install(asset) {
        return false;
    }
    let Ok(sha) = pinned_sha(asset) else { return false };
    let Some(record) = install_record::read(&downloader.record_of(asset)) else { return false };
    let path = downloader.path_of(asset);
    record.url == asset.url
        && record.sha256 == sha
        && matches!(record.files.as_slice(), [file]
            if file.path == asset.relative_path && file.size == asset.bytes)
        && fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() == asset.bytes)
        && install_record::sha256_of(&path).is_ok_and(|actual| actual == sha)
}

impl Catalogue {
    pub(super) fn current() -> Result<Self> {
        let id = runtime_id(
            OS,
            ARCH,
            crate::trainer_cuda_build(),
            std::env::var_os("YUE_TRAIN_BIN").is_some(),
        )?;
        Self::new(components::model_sets("hotstep")?, &id)
    }

    fn new(sets: ModelSets, id: &str) -> Result<Self> {
        let runtime = sets.asset(id)?;
        let generation = pinned_sha(runtime)?;
        let folder = format!("flash-training-{}", &generation[..12]);
        let contents = components::asset_contents(runtime.url).context("Missing Flash tool contents")?;
        let companion = format!("flash-corpus{EXE_SUFFIX}");
        ensure!(
            runtime.kind == AssetKind::Runtime
                && runtime.pick.is_empty()
                && runtime.marker == format!("music-train{EXE_SUFFIX}")
                && contents.iter().any(|&(name, _)| name == runtime.marker)
                && contents.iter().any(|&(name, _)| name == companion)
                && runtime.unzip_into == Some(folder.as_str())
                && !runtime.relative_path.is_empty()
                && !runtime.relative_path.ends_with(['.', ' '])
                && !runtime.relative_path.contains(['/', '\\', ':', '\0']),
            "Incompatible Flash recording runtime {id} in catalogue {}",
            sets.sequence()
        );
        Ok(Self { sets, runtime, generation })
    }

    fn assets(&self, target: Target) -> Result<Vec<&'static Asset>> {
        let mut assets = vec![self.runtime];
        let extra = if target == Target::Dit { MS2 } else { &[] };
        for &(id, path) in COMMON.iter().chain(extra) {
            let asset = self.sets.asset(id)?;
            pinned_sha(asset)?;
            ensure!(
                asset.kind == AssetKind::Model
                    && asset.relative_path == path
                    && asset.pick.is_empty()
                    && asset.marker.is_empty()
                    && asset.unzip_into.is_none(),
                "Incompatible Flash training resource {id}"
            );
            assets.push(asset);
        }
        Ok(assets)
    }

    pub(super) fn install_assets(
        &self,
        downloader: &Downloader,
        target: Target,
    ) -> Result<Vec<&'static Asset>> {
        let record = downloader.record_of(self.runtime);
        if record.try_exists()? {
            let installed = install_record::read(&record).context("Invalid Flash install record")?;
            ensure!(installed.sha256 == self.generation, "Flash archive path reused across generations");
        }
        let dir = downloader.picked_into(self.runtime);
        if dir.try_exists()? {
            ensure!(fs::symlink_metadata(dir)?.is_dir(), "Invalid Flash runtime directory");
        }
        self.assets(target)
    }

    pub(super) fn recordings(&self, downloader: &Downloader) -> Map<String, Value> {
        let mut recordings = Map::new();
        let mut checked = std::collections::HashMap::new();
        for (key, target) in [("lm", Target::Lm), ("dit", Target::Dit)] {
            let Ok(assets) = self.assets(target) else { continue };
            let missing = assets.into_iter()
                .filter(|asset| !*checked.entry(asset.id).or_insert_with(|| verified(downloader, asset)))
                .try_fold(0u64, |total, asset| total.checked_add(asset.bytes));
            if let Some(bytes) = missing {
                recordings.insert(key.into(), json!({"ready": bytes == 0, "missing_bytes": bytes}));
            }
        }
        recordings
    }

    fn identity(&self) -> TrainerIdentity {
        TrainerIdentity {
            id: TRAINER_ID.into(),
            version: "1".into(),
            generation: Some(self.generation.into()),
            optimizer_format: "flash-state-v1".into(),
            weights_revision: "ace-music-flash-v1".into(),
        }
    }

    fn trainer(&self, downloader: &Downloader) -> PathBuf {
        downloader.picked_into(self.runtime).join(self.runtime.marker)
    }

    pub(super) fn verify_generation(
        &self,
        downloader: &Downloader,
        trainer: &Path,
        identity: &TrainerIdentity,
    ) -> Result<()> {
        let expected = self.identity();
        ensure!(
            trainer == self.trainer(downloader)
                && identity.id == expected.id
                && identity.version == expected.version
                && identity.generation == expected.generation
                && identity.optimizer_format == expected.optimizer_format
                && identity.weights_revision == expected.weights_revision
                && verified(downloader, self.runtime),
            "Flash trainer generation changed or is no longer installed"
        );
        Ok(())
    }

    fn resolve(&self, downloader: &Downloader, target: Target) -> Result<Resolved> {
        for asset in self.assets(target)? {
            ensure!(verified(downloader, asset), "Install the verified Flash component {}", asset.id);
        }
        Ok(Resolved {
            trainer: self.trainer(downloader),
            identity: self.identity(),
            mert: downloader.path_of(self.sets.asset(MERT)?),
            head: downloader.path_of(self.sets.asset(HEAD)?),
            encoder: match target {
                Target::Lm => None,
                Target::Dit => Some(downloader.path_of(self.sets.asset(ENCODER)?)),
            },
        })
    }
}

#[cfg(all(test, target_arch = "x86_64", any(windows, target_os = "linux")))]
mod tests {
    use super::*;
    use super::super::corpus_program;
    use crate::downloads::DownloadAsset;
    use sha2::{Digest, Sha256};
    use std::io::{Cursor, Write};

    const ID: &str = if cfg!(windows) {
        "flash-tools-v1-windows-x86_64-cuda12"
    } else {
        "flash-tools-v1-linux-x86_64-cuda12"
    };

    fn fixture() -> Result<(tempfile::TempDir, Downloader)> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("training");
        fs::create_dir(&root)?;
        let downloader = Downloader::with_runtimes(root, crate::training::tools_root(temp.path()));
        Ok((temp, downloader))
    }

    fn digest(bytes: &[u8]) -> String {
        Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    fn payload(id: &str) -> &'static [u8] {
        if id == MERT { b"m" } else { b"x" }
    }

    fn files(digit: &str) -> Value {
        let sha = digit.repeat(64);
        let folder = format!("flash-training-{}", &sha[..12]);
        let mut files = json!({});
        files[ID] = json!({
            "label": "Flash trainer", "kind": "runtime", "bytes": 10,
            "url": "https://example.invalid/flash.zip", "sha256": sha,
            "path": format!("{folder}.zip"), "unzip_into": folder,
            "marker": format!("music-train{EXE_SUFFIX}"),
            "contents": {
                (format!("music-train{EXE_SUFFIX}")): digest(b"x"),
                (format!("flash-corpus{EXE_SUFFIX}")): digest(b"x")
            }
        });
        for &(id, path) in COMMON.iter().chain(MS2) {
            files[id] = json!({
                "label": id, "kind": "model", "bytes": 1,
                "url": format!("https://example.invalid/{id}"),
                "sha256": digest(payload(id)), "path": path
            });
        }
        files
    }

    fn catalogue(files: Value) -> Result<Catalogue> {
        let sets = ModelSets::fixture("hotstep", json!({"files": files, "sets": {"hotstep": []}}));
        Catalogue::new(sets, ID)
    }

    fn receipt(downloader: &Downloader, asset: &Asset, paths: &[PathBuf]) -> Result<()> {
        install_record::write(
            &downloader.record_of(asset), asset.url, pinned_sha(asset)?, paths, downloader.root(),
        )
    }

    fn install(downloader: &Downloader, asset: &Asset) -> Result<()> {
        let paths = if asset.kind == AssetKind::Runtime {
            let trainer = downloader.picked_into(asset).join(asset.marker);
            vec![corpus_program(&trainer), trainer]
        } else {
            vec![downloader.path_of(asset)]
        };
        for path in &paths {
            fs::create_dir_all(path.parent().unwrap())?;
            fs::write(path, payload(asset.id))?;
            #[cfg(unix)]
            if asset.kind == AssetKind::Runtime {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(path, fs::Permissions::from_mode(0o755))?;
            }
        }
        receipt(downloader, asset, &paths)
    }

    #[test]
    fn only_supported_builds_without_local_override_are_offered() -> Result<()> {
        let cuda = Some(CudaBuild::Cuda13);
        assert_eq!(runtime_id(OS, ARCH, Some(CudaBuild::Cuda12), false)?, ID);
        assert_eq!(runtime_id("windows", "x86_64", cuda, false)?, "flash-tools-v1-windows-x86_64-cuda13");
        assert_eq!(
            runtime_id("linux", "x86_64", Some(CudaBuild::Cuda12), false)?,
            "flash-tools-v1-linux-x86_64-cuda12"
        );
        assert!(runtime_id("windows", "x86_64", cuda, true).is_err());
        assert!(runtime_id("linux", "x86_64", None, false).is_err());
        assert!(runtime_id("linux", "aarch64", cuda, false).is_err());
        assert!(runtime_id("macos", "x86_64", cuda, false).is_err());
        Ok(())
    }

    #[test]
    fn targets_require_exact_resources_and_verified_installs() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let pack = catalogue(files("a"))?;
        let lm = pack.install_assets(&downloader, Target::Lm)?;
        let dit = pack.install_assets(&downloader, Target::Dit)?;
        assert_eq!(
            lm.iter().map(|asset| asset.id).collect::<Vec<_>>(),
            [ID, "yue2-semantic-tokenizer", "flash-token-head-f16",
                "flash-training-license", "flash-training-notice"]
        );
        assert_eq!(
            dit.iter().map(|asset| asset.id).collect::<Vec<_>>(),
            [ID, "yue2-semantic-tokenizer", "flash-token-head-f16",
                "flash-training-license", "flash-training-notice",
                "flash-latent-encoder-ms2-f16", "flash-ms2-encoder-notice"]
        );
        let bare = downloader.path_of(pack.sets.asset(HEAD)?);
        fs::create_dir_all(bare.parent().unwrap())?;
        fs::write(&bare, b"x")?;
        let status = pack.recordings(&downloader);
        assert_eq!(status["lm"], json!({"ready": false, "missing_bytes": 14}));
        assert_eq!(status["dit"], json!({"ready": false, "missing_bytes": 16}));
        for asset in lm {
            install(&downloader, asset)?;
        }
        let status = pack.recordings(&downloader);
        assert_eq!(status["lm"], json!({"ready": true, "missing_bytes": 0}));
        assert_eq!(status["dit"], json!({"ready": false, "missing_bytes": 2}));
        let resolved = pack.resolve(&downloader, Target::Lm)?;
        assert_eq!(resolved.head, bare);
        assert_eq!(resolved.mert, downloader.root().join("models/yue2-tok-f16.gguf"));
        assert!(resolved.encoder.is_none());
        install(&downloader, pack.sets.asset(ENCODER)?)?;
        assert!(pack.resolve(&downloader, Target::Dit).is_err());
        install(&downloader, pack.sets.asset("flash-ms2-encoder-notice")?)?;
        let dit = pack.resolve(&downloader, Target::Dit)?;
        assert_eq!(dit.encoder, Some(downloader.root().join("models/flash-training/flash-latent-encoder-ms2-f16.gguf")));
        Ok(())
    }

    #[test]
    fn foreign_head_receipt_cannot_authorize_replacing_mert() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let pack = catalogue(files("a"))?;
        for asset in pack.install_assets(&downloader, Target::Lm)? {
            install(&downloader, asset)?;
        }
        let tools = pack.resolve(&downloader, Target::Lm)?;
        let mert = pack.sets.asset(MERT)?;
        let head = pack.sets.asset(HEAD)?;
        let mert_sha = install_record::sha256_of(&tools.mert)?;
        let head_sha = install_record::sha256_of(&tools.head)?;
        let mert_receipt = fs::read(downloader.record_of(mert))?;
        receipt(&downloader, head, std::slice::from_ref(&tools.mert))?;
        let foreign = fs::read(downloader.record_of(head))?;
        assert!(downloader.is_verified_install(head));
        assert!(!verified(&downloader, head));
        assert!(pack.resolve(&downloader, Target::Lm).is_err());

        let assets = pack.install_assets(&downloader, Target::Lm)?;
        let Err(error) = downloader.queue_flash_set_with_id(crate::training::SCOPE.into(), assets, verified)
        else {
            anyhow::bail!("Foreign HEAD receipt was accepted into the Flash queue");
        };
        assert!(error.to_string().contains("foreign Flash model receipt"), "{error:#}");
        assert_eq!(install_record::sha256_of(&tools.mert)?, mert_sha);
        assert_eq!(install_record::sha256_of(&tools.head)?, head_sha);
        assert_eq!(fs::read(downloader.record_of(mert))?, mert_receipt);
        assert_eq!(fs::read(downloader.record_of(head))?, foreign);
        assert!(verified(&downloader, mert));
        assert!(!verified(&downloader, head));
        Ok(())
    }

    #[tokio::test]
    async fn mixed_queue_publishes_staged_tools_and_checks_local_models() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let mut table = files("a");
        let runtime = &mut table[ID];
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for name in runtime["contents"].as_object().unwrap().keys() {
            zip.start_file(name.as_str(), zip::write::SimpleFileOptions::default())?;
            zip.write_all(b"x")?;
        }
        let bytes = zip.finish()?.into_inner();
        let sha = digest(&bytes);
        let folder = format!("flash-training-{}", &sha[..12]);
        runtime["sha256"] = json!(sha);
        runtime["bytes"] = json!(bytes.len());
        runtime["path"] = json!(format!("{folder}.zip"));
        runtime["unzip_into"] = json!(folder);
        let pack = catalogue(table)?;
        let asset = pack.runtime;
        let staged = downloader.adapter_staging_path(
            DownloadAsset::adapter_catalogue(asset, Some(pinned_sha(asset)?)),
        );
        fs::create_dir_all(staged.parent().unwrap())?;
        fs::write(&staged, bytes)?;
        let assets = pack.install_assets(&downloader, Target::Dit)?;
        for model in assets.iter().filter(|asset| asset.kind == AssetKind::Model) {
            let path = downloader.path_of(model);
            fs::create_dir_all(path.parent().unwrap())?;
            fs::write(path, payload(model.id))?;
        }
        assert!(!downloader.picked_into(asset).exists());
        let (_, turn) = downloader.queue_flash_set_with_id(crate::training::SCOPE.into(), assets, verified)?;
        assert!(turn.await);
        let tools = pack.resolve(&downloader, Target::Dit)?;
        pack.verify_generation(&downloader, &tools.trainer, &tools.identity)?;
        assert_eq!(fs::read(corpus_program(&tools.trainer))?, b"x");
        assert_eq!(pack.recordings(&downloader)["dit"], json!({"ready": true, "missing_bytes": 0}));

        fs::write(tools.encoder.unwrap(), b"y")?;
        assert!(downloader.is_verified_install(pack.sets.asset(ENCODER)?));
        assert!(pack.resolve(&downloader, Target::Dit).is_err());
        let status = pack.recordings(&downloader);
        assert_eq!(status["lm"], json!({"ready": true, "missing_bytes": 0}));
        assert_eq!(status["dit"], json!({"ready": false, "missing_bytes": 1}));
        fs::write(&tools.head, b"y")?;
        assert!(downloader.is_verified_install(pack.sets.asset(HEAD)?));
        assert!(pack.resolve(&downloader, Target::Lm).is_err());
        Ok(())
    }

    #[test]
    fn shared_tools_require_both_exact_receipt_entries_but_allow_libraries() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let mut table = files("a");
        table[ID]["contents"]["backend.dll"] = json!(digest(b"x"));
        let pack = catalogue(table)?;
        for asset in pack.install_assets(&downloader, Target::Dit)? {
            install(&downloader, asset)?;
        }
        let trainer = pack.trainer(&downloader);
        let companion = corpus_program(&trainer);
        let library = trainer.with_file_name("backend.dll");
        fs::write(&library, b"x")?;
        for paths in [
            vec![trainer.clone()],
            vec![companion.clone()],
            vec![trainer.clone(), library.clone()],
            vec![trainer.clone(), companion.clone(), companion.clone()],
            vec![trainer.clone(), companion.clone(), trainer.clone()],
        ] {
            receipt(&downloader, pack.runtime, &paths)?;
            assert!(downloader.is_verified_install(pack.runtime));
            assert!(!verified(&downloader, pack.runtime));
            assert!(pack.resolve(&downloader, Target::Lm).is_err());
            assert!(pack.verify_generation(&downloader, &trainer, &pack.identity()).is_err());
        }
        receipt(&downloader, pack.runtime, &[trainer, companion, library])?;
        let ready = json!({"ready": true, "missing_bytes": 0});
        let status = pack.recordings(&downloader);
        assert_eq!(status["lm"], ready);
        assert_eq!(status["dit"], ready);
        let tools = pack.resolve(&downloader, Target::Dit)?;
        pack.verify_generation(&downloader, &tools.trainer, &tools.identity)?;

        fs::write(tools.trainer.with_file_name("backend.dll"), b"y")?;
        assert!(!verified(&downloader, pack.runtime));
        assert!(pack.verify_generation(&downloader, &tools.trainer, &tools.identity).is_err());
        Ok(())
    }

    #[test]
    fn empty_or_non_executable_programs_are_not_ready_even_with_matching_receipts() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let pack = catalogue(files("a"))?;
        let trainer = pack.trainer(&downloader);
        let paths = [corpus_program(&trainer), trainer];
        for program in &paths {
            install(&downloader, pack.runtime)?;
            assert!(verified(&downloader, pack.runtime));
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(program, fs::Permissions::from_mode(0o644))?;
                assert!(!verified(&downloader, pack.runtime));
                fs::set_permissions(program, fs::Permissions::from_mode(0o755))?;
            }
            fs::write(program, b"y")?;
            assert!(downloader.is_verified_install(pack.runtime));
            assert!(!verified(&downloader, pack.runtime));
            fs::write(program, b"")?;
            receipt(&downloader, pack.runtime, &paths)?;
            assert!(downloader.is_verified_install(pack.runtime));
            assert!(!verified(&downloader, pack.runtime));
        }
        Ok(())
    }

    #[test]
    fn generation_binds_both_executables_and_the_full_identity() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        let first = catalogue(files("a"))?;
        let second = catalogue(files("b"))?;
        for asset in first.install_assets(&downloader, Target::Lm)? {
            install(&downloader, asset)?;
        }
        let old = first.resolve(&downloader, Target::Lm)?;
        assert_eq!(old.identity.generation, Some("a".repeat(64)));
        assert!(second.resolve(&downloader, Target::Lm).is_err());
        install(&downloader, second.runtime)?;
        let new = second.resolve(&downloader, Target::Lm)?;
        assert_ne!(old.trainer.parent(), new.trainer.parent());
        assert_eq!(new.identity.generation, Some("b".repeat(64)));
        first.verify_generation(&downloader, &old.trainer, &old.identity)?;
        second.verify_generation(&downloader, &new.trainer, &new.identity)?;
        assert!(second.verify_generation(&downloader, &old.trainer, &new.identity).is_err());
        assert!(second.verify_generation(&downloader, &new.trainer, &old.identity).is_err());
        let mut wrong = new.identity.clone();
        wrong.optimizer_format = "other".into();
        assert!(second.verify_generation(&downloader, &new.trainer, &wrong).is_err());
        let mut reused = files("b");
        reused[ID]["path"] = json!(first.runtime.relative_path);
        assert!(catalogue(reused)?.install_assets(&downloader, Target::Lm).is_err());

        let companion = corpus_program(&new.trainer);
        fs::remove_file(&companion)?;
        assert!(second.verify_generation(&downloader, &new.trainer, &new.identity).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(corpus_program(&old.trainer), &companion)?;
            assert!(second.resolve(&downloader, Target::Lm).is_err());
            fs::remove_file(&companion)?;
        }
        install(&downloader, second.runtime)?;
        assert!(verified(&downloader, second.runtime));
        fs::rename(&new.trainer, new.trainer.with_file_name(format!("{}.bak", second.runtime.marker)))?;
        assert!(second.resolve(&downloader, Target::Lm).is_err());
        assert_eq!(second.recordings(&downloader)["lm"]["missing_bytes"], 10);
        Ok(())
    }

    #[test]
    fn incomplete_notices_and_ms2_only_hide_affected_targets() -> Result<()> {
        let (_temp, downloader) = fixture()?;
        for id in ["flash-training-license", "flash-training-notice", ENCODER, "flash-ms2-encoder-notice"] {
            let mut partial = files("a");
            partial.as_object_mut().unwrap().remove(id);
            let pack = catalogue(partial)?;
            let status = pack.recordings(&downloader);
            let lm_available = matches!(id, ENCODER | "flash-ms2-encoder-notice");
            assert_eq!(status.contains_key("lm"), lm_available);
            assert_eq!(pack.install_assets(&downloader, Target::Lm).is_ok(), lm_available);
            assert!(!status.contains_key("dit"));
            assert!(pack.install_assets(&downloader, Target::Dit).is_err());
        }
        Ok(())
    }

    #[test]
    fn rejects_incompatible_runtime_resources_and_pins() -> Result<()> {
        for (key, value) in [
            ("kind", json!("model")), ("pick", json!(["music-train"])),
            ("marker", json!("other")), ("unzip_into", json!("flash-training-bbbbbbbbbbbb")),
            ("path", json!("../tools.zip")), ("bytes", json!(0)), ("contents", json!({})),
        ] {
            let mut invalid = files("a");
            invalid[ID][key] = value;
            assert!(catalogue(invalid).is_err(), "{key}");
        }
        for (key, value) in [
            ("kind", json!("runtime")), ("pick", json!(["weights"])),
            ("unzip_into", json!("models")), ("path", json!("models/other.gguf")),
            ("bytes", json!(0)),
        ] {
            let mut invalid = files("a");
            invalid[HEAD][key] = value;
            assert!(catalogue(invalid)?.assets(Target::Lm).is_err(), "{key}");
        }
        let pack = catalogue(files("a"))?;
        let mismatch = Asset { bytes: 100, ..*pack.runtime };
        assert!(pinned_sha(&mismatch).is_err());
        Ok(())
    }
}
