use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::sync::RwLock;

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};

use super::{STEM_FAMILIES, known_stems};

// A reader must not mistake the rename gap for a song without a manifest.
static SNAPSHOT: RwLock<()> = RwLock::new(());

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u8,
    names: Vec<String>,
}

impl Manifest {
    fn validate(&self) -> Result<()> {
        ensure!(self.version == 1, "unknown stem manifest version");
        let mut unique = HashSet::new();
        ensure!(!self.names.is_empty() && self.names.iter().all(|name| unique.insert(name)),
            "empty or duplicate stems");
        ensure!(STEM_FAMILIES.iter().any(|family| {
            self.names.iter().all(|name| family.contains(&name.as_str()))
        }), "unknown or incompatible stems");
        Ok(())
    }
}

pub(crate) fn manifest_path(media: &Path, id: &str) -> Result<PathBuf> {
    ensure!(!id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
        "invalid stem song id");
    #[cfg(windows)]
    ensure!(!matches!(id.to_ascii_uppercase().as_bytes(),
        b"CON" | b"PRN" | b"AUX" | b"NUL" | [b'C', b'O', b'M', b'0'..=b'9'] | [b'L', b'P', b'T', b'0'..=b'9']),
        "reserved stem song id");
    Ok(media.join(format!("{id}.ums-stems.json")))
}

fn metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    match path.symlink_metadata() {
        Ok(info) => {
            ensure!(!info.is_symlink(), "unexpected link: {}", path.display());
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
                ensure!(info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
                    "unexpected reparse point: {}", path.display());
            }
            Ok(Some(info))
        }
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn regular_file(path: &Path) -> Result<bool> {
    let Some(info) = metadata(path)? else { return Ok(false) };
    ensure!(info.is_file(), "not a stem file: {}", path.display());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(info.nlink() == 1, "hard-linked stem: {}", path.display());
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle};
        let file = fs::File::open(path)?;
        let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
        // The handle stays live and Windows initializes the structure on success.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, info.as_mut_ptr()) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        ensure!(unsafe { info.assume_init() }.nNumberOfLinks == 1,
            "hard-linked stem: {}", path.display());
    }
    Ok(true)
}

fn ensure_backup_free(target: &Path) -> Result<()> {
    let backup = PathBuf::from(format!("{}.earlier", target.to_str().context("invalid stem path")?));
    ensure!(metadata(&backup)?.is_none(), "occupied backup: {}", backup.display());
    Ok(())
}

fn read_manifest(path: &Path) -> Result<Option<Manifest>> {
    if !regular_file(path)? {
        ensure_backup_free(path)?;
        return Ok(None);
    }
    let bytes = fs::read(path)?;
    // Serde also accepts a positional array for a derived struct.
    ensure!(bytes.trim_ascii_start().starts_with(b"{"), "expected a stem manifest object");
    let manifest: Manifest = serde_json::from_slice(&bytes)?;
    manifest.validate()?;
    Ok(Some(manifest))
}

fn snapshot(media: &Path, id: &str) -> Result<Vec<String>> {
    let _read = SNAPSHOT.read().expect("stem snapshot lock poisoned");
    let path = manifest_path(media, id)?;
    ensure!(metadata(media)?.is_some_and(|info| info.is_dir()), "invalid media directory");
    let has_stem = |name: &str| -> Result<bool> {
        let wav = media.join(format!("{id}-{name}.wav"));
        ensure_backup_free(&wav)?;
        regular_file(&wav)
    };
    if let Some(manifest) = read_manifest(&path)? {
        for name in &manifest.names {
            ensure!(has_stem(name)?, "missing active stem {name}");
        }
        return Ok(manifest.names);
    }
    let mut names = Vec::new();
    for &name in known_stems() {
        if has_stem(name)? {
            names.push(name.to_owned());
        }
    }
    let legacy = Manifest { version: 1, names };
    if !legacy.names.is_empty() {
        legacy.validate()?;
    }
    Ok(legacy.names)
}

pub(crate) fn names(media: &Path, id: &str) -> Vec<String> {
    match snapshot(media, id) {
        Ok(names) => names,
        Err(error) => {
            eprintln!("Cannot read stem snapshot for {id}: {error:#}");
            Vec::new()
        }
    }
}

pub(crate) fn publish(
    media: &Path,
    id: &str,
    revisions: &crate::StemRevisions,
    staged: &[(String, PathBuf)],
    protected: &HashSet<PathBuf>,
) -> Result<()> {
    let _write = SNAPSHOT.write().expect("stem snapshot lock poisoned");
    let media = std::path::absolute(media)?;
    let path = manifest_path(&media, id)?;
    let manifest = Manifest {
        version: 1,
        names: staged.iter().map(|(name, _)| name.clone()).collect(),
    };
    manifest.validate()?;
    ensure!(metadata(&media)?.is_some_and(|info| info.is_dir()), "invalid media directory");
    let root = media.canonicalize()?;
    read_manifest(&path)?;

    let check_target = |target: &Path| -> Result<()> {
        ensure_backup_free(target)?;
        if regular_file(target)? {
            #[cfg(windows)]
            ensure!(!target.metadata()?.permissions().readonly(),
                "cannot replace read-only target {}", target.display());
            let actual = target.canonicalize()?;
            ensure!(actual.parent() == Some(root.as_path()) && !protected.contains(&actual),
                "cannot replace {}", target.display());
        }
        Ok(())
    };
    check_target(&path)?;
    let mut sources = HashSet::new();
    let mut moves = Vec::with_capacity(staged.len() + 1);
    for (name, source) in staged {
        ensure!(!source.components().any(|part| part == Component::ParentDir), "invalid staged path");
        let source = std::path::absolute(source)?;
        let relative = source.strip_prefix(&media).context("staged stem outside media")?;
        let mut current = media.clone();
        for component in relative.components() {
            ensure!(matches!(component, Component::Normal(_)), "invalid staged path");
            #[cfg(windows)]
            ensure!(!component.as_os_str().to_string_lossy().contains(':'), "invalid staged stream");
            current.push(component);
            if current != source {
                ensure!(metadata(&current)?.is_some_and(|info| info.is_dir()), "invalid staging directory");
            }
        }
        ensure!(regular_file(&source)?, "missing staged stem {name}");
        let actual = source.canonicalize()?;
        ensure!(actual.starts_with(&root) && actual.parent() != Some(root.as_path())
            && !protected.contains(&actual) && sources.insert(actual), "invalid staged stem {name}");
        let target = media.join(format!("{id}-{name}.wav"));
        check_target(&target)?;
        moves.push((source, target));
    }

    let mut temporary = tempfile::NamedTempFile::new_in(&media)?;
    serde_json::to_writer(temporary.as_file_mut(), &manifest)?;
    let temporary = temporary.into_temp_path();
    moves.push((temporary.to_path_buf(), path));
    crate::rvc_quick::publish_stems(revisions, &moves, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::StemRevisions;

    fn stage(media: &Path, names: &[&str], bytes: &[u8]) -> Vec<(String, PathBuf)> {
        let dir = media.join("stage");
        fs::create_dir_all(&dir).unwrap();
        names.iter().enumerate().map(|(index, name)| {
            let path = dir.join(format!("{index}.wav"));
            fs::write(&path, bytes).unwrap();
            (name.to_string(), path)
        }).collect()
    }

    #[test]
    fn latest_selection_replaces_the_list_but_not_unselected_files() {
        let dir = tempfile::tempdir().unwrap();
        let media = dir.path();
        let revisions = StemRevisions::default();
        let run = |selection: &[&str], bytes: &[u8]| {
            let staged = stage(media, selection, bytes);
            publish(media, "song", &revisions, &staged, &HashSet::new()).unwrap();
            assert_eq!(names(media, "song"), selection);
            assert_eq!(fs::read(media.join("song-vocals.wav")).unwrap(), bytes);
            let json: serde_json::Value = serde_json::from_slice(
                &fs::read(manifest_path(media, "song").unwrap()).unwrap()
            ).unwrap();
            assert_eq!(json, serde_json::json!({"version": 1, "names": selection}));
        };
        run(&super::super::STEMS, b"ht");
        run(&super::super::DEFORMER_STEMS, b"deformer");
        run(&super::super::ROFORMER_STEMS, b"roformer");
        run(&["vocals"], b"solo");
        run(&["wind", "vocals"], b"partial");
        for (stem, bytes) in [("other", "ht"), ("strings", "deformer"), ("instrumental", "roformer")] {
            assert_eq!(fs::read(media.join(format!("song-{stem}.wav"))).unwrap(), bytes.as_bytes());
        }
        fs::remove_file(media.join("song-wind.wav")).unwrap();
        assert!(names(media, "song").is_empty());
    }

    #[test]
    fn legacy_requires_one_family_and_only_applies_without_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let media = dir.path();
        let id = uuid::Uuid::now_v7().to_string();
        let wav = |stem: &str| media.join(format!("{id}-{stem}.wav"));
        fs::write(wav("vocals"), b"voice").unwrap();
        fs::write(wav("other"), b"rest").unwrap();
        assert_eq!(names(media, &id), ["other", "vocals"]);
        fs::write(wav("wind"), b"wind").unwrap();
        assert!(names(media, &id).is_empty());
        fs::remove_file(wav("wind")).unwrap();

        let path = manifest_path(media, &id).unwrap();
        let staged = stage(media, &["vocals"], b"new");
        for invalid in [
            r#" [1,["vocals"]]"#,
            "{", r#"{"version":2,"names":["vocals"]}"#,
            r#"{"version":1,"names":["vocals"],"path":"other"}"#,
            r#"{"version":1,"names":["../other"]}"#,
        ] {
            fs::write(&path, invalid).unwrap();
            assert!(names(media, &id).is_empty());
            assert!(publish(media, &id, &StemRevisions::default(), &staged, &HashSet::new()).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), invalid);
            assert_eq!(fs::read(wav("vocals")).unwrap(), b"voice");
        }
    }

    #[test]
    fn interrupted_wav_swap_hides_both_manifest_and_legacy_snapshots() {
        for legacy in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let media = dir.path();
            let old = stage(media, &["bass", "vocals"], b"old");
            publish(media, "song", &StemRevisions::default(), &old, &HashSet::new()).unwrap();
            if legacy {
                fs::remove_file(manifest_path(media, "song").unwrap()).unwrap();
            }
            assert_eq!(names(media, "song"), ["bass", "vocals"]);
            let vocals = media.join("song-vocals.wav");
            fs::rename(&vocals, media.join("song-vocals.wav.earlier")).unwrap();
            assert!(names(media, "song").is_empty());
            fs::write(&vocals, b"new").unwrap();
            assert!(names(media, "song").is_empty());
        }
    }

    #[test]
    fn interrupted_manifest_swap_never_exposes_a_legacy_mix() {
        let dir = tempfile::tempdir().unwrap();
        let media = dir.path();
        let revisions = StemRevisions::default();
        let old = stage(media, &super::super::STEMS, b"old");
        publish(media, "song", &revisions, &old, &HashSet::new()).unwrap();
        let manifest = manifest_path(media, "song").unwrap();
        let backup = media.join("song.ums-stems.json.earlier");
        let previous = fs::read(&manifest).unwrap();
        fs::write(media.join("song-vocals.wav"), b"new").unwrap();
        fs::rename(&manifest, &backup).unwrap();

        assert!(names(media, "song").is_empty());
        let staged = stage(media, &["vocals"], b"retry");
        assert!(publish(media, "song", &revisions, &staged, &HashSet::new()).is_err());
        assert!(!manifest.exists());
        assert_eq!(fs::read(backup).unwrap(), previous);
        assert_eq!(fs::read(media.join("song-vocals.wav")).unwrap(), b"new");
        assert_eq!(fs::read(media.join("song-other.wav")).unwrap(), b"old");
    }

    #[test]
    fn preflight_rejects_unsafe_moves_before_changing_any_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let media = dir.path().join("media");
        let revisions = StemRevisions::default();
        let old = stage(&media, &["vocals", "bass"], b"old");
        publish(&media, "song", &revisions, &old, &HashSet::new()).unwrap();
        let manifest = manifest_path(&media, "song").unwrap();
        let previous = fs::read(&manifest).unwrap();
        let vocals = media.join("song-vocals.wav");
        let bass = media.join("song-bass.wav");
        let staged = stage(&media, &["bass", "vocals"], b"new");
        let reject = |entries: &[(String, PathBuf)], protected: HashSet<PathBuf>| {
            assert!(publish(&media, "song", &revisions, entries, &protected).is_err());
            assert_eq!(names(&media, "song"), ["vocals", "bass"]);
            assert_eq!(fs::read(&manifest).unwrap(), previous);
            for path in [&vocals, &bass] {
                assert_eq!(fs::read(path).unwrap(), b"old");
            }
            for (_, path) in &staged {
                assert_eq!(fs::read(path).unwrap(), b"new");
            }
        };
        for id in ["", "..", "../song", "dir/song", r"dir\song", "C:song"] {
            assert!(manifest_path(&media, id).is_err());
            assert!(publish(&media, id, &revisions, &staged, &HashSet::new()).is_err());
        }
        for path in [&vocals, &manifest, &staged[1].1] {
            reject(&staged, HashSet::from([path.canonicalize().unwrap()]));
        }
        #[cfg(windows)]
        for path in [&vocals, &manifest] {
            let original = path.metadata().unwrap().permissions();
            let mut readonly = original.clone();
            readonly.set_readonly(true);
            fs::set_permissions(path, readonly).unwrap();
            reject(&staged, HashSet::new());
            fs::set_permissions(path, original).unwrap();
        }
        for path in [&vocals, &manifest] {
            let backup = PathBuf::from(format!("{}.earlier", path.display()));
            fs::write(&backup, b"foreign").unwrap();
            assert!(publish(&media, "song", &revisions, &staged, &HashSet::new()).is_err());
            assert_eq!(fs::read(&backup).unwrap(), b"foreign");
            fs::remove_file(backup).unwrap();
            assert_eq!(names(&media, "song"), ["vocals", "bass"]);
            assert_eq!(fs::read(&manifest).unwrap(), previous);
            assert_eq!(fs::read(&vocals).unwrap(), b"old");
            assert_eq!(fs::read(&bass).unwrap(), b"old");
        }
        reject(&[], HashSet::new());
        for name in ["bass", "instrumental", "unknown", "../vocals"] {
            let mut bad = staged.clone();
            bad[1].0 = name.into();
            reject(&bad, HashSet::new());
        }
        let outside = dir.path().join("outside.wav");
        fs::write(&outside, b"foreign").unwrap();
        let link = media.join("stage/link.wav");
        fs::hard_link(&outside, &link).unwrap();
        for source in [outside.clone(), link, vocals.clone(), media.join("stage"), staged[0].1.clone()] {
            let mut bad = staged.clone();
            bad[1].1 = source;
            reject(&bad, HashSet::new());
        }
        assert_eq!(fs::read(outside).unwrap(), b"foreign");
    }
}
