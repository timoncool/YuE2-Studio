// Older songs name one of these two encoders; the sets themselves come from the component catalogue.
const TE_QWEN3_0_6B_Q8: Weight = Weight {
    name: "Qwen3-Embedding-0.6B-Q8_0.gguf",
    bytes: 784_144_960,
    sha256: None,
};
const TE_QWEN3_0_6B_BF16: Weight = Weight {
    name: "Qwen3-Embedding-0.6B-BF16.gguf",
    bytes: 1_196_890_592,
    sha256: None,
};

/// The roles of an ACE-Step set, in the order the engine's model directory is filled.
pub(crate) const ROLES: [&str; 4] = ["dit", "lm", "text_encoder", "vae"];

/// The model sets of the component catalogue in use, built once per catalogue.
fn profiles() -> Result<&'static [Profile]> {
    use crate::components::{self, ModelSets};
    static CACHE: std::sync::Mutex<Option<(ModelSets, &'static [Profile])>> = std::sync::Mutex::new(None);
    let mut cache = CACHE.lock().map_err(|_| anyhow::anyhow!("ACE-Step set cache is poisoned"))?;
    let snapshot = components::model_sets(ENGINE_ID)?;
    if let Some((seen, list)) = cache.as_ref() {
        if seen.same_snapshot(&snapshot) {
            return Ok(*list);
        }
    }
    let leak = |text: &str| -> &'static str { Box::leak(text.to_owned().into_boxed_str()) };
    let list = snapshot.sets()?
        .iter()
        .map(|set| {
            let label = set.label.get("en").with_context(|| format!("ACE-Step set {} has no English name", set.id))?;
            let [dit, lm, encoder, vae] = ROLES.map(|role| snapshot.role_file(set, role));
            let weights = [dit?, lm?, encoder?, vae?].map(|file| {
                let name = file.path.rsplit('/').next().unwrap_or(&file.path);
                Weight { name: leak(name), bytes: file.bytes, sha256: Some(leak(&file.sha256)) }
            });
            Ok(Profile { id: leak(&set.id), label: leak(label), vram_gb: set.vram_gb, weights })
        })
        .collect::<Result<Vec<_>>>()?;
    let list: &'static [Profile] = Box::leak(list.into_boxed_slice());
    *cache = Some((snapshot, list));
    Ok(list)
}

use super::Launch;
use anyhow::{bail, Context, Result};
use serde::Serialize;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};

pub const ENGINE_ID: &str = "acestep-cpp";

#[derive(Clone, Copy)]
struct Weight {
    name: &'static str,
    bytes: u64,
    sha256: Option<&'static str>,
}

struct Profile {
    id: &'static str,
    label: &'static str,
    vram_gb: f64,
    weights: [Weight; 4],
}

#[derive(Debug, Serialize)]
pub struct InstalledProfile {
    pub id: &'static str,
    pub label: &'static str,
    pub vram_gb: f64,
    pub total_bytes: u64,
    pub ready: bool,
    pub missing: Vec<&'static str>,
    pub native_adapters: Vec<crate::adapters::Installed>,
}

pub struct Installation {
    executable: Option<PathBuf>,
    model_roots: Vec<PathBuf>,
    legacy_adapters: Vec<(PathBuf, PathBuf)>,
    data_root: PathBuf,
}

fn installation(data_root: &Path) -> Installation {
    let neighbors = studio_hub_client::neighbors::others(data_root);
    installation_from(
        data_root,
        crate::engine_bundle_root().with_file_name(ENGINE_ID),
        std::env::var_os("ACE_ENGINE_BIN").map(PathBuf::from),
        std::env::var_os("ACE_ENGINE_ROOT").map(PathBuf::from),
        std::env::var_os("ACE_MODELS_ROOT").map(PathBuf::from),
        &neighbors,
    )
}

/// The files of a model set and their exact sizes, `None` for an unknown set.
pub(crate) fn profile_weights(id: &str) -> Result<Option<Vec<(&'static str, u64)>>> {
    Ok(profiles()?
        .iter()
        .find(|profile| profile.id == id)
        .map(|profile| profile.weights.iter().map(|weight| (weight.name, weight.bytes)).collect()))
}

pub(crate) fn profile_ids() -> Result<impl Iterator<Item = &'static str>> {
    Ok(profiles()?.iter().map(|profile| profile.id))
}

pub(crate) fn resolve_installation(data_root: &Path) -> Installation {
    installation(data_root)
}

fn installation_from(
    data_root: &Path,
    packaged: PathBuf,
    engine_bin: Option<PathBuf>,
    engine_root: Option<PathBuf>,
    models_root: Option<PathBuf>,
    neighbors: &[studio_hub_client::neighbors::Neighbor],
) -> Installation {
    let registered = neighbors
        .iter()
        .filter(|entry| entry.app == "ace")
        .map(|entry| entry.data_dir.as_path());
    let managed = data_root.join("engines").join(ENGINE_ID);
    let executable = match (engine_bin, engine_root) {
        (Some(path), _) => usable_executable(&path).then_some(path),
        (None, Some(root)) => find_executable(&root),
        (None, None) => crate::native_music_runtime::installed(data_root, ENGINE_ID)
            .or_else(|| [managed, packaged].iter().find_map(|root| find_executable(root)))
            .or_else(|| {
                // A portable Studio server may predate the current launch protocol.
                if crate::native_music_runtime::has_host_package(ENGINE_ID) {
                    return None;
                }
                registered
                    .clone()
                    .filter_map(Path::parent)
                    .find_map(|install| {
                        // The released Studio stores ace-server under resources/engine
                        // beside its portable data folder.
                        find_executable(&install.join("resources").join("engine"))
                    })
            }),
    };
    let legacy_adapters = registered
        .clone()
        .map(|root| (root.join("models").join(ENGINE_ID), root.join("adapters")))
        .collect();
    let model_roots = match models_root {
        Some(root) => vec![root],
        None => std::iter::once(data_root)
            .chain(registered)
            .map(|root| root.join("models").join(ENGINE_ID))
            .collect(),
    };
    Installation {
        executable,
        model_roots,
        legacy_adapters,
        data_root: data_root.into(),
    }
}

fn usable_executable(path: &Path) -> bool {
    path.metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.len() > 0)
}

fn find_executable(root: &Path) -> Option<PathBuf> {
    let binary = if cfg!(windows) {
        "ace-server.exe"
    } else {
        "ace-server"
    };
    [
        root.to_owned(),
        root.join("bin"),
        root.join("build").join("Release"),
        root.join("build"),
    ]
    .into_iter()
    .map(|dir| dir.join(binary))
    .find(|path| usable_executable(path))
}

fn contains_adapter(directory: &Path, name: &str) -> bool {
    if name.starts_with('.') || name.contains(['/', '\\', ':']) || name.is_empty() {
        return false;
    }
    let path = directory.join(name);
    if name.ends_with(".safetensors") && path.is_file() {
        return true;
    }
    if path.join("adapter_model.safetensors").is_file()
        || path.join("lokr_weights.safetensors").is_file()
    {
        return true;
    }
    path.join("adapter_config.json").is_file()
        && fs::read_dir(path).is_ok_and(|files| {
            files.filter_map(std::result::Result::ok).any(|file| {
                file.path()
                    .extension()
                    .is_some_and(|extension| extension == "safetensors")
                    && file.path().is_file()
            })
        })
}

impl Installation {
    pub(crate) fn executable(&self) -> Option<&Path> {
        self.executable.as_deref()
    }

    pub fn engine_installed(&self) -> bool {
        self.executable.as_deref().is_some_and(usable_executable)
    }

    pub fn adapter_runtime_update(&self) -> bool {
        self.executable.as_deref().is_some_and(|executable| {
            crate::native_music_runtime::requires_adapter_update(
                &self.data_root,
                ENGINE_ID,
                executable,
            )
        })
    }

    pub fn profiles(&self) -> Result<Vec<InstalledProfile>> {
        Ok(profiles()?
            .iter()
            .map(|profile| {
                let (root, mut status) = self.profile_root(profile);
                if status.ready && self.engine_installed() {
                    status.native_adapters = self.profile_adapters(profile, root);
                }
                status
            })
            .collect())
    }

    fn profile_adapters(&self, profile: &Profile, root: &Path) -> Vec<crate::adapters::Installed> {
        let Ok(Some(adapters)) = self.adapter_root(root, None) else {
            return Vec::new();
        };
        let family = if profile.weights[0].name.contains("-xl-") { "xl" } else { "2b" };
        let library = crate::adapters::AdapterLibrary::at(adapters, ENGINE_ID);
        library.installed(None).into_iter().filter(|entry| {
            entry.meta.model.as_deref() == Some(family)
                && entry.meta.slots.iter().any(|slot| slot == "dit")
                && contains_adapter(library.root(), &entry.meta.id)
        }).collect()
    }

    fn profile_root(&self, profile: &Profile) -> (&Path, InstalledProfile) {
        // Choose a complete profile from a single installation. Incomplete
        // candidates are useful for reporting the fewest still-missing files.
        let mut candidates = self
            .model_roots
            .iter()
            .map(|root| (root.as_path(), profile.status(root)));
        let mut best = candidates
            .next()
            .expect("there is always a managed or explicit model directory");
        for candidate in candidates {
            if best.1.ready {
                break;
            }
            if candidate.1.missing.len() < best.1.missing.len() {
                best = candidate;
            }
        }
        best
    }

    pub fn launch(&self, profile_id: &str) -> Result<Launch> {
        let profile = profiles()?
            .iter()
            .find(|profile| profile.id == profile_id)
            .with_context(|| format!("unknown ACE-Step profile {profile_id}"))?;
        self.launch_profile(profile, None)
    }

    pub fn launch_replay(&self, profile_id: &str, replay: &serde_json::Value) -> Result<Launch> {
        let profiles = profiles()?;
        let declared = profiles.iter().find(|profile| profile.id == profile_id);
        let slots = [
            ("synth_model", "dit", 0),
            ("lm_model", "lm", 1),
            ("vae", "vae", 3),
        ];
        if let Some(profile) = declared {
            if slots.iter().all(|(key, _, index)| {
                replay
                    .get(key)
                    .and_then(serde_json::Value::as_str)
                    .is_none_or(|name| name == profile.weights[*index].name)
            }) {
                return self.launch_profile(profile, Some(replay));
            }
        }

        let resolve = |(key, kind, index): (&str, &str, usize)| -> Result<Weight> {
            match replay.get(key).and_then(serde_json::Value::as_str) {
                Some(name) => released_replay_weight(profiles, kind, name)
                    .with_context(|| format!("ACE-Step replay model {name} is not in the released {kind} catalogue")),
                None => declared.map(|profile| profile.weights[index])
                    .with_context(|| format!("ACE-Step replay needs the original {key} filename or a recorded profile")),
            }
        };
        let dit = resolve(slots[0])?;
        let lm = resolve(slots[1])?;
        let vae = resolve(slots[2])?;
        // Older custom sets did not record the text encoder in their replay.
        // The released studio accepts either pinned encoder; prefer the one
        // named by a stored profile, otherwise look for the BF16 file first.
        let encoders =
            if declared.is_some_and(|profile| profile.weights[2].name == TE_QWEN3_0_6B_Q8.name) {
                [TE_QWEN3_0_6B_Q8, TE_QWEN3_0_6B_BF16]
            } else {
                [TE_QWEN3_0_6B_BF16, TE_QWEN3_0_6B_Q8]
            };
        let mut profile = Profile {
            id: "legacy-replay",
            label: "ACE-Step replay",
            vram_gb: 0.0,
            weights: [dit, lm, encoders[0], vae],
        };
        if declared.is_none() && !self.profile_root(&profile).1.ready {
            profile.weights[2] = encoders[1];
            if !self.profile_root(&profile).1.ready {
                profile.weights[2] = encoders[0];
            }
        }
        self.launch_profile(&profile, Some(replay))
    }

    fn adapter_root(
        &self,
        models: &Path,
        replay: Option<&serde_json::Value>,
    ) -> Result<Option<PathBuf>> {
        let own = self.data_root.join("adapters").join(ENGINE_ID);
        let source_dir = self
            .legacy_adapters
            .iter()
            .find(|(root, _)| root == models)
            .map(|(_, path)| path);
        let Some(replay) = replay else {
            return Ok(if own.is_dir() {
                Some(own)
            } else {
                source_dir.filter(|path| path.is_dir()).cloned()
            });
        };
        let required: Vec<_> = super::adapter_names(replay).collect();
        if required.is_empty() {
            return Ok(None);
        }
        for name in &required {
            anyhow::ensure!(
                Path::new(name).file_name().and_then(|path| path.to_str()) == Some(*name),
                "invalid ACE-Step adapter name {name}"
            );
        }
        source_dir.into_iter().chain(std::iter::once(&own))
            .chain(self.legacy_adapters.iter().map(|(_, folder)| folder))
            .find(|folder| required.iter().all(|name| contains_adapter(folder, name)))
            .cloned().map(Some)
            .with_context(|| format!("the ACE-Step replay needs these adapters together in one adapter directory: {}", required.join(", ")))
    }

    fn launch_profile(
        &self,
        profile: &Profile,
        replay: Option<&serde_json::Value>,
    ) -> Result<Launch> {
        self.launch_profile_with(profile, replay, |source, target| fs::hard_link(source, target))
    }

    fn launch_profile_with(
        &self,
        profile: &Profile,
        replay: Option<&serde_json::Value>,
        hard_link: impl Fn(&Path, &Path) -> std::io::Result<()>,
    ) -> Result<Launch> {
        let executable = self
            .executable
            .as_ref()
            .filter(|path| usable_executable(path))
            .with_context(|| {
                format!(
                    "ACE-Step runtime is missing. Install it in Create or select an existing ace-server under {} or ACE_ENGINE_BIN",
                    self.data_root.join("engines").join(ENGINE_ID).display()
                )
            })?;
        let (source, _) = self.profile_root(profile);
        let adapters_root = self.adapter_root(source, replay)?;
        let (models_root, direct_revision) = profile.prepare_directory_with(source, hard_link)?;
        // Launch equality controls server reuse. Direct roots lack the revision
        // in their path, so keep a separate server log for each such revision.
        let logs = self.data_root.join("logs");
        let log_path = match direct_revision {
            Some(revision) => logs.join(format!("ace-server-{revision:016x}.log")),
            None => logs.join("ace-server.log"),
        };
        let managed = crate::native_music_runtime::installed(&self.data_root, ENGINE_ID)
            .is_some_and(|path| path == *executable);
        let mut device = std::env::var("ACE_DEVICE").ok().filter(|value| !value.trim().is_empty());
        let mut cuda_backend = std::env::var_os("ACE_CUDA_BACKEND").map(PathBuf::from);
        if managed && cuda_backend.is_none() && device.as_deref().is_none_or(|label| label.starts_with("CUDA")) {
            cuda_backend = crate::native_music_runtime::cuda_backend(executable);
            if cuda_backend.is_some() && device.is_none() {
                device = Some("CUDA0".into());
            }
        }
        Ok(Launch {
            executable: executable.clone(),
            models_root,
            adapters_root,
            device,
            cuda_backend,
            managed_data_root: managed.then(|| self.data_root.clone()),
            log_path,
        })
    }
}

impl Profile {
    fn status(&self, root: &Path) -> InstalledProfile {
        let missing: Vec<_> = self
            .weights
            .iter()
            .filter_map(|weight| {
                (!crate::downloads::model_file_matches(weight.bytes, weight.sha256, &root.join(weight.name)))
                    .then_some(weight.name)
            })
            .collect();
        InstalledProfile {
            id: self.id,
            label: self.label,
            vram_gb: self.vram_gb,
            total_bytes: self.weights.iter().map(|weight| weight.bytes).sum(),
            ready: missing.is_empty(),
            missing,
            native_adapters: Vec::new(),
        }
    }

    #[cfg(test)]
    fn prepare_directory(&self, root: &Path) -> Result<PathBuf> {
        self.prepare_directory_with(root, |source, target| fs::hard_link(source, target))
            .map(|(directory, _)| directory)
    }

    /// The ACE server picks the first text encoder found in its model directory.
    /// Give it one file per role. Keep the view beside the source weights so
    /// opening a profile adds directory entries without duplicating weights.
    fn prepare_directory_with(
        &self,
        root: &Path,
        hard_link: impl Fn(&Path, &Path) -> std::io::Result<()>,
    ) -> Result<(PathBuf, Option<u64>)> {
        let status = self.status(root);
        if !status.ready {
            bail!(
                "ACE-Step profile {} needs these exact files in {}: {}",
                self.id,
                root.display(),
                status.missing.join(", ")
            );
        }
        let root = root
            .canonicalize()
            .context("locate the ACE-Step models directory")?;
        let mut revision = DefaultHasher::new();
        let mut sources = Vec::with_capacity(self.weights.len());
        for weight in self.weights {
            let path = root
                .join(weight.name)
                .canonicalize()
                .with_context(|| format!("locate {}", weight.name))?;
            let metadata = weight.metadata(&path).with_context(|| {
                format!(
                    "{} must contain exactly {} bytes",
                    path.display(),
                    weight.bytes
                )
            })?;
            path.hash(&mut revision);
            metadata.modified()?.hash(&mut revision);
            metadata.len().hash(&mut revision);
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                metadata.dev().hash(&mut revision);
                metadata.ino().hash(&mut revision);
            }
            sources.push((weight, path, metadata.modified()?));
        }

        let revision = revision.finish();
        let directory =
            root.join(".studio-profiles")
                .join(format!("{}-{revision:016x}", self.id));
        fs::create_dir_all(&directory)
            .with_context(|| format!("create the ACE-Step profile view {}", directory.display()))?;
        for (weight, source, modified) in sources {
            let target = directory.join(weight.name);
            if let Err(error) = hard_link(&source, &target) {
                let unsupported = error.kind() == std::io::ErrorKind::Unsupported
                    || (cfg!(windows) && matches!(error.raw_os_error(), Some(1 | 50)));
                if unsupported && self.unambiguous_root(&root)? {
                    return Ok((root, Some(revision)));
                }
                if error.kind() != std::io::ErrorKind::AlreadyExists {
                    return Err(error).with_context(|| format!("link {} into {}. ACE-Step profile files must be on the model directory's volume, which must support hard links and be writable; ACE_MODELS_ROOT can point to the actual weight directory", source.display(), directory.display()));
                }
            }
            if weight
                .metadata(&target)
                .and_then(|value| value.modified().ok())
                != Some(modified)
            {
                bail!(
                    "ACE-Step profile view has an unexpected file at {}",
                    target.display()
                );
            }
        }
        for entry in fs::read_dir(&directory)? {
            let entry = entry?;
            if !self
                .weights
                .iter()
                .any(|weight| entry.file_name() == weight.name)
            {
                bail!(
                    "ACE-Step profile view contains an unexpected file: {}",
                    entry.path().display()
                );
            }
        }
        Ok((directory, None))
    }

    fn unambiguous_root(&self, root: &Path) -> Result<bool> {
        let mut count = 0;
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            let name = entry.file_name();
            if self.weights.iter().any(|weight| name == weight.name) {
                if !entry.file_type()?.is_file() {
                    return Ok(false);
                }
                count += 1;
            } else if name.to_string_lossy().to_ascii_lowercase().ends_with(".gguf") {
                return Ok(false);
            }
        }
        Ok(count == self.weights.len() && self.status(root).ready)
    }
}

impl Weight {
    fn metadata(self, path: &Path) -> Option<fs::Metadata> {
        path.metadata()
            .ok()
            .filter(|metadata| metadata.is_file() && metadata.len() == self.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogue_uses_the_release_profile_ids_and_exact_totals() {
        let profiles = profiles().unwrap();
        assert_eq!(profiles.len(), 7);
        let root = Path::new("this-path-does-not-need-to-exist");
        let minimal = profiles[0].status(root);
        assert_eq!(minimal.id, "minimal");
        assert_eq!(minimal.total_bytes, 3_277_122_816);
        assert_eq!(minimal.missing.len(), 4);
        assert!(!minimal.ready);
        let native = profiles[6].status(root);
        assert_eq!(native.id, "native");
        assert_eq!(native.total_bytes, 19_897_296_928);
    }

    fn test_profile() -> Profile {
        Profile {
            id: "test",
            label: "Test",
            vram_gb: 0.0,
            weights: [
                Weight {
                    name: "dit.gguf",
                    bytes: 3,
                    sha256: None,
                },
                Weight {
                    name: "lm.gguf",
                    bytes: 3,
                    sha256: None,
                },
                Weight {
                    name: "encoder.gguf",
                    bytes: 3,
                    sha256: None,
                },
                Weight {
                    name: "vae.gguf",
                    bytes: 3,
                    sha256: None,
                },
            ],
        }
    }

    #[test]
    fn unsupported_links_allow_only_the_exact_model_set() {
        use std::io::{Error, ErrorKind};
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let profile = test_profile();
        for weight in profile.weights {
            fs::write(root.join(weight.name), b"abc").unwrap();
        }
        let prepare = |kind: ErrorKind| {
            profile.prepare_directory_with(root, |_, _| Err(Error::from(kind)))
        };
        let canonical = root.canonicalize().unwrap();
        assert_eq!(prepare(ErrorKind::Unsupported).unwrap().0, canonical);
        #[cfg(windows)]
        for code in [1, 50] {
            let result = profile.prepare_directory_with(root, |_, _| Err(Error::from_raw_os_error(code)));
            assert_eq!(result.unwrap().0, canonical);
        }
        let denied = prepare(ErrorKind::PermissionDenied).unwrap_err();
        assert_eq!(denied.downcast_ref::<Error>().unwrap().kind(), ErrorKind::PermissionDenied);
        fs::write(root.join("another.GGUF"), b"abc").unwrap();
        assert!(prepare(ErrorKind::Unsupported).is_err());
    }

    #[test]
    fn direct_launch_identity_changes_when_weights_change_in_place() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let executable = root.join("ace-server");
        fs::write(&executable, b"fixture").unwrap();
        let installation = installation_from(
            root, root.join("package"), Some(executable), None, Some(root.to_owned()), &[],
        );
        let profile = test_profile();
        for weight in profile.weights {
            fs::write(root.join(weight.name), b"abc").unwrap();
        }
        let launch = || {
            installation.launch_profile_with(&profile, None, |_, _| {
                Err(std::io::ErrorKind::Unsupported.into())
            }).unwrap()
        };
        let first = launch();
        assert_eq!(first, launch());
        let encoder = root.join("encoder.gguf");
        let modified = fs::metadata(&encoder).unwrap().modified().unwrap();
        fs::write(&encoder, b"xyz").unwrap();
        fs::File::options().write(true).open(&encoder).unwrap()
            .set_modified(modified + std::time::Duration::from_secs(5)).unwrap();
        let second = launch();
        assert_eq!(first.models_root, second.models_root);
        assert_ne!(first, second);
    }

    #[test]
    fn profile_view_uses_all_four_exact_sizes_and_keeps_previous_links() {
        let root = std::env::temp_dir().join(format!("ace-profile-{}", uuid::Uuid::now_v7()));
        fs::create_dir(&root).unwrap();
        let profile = test_profile();
        for name in ["dit.gguf", "lm.gguf", "vae.gguf"] {
            fs::write(root.join(name), b"old").unwrap();
        }
        fs::write(root.join("encoder.gguf"), b"").unwrap();
        assert_eq!(profile.status(&root).missing, vec!["encoder.gguf"]);
        assert!(profile.prepare_directory(&root).is_err());
        fs::write(root.join("encoder.gguf"), b"old").unwrap();
        fs::write(root.join("other.gguf"), b"other quantization").unwrap();
        let first = profile.prepare_directory(&root).unwrap();
        assert_eq!(fs::read_dir(&first).unwrap().count(), 4);
        assert_eq!(profile.prepare_directory(&root).unwrap(), first);
        let current = root.join("encoder.gguf");
        fs::remove_file(&current).unwrap();
        assert_eq!(fs::read(first.join("encoder.gguf")).unwrap(), b"old");
        fs::write(&current, b"new").unwrap();
        let different_time = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        fs::File::options()
            .write(true)
            .open(current)
            .unwrap()
            .set_modified(different_time)
            .unwrap();
        let second = profile.prepare_directory(&root).unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read(first.join("encoder.gguf")).unwrap(), b"old");
        assert_eq!(fs::read(second.join("encoder.gguf")).unwrap(), b"new");
        fs::remove_dir_all(&root).unwrap();
    }
}

#[cfg(test)]
mod discovery_tests {
    use super::*;
    use studio_hub_client::neighbors::Neighbor;

    #[test]
    fn native_music_registered_portable_ace_prefers_a_complete_verified_root() {
        let tempfile = std::env::temp_dir().join(format!("ace-discovery-{}", uuid::Uuid::now_v7()));
        let own = tempfile.join("new/data");
        let portable = tempfile.join("portable");
        let data = portable.join("data");
        let source = data.join("models").join(ENGINE_ID);
        let bundled = portable.join("resources/engine");
        let engine_name = if cfg!(windows) {
            "ace-server.exe"
        } else {
            "ace-server"
        };
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&bundled).unwrap();
        fs::write(bundled.join(engine_name), b"fixture").unwrap();
        let neighbor = Neighbor {
            app: "ace".into(),
            version: "3.7.0".into(),
            data_dir: data,
            seen: 1,
        };
        let profile = Profile {
            id: "portable",
            label: "Portable",
            vram_gb: 0.0,
            weights: [
                Weight {
                    name: "dit.gguf",
                    bytes: 3,
                    sha256: Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
                },
                Weight {
                    name: "lm.gguf",
                    bytes: 3,
                    sha256: None,
                },
                Weight {
                    name: "encoder.gguf",
                    bytes: 3,
                    sha256: None,
                },
                Weight {
                    name: "vae.gguf",
                    bytes: 3,
                    sha256: None,
                },
            ],
        };
        for weight in profile.weights {
            fs::write(source.join(weight.name), b"abc").unwrap();
        }
        let empty_package = tempfile.join("missing-package");
        let discover = |bin, root| {
            installation_from(
                &own,
                empty_package.clone(),
                bin,
                None,
                root,
                std::slice::from_ref(&neighbor),
            )
        };
        let installed = discover(None, None);
        let has_package = crate::native_music_runtime::has_host_package(ENGINE_ID);
        #[cfg(all(windows, target_arch = "x86_64"))]
        assert!(has_package);
        if has_package {
            assert!(!installed.engine_installed());
        } else {
            assert_eq!(installed.executable.as_ref(), Some(&bundled.join(engine_name)));
        }
        let explicit_bin = tempfile.join(engine_name);
        fs::write(&explicit_bin, b"explicit").unwrap();
        let explicit = discover(Some(explicit_bin.clone()), None);
        assert_eq!(explicit.executable, Some(explicit_bin));
        assert_eq!(installed.profile_root(&profile).0, source);
        assert!(installed.profile_root(&profile).1.ready);
        let adapters = portable.join("data/adapters");
        let packaged_adapter = adapters.join("saved-lora");
        fs::create_dir_all(&packaged_adapter).unwrap();
        fs::write(packaged_adapter.join("adapter_config.json"), b"{}").unwrap();
        fs::write(packaged_adapter.join("saved-lora.safetensors"), b"fixture").unwrap();
        let manifest = |id, model| serde_json::json!({
            "id": id, "engine": ENGINE_ID, "name": id, "model": model,
            "slots": ["dit"], "origin": {"type": "imported"}
        });
        fs::write(packaged_adapter.join("adapter.json"), manifest("saved-lora", "2b").to_string()).unwrap();
        let wrong_family = adapters.join("wrong-family");
        fs::create_dir(&wrong_family).unwrap();
        fs::write(wrong_family.join("adapter.json"), manifest("wrong-family", "xl").to_string()).unwrap();
        fs::write(wrong_family.join("adapter_model.safetensors"), b"fixture").unwrap();
        let available = installed.profile_adapters(&profile, &source);
        assert_eq!(available.len(), 1);
        assert_eq!(available[0].meta.id, "saved-lora");
        let replay = serde_json::json!({"adapters":[{"name":"saved-lora","scale":1}]});
        assert_eq!(
            installed.adapter_root(&source, Some(&replay)).unwrap(),
            Some(adapters)
        );
        assert!(installed
            .adapter_root(&source, Some(&serde_json::json!({"adapter":"missing"})))
            .is_err());
        assert!(profile
            .prepare_directory(installed.profile_root(&profile).0)
            .unwrap()
            .starts_with(source.canonicalize().unwrap()));

        let own_models = own.join("models").join(ENGINE_ID);
        fs::create_dir_all(&own_models).unwrap();
        for weight in profile.weights {
            fs::write(own_models.join(weight.name), b"xyz").unwrap();
        }
        let invalid = profile.status(&own_models);
        assert!(!invalid.ready);
        assert_eq!(invalid.missing, ["dit.gguf"]);
        assert_eq!(discover(None, None).profile_root(&profile).0, source);
        let own_dit = own_models.join("dit.gguf");
        let invalid_time = fs::metadata(&own_dit).unwrap().modified().unwrap();
        fs::write(&own_dit, b"abc").unwrap();
        fs::File::options().write(true).open(&own_dit).unwrap()
            .set_modified(invalid_time + std::time::Duration::from_secs(5)).unwrap();
        assert_eq!(discover(None, None).profile_root(&profile).0, own_models);
        let explicit_missing = tempfile.join("explicit-missing");
        let explicit = discover(
            Some(explicit_missing.clone()),
            Some(explicit_missing.clone()),
        );
        assert!(!explicit.engine_installed());
        assert_eq!(explicit.profile_root(&profile).0, explicit_missing);
        assert!(!explicit.profile_root(&profile).1.ready);
        fs::remove_dir_all(tempfile).unwrap();
    }
}

// Additional variants from the released ACE-Step Studio 318cc0ad catalogue.
// Legacy custom sets store their concrete model filenames in the replay.
fn released_replay_weight(profiles: &[Profile], kind: &str, name: &str) -> Option<Weight> {
    let index = match kind {
        "dit" => 0,
        "lm" => 1,
        "vae" => 3,
        _ => return None,
    };
    if let Some(weight) = profiles
        .iter()
        .map(|profile| profile.weights[index])
        .find(|weight| weight.name == name)
    {
        return Some(weight);
    }
    let extra: &[(&str, u64)] = match kind {
        "dit" => &[
            ("acestep-v15-base-BF16.gguf", 4_791_642_016),
            ("acestep-v15-base-Q4_K_M.gguf", 1_445_710_208),
            ("acestep-v15-base-Q5_K_M.gguf", 1_700_140_160),
            ("acestep-v15-base-Q6_K.gguf", 1_970_472_000),
            ("acestep-v15-base-Q8_0.gguf", 2_549_527_936),
            ("acestep-v15-sft-BF16.gguf", 4_791_642_016),
            ("acestep-v15-sft-Q4_K_M.gguf", 1_445_710_208),
            ("acestep-v15-sft-Q5_K_M.gguf", 1_700_140_160),
            ("acestep-v15-sft-Q6_K.gguf", 1_970_472_000),
            ("acestep-v15-sft-Q8_0.gguf", 2_549_527_936),
            ("acestep-v15-sftturbo50-BF16.gguf", 4_791_642_016),
            ("acestep-v15-sftturbo50-Q8_0.gguf", 2_549_527_936),
            ("acestep-v15-turbo-BF16.gguf", 4_791_642_080),
            ("acestep-v15-turbo-Q5_K_M.gguf", 1_700_140_224),
            ("acestep-v15-turbo-Q6_K.gguf", 1_970_472_064),
            ("acestep-v15-turbo-Q8_0.gguf", 2_549_528_000),
            ("acestep-v15-turbo-continuous-BF16.gguf", 4_791_642_080),
            ("acestep-v15-turbo-continuous-Q4_K_M.gguf", 1_445_710_240),
            ("acestep-v15-turbo-continuous-Q5_K_M.gguf", 1_700_140_192),
            ("acestep-v15-turbo-continuous-Q6_K.gguf", 1_970_472_032),
            ("acestep-v15-turbo-continuous-Q8_0.gguf", 2_549_527_968),
            ("acestep-v15-turbo-shift1-BF16.gguf", 4_791_642_048),
            ("acestep-v15-turbo-shift1-Q4_K_M.gguf", 1_445_710_240),
            ("acestep-v15-turbo-shift1-Q5_K_M.gguf", 1_700_140_192),
            ("acestep-v15-turbo-shift1-Q6_K.gguf", 1_970_472_032),
            ("acestep-v15-turbo-shift1-Q8_0.gguf", 2_549_527_968),
            ("acestep-v15-turbo-shift3-BF16.gguf", 4_791_642_048),
            ("acestep-v15-turbo-shift3-Q4_K_M.gguf", 1_445_710_240),
            ("acestep-v15-turbo-shift3-Q5_K_M.gguf", 1_700_140_192),
            ("acestep-v15-turbo-shift3-Q6_K.gguf", 1_970_472_032),
            ("acestep-v15-turbo-shift3-Q8_0.gguf", 2_549_527_968),
            ("acestep-v15-xl-base-BF16.gguf", 9_978_530_784),
            ("acestep-v15-xl-base-Q4_K_M.gguf", 2_989_922_656),
            ("acestep-v15-xl-base-Q5_K_M.gguf", 3_527_566_432),
            ("acestep-v15-xl-base-Q6_K.gguf", 4_098_812_960),
            ("acestep-v15-xl-base-Q8_0.gguf", 5_305_828_704),
            ("acestep-v15-xl-sft-BF16.gguf", 9_978_530_784),
            ("acestep-v15-xl-sft-Q4_K_M.gguf", 2_989_922_656),
            ("acestep-v15-xl-sft-Q5_K_M.gguf", 3_527_566_432),
            ("acestep-v15-xl-sft-Q6_K.gguf", 4_098_812_960),
            ("acestep-v15-xl-sft-Q8_0.gguf", 5_305_828_704),
            ("acestep-v15-xl-sftturbo50-BF16.gguf", 9_978_530_816),
            ("acestep-v15-xl-sftturbo50-Q4_K_M.gguf", 2_989_922_720),
            ("acestep-v15-xl-sftturbo50-Q5_K_M.gguf", 3_527_566_496),
            ("acestep-v15-xl-sftturbo50-Q6_K.gguf", 4_098_813_024),
            ("acestep-v15-xl-sftturbo50-Q8_0.gguf", 5_305_828_768),
            ("acestep-v15-xl-turbo-Q5_K_M.gguf", 3_527_566_464),
            (
                "acestep-v15-merge-base-sft-xl-ta-0.5-BF16.gguf",
                9_978_530_784,
            ),
            (
                "acestep-v15-merge-base-sft-xl-ta-0.5-Q4_K_M.gguf",
                2_989_922_688,
            ),
            (
                "acestep-v15-merge-base-sft-xl-ta-0.5-Q5_K_M.gguf",
                3_527_566_464,
            ),
            (
                "acestep-v15-merge-base-sft-xl-ta-0.5-Q6_K.gguf",
                4_098_812_992,
            ),
            (
                "acestep-v15-merge-base-sft-xl-ta-0.5-Q8_0.gguf",
                5_305_828_736,
            ),
            (
                "acestep-v15-merge-base-turbo-xl-ta-0.5-BF16.gguf",
                9_978_530_784,
            ),
            (
                "acestep-v15-merge-base-turbo-xl-ta-0.5-Q4_K_M.gguf",
                2_989_922_688,
            ),
            (
                "acestep-v15-merge-base-turbo-xl-ta-0.5-Q5_K_M.gguf",
                3_527_566_464,
            ),
            (
                "acestep-v15-merge-base-turbo-xl-ta-0.5-Q6_K.gguf",
                4_098_812_992,
            ),
            (
                "acestep-v15-merge-base-turbo-xl-ta-0.5-Q8_0.gguf",
                5_305_828_736,
            ),
            (
                "acestep-v15-merge-sft-turbo-xl-ta-0.3-BF16.gguf",
                9_978_530_784,
            ),
            (
                "acestep-v15-merge-sft-turbo-xl-ta-0.3-Q4_K_M.gguf",
                2_989_922_688,
            ),
            (
                "acestep-v15-merge-sft-turbo-xl-ta-0.3-Q5_K_M.gguf",
                3_527_566_464,
            ),
            (
                "acestep-v15-merge-sft-turbo-xl-ta-0.3-Q6_K.gguf",
                4_098_812_992,
            ),
            (
                "acestep-v15-merge-sft-turbo-xl-ta-0.3-Q8_0.gguf",
                5_305_828_736,
            ),
            (
                "acestep-v15-merge-sft-turbo-xl-ta-0.7-BF16.gguf",
                9_978_530_784,
            ),
            (
                "acestep-v15-merge-sft-turbo-xl-ta-0.7-Q4_K_M.gguf",
                2_989_922_688,
            ),
            (
                "acestep-v15-merge-sft-turbo-xl-ta-0.7-Q5_K_M.gguf",
                3_527_566_464,
            ),
            (
                "acestep-v15-merge-sft-turbo-xl-ta-0.7-Q6_K.gguf",
                4_098_812_992,
            ),
            (
                "acestep-v15-merge-sft-turbo-xl-ta-0.7-Q8_0.gguf",
                5_305_828_736,
            ),
            ("acestep-v15-base-MXFP4.gguf", 1_281_885_888),
            (
                "acestep-v15-merge-base-turbo-xl-ta-0.5-MXFP4.gguf",
                2_660_726_464,
            ),
            (
                "acestep-v15-merge-sft-turbo-xl-ta-0.3-MXFP4.gguf",
                2_660_726_464,
            ),
            (
                "acestep-v15-merge-sft-turbo-xl-ta-0.7-MXFP4.gguf",
                2_660_726_464,
            ),
            ("acestep-v15-sft-MXFP4.gguf", 1_281_885_888),
            ("acestep-v15-sftturbo50-MXFP4.gguf", 1_281_885_888),
            ("acestep-v15-turbo-MXFP4.gguf", 1_281_885_952),
            ("acestep-v15-turbo-continuous-MXFP4.gguf", 1_281_885_920),
            ("acestep-v15-turbo-shift1-MXFP4.gguf", 1_281_885_920),
            ("acestep-v15-turbo-shift3-MXFP4.gguf", 1_281_885_920),
            ("acestep-v15-xl-base-MXFP4.gguf", 2_660_726_432),
            ("acestep-v15-xl-sft-MXFP4.gguf", 2_660_726_432),
            ("acestep-v15-xl-sftturbo50-MXFP4.gguf", 2_660_726_496),
            ("acestep_1.5_xl_turbo_regrind_v1-Q4_K_M.gguf", 2_989_922_688),
            ("acestep_1.5_xl_turbo_regrind_v1-Q6_K.gguf", 4_098_812_992),
            ("acestep_1.5_xl_turbo_regrind_v1-Q8_0.gguf", 5_305_828_736),
        ],
        "lm" => &[
            ("acestep-5Hz-lm-0.6B-BF16.gguf", 1_331_108_128),
            ("acestep-5Hz-lm-1.7B-BF16.gguf", 3_713_827_104),
            ("acestep-5Hz-lm-4B-Q5_K_M.gguf", 3_025_965_984),
            ("acestep-5Hz-lm-4B-Q6_K.gguf", 3_442_713_504),
        ],
        "vae" => &[
            ("scragvae-BF16.gguf", 337_420_928),
            ("acestep_1.5_vae_Regrind_V10b-BF16.gguf", 337_420_960),
            (
                "acestep_1.5_vae_Regrind_V10b_blend50-BF16.gguf",
                337_420_928,
            ),
            ("acestep_1.5_vae_Regrind_V9b-BF16.gguf", 337_420_928),
            ("acestep_1.5_vae_Regrind_V9b_blend50-BF16.gguf", 337_420_928),
        ],
        _ => return None,
    };
    extra
        .iter()
        .find(|(filename, _)| *filename == name)
        .map(|&(name, bytes)| Weight { name, bytes, sha256: None })
}
