use super::Target;
use anyhow::{Context, Result, ensure};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

fn open_direct(path: &Path, directory: bool) -> std::io::Result<File> {
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        };
        // Pin both directory names against rename, deletion and reparse-point changes.
        options.share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        #[cfg(target_os = "linux")]
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        #[cfg(target_os = "macos")]
        options.custom_flags(0x100 | 0x4); // Darwin O_NOFOLLOW | O_NONBLOCK
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(std::io::Error::other("Redirected Flash checkpoint entry"));
        }
    }
    let valid = if directory {
        metadata.is_dir()
    } else {
        metadata.is_file() && metadata.len() > 0
    };
    if !valid {
        return Err(std::io::Error::other("Invalid Flash checkpoint entry"));
    }
    Ok(file)
}

struct Directory {
    _handle: File,
    anchor: PathBuf,
}

impl Directory {
    fn open(path: &Path) -> Result<Option<Self>> {
        // A trailing slash or /. otherwise makes the last name intermediate for O_NOFOLLOW.
        #[cfg(unix)]
        let normalized: PathBuf = path.components().collect();
        #[cfg(unix)]
        let path = normalized.as_path();
        let file = match open_direct(path, true) {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        #[cfg(windows)]
        let anchor = path.to_owned();
        #[cfg(target_os = "linux")]
        let anchor = {
            use std::os::fd::AsRawFd;
            use std::os::unix::fs::MetadataExt;
            let anchor = PathBuf::from(format!("/proc/self/fd/{}", file.as_raw_fd()));
            let current = fs::metadata(&anchor).context("Cannot access Flash directory via /proc/self/fd")?;
            let expected = file.metadata()?;
            ensure!(
                (current.dev(), current.ino()) == (expected.dev(), expected.ino()),
                "Unexpected Flash directory via /proc/self/fd"
            );
            anchor
        };
        #[cfg(target_os = "macos")]
        let anchor = {
            use std::os::unix::fs::MetadataExt;
            let metadata = file.metadata()?;
            PathBuf::from(format!("/.vol/{}/{}", metadata.dev(), metadata.ino()))
        };
        Ok(Some(Self { _handle: file, anchor }))
    }
}

fn state_step(name: &str) -> Option<u32> {
    let digits = name.strip_prefix("state-step")?.strip_suffix(".bin")?;
    let step = digits.parse::<u32>().ok()?;
    ((1..i32::MAX as u32).contains(&step) && digits == format!("{step:06}")).then_some(step)
}

#[cfg(unix)]
fn check_binding(path: &Path, opened: &File) -> Result<()> {
    use std::os::unix::fs::MetadataExt;
    let expected = opened.metadata()?;
    let current = fs::symlink_metadata(path.components().collect::<PathBuf>())?;
    ensure!(
        (current.dev(), current.ino()) == (expected.dev(), expected.ino()),
        "Flash checkpoint replaced during validation"
    );
    Ok(())
}

#[derive(Debug)]
pub(super) struct ResumeInputs {
    pub(super) from: u32,
    pub(super) state: PathBuf,
    pub(super) settings: super::Settings,
    pub(super) expected: usize,
}

pub(super) fn resume_inputs(
    run_dir: &Path,
    run: &crate::training::Run,
    selected: &crate::training::TrainerIdentity,
    steps: u32,
) -> Result<ResumeInputs> {
    ensure!(run.engine == "hotstep", "Expected a HOT-Step run");
    ensure!(!matches!(run.status, super::RunStatus::Running), "Flash training is still running");
    let flash = run.flash_settings.as_ref().context("Missing Flash run settings")?;
    ensure!(flash.uses_recordings(), "Flash resume requires recordings");
    ensure!(!flash.profile.trim().is_empty(), "Missing Flash model profile");
    flash.settings.validate(super::Source::Recordings)?;
    let mut settings = flash.settings.clone();
    settings.pause_at = 0;
    settings.steps = steps;
    settings.validate(super::Source::Recordings)?;

    let saved = run.trainer.as_ref().context("Missing Flash trainer identity")?;
    for trainer in [saved, selected] {
        ensure!(
            trainer.id == super::pack::TRAINER_ID && trainer.version == "1"
                && trainer.optimizer_format == "flash-state-v1"
                && trainer.weights_revision == "ace-music-flash-v1",
            "Incompatible Flash recording trainer or checkpoint format"
        );
    }
    ensure!(
        saved.generation.as_deref().is_some_and(|value| !value.trim().is_empty())
            && saved.generation == selected.generation,
        "Missing or mismatched Flash recording trainer generation"
    );

    let directory = Directory::open(run_dir)?.context("Missing Flash run directory")?;
    let dataset_path = directory.anchor.join("dataset.json");
    let file = open_direct(&dataset_path, false).context("Cannot open saved Flash recording dataset")?;
    let dataset: serde_json::Value = serde_json::from_reader(std::io::BufReader::new(&file))
        .context("Invalid saved Flash recording dataset")?;
    ensure!(
        !run.trigger.contains('\0') && dataset["trigger"].as_str() == Some(run.trigger.as_str()),
        "Invalid or mismatched Flash recording trigger"
    );
    let samples = dataset["samples"].as_array().context("Missing Flash recording samples")?;
    let expected = samples.len();
    ensure!(expected > settings.held_out() as usize, "Too few saved Flash recordings for holdout");
    ensure!(
        samples.iter().all(|sample| sample.as_object().is_some_and(|row| !row.is_empty())),
        "Invalid saved Flash recording sample"
    );

    let (from, relative_state) = latest_in_directory(&directory, |file, step| {
        validate(file, settings.target, step)
    })
        .context("Invalid latest Flash checkpoint pair")?
        .context("Missing Flash checkpoint pair")?;
    ensure!(
        from < steps && steps < i32::MAX as u32,
        "Flash step limit must exceed checkpoint step {from} and be below 2147483647"
    );
    #[cfg(unix)]
    {
        check_binding(&dataset_path, &file)?;
        check_binding(run_dir, &directory._handle)?;
    }
    Ok(ResumeInputs { from, state: run_dir.join(relative_state), settings, expected })
}

/// The native trainer checks the full identity and tensor layout on --resume.
pub(in crate::training) fn latest(run_dir: &Path, target: Target) -> Result<Option<(u32, PathBuf)>> {
    latest_with_validator(run_dir, |state, step| validate(state, target, step))
}

fn latest_with_validator(
    run_dir: &Path,
    validate_state: impl FnOnce(&File, u32) -> Result<()>,
) -> Result<Option<(u32, PathBuf)>> {
    let Some(run) = Directory::open(run_dir)? else {
        return Ok(None);
    };
    let Some((step, relative_state)) = latest_in_directory(&run, validate_state)? else {
        return Ok(None);
    };
    #[cfg(unix)]
    check_binding(run_dir, &run._handle)?;
    Ok(Some((step, run_dir.join(relative_state))))
}

fn latest_in_directory(
    run: &Directory,
    validate_state: impl FnOnce(&File, u32) -> Result<()>,
) -> Result<Option<(u32, PathBuf)>> {
    let Some(output) = Directory::open(&run.anchor.join("flash-output"))? else {
        return Ok(None);
    };

    let mut newest = None;
    for entry in fs::read_dir(&output.anchor)? {
        let name = entry?.file_name();
        if let Some(step) = name.to_str().and_then(state_step) {
            newest = newest.max(Some(step));
        }
    }
    let Some(step) = newest else {
        return Ok(None);
    };

    let name = format!("state-step{step:06}.bin");
    let state_path = output.anchor.join(&name);
    let state = open_direct(&state_path, false)?;
    let adapter_path = output.anchor.join(format!("adapter-step{step:06}.safetensors"));
    let _adapter = open_direct(&adapter_path, false)?;
    validate_state(&state, step)?;
    // Unix handles pin inodes, not names. Check each link from the leaves
    // back to the caller's run directory without following a replaced parent.
    #[cfg(unix)]
    {
        check_binding(&adapter_path, &_adapter)?;
        check_binding(&state_path, &state)?;
        check_binding(&run.anchor.join("flash-output"), &output._handle)?;
    }
    Ok(Some((step, PathBuf::from("flash-output").join(name))))
}

fn read<const N: usize>(mut file: &File) -> Result<[u8; N]> {
    let mut bytes = [0; N];
    file.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn string_length(file: &File) -> Result<u64> {
    let length = u64::from_le_bytes(read(file)?);
    ensure!((1..1_048_576).contains(&length), "Invalid Flash state string length");
    Ok(length)
}

fn validate(mut file: &File, target: Target, step: u32) -> Result<()> {
    let end = file.metadata()?.len();
    ensure!(&read::<8>(file)? == b"FLMTRS1\0", "Invalid Flash state header");
    let prefix: &[u8] = match target {
        Target::Lm => b"flash-lm-train v2 lm=",
        Target::Dit => b"flash-dit-train v1 dit=",
    };
    let length = string_length(file)?;
    let required = (prefix.len() + 17) as u64;
    ensure!(length >= required, "Short Flash state identity");
    let mut label = [0; 32];
    file.read_exact(&mut label[..prefix.len()])?;
    let hash = read::<17>(file)?;
    ensure!(
        &label[..prefix.len()] == prefix && hash[..16].iter().all(u8::is_ascii_hexdigit)
            && hash[16] == b' ',
        "Unexpected Flash state identity"
    );
    file.seek(SeekFrom::Current((length - required) as i64))?;
    ensure!(i32::from_le_bytes(read(file)?) == step as i32, "Wrong Flash state step");
    ensure!(f64::from_le_bytes(read(file)?).is_finite(), "Invalid Flash state EMA");
    let rng = string_length(file)?;
    let mut position = file.seek(SeekFrom::Current(rng as i64))?;
    loop {
        let bytes = u64::from_le_bytes(read(file)?);
        position = position.checked_add(8)
            .and_then(|start| start.checked_add(bytes))
            .filter(|&next| bytes != 0 && next <= end)
            .context("Invalid Flash tensor length")?;
        if position == end {
            return Ok(());
        }
        file.seek(SeekFrom::Start(position))?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::training::{Run, RunStatus, TrainerIdentity};
    use crate::training::flash::{AdapterType, RunSettings, Settings, Source, pack};
    use serde_json::json;

    const LM: &str = "flash-lm-train v2 lm=0123456789abcdef rank=16";
    const DIT: &str = "flash-dit-train v1 dit=0123456789ABCDEF rank=16";

    fn state(identity: &str, step: i32, ema: f64) -> Vec<u8> {
        let mut bytes = b"FLMTRS1\0".to_vec();
        bytes.extend((identity.len() as u64).to_le_bytes());
        bytes.extend(identity.as_bytes());
        bytes.extend(step.to_le_bytes());
        bytes.extend(ema.to_le_bytes());
        bytes.extend(3u64.to_le_bytes());
        bytes.extend(b"rng");
        bytes.extend(4u64.to_le_bytes());
        bytes.extend([1, 2, 3, 4]);
        bytes
    }

    fn resume_fixture(root: &Path, target: Target) -> Result<(Run, TrainerIdentity)> {
        let trainer = TrainerIdentity {
            id: pack::TRAINER_ID.into(),
            version: "1".into(),
            generation: Some("a".repeat(64)),
            optimizer_format: "flash-state-v1".into(),
            weights_revision: "ace-music-flash-v1".into(),
        };
        let settings = Settings {
            target,
            steps: 500,
            holdout: if target == Target::Lm { 1 } else { 3 },
            adapter_type: AdapterType::Lokr,
            lokr_factor: -1,
            lokr_dim: 32,
            soft: target == Target::Lm,
            stats_every: 10,
            seed: 42,
            window: Some(128),
            caption_filter: "jazz".into(),
            ..Settings::default()
        };
        let run = Run {
            id: "flash-test".into(),
            engine: "hotstep".into(),
            dataset_id: "demo".into(),
            dataset_name: "Demo".into(),
            name: "Recordings".into(),
            trigger: "Звук".into(),
            recipe: Default::default(),
            trainer: Some(trainer.clone()),
            training_base: None,
            status: RunStatus::Done,
            stage: None,
            stages: vec!["flash-prepare".into(), settings.stage_id().into()],
            steps: vec![],
            error: None,
            created_at: crate::training::now(),
            finished_at: Some(crate::training::now()),
            installed: vec![],
            continuations: vec![],
            output_adapter: None,
            hotstep_sa3_settings: None,
            hotstep_heartmula_settings: None,
            flash_settings: Some(RunSettings {
                profile: "flash".into(), settings, source: Source::Recordings,
            }),
            rvc_burn_settings: None,
            rvc_voice_id: None,
            install_error: None,
            code: None,
        };
        let output = root.join("flash-output");
        fs::create_dir(&output)?;
        let identity = if target == Target::Lm { LM } else { DIT };
        fs::write(output.join("state-step000250.bin"), state(identity, 250, 0.5))?;
        fs::write(output.join("adapter-step000250.safetensors"), b"adapter")?;
        let dataset = json!({"trigger": run.trigger, "samples": [
            {"audio_path": root.join("deleted.wav"), "caption": "Звук, jazz"},
            {"audio_path": root.join("missing.wav"), "caption": "Звук, jazz trio"}
        ]});
        fs::write(root.join("dataset.json"), dataset.to_string())?;
        Ok((run, trainer))
    }

    #[test]
    fn flash_pause_requires_the_exact_latest_pair() -> Result<()> {
        for target in [Target::Lm, Target::Dit] {
            let temp = tempfile::tempdir()?;
            let training = crate::training::Training::new(temp.path(), "hotstep");
            let dir = training.run_dir("flash-test")?;
            fs::create_dir_all(&dir)?;
            let (mut run, _) = resume_fixture(&dir, target)?;
            run.status = RunStatus::Running;
            run.finished_at = None;
            run.flash_settings.as_mut().unwrap().settings.pause_at = 250;
            training.save_run(&run)?;
            for step in [249, 251] {
                assert!(training.save_flash_pause(&run.id, target, step).is_err());
                assert!(training.run(&run.id)?.code.is_none());
            }
            let adapter = dir.join("flash-output/adapter-step000250.safetensors");
            let missing = dir.join("missing.safetensors");
            fs::rename(&adapter, &missing)?;
            assert!(training.save_flash_pause(&run.id, target, 250).is_err());
            assert!(training.run(&run.id)?.code.is_none());
            fs::rename(missing, &adapter)?;
            training.save_flash_pause(&run.id, target, 250)?;
            let saved = training.run(&run.id)?;
            assert_eq!(saved.code.as_deref(), Some("flash_paused"));
            assert_eq!(saved.flash_settings.unwrap().settings.pause_at, 250);
            assert!(saved.installed.is_empty() && saved.output_adapter.is_none());
            assert_eq!(fs::read(adapter)?, b"adapter");
        }
        Ok(())
    }

    #[test]
    fn flash_resume_validates_then_discards_the_original_pause() -> Result<()> {
        for target in [Target::Lm, Target::Dit] {
            let temp = tempfile::tempdir()?;
            let root = temp.path();
            let (mut run, trainer) = resume_fixture(root, target)?;
            run.status = RunStatus::Cancelled;
            run.flash_settings.as_mut().unwrap().settings.pause_at = 500;
            assert!(resume_inputs(root, &run, &trainer, 600).is_err());
            run.flash_settings.as_mut().unwrap().settings.pause_at = 400;
            let inputs = resume_inputs(root, &run, &trainer, 300)?;
            assert_eq!((inputs.from, inputs.settings.steps, inputs.settings.pause_at), (250, 300, 0));
            assert_eq!(run.flash_settings.unwrap().settings.pause_at, 400);
        }
        Ok(())
    }

    #[test]
    fn flash_resume_inputs_restore_both_targets_without_wavs() -> Result<()> {
        for target in [Target::Lm, Target::Dit] {
            let temp = tempfile::tempdir()?;
            let root = temp.path();
            let (run, trainer) = resume_fixture(root, target)?;
            let saved = &run.flash_settings.as_ref().unwrap().settings;
            let mut expected = serde_json::to_value(saved)?;
            for steps in [251, 500, i32::MAX as u32 - 1] {
                let inputs = resume_inputs(root, &run, &trainer, steps)?;
                assert_eq!((inputs.from, inputs.expected), (250, 2));
                assert_eq!(inputs.state, root.join("flash-output/state-step000250.bin"));
                expected["steps"] = steps.into();
                assert_eq!(serde_json::to_value(inputs.settings)?, expected);
                assert_eq!(saved.steps, 500);
            }
            for steps in [0, 249, 250, i32::MAX as u32, u32::MAX] {
                assert!(resume_inputs(root, &run, &trainer, steps).is_err());
            }
        }
        Ok(())
    }

    #[test]
    fn flash_resume_inputs_require_recording_run_and_valid_saved_settings() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let (mut run, trainer) = resume_fixture(root, Target::Lm)?;
        let reject = |run: &Run| assert!(resume_inputs(root, run, &trainer, 501).is_err());
        run.status = RunStatus::Running;
        reject(&run);
        run.status = RunStatus::Failed;
        resume_inputs(root, &run, &trainer, 501)?;
        run.engine = "other".into();
        reject(&run);
        run.engine = "hotstep".into();
        let mut flash = run.flash_settings.take().unwrap();
        reject(&run);
        flash.settings.steps = 0;
        run.flash_settings = Some(flash.clone());
        reject(&run);
        flash.settings = Settings { holdout: 0, ..Settings::default() };
        flash.source = Source::Prompts;
        run.flash_settings = Some(flash.clone());
        reject(&run);
        flash.source = Source::Recordings;
        flash.profile = " ".into();
        run.flash_settings = Some(flash);
        reject(&run);
        Ok(())
    }

    #[test]
    fn flash_resume_inputs_require_matching_verified_identities() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let (mut run, trainer) = resume_fixture(root, Target::Lm)?;
        run.trainer = None;
        assert!(resume_inputs(root, &run, &trainer, 501).is_err());
        for change in 0..7 {
            let mut other = trainer.clone();
            match change {
                0 => other.id = "other".into(),
                1 => other.version = "2".into(),
                2 => other.optimizer_format = "flash-state-v2".into(),
                3 => other.weights_revision = "other".into(),
                4 => other.generation = None,
                5 => other.generation = Some(String::new()),
                _ => other.generation = Some("b".repeat(64)),
            }
            run.trainer = Some(trainer.clone());
            assert!(resume_inputs(root, &run, &other, 501).is_err());
            run.trainer = Some(other.clone());
            assert!(resume_inputs(root, &run, &trainer, 501).is_err());
            if change != 6 {
                assert!(resume_inputs(root, &run, &other, 501).is_err());
            }
        }
        Ok(())
    }

    #[test]
    fn flash_resume_inputs_reject_bad_dataset_and_trigger() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let (mut run, trainer) = resume_fixture(root, Target::Lm)?;
        let path = root.join("dataset.json");
        let reject = |run: &Run| assert!(resume_inputs(root, run, &trainer, 501).is_err());
        for samples in [
            json!(null), json!({}), json!([]), json!([{"caption":"one"}]),
            json!([{"caption":"one"}, {}]), json!([null, {"caption":"two"}]),
        ] {
            fs::write(&path, json!({"trigger":run.trigger,"samples":samples}).to_string())?;
            reject(&run);
        }
        run.trigger = "bad\0trigger".into();
        fs::write(&path, json!({"trigger":run.trigger,"samples":[{"a":1},{"b":2}]}).to_string())?;
        reject(&run);
        run.trigger = "other".into();
        reject(&run);
        fs::write(&path, "{")?;
        reject(&run);
        fs::remove_file(&path)?;
        reject(&run);
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn flash_resume_inputs_keep_dataset_and_pair_together_during_run_swap() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("run");
        let moved = temp.path().join("moved");
        let replacement = temp.path().join("replacement");
        fs::create_dir(&root)?;
        resume_fixture(&root, Target::Lm)?;
        let directory = Directory::open(&root)?.unwrap();
        let dataset_path = directory.anchor.join("dataset.json");
        let dataset = open_direct(&dataset_path, false)?;

        let output = replacement.join("flash-output");
        fs::create_dir_all(&output)?;
        fs::write(output.join("state-step000500.bin"), state(LM, 500, 1.))?;
        fs::write(output.join("adapter-step000500.safetensors"), b"other")?;
        fs::rename(&root, &moved)?;
        fs::rename(&replacement, &root)?;
        assert!(check_binding(&root, &directory._handle).is_err());
        assert_eq!(latest(&root, Target::Lm)?.unwrap().0, 500);
        let (step, relative_state) = latest_in_directory(&directory, |file, step| {
            validate(file, Target::Lm, step)
        })?.unwrap();
        fs::rename(&root, &replacement)?;
        fs::rename(&moved, &root)?;
        check_binding(&dataset_path, &dataset)?;
        check_binding(&root, &directory._handle)?;
        assert_eq!(step, 250);
        assert_eq!(latest(&root, Target::Lm)?, Some((step, root.join(relative_state))));
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn flash_resume_inputs_reject_redirected_run_and_dataset() -> Result<()> {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let (run, trainer) = resume_fixture(root, Target::Lm)?;
        let alias = root.join("alias");
        symlink(root, &alias)?;
        for path in [alias.clone(), alias.join(""), alias.join(".")] {
            assert!(resume_inputs(&path, &run, &trainer, 501).is_err());
        }
        let dataset = root.join("dataset.json");
        fs::rename(&dataset, root.join("other"))?;
        symlink("other", dataset)?;
        assert!(resume_inputs(root, &run, &trainer, 501).is_err());
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn flash_resume_inputs_reject_redirected_run() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("run");
        fs::create_dir(&root)?;
        let (run, trainer) = resume_fixture(&root, Target::Dit)?;
        let alias = temp.path().join("alias");
        junction::create(&root, &alias)?;
        assert!(resume_inputs(&alias, &run, &trainer, 501).is_err());
        junction::delete(&alias)?;
        Ok(())
    }

    #[test]
    fn flash_resume_inputs_never_roll_back_a_broken_newest_pair() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let (run, trainer) = resume_fixture(root, Target::Dit)?;
        let output = root.join("flash-output");
        let newest = output.join("state-step000500.bin");
        fs::write(&newest, state(DIT, 500, 1.))?;
        assert!(resume_inputs(root, &run, &trainer, 501).is_err());
        fs::write(output.join("adapter-step000500.safetensors"), b"adapter")?;
        assert_eq!(resume_inputs(root, &run, &trainer, 501)?.from, 500);
        for invalid in [state(LM, 500, 1.), state(DIT, 499, 1.), vec![0]] {
            fs::write(&newest, invalid)?;
            assert!(resume_inputs(root, &run, &trainer, 501).is_err());
        }
        Ok(())
    }

    #[test]
    fn selects_newest_numeric_pair_before_validation() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let output = root.join("flash-output");
        assert_eq!(latest(root, Target::Lm)?, None);
        fs::create_dir(&output)?;
        for name in [
            "state-step1000001.bin.tmp", "adapter-step1000001.safetensors",
            "state-step000000.bin", "state-step1.bin", "state-step01000002.bin",
            "state-step2147483647.bin", "state-step+00001.bin", "other.bin",
        ] {
            fs::write(output.join(name), b"ignored")?;
        }
        assert_eq!(latest(root, Target::Lm)?, None);
        let newest = output.join("state-step1000000.bin");
        let adapter = output.join("adapter-step1000000.safetensors");
        let mut bytes = state(DIT, 1_000_000, 0.5);
        bytes.extend(2u64.to_le_bytes());
        bytes.extend([0, 1]);
        fs::write(&newest, bytes)?;
        fs::write(output.join("state-step999999.bin"), state(DIT, 999_999, 1.))?;
        fs::write(output.join("adapter-step999999.safetensors"), b"old")?;
        assert!(latest(root, Target::Dit).is_err());
        fs::write(&adapter, b"")?;
        assert!(latest(root, Target::Dit).is_err());
        fs::write(&adapter, b"new")?;
        assert_eq!(latest(root, Target::Dit)?, Some((1_000_000, newest.clone())));
        assert!(latest(root, Target::Lm).is_err());
        fs::write(newest, b"broken")?;
        assert!(latest(root, Target::Dit).is_err());
        Ok(())
    }

    #[test]
    fn rejects_invalid_identity_fields_lengths_and_incomplete_records() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let output = root.join("flash-output");
        fs::create_dir(&output)?;
        let path = output.join("state-step000001.bin");
        fs::write(output.join("adapter-step000001.safetensors"), b"a")?;
        let good = state(LM, 1, 1.);
        fs::write(&path, &good)?;
        assert_eq!(latest(root, Target::Lm)?, Some((1, path.clone())));
        assert!(latest(root, Target::Dit).is_err());
        let reject = |bytes: &[u8]| -> Result<()> {
            fs::write(&path, bytes)?;
            assert!(latest(root, Target::Lm).is_err());
            Ok(())
        };
        for len in 0..good.len() {
            reject(&good[..len])?;
        }
        for identity in [
            LM.replace("v2", "v1"), LM.replace("lm=", "dit="),
            LM.replace("012", "01g"), LM.replace("f ", "f0 "), LM.replace("f ", "f:"),
        ] {
            reject(&state(&identity, 1, 1.))?;
        }
        reject(&state(LM, 2, 1.))?;
        reject(&state(LM, 1, f64::NAN))?;
        reject(&state(LM, 1, f64::INFINITY))?;
        let mut bad = good.clone();
        bad[7] = 1;
        reject(&bad)?;
        let rng = 16 + LM.len() + 4 + 8;
        for offset in [8, rng, rng + 11] {
            for length in [0u64, 1_048_576, u64::MAX] {
                let mut bad = good.clone();
                bad[offset..offset + 8].copy_from_slice(&length.to_le_bytes());
                reject(&bad)?;
            }
        }
        for tail in [vec![1], vec![0; 8], 1u64.to_le_bytes().to_vec()] {
            let mut bad = good.clone();
            bad.extend(tail);
            reject(&bad)?;
        }
        Ok(())
    }

    #[test]
    fn directories_cannot_replace_checkpoint_files() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let output = root.join("flash-output");
        fs::create_dir(&output)?;
        fs::write(output.join("state-step000001.bin"), state(LM, 1, 1.))?;
        fs::create_dir(output.join("adapter-step000001.safetensors"))?;
        assert!(latest(root, Target::Lm).is_err());
        fs::create_dir(output.join("state-step000002.bin"))?;
        fs::write(output.join("adapter-step000002.safetensors"), b"a")?;
        assert!(latest(root, Target::Lm).is_err());
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn pinned_output_prevents_replacement_and_rejects_junctions() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let output = root.join("flash-output");
        let moved = root.join("moved");
        fs::create_dir(&output)?;
        fs::write(output.join("state-step000001.bin"), state(LM, 1, 1.))?;
        fs::write(output.join("adapter-step000001.safetensors"), b"a")?;
        let pinned = Directory::open(&output)?.unwrap();
        assert!(fs::rename(&output, &moved).is_err());
        drop(pinned);
        fs::rename(&output, &moved)?;
        junction::create(&moved, &output)?;
        assert!(latest(root, Target::Lm).is_err());
        junction::delete(&output)?;
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn latest_rejects_name_replacements_before_returning_a_path() -> Result<()> {
        use std::os::unix::fs::symlink;
        for entry in ["run", "flash-output", "state", "adapter"] {
            let temp = tempfile::tempdir()?;
            let run = temp.path().join("run");
            let output = run.join("flash-output");
            let outside = temp.path().join("outside");
            let name = "state-step000001.bin";
            let adapter = "adapter-step000001.safetensors";
            for dir in [&output, &outside] {
                fs::create_dir_all(dir)?;
                fs::write(dir.join(name), state(LM, 1, 1.))?;
                fs::write(dir.join(adapter), b"a")?;
            }
            let result = latest_with_validator(&run, |file, step| {
                validate(file, Target::Lm, step)?;
                match entry {
                    "run" => {
                        let moved = temp.path().join("moved");
                        fs::rename(&run, &moved)?;
                        symlink(moved, &run)?;
                    }
                    "flash-output" => {
                        fs::rename(&output, run.join("moved"))?;
                        symlink(&outside, &output)?;
                    }
                    "state" => fs::rename(outside.join(name), output.join(name))?,
                    "adapter" => fs::rename(outside.join(adapter), output.join(adapter))?,
                    _ => unreachable!(),
                }
                Ok(())
            });
            assert_eq!(
                result.unwrap_err().to_string(),
                "Flash checkpoint replaced during validation",
                "{entry}"
            );
        }
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn replacement_after_listing_cannot_redirect_open_handles() -> Result<()> {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let output = root.join("flash-output");
        let outside = tempfile::tempdir()?;
        let name = "state-step000001.bin";
        fs::create_dir(&output)?;
        fs::write(output.join(name), b"broken")?;
        fs::write(outside.path().join(name), state(LM, 1, 1.))?;
        let pinned = Directory::open(&output)?.unwrap();
        assert_eq!(fs::read_dir(&pinned.anchor)?.next().unwrap()?.file_name(), name);
        let moved = root.join("moved");
        fs::rename(&output, &moved)?;
        symlink(outside.path(), &output)?;
        let path = pinned.anchor.join(name);
        let opened = open_direct(&path, false)?;
        fs::remove_file(moved.join(name))?;
        symlink(outside.path().join(name), moved.join(name))?;
        assert!(open_direct(&path, false).is_err());
        assert!(validate(&opened, Target::Lm, 1).is_err());
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn rejects_redirected_output_state_and_adapter() -> Result<()> {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let outside = tempfile::tempdir()?;
        let output = root.join("flash-output");
        symlink(outside.path(), &output)?;
        assert!(latest(root, Target::Lm).is_err());
        fs::remove_file(&output)?;
        fs::create_dir(&output)?;
        let external = outside.path().join("state");
        fs::write(&external, state(LM, 1, 1.))?;
        let path = output.join("state-step000001.bin");
        let adapter = output.join("adapter-step000001.safetensors");
        symlink(&external, &path)?;
        fs::write(&adapter, b"a")?;
        assert!(latest(root, Target::Lm).is_err());
        fs::remove_file(&path)?;
        fs::copy(&external, path)?;
        fs::remove_file(&adapter)?;
        symlink(external, adapter)?;
        assert!(latest(root, Target::Lm).is_err());
        Ok(())
    }
}
