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
            PathBuf::from(format!("/proc/self/fd/{}", file.as_raw_fd()))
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
    let current = fs::symlink_metadata(path)?;
    ensure!(
        (current.dev(), current.ino()) == (expected.dev(), expected.ino()),
        "Flash checkpoint replaced during validation"
    );
    Ok(())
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
        check_binding(run_dir, &run._handle)?;
    }
    Ok(Some((step, run_dir.join("flash-output").join(name))))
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
