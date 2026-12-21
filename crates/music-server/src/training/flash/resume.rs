use super::*;
use crate::training::{Continuation, STEPS_FILE, TrainerIdentity};

fn resume_stage(
    dir: &Path,
    run: &Run,
    selected: &TrainerIdentity,
    steps: u32,
    lm: &Path,
    dit: &Path,
) -> Result<(u32, TrainingStage)> {
    let inputs = checkpoints::resume_inputs(dir, run, selected, steps)?;
    let mut stage = inputs.settings.training_stage(
        lm, dit, &dir.join("corpus"), &dir.join("flash-output"),
        inputs.expected, Source::Recordings, &run.trigger,
    )?;
    stage.args.extend(["--resume".into(), inputs.state.into_os_string()]);
    Ok((inputs.from, stage))
}

impl Training {
    pub(crate) fn flash_resume_step(&self, run: &Run) -> Result<u32> {
        ensure!(run.engine == "hotstep" && !matches!(run.status, RunStatus::Running),
            "Expected an inactive Flash training run");
        let flash = run.flash_settings.as_ref().filter(|flash| flash.uses_recordings())
            .context("Flash resume requires recordings")?;
        let dir = self.run_dir(&run.id).map_err(|_| anyhow::anyhow!("Invalid Flash run ID"))?;
        checkpoints::latest(&dir, flash.settings.target)
            .map_err(|_| anyhow::anyhow!("Invalid latest Flash checkpoint pair"))?
            .map(|(step, _)| step)
            .context("Missing Flash checkpoint pair")
    }

    fn persist_flash_resume(&self, run: &Run) -> Result<()> {
        let dir = self.run_dir(&run.id)?;
        let history = dir.join(STEPS_FILE);
        if !history.try_exists()? {
            return self.save_run(run);
        }
        // save_run replaces steps.jsonl before committing run.json. Keep even
        // an incomplete final line intact if that second replacement fails.
        let backup = tempfile::NamedTempFile::new_in(&dir)?.into_temp_path();
        fs::copy(&history, &backup)?;
        if let Err(error) = self.save_run(run) {
            let original = backup.keep()?;
            fs::rename(original, history).context("Cannot restore Flash step history")?;
            return Err(error);
        }
        Ok(())
    }

    fn save_flash_resume(&self, saved: &Run, from: u32, steps: u32) -> Result<Run> {
        let _edit = self.edits.lock().unwrap_or_else(|p| p.into_inner());
        let dir = self.run_dir(&saved.id)?;
        let mut run: Run = crate::training::read_json(&dir.join("run.json"))
            .context("Cannot read the saved Flash run")?;
        let history = dir.join(STEPS_FILE);
        // Unlike the display reader, a rewrite must not skip corrupt records.
        match fs::symlink_metadata(&history) {
            Ok(_) => {
                let text = fs::read_to_string(&history).context("Cannot read Flash step history")?;
                let complete = &text[..text.rfind('\n').map_or(0, |end| end + 1)];
                run.steps = complete.lines().map(serde_json::from_str)
                    .collect::<serde_json::Result<Vec<TrainingStepRecord>>>()
                    .context("Invalid Flash step history")?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        ensure!(
            run.id == saved.id && run.trigger == saved.trigger && run.dataset_id == saved.dataset_id
                && serde_json::to_value((&run.flash_settings, &run.trainer))?
                    == serde_json::to_value((&saved.flash_settings, &saved.trainer))?
                && self.flash_resume_step(&run)? == from,
            "Flash run changed during validation"
        );
        let flash = run.flash_settings.as_mut().context("Missing Flash settings")?;
        flash.settings.steps = steps;
        flash.settings.pause_at = 0;
        run.recipe.steps = steps;
        run.status = RunStatus::Running;
        run.stage = None;
        run.stages = vec![flash.settings.stage_id().into()];
        run.error = None;
        run.code = None;
        run.finished_at = None;
        run.steps.retain(|record| record.step <= from);
        run.continuations.push(Continuation { from, to: steps, at: now() });
        self.persist_flash_resume(&run)?;
        Ok(run)
    }

    fn reserve_flash_resume(
        mut active: tokio::sync::RwLockWriteGuard<'_, Option<Active>>,
        id: &str,
    ) -> Arc<tokio::sync::Notify> {
        let cancel = Arc::new(tokio::sync::Notify::new());
        *active = Some(Active { run_id: id.to_owned(), cancel: cancel.clone() });
        cancel
    }

    async fn commit_flash_resume(
        self: &Arc<Self>,
        saved: Run,
        from: u32,
        steps: u32,
    ) -> Result<Run> {
        let writer = self.clone();
        let result = tokio::task::spawn_blocking(move || writer.save_flash_resume(&saved, from, steps))
            .await;
        if !matches!(result, Ok(Ok(_))) {
            *self.active.write().await = None;
            self.card_released.notify_waiters();
        }
        result.map_err(|_| anyhow::anyhow!("Flash resume save interrupted"))?
            .map_err(|_| anyhow::anyhow!("Cannot resume the saved Flash run; check for changes"))
    }

    fn publish_flash_resume(&self, id: &str, lm: &Path, steps: u32, dit: bool) -> Result<()> {
        let file = self.run_dir(id)?.join(format!("flash-output/adapter-step{steps:06}.safetensors"));
        let key = format!("{id}-step{steps:06}");
        let folder = lm.parent().context("Missing Flash LM directory")?.join("adapters");
        let adapter = music_recipes::publish_flash_adapter(lm, &file, &key, dit)?;
        let published = folder.join(format!("{adapter}.safetensors"));
        let result = (|| {
            let _edit = self.edits.lock().unwrap_or_else(|p| p.into_inner());
            let mut run = self.run(id)?;
            ensure!(run.id == id, "Unexpected Flash run identity");
            run.output_adapter = Some(adapter);
            run.installed.push(steps);
            self.persist_flash_resume(&run)
        })();
        if result.is_err() {
            fs::remove_file(published).context("Cannot roll back Flash adapter publication")?;
        }
        result
    }

    pub(crate) async fn continue_flash(
        self: &Arc<Self>,
        state: &AppState,
        run_id: &str,
        steps: u32,
    ) -> Result<Run> {
        let preparing = |state: &AppState| state.prepare.lock().unwrap_or_else(|p| p.into_inner())
            .as_ref().is_some_and(|job| !job.finished);
        ensure!(!preparing(state), "The training dataset is still being prepared.");
        let dir = self.run_dir(run_id).map_err(|_| anyhow::anyhow!("Invalid Flash run ID"))?;
        let run_id = run_id.to_owned();
        let dl = state.hotstep_cover.clone();
        let training = self.clone();
        let (saved, dir, trainer, lm, from, stage) = tokio::task::spawn_blocking(move || {
            let saved = training.run(&run_id).map_err(|_| anyhow::anyhow!("Cannot open the Flash run"))?;
            ensure!(saved.id == run_id, "Unexpected Flash run identity");
            let flash = saved.flash_settings.as_ref().filter(|flash| flash.uses_recordings())
                .context("Flash resume requires recordings")?;
            let target = flash.settings.target;
            let tools = pack::resolve(&training, target)
                .map_err(|_| anyhow::anyhow!("Install the verified Flash recording tools for this target"))?;
            let [lm, dit, _] = music_recipes::flash_training_models(&dl, &flash.profile, target == Target::Dit)
                .map_err(|_| anyhow::anyhow!("Check the saved Flash model set and its installation"))?;
            let (from, stage) = resume_stage(&dir, &saved, &tools.identity, steps, &lm, &dit)
                .map_err(|_| anyhow::anyhow!("Check the Flash step limit, checkpoint, trainer generation and saved corpus"))?;
            Ok::<_, anyhow::Error>((saved, dir, tools.trainer, lm, from, stage))
        }).await.map_err(|_| anyhow::anyhow!("Flash validation interrupted"))??;
        let train_dit = stage.id == DIT_TRAIN;

        let active = self.active.write().await;
        ensure!(active.is_none(), "A training run is already going.");
        ensure!(!preparing(state), "The training dataset is still being prepared.");
        state.ace_runtime.stop().await.map_err(|_| anyhow::anyhow!("Cannot stop the local music engine"))?;
        state.minimax.stop().await;
        crate::evict_kept_models(state, "before Flash training").await;
        let card = crate::card_hooks(state).await;
        let libraries = state.engine_runtime.library_dir();

        // The caller still holds the engine lease. Publish the reservation before
        // detaching, with no cancellation point before the commit task starts.
        let cancel = Self::reserve_flash_resume(active, &saved.id);
        let training = self.clone();
        tokio::spawn(async move {
            let run = training.commit_flash_resume(saved, from, steps).await?;
            let id = run.id.clone();

            tokio::spawn(async move {
                (card.take)().await;
                let outcome = async {
                    if !training.work(&trainer, Some(&libraries), &dir, &id, vec![stage], cancel)
                        .await.map_err(|_| anyhow::anyhow!("Flash training failed; check the training log and installed recording tools"))?
                    {
                        return Ok(false);
                    }
                    let publisher = training.clone();
                    let key = id.clone();
                    tokio::task::spawn_blocking(move || {
                        publisher.publish_flash_resume(&key, &lm, steps, train_dit)
                    }).await.map_err(|_| anyhow::anyhow!("Flash publication interrupted"))?
                        .map_err(|_| anyhow::anyhow!("Cannot publish the resumed Flash recording adapter"))?;
                    Ok(true)
                }.await;
                training.settle(&id, outcome, (card.give_back)(), None).await;
            });
            Ok(run)
        }).await.map_err(|_| anyhow::anyhow!("Flash resume interrupted"))?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::tests::{corpus, npy, recording_run};

    fn fixture(training: &Training, target: Target) -> Result<(Run, PathBuf)> {
        let mut run = recording_run();
        run.status = RunStatus::Done;
        run.trigger = "Звук".into();
        run.installed = vec![1];
        run.output_adapter = Some("flash-flash-test".into());
        run.recipe.steps = 1;
        run.finished_at = Some(now());
        run.steps = [1, 2].map(|step| TrainingStepRecord {
            step, loss: 1., ar_kl: None, step_ms: None,
        }).to_vec();
        let settings = &mut run.flash_settings.as_mut().unwrap().settings;
        settings.target = target;
        settings.steps = 1;
        settings.window = Some(8);
        settings.stats_every = 7;
        settings.caption_filter = "jazz".into();
        training.save_run(&run)?;
        let dir = training.run_dir(&run.id)?;
        fs::write(dir.join("dataset.json"), r#"{"trigger":"Звук","samples":[{"caption":"jazz trio"}]}"#)?;
        let folder = corpus(8, 1);
        let root = dir.join("corpus");
        fs::create_dir_all(root.join("tokens"))?;
        fs::copy(folder.path().join("tokens/a.npy"), root.join("tokens/a.npy"))?;
        let mut row: serde_json::Value = serde_json::from_slice(&fs::read(folder.path().join("manifest.jsonl"))?)?;
        row["n_tokens"] = 8.into();
        let identity = if target == Target::Dit {
            fs::create_dir(root.join("latents"))?;
            let header = "{'descr':'<f4','fortran_order':False,'shape':(8,128),}";
            fs::write(root.join("latents/a.npy"), npy(1, header, &[0; 8 * 512]))?;
            row["latents"] = "latents/a.npy".into();
            "flash-dit-train v1 dit=0123456789abcdef rank=16"
        } else {
            "flash-lm-train v2 lm=0123456789abcdef rank=16"
        };
        fs::write(root.join("manifest.jsonl"), row.to_string())?;
        let output = dir.join("flash-output");
        fs::create_dir(&output)?;
        let mut state = b"FLMTRS1\0".to_vec();
        state.extend((identity.len() as u64).to_le_bytes());
        state.extend(identity.as_bytes());
        state.extend(1i32.to_le_bytes());
        state.extend(0.5f64.to_le_bytes());
        for data in [b"rng", b"abc"] {
            state.extend(3u64.to_le_bytes());
            state.extend(data);
        }
        fs::write(output.join("state-step000001.bin"), state)?;
        fs::write(output.join("adapter-step000001.safetensors"), b"old")?;
        Ok((run, dir))
    }

    #[test]
    fn flash_resume_run_native_arguments_and_history() -> Result<()> {
        for (target, pause_at) in [
            (Target::Lm, 0), (Target::Dit, 0),
            (Target::Lm, 1), (Target::Dit, 1),
            (Target::Lm, 3), (Target::Dit, 3),
        ] {
            let temp = tempfile::tempdir()?;
            let training = Training::new(temp.path(), "hotstep");
            let (mut run, dir) = fixture(&training, target)?;
            if pause_at != 0 {
                let settings = &mut run.flash_settings.as_mut().unwrap().settings;
                settings.steps = 4;
                settings.pause_at = pause_at;
                run.status = RunStatus::Cancelled;
                run.code = (pause_at == 1).then(|| "flash_paused".into());
                training.save_run(&run)?;
            }
            let file = dir.join("dataset.json");
            let output = dir.join("flash-output");
            let root = dir.join("corpus");
            let mut flash = run.flash_settings.clone().unwrap();
            flash.settings.steps = 2;
            flash.settings.pause_at = 0;
            let fresh = |out: &Path| flash.settings.stage(&file, &file, &root, out, 1, flash.source, &run.trigger);
            assert!(fresh(&output).is_err());
            let mut expected = fresh(&dir.join("new"))?;
            expected.args[6] = output.clone().into();
            expected.args.extend(["--resume".into(), output.join("state-step000001.bin").into()]);
            let (from, stage) = resume_stage(&dir, &run, run.trainer.as_ref().unwrap(), 2, &file, &file)?;
            assert_eq!(stage.id, if target == Target::Lm { TRAIN } else { DIT_TRAIN });
            assert_eq!(stage.args, expected.args);
            assert!(!stage.args.iter().any(|arg| arg == "--pause-at"));
            assert_eq!(from, 1);
            assert_eq!(training.flash_resume_step(&run)?, from);
            let resumed = training.save_flash_resume(&run, from, 2)?;
            assert!(training.flash_resume_step(&resumed).is_err());
            let saved = training.run(&run.id)?;
            assert!(matches!(saved.status, RunStatus::Running));
            assert!(saved.code.is_none());
            assert!(saved.stage.is_none() && saved.finished_at.is_none());
            assert_eq!(saved.stages, [stage.id]);
            assert_eq!(saved.recipe.steps, 2);
            assert_eq!(serde_json::to_value(saved.flash_settings)?, serde_json::to_value(flash)?);
            assert_eq!(serde_json::to_value(saved.trainer)?, serde_json::to_value(run.trainer)?);
            assert_eq!(saved.output_adapter, run.output_adapter);
            assert_eq!(saved.installed, [1]);
            assert_eq!(saved.steps.len(), 1);
            assert_eq!(saved.steps[0].step, 1);
            assert_eq!((saved.continuations[0].from, saved.continuations[0].to), (1, 2));
        }
        Ok(())
    }

    #[test]
    fn flash_resume_run_rejects_changed_inputs_before_save() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let training = Training::new(temp.path(), "hotstep");
        let (run, dir) = fixture(&training, Target::Lm)?;
        let file = dir.join("dataset.json");
        let stage = || resume_stage(&dir, &run, run.trainer.as_ref().unwrap(), 2, &file, &file);
        stage()?;
        for change in 0..3 {
            let mut edited = run.clone();
            match change {
                0 => edited.flash_settings.as_mut().unwrap().profile = "other".into(),
                1 => edited.flash_settings.as_mut().unwrap().settings.rank = 8,
                _ => edited.trainer.as_mut().unwrap().generation = Some("b".repeat(64)),
            }
            training.save_run(&edited)?;
            assert!(training.save_flash_resume(&run, 1, 2).is_err());
            assert_eq!(serde_json::to_value(training.run(&run.id)?)?, serde_json::to_value(edited)?);
        }
        training.save_run(&run)?;
        let original = fs::read(&file)?;
        fs::write(&file, r#"{"trigger":"Звук","samples":[{"a":1},{"b":2}]}"#)?;
        assert!(stage().is_err());
        fs::write(&file, original)?;
        fs::write(dir.join("flash-output/state-step000001.bin"), b"broken")?;
        assert!(stage().is_err());
        assert!(training.save_flash_resume(&run, 1, 2).is_err());
        assert_eq!(serde_json::to_value(training.run(&run.id)?)?, serde_json::to_value(run)?);
        Ok(())
    }

    #[test]
    fn flash_resume_run_rejects_corrupt_history_without_rewriting_either_file() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let training = Training::new(temp.path(), "hotstep");
        let (run, dir) = fixture(&training, Target::Lm)?;
        crate::training::write_steps(&dir, &run.steps)?;
        training.save_run(&run)?;
        let metadata = dir.join("run.json");
        let history = dir.join(STEPS_FILE);
        let original = fs::read(&metadata)?;
        let valid = fs::read(&history)?;
        for tail in [b"{\xff".as_slice(), b"{\n", b"{}\n"] {
            let damaged = [valid.as_slice(), tail].concat();
            fs::write(&history, &damaged)?;
            assert!(training.save_flash_resume(&run, 1, 2).is_err());
            assert_eq!(fs::read(&metadata)?, original);
            assert_eq!(fs::read(&history)?, damaged);
        }
        fs::write(&history, [valid.as_slice(), b"{"].concat())?;
        let resumed = training.save_flash_resume(&run, 1, 2)?;
        assert_eq!(resumed.steps.len(), 1);
        assert_eq!(resumed.steps[0].step, 1);
        Ok(())
    }

    #[test]
    fn flash_resume_run_restores_exact_history_on_metadata_failure() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let training = Training::new(temp.path(), "hotstep");
        let (mut run, dir) = fixture(&training, Target::Lm)?;
        crate::training::write_steps(&dir, &run.steps)?;
        let history = dir.join(STEPS_FILE);
        fs::OpenOptions::new().append(true).open(&history)?.write_all(b"{")?;
        let original = fs::read(&history)?;
        run.steps.retain(|record| record.step <= 1);
        let metadata = dir.join("run.json");
        fs::rename(&metadata, dir.join("saved.json"))?;
        fs::create_dir(&metadata)?;
        assert!(training.persist_flash_resume(&run).is_err());
        assert_eq!(fs::read(&history)?, original);
        Ok(())
    }

    #[tokio::test]
    async fn flash_resume_run_reserves_before_detach_and_releases_on_commit_failure() -> Result<()> {
        use futures_util::FutureExt;

        let temp = tempfile::tempdir()?;
        let training = Arc::new(Training::new(temp.path(), "hotstep"));
        let (run, dir) = fixture(&training, Target::Lm)?;
        crate::training::write_steps(&dir, &run.steps)?;
        let mut stale = run.clone();
        stale.trigger = "other".into();
        let engine = tokio::sync::RwLock::new(());
        let lease = engine.write().await;
        let active = training.active.write().await;
        let cancel = Training::reserve_flash_resume(active, &stale.id);
        drop(lease);
        let next = engine.try_write()?;
        assert_eq!(training.active.try_read()?.as_ref().unwrap().run_id, stale.id);
        drop(next);
        training.cancel(&stale.id).await?;
        assert!(cancel.notified().now_or_never().is_some());
        assert!(training.commit_flash_resume(stale, 1, 2).await.is_err());
        assert!(training.active.try_read()?.is_none());
        assert_eq!(training.run(&run.id)?.steps.len(), 2);

        let active = training.active.write().await;
        let cancel = Training::reserve_flash_resume(active, &run.id);
        let resumed = training.commit_flash_resume(run, 1, 2).await?;
        let reservation = training.active.try_read()?;
        let active = reservation.as_ref().unwrap();
        assert_eq!(active.run_id, resumed.id);
        assert!(Arc::ptr_eq(&active.cancel, &cancel));
        assert_eq!(training.run(&resumed.id)?.steps.len(), 1);
        Ok(())
    }

    #[test]
    fn flash_resume_run_publishes_beside_previous_adapter() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let training = Training::new(temp.path(), "hotstep");
        let (run, dir) = fixture(&training, Target::Lm)?;
        let lm = dir.join("lm.gguf");
        let adapters = dir.join("adapters");
        fs::create_dir(&adapters)?;
        let previous = adapters.join("flash-flash-test.safetensors");
        fs::write(&previous, b"previous")?;
        training.save_flash_resume(&run, 1, 2)?;
        assert!(training.publish_flash_resume(&run.id, &lm, 2, false).is_err());
        let unchanged = training.run(&run.id)?;
        assert_eq!(unchanged.output_adapter, run.output_adapter);
        assert_eq!(unchanged.installed, [1]);
        let header = br#"{
            "lora.scale":{"shape":[1],"dtype":"F32","data_offsets":[0,4]},
            "blk.0.attn_q.lora_a":{"shape":[1,2],"dtype":"F32","data_offsets":[4,12]},
            "blk.0.attn_q.lora_b":{"shape":[2,1],"dtype":"F32","data_offsets":[12,20]}
        }"#;
        let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
        bytes.extend(header);
        bytes.extend(1f32.to_le_bytes().repeat(5));
        fs::write(dir.join("flash-output/adapter-step000002.safetensors"), &bytes)?;
        let published = adapters.join("flash-flash-test-step000002.safetensors");
        fs::create_dir(dir.join(STEPS_FILE))?;
        assert!(training.publish_flash_resume(&run.id, &lm, 2, false).is_err());
        assert!(!published.try_exists()?);
        assert_eq!(fs::read(&previous)?, b"previous");
        fs::remove_dir(dir.join(STEPS_FILE))?;
        let unchanged = training.run(&run.id)?;
        assert_eq!(unchanged.installed, [1]);
        assert_eq!(unchanged.output_adapter, run.output_adapter);
        let metadata = dir.join("run.json");
        fs::rename(&metadata, dir.join("saved.json"))?;
        assert!(training.publish_flash_resume(&run.id, &lm, 2, false).is_err());
        assert!(!published.try_exists()?);
        fs::rename(dir.join("saved.json"), &metadata)?;
        training.publish_flash_resume(&run.id, &lm, 2, false)?;
        assert!(training.publish_flash_resume(&run.id, &lm, 2, false).is_err());
        let saved = training.run(&run.id)?;
        assert_eq!(saved.installed, [1, 2]);
        assert_eq!(saved.output_adapter.as_deref(), Some("flash-flash-test-step000002"));
        assert_eq!(fs::read(published)?, bytes);
        assert_eq!(fs::read(previous)?, b"previous");
        Ok(())
    }
}
