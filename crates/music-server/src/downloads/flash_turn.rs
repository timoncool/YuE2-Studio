use super::{Asset, AssetKind, DownloadAsset, Downloader, FinalizeSet, RequestId, flash_tools, partial_for_download};
use crate::{components, install_record};
use anyhow::{Context, Result, ensure};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

type Contents = &'static [(&'static str, &'static str)];
type Ready = fn(&Downloader, &Asset) -> bool;

fn pin(asset: &Asset) -> Result<components::AssetPin> {
    let pin = components::asset_pin(asset.url)
        .with_context(|| format!("missing Flash catalogue pin: {}", asset.id))?;
    ensure!(asset.bytes > 0 && pin.bytes == asset.bytes, "invalid Flash size: {}", asset.id);
    ensure!(flash_tools::valid_sha(pin.sha256), "invalid Flash SHA-256: {}", asset.id);
    Ok(pin)
}

fn archive(asset: &Asset) -> Result<(DownloadAsset<'_>, Contents)> {
    let platform = match (std::env::consts::OS, std::env::consts::ARCH, asset.marker) {
        ("windows", "x86_64", "music-train.exe") => "windows",
        ("linux", "x86_64", "music-train") => "linux",
        _ => anyhow::bail!("unsupported Flash trainer for this platform"),
    };
    let prefix = format!("flash-tools-v1-{platform}-x86_64-");
    ensure!(matches!(asset.id.strip_prefix(&prefix), Some("cuda12" | "cuda13")), "invalid Flash runtime");
    let pin = pin(asset)?;
    let contents = components::asset_contents(asset.url).context("missing Flash archive contents")?;
    Ok((DownloadAsset::adapter_catalogue(asset, Some(pin.sha256)), contents))
}

fn transfer_paths(download: DownloadAsset<'_>, target: &Path) -> [PathBuf; 3] {
    let part = partial_for_download(download, target);
    [crate::chunked::manifest_path(&part), part.with_extension("part.done"), part]
}

fn check_transfer(download: DownloadAsset<'_>, target: &Path) -> Result<()> {
    let [manifest, previous, part] = transfer_paths(download, target);
    flash_tools::file_size(&manifest)?;
    flash_tools::file_size(&previous)?;
    ensure!(flash_tools::file_size(&part)?.is_none_or(|len| len <= download.asset.bytes),
        "oversized Flash partial: {}", part.display());
    Ok(())
}

fn checked_stage(d: &Downloader, download: DownloadAsset<'_>) -> Result<PathBuf> {
    let stage = d.adapter_staging_path(download);
    flash_tools::directory(&d.adapter_staging_root())?;
    flash_tools::directory(stage.parent().context("missing Flash stage directory")?)?;
    flash_tools::file_size(&stage)?;
    check_transfer(download, &stage)?;
    Ok(stage)
}

fn model_recorded(d: &Downloader, download: DownloadAsset<'_>) -> Result<bool> {
    let asset = download.asset;
    let mut parent = d.root().to_owned();
    flash_tools::directory(&parent)?;
    for component in Path::new(asset.relative_path).parent().context("missing model parent")? {
        parent.push(component);
        if parent == d.root().join("models") {
            flash_tools::storage_root(&parent, &["training/models"])?;
        } else {
            flash_tools::directory(&parent)?;
        }
    }
    let target = d.path_of(asset);
    flash_tools::file_size(&target)?;
    check_transfer(download, &target)?;
    let record = d.record_of(asset);
    ensure!(flash_tools::file_size(&PathBuf::from(format!("{}.earlier", target.display())))?.is_none()
        && flash_tools::file_size(&record.with_extension("json.tmp"))?.is_none(),
        "occupied Flash model temporary path: {}", asset.id);
    ensure!(flash_tools::file_size(&record.with_extension("json.installing"))?.is_none_or(|len| len == 0),
        "invalid Flash model install marker: {}", asset.id);
    if flash_tools::file_size(&record)?.is_none() {
        return Ok(false);
    }
    let saved: install_record::InstallRecord = serde_json::from_reader(fs::File::open(&record)?)?;
    ensure!(saved.url == asset.url && Some(saved.sha256.as_str()) == download.sha256
        && matches!(saved.files.as_slice(), [file] if file.path == asset.relative_path && file.size == asset.bytes),
        "foreign Flash model receipt: {}", asset.id);
    Ok(true)
}

fn model_ready(d: &Downloader, download: DownloadAsset<'_>, ready: Ready) -> Result<bool> {
    let target = d.path_of(download.asset);
    if !model_recorded(d, download)? {
        ensure!(!target.try_exists()? || download.matches_file_bytes(&target),
            "foreign Flash model: {}", target.display());
        return Ok(false);
    }
    Ok(d.is_selected_verified(download) && download.matches_file_bytes(&target) && ready(d, download.asset))
}

impl Downloader {
    pub(crate) fn flash_tools_ready(&self, asset: &Asset) -> Result<bool> {
        let (download, contents) = archive(asset)?;
        flash_tools::ready(self, download, contents)
    }

    pub(crate) fn queue_flash_set_with_id(
        &self, scope: String, assets: Vec<&'static Asset>, ready: Ready,
    ) -> Result<(RequestId, impl std::future::Future<Output = bool> + use<>)> {
        assets.iter().try_fold(0u64, |total, asset| total.checked_add(asset.bytes))
            .context("Flash installation size overflows u64")?;
        let mut tools = None;
        let mut models = Vec::new();
        let mut ids = BTreeSet::new();
        let mut paths = BTreeSet::new();
        for asset in assets {
            ensure!(!asset.id.is_empty() && ids.insert(asset.id.to_ascii_lowercase()), "invalid or duplicate Flash ID: {}", asset.id);
            ensure!(asset.relative_path.split('/').all(flash_tools::safe_name), "invalid Flash path: {}", asset.relative_path);
            let path = PathBuf::from(asset.relative_path.to_ascii_lowercase());
            let record = install_record::record_path(&path);
            let mut reserved = vec![record.with_extension("json.tmp"), record.with_extension("json.installing"), record];
            match asset.kind {
                AssetKind::Runtime => {
                    ensure!(tools.is_none(), "multiple Flash runtimes");
                    let (download, contents) = archive(asset)?;
                    flash_tools::validate(self, download, contents)?;
                    checked_stage(self, download)?;
                    tools = Some((download, contents));
                }
                AssetKind::Model => {
                    let pin = pin(asset)?;
                    let download = DownloadAsset::select_verified(asset);
                    ensure!(download.is_model_file() && download.sha256 == Some(pin.sha256)
                        && download.expected_bytes == Some(pin.bytes), "invalid Flash model: {}", asset.id);
                    model_recorded(self, download)?;
                    reserved.extend(transfer_paths(download, &path));
                    reserved.push(PathBuf::from(format!("{}.earlier", path.display())));
                    models.push(download);
                }
            }
            reserved.push(path);
            for file in reserved {
                ensure!(paths.insert(file.clone()), "colliding Flash path: {}", file.display());
            }
        }
        let (tools, contents) = tools.context("missing Flash runtime")?;
        ensure!(!models.is_empty(), "missing Flash models");
        for path in &paths {
            ensure!(!path.ancestors().skip(1).any(|parent| paths.contains(parent)), "Flash path used as directory");
            if let Ok(runtime) = self.runtime_root.strip_prefix(self.root()) {
                let runtime = PathBuf::from(runtime.to_string_lossy().to_ascii_lowercase());
                ensure!(!path.starts_with(&runtime) && !runtime.starts_with(path), "Flash path overlaps runtime");
            }
        }

        let mut selected = models.clone();
        selected.push(tools);
        let d = self.clone();
        let finalize: FinalizeSet = Box::new(move |transferred, cancelled| {
            ensure!(transferred && !cancelled, "Flash transfer incomplete");
            let check_models = || -> Result<()> {
                for &model in &models {
                    d.check_cancelled()?;
                    ensure!(model_ready(&d, model, ready)?, "Flash model not ready: {}", model.asset.id);
                }
                d.check_cancelled()
            };
            check_models()?;
            if !flash_tools::ready(&d, tools, contents)? {
                let stage = checked_stage(&d, tools)?;
                flash_tools::publish(&d, tools, contents, &stage)?;
            }
            d.check_cancelled()?;
            ensure!(d.flash_tools_ready(tools.asset)? && ready(&d, tools.asset), "installed Flash tools not ready");
            check_models()
        });
        let (id, queued) = self.queue_selected_set_by(scope, selected, Some(finalize), move |d, download| {
            if download.adapter_catalogue {
                let stage = checked_stage(d, download)?;
                if flash_tools::ready(d, download, contents)? {
                    return Ok(true);
                }
                if !stage.try_exists()? {
                    return Ok(false);
                }
                ensure!(download.matches_file_bytes(&stage), "foreign Flash archive: {}", stage.display());
                Ok(true)
            } else {
                model_ready(d, download, ready)
            }
        });
        Ok((id, async move { queued.await.is_ok() }))
    }
}

#[cfg(all(test, target_arch = "x86_64", any(windows, target_os = "linux")))]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use sha2::{Digest, Sha256};
    use std::io::{Cursor, Write};

    const SCOPE: &str = "trainer-flash";
    const TRAINER: &str = if cfg!(windows) { "music-train.exe" } else { "music-train" };
    const CORPUS: &str = if cfg!(windows) { "flash-corpus.exe" } else { "flash-corpus" };

    struct Fixture {
        _root: tempfile::TempDir,
        d: Downloader,
        tools: &'static Asset,
        model: &'static Asset,
        table: Value,
        stage: PathBuf,
    }

    fn copy(asset: Asset) -> &'static Asset {
        Box::leak(Box::new(asset))
    }

    fn sha256(bytes: &[u8]) -> String {
        Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
    }

    impl Fixture {
        fn new() -> Result<Self> {
            let root = tempfile::tempdir()?;
            let d = Downloader::with_runtimes(root.path().join("training"), root.path().join("hotstep"))
                .with_test_http(reqwest::Client::builder().no_proxy().build()?);
            let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
            let mut contents = json!({});
            for name in [TRAINER, CORPUS] {
                zip.start_file(name, zip::write::SimpleFileOptions::default())?;
                zip.write_all(name.as_bytes())?;
                contents[name] = json!(sha256(name.as_bytes()));
            }
            let bytes = zip.finish()?.into_inner();
            let hash = sha256(&bytes);
            let id = format!("flash-tools-v1-{}-x86_64-cuda12", std::env::consts::OS);
            let table = json!({"sets": {}, "files": {
                (id.as_str()): {
                    "label":"tools", "kind":"runtime", "url":"https://example.org/flash.zip",
                    "path":"flash.zip", "bytes":bytes.len(), "sha256":hash, "marker":TRAINER,
                    "unzip_into":format!("flash-training-{}", &hash[..12]), "contents":contents
                },
                "head": {
                    "label":"head", "kind":"model", "url":"https://example.org/head.gguf",
                    "path":"models/flash-training/head.gguf", "bytes":3,
                    "sha256":sha256(b"abc")
                }
            }});
            let catalogue = components::ModelSets::fixture("flash", table.clone());
            let tools = catalogue.asset(&id)?;
            let model = catalogue.asset("head")?;
            let stage = d.adapter_staging_path(archive(tools)?.0);
            fs::create_dir_all(stage.parent().unwrap())?;
            fs::write(&stage, bytes)?;
            let target = d.path_of(model);
            fs::create_dir_all(target.parent().unwrap())?;
            fs::write(target, b"abc")?;
            Ok(Self { _root: root, d, tools, model, table, stage })
        }

        fn assets(&self) -> Vec<&'static Asset> {
            vec![self.tools, self.model]
        }

        fn rejected(&self, assets: Vec<&'static Asset>) {
            assert!(self.d.queue_flash_set_with_id(SCOPE.into(), assets, |_, _| true).is_err());
            let queue = self.d.queue.lock().unwrap();
            assert!(queue.waiting.is_empty() && queue.last_request_id == 0 && !queue.running);
        }
    }

    #[tokio::test]
    async fn single_fifo_turn_keeps_snapshot_and_reports_installed_bytes() -> Result<()> {
        thread_local! {
            static ASYNC_WORKER: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
        }
        ASYNC_WORKER.set(true);
        let mut f = Fixture::new()?;
        let (id, install) = f.d.queue_flash_set_with_id(SCOPE.into(), f.assets(), |d, asset| {
            assert!(!ASYNC_WORKER.get());
            d.is_verified_install(asset)
        })?;
        let (next, recheck) = f.d.queue_flash_set_with_id("next".into(), f.assets(), |_, _| true)?;
        assert!(id < next);
        assert!(!f.d.active_for(SCOPE).await.unwrap().done);
        let waiting = tokio::spawn(recheck);
        f.table["files"][f.tools.id]["contents"][CORPUS] = json!("0".repeat(64));
        f.table["files"]["head"]["sha256"] = json!("1".repeat(64));
        let changed = components::ModelSets::fixture("flash", f.table.clone());
        let other = changed.asset(f.tools.id)?;
        assert_eq!(other.url, f.tools.url);
        assert_eq!(changed.asset("head")?.url, f.model.url);
        assert!(install.await);
        assert!(waiting.await?);
        let progress = f.d.active_for(SCOPE).await.unwrap();
        assert!(progress.done && progress.error.is_none());
        assert_eq!(progress.scope.as_deref(), Some(SCOPE));
        assert_eq!((progress.downloaded_bytes, progress.total_bytes), (3, 3));
        assert_eq!(f.d.active_for("next").await.unwrap().total_bytes, 0);
        assert!(f.d.queue.lock().unwrap().finished[SCOPE].request_id == id);
        assert!(!f.d.path_of(f.tools).exists());
        assert_eq!(fs::read(f.d.picked_into(f.tools).join(CORPUS))?, CORPUS.as_bytes());
        assert!(f.d.flash_tools_ready(f.tools)?);
        assert!(f.d.flash_tools_ready(other).is_err());
        fs::remove_file(&f.stage)?;
        assert!(f.d.queue_flash_set_with_id(SCOPE.into(), f.assets(), |_, _| true)?.1.await);
        Ok(())
    }

    #[tokio::test]
    async fn cancelled_after_model_transfer_reuses_archive_without_restarting() -> Result<()> {
        let mut f = Fixture::new()?;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url: &'static str = format!("http://{}/head.gguf", listener.local_addr()?).leak();
        components::register_pin(url, pin(f.model)?);
        f.model = copy(Asset { url, ..*f.model });
        fs::remove_file(f.d.path_of(f.model))?;
        let server = tokio::spawn(async move {
            let app = axum::Router::new().route("/head.gguf", axum::routing::get(|| async { "abc" }));
            axum::serve(listener, app).await.unwrap();
        });
        let stage = same_file::Handle::from_path(&f.stage)?;
        let (_, transfer) = f.d.queue_flash_set_with_id(SCOPE.into(), f.assets(), |d, asset| {
            if asset.kind == AssetKind::Model {
                d.cancel();
            }
            true
        })?;
        assert!(!transfer.await);
        server.abort();
        assert_eq!(fs::read(f.d.path_of(f.model))?, b"abc");
        assert!(f.d.is_verified_install(f.model));
        assert_eq!(f.d.active_for(SCOPE).await.unwrap().error.as_deref(), Some("cancelled"));
        assert!(!f.d.picked_into(f.tools).exists() && !f.d.record_of(f.tools).exists());
        let (_, retry) = f.d.queue_flash_set_with_id(SCOPE.into(), f.assets(), |_, _| true)?;
        assert!(retry.await);
        assert_eq!(stage, same_file::Handle::from_path(&f.stage)?);
        assert_eq!(f.d.active_for(SCOPE).await.unwrap().total_bytes, 0);
        assert!(f.d.flash_tools_ready(f.tools)?);
        Ok(())
    }

    #[tokio::test]
    async fn incomplete_or_mismatched_payload_and_rejected_install_are_not_success() -> Result<()> {
        let f = Fixture::new()?;
        for name in ["missing.dll", CORPUS] {
            let mut table = f.table.clone();
            table["files"][f.tools.id]["contents"][name] = json!("0".repeat(64));
            let tools = components::ModelSets::fixture("flash", table).asset(f.tools.id)?;
            let (_, install) = f.d.queue_flash_set_with_id(SCOPE.into(), vec![tools, f.model], |_, _| true)?;
            assert!(!install.await);
            let result = f.d.active_for(SCOPE).await.unwrap();
            assert!(result.done && result.error.is_some());
            assert!(!f.d.record_of(tools).exists() && !f.d.picked_into(tools).exists());
            assert!(f.stage.is_file());
        }
        let (_, refused) = f.d.queue_flash_set_with_id(SCOPE.into(), f.assets(), |_, asset| asset.kind == AssetKind::Model)?;
        assert!(!refused.await);
        assert!(f.d.active_for(SCOPE).await.unwrap().error.is_some());
        assert!(f.d.flash_tools_ready(f.tools)?);
        let corpus = f.d.picked_into(f.tools).join(CORPUS);
        fs::remove_file(&corpus)?;
        assert!(!f.d.flash_tools_ready(f.tools)?);
        assert!(f.d.queue_flash_set_with_id(SCOPE.into(), f.assets(), |_, _| true)?.1.await);
        fs::write(&corpus, vec![0; CORPUS.len()])?;
        assert!(!f.d.queue_flash_set_with_id(SCOPE.into(), f.assets(), |_, _| true)?.1.await);
        assert_eq!(fs::read(corpus)?, vec![0; CORPUS.len()]);
        Ok(())
    }

    #[test]
    fn rejects_unsigned_ambiguous_or_foreign_inputs_without_reserving_a_turn() -> Result<()> {
        let f = Fixture::new()?;
        let tools = f.tools;
        let model = f.model;
        f.rejected(vec![model]);
        f.rejected(vec![tools]);
        f.rejected(vec![tools, model, model]);
        for foreign in [
            Asset { id: "flash-tools-v1-other", ..*tools },
            Asset { pick: &[TRAINER], ..*tools },
            Asset { marker: "music-train-other", ..*tools },
            Asset { relative_path: "../flash.zip", ..*tools },
            Asset { url: tools.url.to_owned().leak(), ..*tools },
            Asset { bytes: tools.bytes + 1, ..*tools },
        ] {
            f.rejected(vec![copy(foreign), model]);
        }
        let mut table = f.table.clone();
        table["files"][tools.id]["contents"] = json!({});
        f.rejected(vec![components::ModelSets::fixture("flash", table).asset(tools.id)?, model]);
        for invalid in [
            Asset { url: model.url.to_owned().leak(), ..*model },
            Asset { bytes: 4, ..*model },
            Asset { bytes: u64::MAX, ..*model },
            Asset { relative_path: "FLASH.ZIP.json", ..*model },
            Asset { relative_path: "models/../flash.zip", ..*model },
            Asset { unzip_into: Some("models"), ..*model },
        ] {
            f.rejected(vec![tools, copy(invalid)]);
        }
        let mert = f.d.path_of(model).with_file_name("mert.gguf");
        fs::write(&mert, b"mert")?;
        for asset in [model, tools] {
            let record = f.d.record_of(asset);
            install_record::write(&record, asset.url, pin(asset)?.sha256, std::slice::from_ref(&mert), f.d.root())?;
            let saved = fs::read(&record)?;
            f.rejected(f.assets());
            assert_eq!(fs::read(&record)?, saved);
            assert_eq!(fs::read(&mert)?, b"mert");
            fs::remove_file(record)?;
        }
        Ok(())
    }

    #[tokio::test]
    async fn linked_stage_or_partial_cannot_redirect_a_waiting_turn() -> Result<()> {
        let f = Fixture::new()?;
        let external = f.d.root().join("unrelated");
        fs::write(&external, b"keep")?;
        let part = partial_for_download(archive(f.tools)?.0, &f.stage);
        fs::hard_link(&external, &part)?;
        f.rejected(f.assets());
        fs::remove_file(part)?;
        let (_, waiting) = f.d.queue_flash_set_with_id(SCOPE.into(), f.assets(), |_, _| true)?;
        fs::remove_file(&f.stage)?;
        fs::hard_link(&external, &f.stage)?;
        assert!(!waiting.await);
        assert!(same_file::is_same_file(&external, &f.stage)?);
        assert_eq!(fs::read(&external)?, b"keep");
        assert!(!f.d.record_of(f.model).exists());
        Ok(())
    }

    #[tokio::test]
    async fn wrong_stage_and_model_changed_during_publication_never_report_success() -> Result<()> {
        let f = Fixture::new()?;
        let bytes = fs::read(&f.stage)?;
        let wrong = vec![0; bytes.len()];
        fs::write(&f.stage, &wrong)?;
        let (_, install) = f.d.queue_flash_set_with_id(SCOPE.into(), f.assets(), |_, _| true)?;
        assert!(!install.await);
        assert_eq!(fs::read(&f.stage)?, wrong);
        assert!(!f.d.record_of(f.model).exists());
        fs::write(&f.stage, bytes)?;
        let (id, install) = f.d.queue_flash_set_with_id(SCOPE.into(), f.assets(), |d, asset| {
            if asset.kind == AssetKind::Runtime {
                fs::write(d.root().join("models/flash-training/head.gguf"), b"bad").unwrap();
            }
            true
        })?;
        assert!(!install.await);
        assert!(f.d.is_verified_install(f.model));
        assert!(f.d.queue.lock().unwrap().finished[SCOPE].request_id == id);
        let progress = f.d.active_for(SCOPE).await.unwrap();
        assert!(progress.done && progress.error.is_some());
        Ok(())
    }
}
