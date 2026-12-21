use super::Entry;
use anyhow::{Context, Result, ensure};
use std::{
    fs::{self, File},
    io::{BufReader, Read},
    path::Path,
};

pub(super) fn check(root: &Path, row: &Entry, frames: usize) -> Result<()> {
    let directory = root.join("topk");
    ensure!(
        fs::symlink_metadata(&directory)?.is_dir() && directory.canonicalize()? == directory,
        "Unexpected Flash topk directory"
    );
    for (field, suffix, dtype) in [
        (&row.topk_ids, "ids", "<i4"),
        (&row.topk_probs, "probs", "<f4"),
    ] {
        let relative = format!("topk/{}.{suffix}.npy", row.id);
        ensure!(field.as_str() == Some(relative.as_str()), "Invalid Flash topk {suffix} path");
        let path = root.join(relative);
        ensure!(
            fs::symlink_metadata(&path)?.is_file() && path.canonicalize()? == path,
            "Unexpected Flash topk {suffix} file"
        );
        let file = File::open(path)?;
        let metadata = file.metadata()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            ensure!(metadata.nlink() == 1, "Linked Flash topk file");
        }
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{
                BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
            };
            let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
            // SAFETY: the file owns the live handle and info is writable for the call.
            if unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, info.as_mut_ptr()) } == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            // SAFETY: a successful call initialized the entire structure.
            let info = unsafe { info.assume_init() };
            ensure!(info.nNumberOfLinks == 1, "Linked Flash topk file");
        }

        const ROW_BYTES: usize = 8 * 4;
        let dict = format!("{{'descr': '{dtype}', 'fortran_order': False, 'shape': ({frames}, 8), }}");
        let header_len = (10 + dict.len() + 1).next_multiple_of(64) - 10;
        let size = frames.checked_mul(ROW_BYTES)
            .and_then(|bytes| bytes.checked_add(10 + header_len))
            .context("Flash topk size overflow")?;
        ensure!(metadata.len() == size as u64, "Invalid Flash topk length");
        let mut expected = b"\x93NUMPY\x01\x00".to_vec();
        expected.extend(u16::try_from(header_len)?.to_le_bytes());
        expected.extend(dict.as_bytes());
        expected.resize(10 + header_len - 1, b' ');
        expected.push(b'\n');
        let mut reader = BufReader::new(file);
        let mut header = vec![0; expected.len()];
        reader.read_exact(&mut header)?;
        ensure!(header == expected, "Invalid Flash topk {suffix} header");

        let mut bytes = [0; ROW_BYTES];
        for _ in 0..frames {
            reader.read_exact(&mut bytes)?;
            let mut positive = false;
            for chunk in bytes.chunks_exact(4) {
                if suffix == "ids" {
                    ensure!(u32::from_le_bytes(chunk.try_into()?) < 32768, "Invalid Flash topk ID");
                } else {
                    let probability = f32::from_le_bytes(chunk.try_into()?);
                    ensure!((0.0..=1.0).contains(&probability), "Invalid Flash topk probability");
                    positive |= probability > 0.0;
                }
            }
            ensure!(suffix == "ids" || positive, "Empty Flash topk probability row");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::training::flash::tests::npy;

    const IDS: &str = "{'descr': '<i4', 'fortran_order': False, 'shape': (2, 8), }";
    const PROBS: &str = "{'descr': '<f4', 'fortran_order': False, 'shape': (2, 8), }";

    fn fixture() -> Result<(tempfile::TempDir, Entry)> {
        let dir = tempfile::tempdir()?;
        let row = serde_json::from_str(r#"{"id":"a","tokens":"tokens/a.npy","caption":"jazz",
            "topk_ids":"topk/a.ids.npy","topk_probs":"topk/a.probs.npy"}"#)?;
        let topk = dir.path().join("topk");
        fs::create_dir(&topk)?;
        fs::write(topk.join("a.ids.npy"), npy(1, IDS, &32767i32.to_le_bytes().repeat(16)))?;
        let mut probabilities = vec![0; 64];
        probabilities[..4].copy_from_slice(&0.148f32.to_le_bytes());
        probabilities[60..].copy_from_slice(&0.962f32.to_le_bytes());
        fs::write(topk.join("a.probs.npy"), npy(1, PROBS, &probabilities))?;
        Ok((dir, row))
    }

    #[test]
    fn flash_soft_native_header_and_payload_length() -> Result<()> {
        let (dir, row) = fixture()?;
        let root = dir.path().canonicalize()?;
        check(&root, &row, 2)?;
        let path = root.join("topk/a.ids.npy");
        for header in [
            PROBS.to_string(), IDS.replace("<i4", ">i4"), IDS.replace("False", "True"),
            IDS.replace("2, 8", "8, 2"), IDS.replace("2, 8", "16,"),
        ] {
            fs::write(&path, npy(1, &header, &[0; 64]))?;
            assert!(check(&root, &row, 2).is_err());
        }
        for (version, size) in [(2, 64), (3, 64), (1, 63), (1, 65)] {
            fs::write(&path, npy(version, IDS, &vec![0; size]))?;
            assert!(check(&root, &row, 2).is_err());
        }
        for index in [0, 6, 8, 9, 10, 126, 127] {
            let mut bytes = npy(1, IDS, &[0; 64]);
            bytes[index] ^= 1;
            fs::write(&path, bytes)?;
            assert!(check(&root, &row, 2).is_err());
        }
        Ok(())
    }

    #[test]
    fn flash_soft_ranges_and_nonempty_rows() -> Result<()> {
        let (dir, row) = fixture()?;
        let root = dir.path().canonicalize()?;
        let ids = root.join("topk/a.ids.npy");
        let probs = root.join("topk/a.probs.npy");
        for id in [-1i32, 32768] {
            let mut data = [0; 64];
            data[60..].copy_from_slice(&id.to_le_bytes());
            fs::write(&ids, npy(1, IDS, &data))?;
            assert!(check(&root, &row, 2).is_err());
        }
        fs::write(&ids, npy(1, IDS, &[0; 64]))?;
        check(&root, &row, 2)?;
        for probability in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -0.01, 1.01, 0.0, 1.0] {
            let mut data = [0; 64];
            data[..4].copy_from_slice(&1f32.to_le_bytes());
            data[60..].copy_from_slice(&probability.to_le_bytes());
            fs::write(&probs, npy(1, PROBS, &data))?;
            assert_eq!(check(&root, &row, 2).is_ok(), probability == 1.0);
        }
        fs::write(probs, npy(1, IDS, &0.1f32.to_le_bytes().repeat(16)))?;
        assert!(check(&root, &row, 2).is_err());
        Ok(())
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn flash_soft_rejects_redirected_files() -> Result<()> {
        let (dir, row) = fixture()?;
        let root = dir.path().canonicalize()?;
        let path = root.join("topk/a.probs.npy");
        let alias = root.join("other.npy");
        fs::rename(&path, &alias)?;
        assert!(check(&root, &row, 2).is_err());
        fs::hard_link(&alias, &path)?;
        assert!(check(&root, &row, 2).is_err());
        #[cfg(unix)]
        {
            fs::remove_file(&path)?;
            std::os::unix::fs::symlink(&alias, &path)?;
            assert!(check(&root, &row, 2).is_err());
            fs::remove_file(&path)?;
            fs::rename(alias, path)?;
            fs::rename(root.join("topk"), root.join("other"))?;
            std::os::unix::fs::symlink(root.join("other"), root.join("topk"))?;
            assert!(check(&root, &row, 2).is_err());
        }
        Ok(())
    }
}
