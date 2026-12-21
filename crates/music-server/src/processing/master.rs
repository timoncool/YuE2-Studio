use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::{bail, ensure, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{remix, RemixSettings, RunSource};
use crate::{audio_pcm, library};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MasterRequest {
    pub revision: String,
    pub levels: BTreeMap<String, f32>,
    pub pans: BTreeMap<String, f32>,
}

impl MasterRequest {
    pub(crate) fn validate(&self, active: &[String]) -> Result<()> {
        ensure!(!self.revision.trim().is_empty(), "Missing stem revision.");
        let first = active.first().context("No active stems.")?;
        // Validate the separator's names before using any of them as file names.
        RunSource {
            path: PathBuf::new(),
            stem: Some(first.clone()),
            stems: active.iter().map(|name| (name.clone(), PathBuf::new())).collect(),
        }
        .validate_remix_stems()?;
        ensure!(
            self.levels.len() == active.len() && self.pans.len() == active.len(),
            "Expected one level and pan per active stem."
        );
        for name in active {
            let level = self.levels.get(name).with_context(|| format!("Missing level for {name}."))?;
            let pan = self.pans.get(name).with_context(|| format!("Missing pan for {name}."))?;
            ensure!((0.0..=2.0).contains(level), "Invalid level for {name}.");
            ensure!((-1.0..=1.0).contains(pan), "Invalid pan for {name}.");
        }
        ensure!(self.levels.values().any(|&level| level > 0.0), "All stems are muted.");
        Ok(())
    }
}

pub(crate) fn save(
    library: &library::Library,
    id: &str,
    snapshot: &Path,
    active: &[String],
    request: &MasterRequest,
) -> Result<String> {
    request.validate(active)?;
    let stems: Vec<_> = active.iter()
        .map(|name| (name.clone(), snapshot.join(format!("{name}.wav"))))
        .collect();
    let source = RunSource {
        path: stems[0].1.clone(),
        stem: Some(stems[0].0.clone()),
        stems,
    };
    let settings = RemixSettings {
        levels: request.levels.clone(),
        pans: request.pans.clone(),
        limit: true,
    };
    let mixed = remix(&source, &audio_pcm::decode_stereo(&source.path)?, &settings)?;
    if let Some(problem) = audio_pcm::stereo_problem(&mixed) {
        bail!("Cannot save a stem mix with {problem}.");
    }
    let duration = mixed.frames() as f64 / f64::from(mixed.rate);
    let audio = audio_pcm::wav24_bytes(&mixed)?;
    let original = library.get_song(id)?
        .filter(|song| !library::is_trashed(song))
        .context("The source song is gone or in the trash.")?;
    let derived = crate::derivation(&original, "stem_mix", json!({
        "revision": request.revision,
        "levels": request.levels,
        "pans": request.pans,
    }));
    let saved = library.import_audio_song(library::AudioImportInput {
        title: format!("{} · Mix", original.title),
        caption: original.caption.clone(),
        lyrics: original.lyrics.clone(),
        metadata: json!({ "derived": derived, "duration_seconds": duration }),
        generation_settings: Value::Null,
        engine_id: "stem_mix".into(),
        profile_id: None,
        source: "stem_mix".into(),
        audio_extension: "wav".into(),
        audio,
    })?.song;
    if let Err(error) = crate::copy_library_cover(library, &original, &saved.id) {
        eprintln!("[ERROR] stem mix: copy cover to {}: {error:#}", saved.id);
    }
    Ok(saved.id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use audio_post::Stereo;
    use std::fs;

    fn fixture(root: &Path, metadata: Value) -> (library::Library, library::Song, PathBuf) {
        let media = root.join("media");
        fs::create_dir(&media).unwrap();
        let library = library::Library::open_at(root.join("library.sqlite"), media.clone()).unwrap();
        let snapshot = media.join("snapshot");
        fs::create_dir(&snapshot).unwrap();
        let original = library.import_audio_song(library::AudioImportInput {
            title: "Original".into(),
            caption: "Style".into(),
            lyrics: "Words".into(),
            metadata,
            generation_settings: json!({"seed": 42}),
            engine_id: "test".into(),
            profile_id: None,
            source: "test".into(),
            audio_extension: "wav".into(),
            audio: audio_pcm::wav24_bytes(&Stereo::new(vec![0.2; 48], vec![-0.2; 48], 48_000)).unwrap(),
        }).unwrap().song;
        (library, original, snapshot)
    }

    fn request(active: &[String]) -> MasterRequest {
        MasterRequest {
            revision: "rev1".into(),
            levels: active.iter().map(|name| (name.clone(), 1.0)).collect(),
            pans: active.iter().map(|name| (name.clone(), 0.0)).collect(),
        }
    }

    #[test]
    fn saves_independent_pcm_mixes_without_changing_source_or_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let (library, original, snapshot) = fixture(root.path(), json!({}));
        let path = original.audio_path.as_ref().unwrap();
        let before = fs::read(path).unwrap();
        let active = ["vocals", "other", "bass"].map(String::from);
        let mut mix = request(&active);
        mix.levels.insert("vocals".into(), 0.5);
        mix.levels.insert("bass".into(), 0.0);
        mix.pans.insert("vocals".into(), -1.0);
        mix.pans.insert("other".into(), 1.0);
        let mut files = Vec::new();
        for (name, left, right) in [
            ("vocals", 0.25, 0.125),
            ("other", -0.5, 0.125),
            ("bass", 0.75, 0.75),
        ] {
            let file = snapshot.join(format!("{name}.wav"));
            audio_pcm::write_wav_f32(&file, &Stereo::new(vec![left; 48], vec![right; 48], 48_000)).unwrap();
            files.push((file.clone(), fs::read(file).unwrap()));
        }
        let expected = audio_pcm::wav24_bytes(&Stereo::new(vec![0.1875; 48], vec![-0.375; 48], 48_000)).unwrap();
        let first = save(&library, &original.id, &snapshot, &active, &mix).unwrap();
        let second = save(&library, &original.id, &snapshot, &active, &mix).unwrap();
        assert_ne!(first, second);
        assert_eq!(library.list_songs().unwrap().len(), 3);
        for id in [first, second] {
            assert_ne!(id, original.id);
            let song = library.get_song(&id).unwrap().unwrap();
            assert_eq!(song.title, "Original · Mix");
            assert_eq!(song.caption, original.caption);
            assert_eq!(song.lyrics, original.lyrics);
            assert_eq!(song.engine_id, "stem_mix");
            assert_eq!(song.source, "stem_mix");
            assert!(song.generation_settings.is_null());
            assert_eq!(song.metadata["duration_seconds"], 0.001);
            assert_eq!(song.metadata["derived"], json!({
                "from": original.id, "from_title": original.title, "tool": "stem_mix",
                "settings": {"revision": "rev1", "levels": mix.levels, "pans": mix.pans}
            }));
            assert_eq!(fs::read(song.audio_path.unwrap()).unwrap(), expected);
        }
        let unchanged = library.get_song(&original.id).unwrap().unwrap();
        assert_eq!(unchanged.title, original.title);
        assert_eq!(unchanged.metadata, original.metadata);
        assert_eq!(unchanged.audio_path, original.audio_path);
        assert_eq!(fs::read(path).unwrap(), before);
        for (file, bytes) in files {
            assert_eq!(fs::read(file).unwrap(), bytes);
        }
    }

    #[test]
    fn accepts_each_separator_and_subsets() {
        for family in crate::separation::STEM_FAMILIES {
            let active: Vec<_> = family.iter().map(|name| name.to_string()).collect();
            for names in [&active[..], &active[1..], &active[..1]] {
                request(names).validate(names).unwrap();
            }
        }
    }

    #[test]
    fn rejects_invalid_snapshots_and_controls_before_import() {
        let root = tempfile::tempdir().unwrap();
        let (library, original, snapshot) = fixture(root.path(), json!({}));
        let reject = |names: &[String], mix: &MasterRequest| {
            assert!(mix.validate(names).is_err());
            assert!(save(&library, &original.id, &snapshot, names, mix).is_err());
        };
        for names in [vec![], vec!["vocals", "vocals"], vec!["../bad"], vec!["other", "ac_guitar"]] {
            let active: Vec<_> = names.into_iter().map(String::from).collect();
            reject(&active, &request(&active));
        }
        let active = ["vocals".to_string()];
        for revision in ["", "   "] {
            reject(&active, &MasterRequest { revision: revision.into(), ..request(&active) });
        }
        for value in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -1.1, 2.1] {
            let mut mix = request(&active);
            mix.levels.insert("vocals".into(), value);
            reject(&active, &mix);
            let mut mix = request(&active);
            mix.pans.insert("vocals".into(), value);
            reject(&active, &mix);
        }
        let mut muted = request(&active);
        muted.levels.insert("vocals".into(), 0.0);
        reject(&active, &muted);
        for controls in [BTreeMap::new(), BTreeMap::from([("bass".into(), 0.5)]),
            BTreeMap::from([("vocals".into(), 1.0), ("bass".into(), 0.5)])] {
            reject(&active, &MasterRequest { levels: controls.clone(), ..request(&active) });
            reject(&active, &MasterRequest { pans: controls, ..request(&active) });
        }
        for body in [
            json!({"revision": "rev1", "levels": {}, "pans": {}, "limit": false}),
            json!({"revision": "rev1", "levels": {}}),
            json!({"revision": "rev1", "levels": {"vocals": "loud"}, "pans": {"vocals": 0}}),
        ] {
            assert!(serde_json::from_value::<MasterRequest>(body).is_err());
        }
        assert!(save(&library, &original.id, &snapshot, &active, &request(&active)).is_err());
        assert_eq!(library.list_songs().unwrap().len(), 1);
    }

    #[test]
    fn refuses_missing_or_trashed_original_and_silent_audio() {
        for metadata in [json!({}), json!({"deleted_at": "2026-12-21"})] {
            let root = tempfile::tempdir().unwrap();
            let (library, original, snapshot) = fixture(root.path(), metadata);
            let count = library.list_songs().unwrap().len();
            let active = ["vocals".to_string()];
            let file = snapshot.join("vocals.wav");
            let mix = request(&active);
            audio_pcm::write_wav_f32(&file, &Stereo::new(vec![0.0; 48], vec![0.0; 48], 48_000)).unwrap();
            let error = save(&library, &original.id, &snapshot, &active, &mix).unwrap_err();
            assert!(error.to_string().contains("silence"), "{error}");

            audio_pcm::write_wav_f32(&file, &Stereo::new(vec![0.25; 48], vec![-0.25; 48], 48_000)).unwrap();
            let id = if library::is_trashed(&original) { original.id.as_str() } else { "missing" };
            let error = save(&library, id, &snapshot, &active, &mix).unwrap_err();
            assert!(error.to_string().contains("source song"), "{error}");
            assert_eq!(library.list_songs().unwrap().len(), count);
        }
    }
}
