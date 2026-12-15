//! VST3 effect chains, run by HOT-Step's `vst-host` beside the studio.
//!
//! The host is a separate process on purpose: a plugin that crashes takes the
//! host down, not the studio. It finds the plugins installed in the system's
//! VST3 folders, opens a plugin's own window to set it up - the settings are
//! kept in a state file per chain slot - and runs a track through a chain of
//! plugins offline, at the track's own rate.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, Metadata};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Output, Stdio};
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use audio_post::Stereo;
use serde::{Deserialize, Serialize};

/// A plugin the host found installed.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VstPlugin {
    pub name: String,
    #[serde(default)]
    pub vendor: String,
    pub path: String,
    #[serde(default)]
    pub uid: String,
}

/// One plugin of a chain, with the settings its window last saved.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VstSlot {
    pub path: String,
    pub name: String,
    /// The state file the plugin's window writes, when it was set up.
    #[serde(default)]
    pub state_id: Option<String>,
    #[serde(default = "enabled")]
    pub enabled: bool,
}

fn enabled() -> bool {
    true
}

pub struct VstHost {
    exe: PathBuf,
    root: PathBuf,
}

#[derive(Default, Deserialize, Serialize)]
struct CustomFolders {
    folders: Vec<CustomFolder>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    legacy_plugins: Vec<VstPlugin>,
}

#[derive(Deserialize, Serialize)]
struct CustomFolder {
    root: PathBuf,
    plugins: Vec<VstPlugin>,
}

struct CustomModule {
    root: Option<PathBuf>,
    path: PathBuf,
    approved: bool,
}

#[derive(Default)]
struct PluginIndex {
    plugins: Vec<VstPlugin>,
    custom: HashMap<String, CustomModule>,
    module_keys: HashMap<String, String>,
}

impl PluginIndex {
    fn loadable_path(&self, requested: &str) -> Result<&str> {
        let path = indexed_path(&self.plugins, requested)?;
        self.validate_selected(path)?;
        Ok(path)
    }

    fn validate_selected(&self, path: &str) -> Result<()> {
        if let Some(module) = self.module_keys.get(path).and_then(|key| self.custom.get(key)) {
            // A system binary can have replaced the visible custom row during
            // deduplication. It still needs the custom bundle checks.
            if !approved_path(module.root.as_deref(), &module.path) {
                bail!("the approved VST3 module is no longer available: {path}");
            }
            let selected = Path::new(path);
            if !unredirected(selected) {
                bail!("the approved VST3 path has changed: {path}");
            }
            check_bundle(bundle_root(selected).unwrap_or(selected), 0)?;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum SavedCustomFolders {
    Folders(CustomFolders),
    Legacy(Vec<VstPlugin>),
}

static CUSTOM_FOLDERS: Mutex<()> = Mutex::new(());
static SYSTEM_SCAN: Mutex<()> = Mutex::new(());

struct CancelScan(Arc<AtomicBool>);

impl Drop for CancelScan {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// How long a scan may take before a plugin is taken to have hung it.
const SCAN_LIMIT: Duration = Duration::from_secs(180);

/// How long a chain may take over one track before a plugin is taken to have hung.
const PROCESS_LIMIT: Duration = Duration::from_secs(30 * 60);

impl VstHost {
    /// The host shipped beside the studio, or the one `MUSIC_VST_HOST_BIN`
    /// names in a developer build.
    pub fn locate(data_root: &Path) -> Option<Self> {
        let exe = std::env::var_os("MUSIC_VST_HOST_BIN").map(PathBuf::from).or_else(|| {
            let beside = std::env::current_exe().ok()?.parent()?.join("resources").join("vst-host").join("vst-host.exe");
            beside.is_file().then_some(beside)
        })?;
        exe.is_file().then(|| Self { exe, root: data_root.join("processing").join("vst") })
    }

    fn plugins_file(&self) -> PathBuf {
        self.root.join("plugins.json")
    }

    fn state_file(&self, id: &str) -> Result<PathBuf> {
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            bail!("not a plugin state: {id}");
        }
        Ok(self.root.join("states").join(format!("{id}.vststate")))
    }

    fn custom_file(&self) -> PathBuf {
        self.root.join("custom.json")
    }

    fn custom(&self) -> Result<Option<CustomFolders>> {
        let bytes = match fs::read(self.custom_file()) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error).context("read the custom VST3 index"),
        };
        let saved = serde_json::from_slice(&bytes).context("read the custom VST3 index")?;
        Ok(Some(match saved {
            SavedCustomFolders::Folders(folders) => folders,
            // Old files approved these specific modules, not their parent directories.
            SavedCustomFolders::Legacy(legacy_plugins) => CustomFolders { legacy_plugins, ..Default::default() },
        }))
    }

    pub fn has_custom(&self) -> bool {
        self.custom_file().is_file()
    }

    /// Only a directory approved in the native chooser can add loadable
    /// modules. Never take a path from the network, even on loopback.
    pub fn choose_folder(&self, clear: bool) -> Result<()> {
        if clear {
            let _update = CUSTOM_FOLDERS.lock().unwrap();
            match fs::remove_file(self.custom_file()) {
                Ok(()) => (),
                Err(error) if error.kind() == io::ErrorKind::NotFound => (),
                Err(error) => return Err(error).context("forget the custom VST3 folders"),
            }
        } else if let Some(root) = rfd::FileDialog::new().set_title("VST3").pick_folder() {
            self.remember_folder(&root)?;
        }
        Ok(())
    }

    fn remember_folder(&self, root: &Path) -> Result<()> {
        let plugins = modules_in(root)?;
        let _update = CUSTOM_FOLDERS.lock().unwrap();
        let mut folders = self.custom()?.unwrap_or_default();
        if let Some(folder) = folders.folders.iter_mut().find(|folder| same_path(&folder.root, root)) {
            *folder = CustomFolder { root: root.to_path_buf(), plugins };
        } else {
            folders.folders.push(CustomFolder { root: root.to_path_buf(), plugins });
        }
        write_index(&self.custom_file(), &folders)
    }

    fn refresh_custom_folders(&self) -> Result<()> {
        let _update = CUSTOM_FOLDERS.lock().unwrap();
        let Some(mut folders) = self.custom()? else { return Ok(()) };
        if folders.folders.is_empty() { return Ok(()) }
        for folder in &mut folders.folders {
            match modules_in(&folder.root) {
                Ok(plugins) => folder.plugins = plugins,
                Err(error) => eprintln!("[vst] custom folder could not be rescanned: {error:#}"),
            }
        }
        write_index(&self.custom_file(), &folders)
    }

    /// Combine host-discovered effects with user-picked VST3 bundles, without
    /// loading a third-party DLL in the service or during manual discovery.
    pub fn plugins(&self) -> Option<Vec<VstPlugin>> {
        self.plugin_index().map(|index| index.plugins)
    }

    fn plugin_index(&self) -> Option<PluginIndex> {
        let system: Option<Vec<VstPlugin>> = fs::read(self.plugins_file()).ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok());
        if system.is_none() && !self.has_custom() { return None; }
        let mut index = PluginIndex { plugins: system.unwrap_or_default(), ..PluginIndex::default() };
        let mut classes = HashSet::new();
        let mut modules = HashSet::new();
        index.plugins.retain(|plugin| {
            let module = module_key(&plugin.path);
            modules.insert(module.clone());
            let added = classes.insert((module.clone(), plugin.uid.clone()));
            if added {
                index.module_keys.insert(plugin.path.clone(), module);
            }
            added
        });
        if let Ok(Some(custom)) = self.custom() {
            for folder in custom.folders {
                append_custom(&mut index, &mut modules, Some(&folder.root), folder.plugins);
            }
            append_custom(&mut index, &mut modules, None, custom.legacy_plugins);
        }
        Some(index)
    }

    /// Looks through the system's VST3 folders and remembers what it found.
    pub async fn scan_cancellable(self) -> Result<Vec<VstPlugin>> {
        let cancelled = Arc::new(AtomicBool::new(false));
        let _cancel_on_drop = CancelScan(Arc::clone(&cancelled));
        tokio::task::spawn_blocking(move || {
            let _scan = SYSTEM_SCAN.try_lock().map_err(|error| match error {
                std::sync::TryLockError::WouldBlock => anyhow!("a VST3 scan is already running"),
                std::sync::TryLockError::Poisoned(_) => anyhow!("the VST3 scan worker lock is poisoned"),
            })?;
            check_scan_cancelled(Some(&cancelled))?;
            music_core::process::runtime_beside(&self.exe);
            let mut command = Command::new(&self.exe);
            command.arg("--scan");
            self.scan_with(&mut command, SCAN_LIMIT, Some(&cancelled))
                .context("the VST3 scan failed; the previous plugin list was kept")
        })
        .await
        .context("wait for the VST3 scan worker")?
    }

    fn scan_with(&self, command: &mut Command, limit: Duration, cancelled: Option<&AtomicBool>) -> Result<Vec<VstPlugin>> {
        let output = output_with_limit(command, limit, cancelled)
            .context("wait for the system VST3 host to finish scanning")?;
        if !output.status.success() {
            bail!("the plugin scan stopped ({}): {}", output.status, last_line(&output.stderr));
        }
        self.save_scan(&output.stdout, cancelled)
    }

    fn save_scan(&self, stdout: &[u8], cancelled: Option<&AtomicBool>) -> Result<Vec<VstPlugin>> {
        let plugins: Vec<VstPlugin> = serde_json::from_slice(stdout).context("the plugin scan printed no list")?;
        write_index_for_scan(&self.plugins_file(), &plugins, cancelled)?;
        if let Err(error) = self.refresh_custom_folders() {
            eprintln!("[vst] custom VST3 index was not refreshed: {error:#}");
        }
        Ok(self.plugins().unwrap_or(plugins))
    }

    /// Opens a plugin's own window; closing it saves the settings into the
    /// slot's state file. Returns the state id to keep with the slot.
    pub fn open_editor(&self, path: &str, state_id: Option<String>) -> Result<String> {
        let known = self.plugin_index().unwrap_or_default();
        let id = state_id.unwrap_or_else(|| uuid::Uuid::now_v7().simple().to_string());
        let state = self.state_file(&id)?;
        std::fs::create_dir_all(state.parent().context("state folder")?)?;
        let path = known.loadable_path(path)?;
        music_core::process::runtime_beside(&self.exe);
        Command::new(&self.exe)
            .arg("--gui")
            .arg("--plugin")
            .arg(path)
            .arg("--state")
            .arg(&state)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .with_context(|| format!("start {}", self.exe.display()))?;
        Ok(id)
    }

    /// Runs a track through the enabled plugins of a chain, in order.
    pub fn process(&self, audio: &Stereo, chain: &[VstSlot], work: &Path) -> Result<Stereo> {
        // only what the scan found in approved folders is loaded: a path from
        // a request could name any DLL
        let known = self.plugin_index().unwrap_or_default();
        let plugins: Vec<serde_json::Value> = chain
            .iter()
            .filter(|slot| slot.enabled)
            .map(|slot| -> Result<serde_json::Value> {
                let path = indexed_path(&known.plugins, &slot.path)?;
                let state = match &slot.state_id {
                    Some(id) => {
                        let file = self.state_file(id)?;
                        if !file.is_file() {
                            bail!("the settings of {} are not saved yet: close its window first", slot.name);
                        }
                        Some(file.display().to_string())
                    }
                    None => None,
                };
                // no state key at all for a plugin never set up: the host takes a
                // missing state as the plugin's defaults
                let mut entry = serde_json::json!({ "path": path, "enabled": true });
                if let Some(state) = state {
                    entry["state"] = serde_json::Value::String(state);
                }
                Ok(entry)
            })
            .collect::<Result<_>>()?;
        if plugins.is_empty() {
            bail!("the VST chain has no plugin switched on");
        }
        std::fs::create_dir_all(work)?;
        let token = uuid::Uuid::now_v7().simple().to_string();
        let input = work.join(format!("vst-{token}-in.wav"));
        let output = work.join(format!("vst-{token}-out.wav"));
        let chain_file = work.join(format!("vst-{token}.json"));
        let outcome = (|| -> Result<Stereo> {
            crate::audio_pcm::write_wav_f32(&input, audio)?;
            for plugin in &plugins {
                known.validate_selected(plugin["path"].as_str().context("indexed VST3 path")?)?;
            }
            std::fs::write(&chain_file, serde_json::to_vec(&serde_json::json!({ "plugins": plugins }))?)?;
            music_core::process::runtime_beside(&self.exe);
            let mut command = Command::new(&self.exe);
            command
                .arg("--process-chain")
                .arg("--chain")
                .arg(&chain_file)
                .arg("--input")
                .arg(&input)
                .arg("--output")
                .arg(&output);
            let result = output_with_limit(&mut command, PROCESS_LIMIT, None).context("the VST chain did not finish; a plugin may be hanging it")?;
            if !result.status.success() || !output.is_file() {
                bail!("the VST chain stopped ({}): {}", result.status, last_line(&result.stderr));
            }
            let processed = crate::audio_pcm::decode_stereo(&output)?;
            if processed.rate == audio.rate { Ok(processed) } else { processed.resampled(audio.rate) }
        })();
        for file in [&input, &output, &chain_file] {
            let _ = std::fs::remove_file(file);
        }
        outcome
    }
}

fn last_line(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).lines().rev().find(|line| !line.trim().is_empty()).unwrap_or_default().trim().to_string()
}

fn write_index(path: &Path, value: &impl Serialize) -> Result<()> {
    write_index_for_scan(path, value, None)
}

fn write_index_for_scan(path: &Path, value: &impl Serialize, cancelled: Option<&AtomicBool>) -> Result<()> {
    check_scan_cancelled(cancelled)?;
    let folder = path.parent().context("the VST3 index has no parent directory")?;
    fs::create_dir_all(folder)?;
    let mut staged = tempfile::NamedTempFile::new_in(folder)?;
    serde_json::to_writer_pretty(&mut staged, value)?;
    staged.as_file().sync_all()?;
    // A cancellation while serializing or flushing the temporary file must
    // not publish the new index. Once persist commits, the scan has completed.
    check_scan_cancelled(cancelled)?;
    staged.persist(path).with_context(|| format!("replace {}", path.display()))?;
    Ok(())
}

fn path_key(path: &str) -> String {
    #[cfg(windows)]
    {
        let path = Path::new(path);
        if unredirected(path) {
            if let Ok(canonical) = fs::canonicalize(path) {
                if let Some(canonical) = canonical.to_str() {
                    return canonical.to_owned();
                }
            }
        }
        return path.to_string_lossy().replace('\\', "/");
    }
    #[cfg(not(windows))]
    path.to_owned()
}

fn same_path(a: &Path, b: &Path) -> bool {
    match (a.to_str(), b.to_str()) {
        (Some(a), Some(b)) => path_key(a) == path_key(b),
        _ => a == b,
    }
}

fn module_key(path: &str) -> String {
    // The Windows SDK indexes a bundle by its internal binary. The directory
    // chooser indexes the bundle itself. Structure is case-insensitive;
    // actual path components keep the filesystem's identity.
    path_key(bundle_root(Path::new(path)).and_then(Path::to_str).unwrap_or(path))
}

fn bundle_root(binary: &Path) -> Option<&Path> {
    let arch = binary.parent()?;
    let contents = arch.parent()?;
    let bundle = contents.parent()?;
    let name = binary.file_name()?;
    let bundle_name = bundle.file_name()?;
    let same_name = if cfg!(windows) { bundle_name.eq_ignore_ascii_case(name) } else { bundle_name == name };
    (is_vst3(binary) && same_name
        && contents.file_name()?.eq_ignore_ascii_case("Contents")
        && arch.file_name()?.to_str()?.to_ascii_lowercase().ends_with("-win")).then_some(bundle)
}

fn indexed_path<'a>(plugins: &'a [VstPlugin], requested: &str) -> Result<&'a str> {
    // Even for an equivalent bundle alias, only send the indexed path to the host.
    plugins.iter().find(|plugin| plugin.path == requested)
        .or_else(|| {
            if !unredirected(Path::new(requested)) { return None; }
            let module = module_key(requested);
            plugins.iter().find(|plugin| module_key(&plugin.path) == module)
        })
        .map(|plugin| plugin.path.as_str())
        .with_context(|| format!("{requested} is not one of the plugins the scan found"))
}

fn unredirected(path: &Path) -> bool {
    if !path.is_absolute() || path.components().any(|part| part == std::path::Component::ParentDir) {
        return false;
    }
    let ancestors: Vec<_> = path.ancestors().collect();
    ancestors.into_iter().rev().all(|entry| fs::symlink_metadata(entry).is_ok_and(|metadata| !redirects(&metadata)))
}

fn approved_path(root: Option<&Path>, path: &Path) -> bool {
    is_vst3(path) && root.is_none_or(|root| path.starts_with(root)) && unredirected(path)
        && fs::symlink_metadata(path).is_ok_and(|entry| entry.is_dir() || entry.is_file())
}

fn append_custom(index: &mut PluginIndex, seen: &mut HashSet<String>, root: Option<&Path>, plugins: Vec<VstPlugin>) {
    for plugin in plugins {
        let path = Path::new(&plugin.path);
        let module = module_key(&plugin.path);
        let approved = approved_path(root, path);
        // Keep provenance even if the system has the same module or the
        // approved path has since become invalid.
        let provenance = || CustomModule { root: root.map(Path::to_path_buf), path: path.to_path_buf(), approved };
        index.custom.entry(module.clone())
            .and_modify(|known| {
                if !known.approved && approved { *known = provenance(); }
            })
            .or_insert_with(provenance);
        if approved && seen.insert(module.clone()) {
            index.module_keys.insert(plugin.path.clone(), module);
            index.plugins.push(plugin);
        }
    }
}

fn redirects(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 { return true; } // includes directory junctions
    }
    metadata.is_symlink()
}

fn is_vst3(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("vst3"))
}

fn modules_in(root: &Path) -> Result<Vec<VstPlugin>> {
    if root.parent().is_none() || !unredirected(root) {
        bail!("Choose a VST3 plugin directory");
    }
    let metadata = fs::symlink_metadata(root).with_context(|| format!("read VST3 folder {}", root.display()))?;
    if !metadata.is_dir() || redirects(&metadata) {
        bail!("Choose a VST3 plugin directory");
    }
    if is_vst3(root) {
        return Ok(module_at(root)?.into_iter().collect());
    }
    let mut plugins = Vec::new();
    collect_modules(root, &mut plugins, &mut HashSet::new(), 0).with_context(|| format!("read VST3 folder {}", root.display()))?;
    plugins.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(plugins)
}

fn check_bundle(path: &Path, depth: usize) -> Result<()> {
    if depth > 16 {
        bail!("VST3 bundle nesting exceeds 16 levels at {}", path.display());
    }
    let metadata = fs::symlink_metadata(path)
        .with_context(|| format!("read VST3 bundle entry {}", path.display()))?;
    if redirects(&metadata) {
        bail!("VST3 bundle contains a symbolic link or reparse point: {}", path.display());
    }
    if metadata.is_dir() {
        let context = || format!("read VST3 bundle directory {}", path.display());
        for entry in fs::read_dir(path).with_context(context)? {
            check_bundle(&entry.with_context(context)?.path(), depth + 1)?;
        }
    }
    Ok(())
}

fn module_at(path: &Path) -> Result<Option<VstPlugin>> {
    check_bundle(path, 0)?;
    let Some(name) = path.file_stem().and_then(|stem| stem.to_str()) else {
        return Ok(None);
    };
    let Some(path) = path.to_str() else {
        return Ok(None);
    };
    Ok(Some(VstPlugin {
        name: name.to_owned(),
        vendor: String::new(),
        path: path.to_owned(),
        uid: String::new(),
    }))
}

fn collect_modules(folder: &Path, plugins: &mut Vec<VstPlugin>, seen: &mut HashSet<String>, depth: usize) -> Result<()> {
    if depth > 16 { return Ok(()); }
    for entry in fs::read_dir(folder)? {
        let outcome = (|| -> Result<()> {
            let path = entry?.path();
            let metadata = fs::symlink_metadata(&path).with_context(|| format!("read {}", path.display()))?;
            if redirects(&metadata) { return Ok(()) }
            if is_vst3(&path) && (metadata.is_file() || metadata.is_dir()) {
                if let Some(plugin) = module_at(&path)? {
                    if seen.insert(module_key(&plugin.path)) {
                        plugins.push(plugin);
                    }
                }
            } else if metadata.is_dir() {
                collect_modules(&path, plugins, seen, depth + 1).with_context(|| format!("read {}", path.display()))?;
            }
            Ok(())
        })();
        if let Err(error) = outcome {
            eprintln!("[vst] skipped an unreadable entry in {}: {error:#}", folder.display());
        }
    }
    Ok(())
}

fn check_scan_cancelled(cancelled: Option<&AtomicBool>) -> Result<()> {
    if cancelled.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
        bail!("the VST3 scan was cancelled");
    }
    Ok(())
}

fn output_with_limit(command: &mut Command, limit: Duration, cancelled: Option<&AtomicBool>) -> Result<Output> {
    // Files let us keep the last host message without a pipe reader that
    // might still be waiting for a handle inherited by a plugin helper.
    let stdout = tempfile::tempfile().context("capture VST3 host output")?;
    let stderr = tempfile::tempfile().context("capture VST3 host diagnostics")?;
    command.stdin(Stdio::null())
        .stdout(stdout.try_clone()?)
        .stderr(stderr.try_clone()?);
    hide_window(command);
    check_scan_cancelled(cancelled)?;
    let mut child = command.spawn().with_context(|| format!("start {}", Path::new(command.get_program()).display()))?;
    let status = wait_with_limit(&mut child, limit, cancelled);
    let stderr = read_capture(stderr, Some(8192)).unwrap_or_default();
    let status = status.map_err(|error| {
        let last = last_line(&stderr);
        if last.is_empty() { error } else { error.context(format!("last VST3 host message: {last}")) }
    })?;
    Ok(Output { status, stdout: read_capture(stdout, None)?, stderr })
}

fn read_capture(mut file: File, tail: Option<u64>) -> io::Result<Vec<u8>> {
    let end = file.metadata()?.len();
    let start = tail.map_or(0, |tail| end.saturating_sub(tail));
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(end - start).read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn wait_with_limit(child: &mut Child, limit: Duration, cancelled: Option<&AtomicBool>) -> Result<ExitStatus> {
    let started = Instant::now();
    let failure = loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Err(error) => break anyhow!(error).context("wait for the VST3 host"),
            Ok(None) => {}
        }
        if let Err(error) = check_scan_cancelled(cancelled) {
            break error;
        }
        let remaining = limit.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            break anyhow!("timed out after {} s", limit.as_secs_f64());
        }
        std::thread::sleep(remaining.min(Duration::from_millis(200)));
    };
    if let Err(error) = child.kill() {
        // The child may have exited between try_wait and kill.
        if !child.try_wait().is_ok_and(|status| status.is_some()) {
            return Err(failure.context(format!("terminate the VST3 host: {error}")));
        }
    }
    if let Err(error) = child.wait() {
        return Err(failure.context(format!("reap the VST3 host: {error}")));
    }
    Err(failure)
}

#[cfg(windows)]
fn hide_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x0800_0000);
}

#[cfg(not(windows))]
fn hide_window(_: &mut Command) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn host(label: &str, plugins: &[&str]) -> VstHost {
        let root = std::env::temp_dir().join(format!("vst-test-{label}-{}", uuid::Uuid::now_v7().simple()));
        std::fs::create_dir_all(&root).unwrap();
        let found: Vec<VstPlugin> = plugins.iter().map(|path| VstPlugin { name: "p".into(), vendor: String::new(), path: (*path).into(), uid: String::new() }).collect();
        std::fs::write(root.join("plugins.json"), serde_json::to_vec(&found).unwrap()).unwrap();
        VstHost { exe: root.join("missing-host.exe"), root }
    }

    fn slot(path: &str, state_id: Option<&str>) -> VstSlot {
        VstSlot { path: path.into(), name: "p".into(), state_id: state_id.map(Into::into), enabled: true }
    }

    #[test]
    fn selected_vst_directory_is_additive_and_never_loads_files() {
        let h = host("manual", &["Known.vst3"]);
        let bundle = h.root.join("Набор").join("Echo.VST3");
        std::fs::create_dir_all(bundle.join("Contents")).unwrap();
        std::fs::write(bundle.join("Contents/inner.vst3"), []).unwrap();
        std::fs::write(h.root.join("ordinary.dll"), []).unwrap();
        std::fs::write(h.root.join("Tone.vst3"), []).unwrap();
        let mut plugins = vec![];
        let mut seen = HashSet::new();
        collect_modules(&h.root, &mut plugins, &mut seen, 0).unwrap();
        collect_modules(&h.root, &mut plugins, &mut seen, 0).unwrap();
        assert_eq!(plugins.len(), 2);
        std::fs::write(h.root.join("custom.json"), serde_json::to_vec(&plugins).unwrap()).unwrap();
        assert_eq!(h.plugins().unwrap().len(), 3);
        h.choose_folder(true).unwrap();
        assert_eq!(h.plugins().unwrap().len(), 1);
        std::fs::remove_dir_all(&h.root).unwrap();
    }

    #[test]
    fn rescan_refreshes_a_previously_approved_unicode_folder() {
        let data = tempfile::tempdir().unwrap();
        let host = VstHost { exe: data.path().join("not-installed.exe"), root: data.path().join("index") };
        let approved = data.path().join("Мои плагины");
        let nested = approved.join("Набор");
        fs::create_dir_all(&nested).unwrap();
        host.remember_folder(&approved).unwrap();
        assert!(host.plugins().unwrap().is_empty());

        let bundle = nested.join("Эхо.VST3");
        fs::create_dir_all(bundle.join("Contents")).unwrap();
        fs::write(bundle.join("Contents/inner.vst3"), []).unwrap();
        fs::write(nested.join("not a VST3 effect.dll"), []).unwrap();
        let plugins = host.save_scan(br#"[{"name":"System tone","path":"Known.vst3"}]"#, None).unwrap();
        assert_eq!(plugins.len(), 2);
        assert_eq!(plugins[0].name, "System tone");
        assert_eq!(plugins[1].name, "Эхо");
        assert_eq!(Path::new(&plugins[1].path), bundle);

        let reopened = VstHost { exe: host.exe.clone(), root: host.root.clone() };
        assert_eq!(reopened.plugins().unwrap().len(), 2);
    }

    #[test]
    fn a_manual_bundle_and_its_system_binary_are_not_two_plugins() {
        let data = tempfile::tempdir().unwrap();
        let host = VstHost { exe: data.path().join("not-installed.exe"), root: data.path().join("index") };
        let bundle = data.path().join("Дополнения").join("Эхо.VST3");
        let inner = bundle.join("Contents").join("x86_64-win").join("Эхо.VST3");
        fs::create_dir_all(inner.parent().unwrap()).unwrap();
        fs::write(&inner, []).unwrap();
        host.remember_folder(&bundle).unwrap();
        assert_eq!(Path::new(&host.plugins().unwrap()[0].path), bundle);
        host.remember_folder(bundle.parent().unwrap()).unwrap();
        assert_eq!(host.plugins().unwrap().len(), 1);

        let system_path = inner.to_str().unwrap().replace('\\', "/");
        let scan = serde_json::to_vec(&serde_json::json!([
            {"name": "SDK metadata", "path": system_path, "uid": "first"},
            {"name": "Same effect from another root", "path": inner, "uid": "first"},
            {"name": "Another class in the same module", "path": system_path, "uid": "second"},
        ])).unwrap();
        let plugins = host.save_scan(&scan, None).unwrap();
        assert_eq!(plugins.len(), 2);
        assert_eq!(plugins[0].name, "SDK metadata");
        assert_eq!(plugins[1].uid, "second");
        assert_eq!(indexed_path(&plugins, bundle.to_str().unwrap()).unwrap(), system_path);
    }

    #[test]
    fn filesystem_case_distinguishes_modules_but_a_windows_alias_keeps_the_indexed_spelling() {
        let data = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(data.path()).unwrap();
        let upper = root.join("Echo.vst3");
        let lower = root.join("echo.vst3");
        fs::write(&upper, []).unwrap();
        match fs::OpenOptions::new().write(true).create_new(true).open(&lower) {
            Ok(_) => {
                let plugins = modules_in(&root).unwrap();
                assert_eq!(plugins.len(), 2);
                assert_eq!(indexed_path(&plugins, upper.to_str().unwrap()).unwrap(), upper.to_str().unwrap());
                assert_eq!(indexed_path(&plugins, lower.to_str().unwrap()).unwrap(), lower.to_str().unwrap());
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                let plugins = modules_in(&root).unwrap();
                assert_eq!(plugins.len(), 1);
                #[cfg(windows)]
                assert_eq!(indexed_path(&plugins, lower.to_str().unwrap()).unwrap(), upper.to_str().unwrap());
            }
            Err(error) => panic!("create a differently cased module: {error}"),
        }
        let plugins = modules_in(&root).unwrap();
        assert!(indexed_path(&plugins, root.join("Unknown.vst3").to_str().unwrap()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_unix_filename_with_a_backslash_is_not_a_subdirectory_alias() {
        let data = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(data.path()).unwrap();
        let literal = root.join(r"Synth\Tone.vst3");
        let nested = root.join("Synth/Tone.vst3");
        fs::create_dir(nested.parent().unwrap()).unwrap();
        for path in [&literal, &nested] { fs::write(path, []).unwrap(); }
        let plugins = modules_in(&root).unwrap();
        assert_eq!(plugins.len(), 2);
        assert_ne!(module_key(literal.to_str().unwrap()), module_key(nested.to_str().unwrap()));
    }

    #[test]
    fn merging_repeated_custom_folders_keeps_distinct_system_classes_and_stable_order() {
        let data = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(data.path()).unwrap();
        let host = VstHost { exe: root.join("not-installed.exe"), root: root.join("index") };
        let first = root.join("first");
        let second = root.join("second");
        fs::create_dir(&first).unwrap();
        fs::create_dir(&second).unwrap();
        let system = first.join("Shared.vst3");
        let one = first.join("One.vst3");
        let two = second.join("Two.vst3");
        for path in [&system, &one, &two] { fs::write(path, []).unwrap(); }
        let first_class = VstPlugin { uid: "class-1".into(), ..module_at(&system).unwrap().unwrap() };
        let second_class = VstPlugin { uid: "class-2".into(), ..first_class.clone() };
        write_index(&host.plugins_file(), &vec![first_class.clone(), first_class, second_class]).unwrap();
        let repeated = |folder: &Path| {
            let modules = modules_in(folder).unwrap();
            modules.iter().cloned().cycle().take(modules.len() * 1024).collect()
        };
        let catalogue = CustomFolders { folders: vec![
            CustomFolder { plugins: repeated(&first), root: first },
            CustomFolder { plugins: repeated(&second), root: second },
        ], ..CustomFolders::default() };
        write_index(&host.custom_file(), &catalogue).unwrap();
        for _ in 0..2 {
            let merged = host.plugins().unwrap();
            assert_eq!(merged.iter().map(|plugin| plugin.uid.as_str()).collect::<Vec<_>>(), ["class-1", "class-2", "", ""]);
            assert_eq!(merged.iter().map(|plugin| Path::new(&plugin.path)).collect::<Vec<_>>(), [
                system.as_path(), system.as_path(), one.as_path(), two.as_path(),
            ]);
        }
    }

    #[test]
    fn a_bundle_changed_after_index_load_is_refused_without_rescanning_its_neighbor() {
        let data = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(data.path()).unwrap();
        let host = VstHost { exe: root.join("not-installed.exe"), root: root.join("index") };
        let approved = root.join("approved");
        let changed = approved.join("Changed.vst3");
        let contents = changed.join("Contents");
        fs::create_dir_all(&contents).unwrap();
        let neighbor = approved.join("Safe.vst3");
        fs::write(&neighbor, []).unwrap();
        host.remember_folder(&approved).unwrap();
        let before = fs::read(host.custom_file()).unwrap();
        let selected = host.plugin_index().unwrap();
        let path = changed.to_str().unwrap();
        assert_eq!(selected.loadable_path(path).unwrap(), path);

        fs::rename(&contents, root.join("old-contents")).unwrap();
        let mut deepest = contents;
        for _ in 0..16 { deepest.push("d"); }
        fs::create_dir_all(deepest).unwrap();
        let refused = selected.loadable_path(path).unwrap_err();
        assert!(refused.to_string().contains("nesting exceeds 16"), "{refused:#}");
        let refused = host.open_editor(path, None).unwrap_err();
        assert!(refused.to_string().contains("nesting exceeds 16"), "{refused:#}");
        let audio = Stereo { left: vec![0.0; 8], right: vec![0.0; 8], rate: 44_100 };
        let refused = host.process(&audio, &[slot(path, None)], &root.join("work")).unwrap_err();
        assert!(refused.to_string().contains("nesting exceeds 16"), "{refused:#}");
        assert_eq!(selected.loadable_path(neighbor.to_str().unwrap()).unwrap(), neighbor.to_str().unwrap());
        assert_eq!(host.plugins().unwrap().len(), 2, "listing does not rescan the bundle");
        assert_eq!(fs::read(host.custom_file()).unwrap(), before);
    }

    #[cfg(unix)]
    #[test]
    fn a_system_binary_does_not_bypass_a_replaced_custom_contents() {
        let data = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(data.path()).unwrap();
        let host = VstHost { exe: root.join("not-installed.exe"), root: root.join("index") };
        let bundle = root.join("Echo.vst3");
        let contents = bundle.join("Contents");
        let binary = contents.join("x86_64-win/Echo.vst3");
        fs::create_dir_all(binary.parent().unwrap()).unwrap();
        fs::write(&binary, []).unwrap();
        host.remember_folder(&bundle).unwrap();
        write_index(&host.plugins_file(), &vec![module_at(&binary).unwrap().unwrap()]).unwrap();
        let stale = host.plugin_index().unwrap();
        assert_eq!(stale.loadable_path(bundle.to_str().unwrap()).unwrap(), binary.to_str().unwrap());
        let outside = root.join("outside");
        fs::rename(&contents, &outside).unwrap();
        std::os::unix::fs::symlink(&outside, &contents).unwrap();
        let refused = stale.loadable_path(binary.to_str().unwrap()).unwrap_err();
        assert!(refused.to_string().contains("approved VST3 path has changed"), "{refused:#}");
        assert!(host.plugin_index().unwrap().loadable_path(binary.to_str().unwrap()).is_err());
    }

    #[test]
    fn an_overdeep_bundle_is_rejected_without_replacing_the_index() {
        let data = tempfile::tempdir().unwrap();
        let host = VstHost {
            exe: data.path().join("not-installed.exe"),
            root: data.path().join("index"),
        };
        let bundle = data.path().join("Эхо.vst3");
        let mut deepest = bundle.clone();
        for _ in 0..16 {
            deepest.push("d");
        }
        fs::create_dir_all(&deepest).unwrap();
        host.remember_folder(&bundle).unwrap();
        let before = fs::read(host.custom_file()).unwrap();

        fs::create_dir(deepest.join("too-deep")).unwrap();
        fs::write(data.path().join("Tone.vst3"), []).unwrap();
        let plugins = modules_in(data.path()).unwrap();
        assert_eq!(plugins.len(), 1);
        assert_eq!(plugins[0].name, "Tone");

        let error = host.remember_folder(&bundle).unwrap_err();
        assert!(error.to_string().contains("nesting exceeds 16"), "{error:#}");
        assert_eq!(fs::read(host.custom_file()).unwrap(), before);
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn nested_bundle_links_are_rejected_without_hiding_neighbors() {
        #[cfg(unix)]
        use std::os::unix::fs::symlink as link_dir;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_dir as link_dir;

        let data = tempfile::tempdir().unwrap();
        let selected = data.path().join("selected");
        let outside = data.path().join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("Escape.vst3"), []).unwrap();

        let escape = selected.join("Escape.vst3");
        let cycle = selected.join("Cycle.vst3");
        for (bundle, target) in [(&escape, &outside), (&cycle, &cycle)] {
            let contents = bundle.join("Contents");
            fs::create_dir_all(&contents).unwrap();
            let result = link_dir(target, contents.join("x86_64-win"));
            #[cfg(windows)]
            if let Err(error) = &result {
                if error.kind() == io::ErrorKind::PermissionDenied || error.raw_os_error() == Some(1314) {
                    eprintln!("skipping VST3 link test: {error}");
                    return;
                }
            }
            result.unwrap();
        }

        let good = selected.join("Эхо.vst3");
        fs::create_dir_all(good.join("Contents/x86_64-win")).unwrap();
        fs::write(good.join("Contents/x86_64-win/Эхо.vst3"), []).unwrap();
        fs::write(selected.join("Tone.vst3"), []).unwrap();

        let plugins = modules_in(&selected).unwrap();
        let names: Vec<_> = plugins.iter().map(|plugin| plugin.name.as_str()).collect();
        assert_eq!(names, ["Tone", "Эхо"]);
        for bundle in [escape, cycle] {
            let error = modules_in(&bundle).unwrap_err();
            assert!(error.to_string().contains("symbolic link or reparse point"), "{error:#}");
        }
    }

    #[test]
    fn a_legacy_custom_index_does_not_approve_the_parent_folder() {
        let data = tempfile::tempdir().unwrap();
        let host = VstHost { exe: data.path().join("not-installed.exe"), root: data.path().join("index") };
        let old = data.path().join("Old.vst3");
        fs::write(&old, []).unwrap();
        fs::write(data.path().join("Not approved.vst3"), []).unwrap();
        write_index(&host.custom_file(), &vec![module_at(&old).unwrap().unwrap()]).unwrap();

        let another = data.path().join("Chosen separately");
        fs::create_dir(&another).unwrap();
        host.remember_folder(&another).unwrap();
        let plugins = host.save_scan(b"[]", None).unwrap();
        assert_eq!(plugins.len(), 1);
        assert_eq!(Path::new(&plugins[0].path), old);
    }

    #[test]
    fn an_unavailable_custom_folder_does_not_hide_other_folders() {
        let data = tempfile::tempdir().unwrap();
        let host = VstHost { exe: data.path().join("not-installed.exe"), root: data.path().join("index") };
        let missing = data.path().join("Disconnected");
        let available = data.path().join("Available");
        fs::create_dir(&missing).unwrap();
        fs::create_dir(&available).unwrap();
        host.remember_folder(&missing).unwrap();
        host.remember_folder(&available).unwrap();
        fs::remove_dir(&missing).unwrap();
        fs::write(available.join("Found.vst3"), []).unwrap();

        let plugins = host.save_scan(b"[]", None).unwrap();
        assert_eq!(plugins.len(), 1);
        assert_eq!(plugins[0].name, "Found");
    }

    #[test]
    #[ignore = "subprocess fixture for the VST3 scan timeout tests"]
    fn vst_host_timeout_fixture() {
        assert!(std::env::var_os("YUE_VST_TEST_HOST_STALL").is_some());
        eprintln!("the VST3 fixture is waiting");
        std::thread::sleep(Duration::from_secs(15));
    }

    fn stalled_scan_command() -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.args(["--ignored", "--exact", "vst::tests::vst_host_timeout_fixture", "--nocapture"])
            .env("YUE_VST_TEST_HOST_STALL", "1");
        command
    }

    #[test]
    fn a_timed_out_vst_scan_child_is_reaped_before_returning() {
        let mut command = stalled_scan_command();
        command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        hide_window(&mut command);
        let mut child = command.spawn().unwrap();
        let error = wait_with_limit(&mut child, Duration::from_millis(500), None).unwrap_err();
        assert!(error.to_string().contains("timed out"), "{error:#}");
        assert!(child.try_wait().unwrap().is_some(), "the scan child is still running");
    }

    #[test]
    fn a_cancelled_vst_scan_reaps_the_child_and_keeps_the_index() {
        let data = tempfile::tempdir().unwrap();
        let host = VstHost { exe: data.path().join("not-installed.exe"), root: data.path().join("index") };
        let candidates = data.path().join("plugins");
        fs::create_dir(&candidates).unwrap();
        fs::write(candidates.join("Known.vst3"), []).unwrap();
        fs::write(candidates.join("Suspect.vst3"), []).unwrap();
        assert_eq!(modules_in(&candidates).unwrap().len(), 2, "discovery never opens either binary");
        host.save_scan(br#"[{"name":"Known effect","path":"Known.vst3"}]"#, None).unwrap();
        let before = fs::read(host.plugins_file()).unwrap();
        let cancelled = Arc::new(AtomicBool::new(false));
        let cancel_on_drop = CancelScan(Arc::clone(&cancelled));

        {
            let _scan = SYSTEM_SCAN.try_lock().unwrap();
            let competing_host = VstHost { exe: host.exe.clone(), root: host.root.clone() };
            let conflict = tokio::runtime::Builder::new_current_thread().build().unwrap()
                .block_on(competing_host.scan_cancellable()).unwrap_err();
            assert!(format!("{conflict:#}").contains("a VST3 scan is already running"));
            let mut command = stalled_scan_command();
            command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            hide_window(&mut command);
            let mut child = command.spawn().unwrap();
            let cancel = std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(100));
                drop(cancel_on_drop);
            });
            let result = wait_with_limit(&mut child, Duration::from_secs(5), Some(&cancelled));
            cancel.join().unwrap();
            let error = result.unwrap_err();
            assert!(error.to_string().contains("cancelled"), "{error:#}");
            assert!(child.try_wait().unwrap().is_some(), "the scan child is still running");
            let error = host.save_scan(b"[]", Some(&cancelled)).unwrap_err();
            assert!(error.to_string().contains("cancelled"), "{error:#}");
            assert_eq!(fs::read(host.plugins_file()).unwrap(), before);
            assert_eq!(host.plugins().unwrap()[0].name, "Known effect");
        }

        let _next_scan = SYSTEM_SCAN.try_lock().unwrap();
        assert!(host.save_scan(b"[]", None).unwrap().is_empty());
    }

    #[test]
    fn cancelling_while_staging_a_scan_index_preserves_the_published_index() {
        struct CancelWhileWriting<'a>(&'a AtomicBool);
        impl Serialize for CancelWhileWriting<'_> {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
                let written = serializer.serialize_str("new index");
                self.0.store(true, Ordering::Relaxed);
                written
            }
        }

        let data = tempfile::tempdir().unwrap();
        let path = data.path().join("plugins.json");
        write_index(&path, &"old index").unwrap();
        let before = fs::read(&path).unwrap();
        let cancelled = AtomicBool::new(false);
        let error = write_index_for_scan(&path, &CancelWhileWriting(&cancelled), Some(&cancelled)).unwrap_err();
        assert!(error.to_string().contains("cancelled"), "{error:#}");
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(fs::read_dir(data.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_failed_first_system_scan_leaves_approved_custom_modules_available() {
        let data = tempfile::tempdir().unwrap();
        let host = VstHost { exe: data.path().join("not-installed.exe"), root: data.path().join("index") };
        let custom = data.path().join("custom");
        fs::create_dir(&custom).unwrap();
        let approved = custom.join("Known.vst3");
        fs::write(&approved, []).unwrap();
        let unapproved = data.path().join("Unapproved.vst3");
        fs::write(&unapproved, []).unwrap();
        host.remember_folder(&custom).unwrap();
        assert!(!host.plugins_file().exists());

        let error = host.scan_with(&mut stalled_scan_command(), Duration::from_millis(500), None).unwrap_err();
        let detail = format!("{error:#}");
        assert!(detail.contains("system VST3 host to finish scanning") && detail.contains("timed out"), "{detail}");
        assert!(!detail.contains("Known.vst3"), "the host did not identify the module: {detail}");
        assert!(!host.plugins_file().exists(), "a failed scan is not an empty successful scan");

        let index = host.plugin_index().unwrap();
        assert_eq!(index.plugins.len(), 1);
        assert_eq!(index.loadable_path(approved.to_str().unwrap()).unwrap(), approved.to_str().unwrap());
        assert!(index.loadable_path(unapproved.to_str().unwrap()).is_err());

        let plugins = host.save_scan(b"[]", None).unwrap();
        assert!(host.plugins_file().exists());
        assert_eq!(plugins.len(), 1);
        assert_eq!(plugins[0].path, approved.to_str().unwrap());
    }

    #[test]
    fn a_timed_out_or_invalid_scan_keeps_the_previous_index() {
        let data = tempfile::tempdir().unwrap();
        let host = VstHost { exe: data.path().join("not-installed.exe"), root: data.path().join("index") };
        let old = br#"[{"name":"Known effect","path":"Known.vst3"}]"#;
        host.save_scan(old, None).unwrap();
        let before = fs::read(host.plugins_file()).unwrap();

        let error = host.scan_with(&mut stalled_scan_command(), Duration::from_secs(2), None).unwrap_err();
        assert!(format!("{error:#}").contains("timed out"), "{error:#}");
        assert!(format!("{error:#}").contains("the VST3 fixture is waiting"), "{error:#}");
        assert_eq!(fs::read(host.plugins_file()).unwrap(), before);
        assert!(host.save_scan(b"incomplete JSON", None).is_err());
        assert_eq!(fs::read(host.plugins_file()).unwrap(), before);
        assert_eq!(host.plugins().unwrap()[0].name, "Known effect");
    }

    #[test]
    fn a_chain_loads_only_plugins_the_scan_found() {
        let host = host("unknown", &[r"C:\Program Files\Common Files\VST3\Known.vst3"]);
        let audio = Stereo { left: vec![0.0; 8], right: vec![0.0; 8], rate: 44_100 };
        let error = host.process(&audio, &[slot(r"\\elsewhere\share\x.vst3", None)], &host.root.join("work")).unwrap_err();
        assert!(error.to_string().contains("not one of the plugins"), "{error}");
    }

    #[test]
    fn a_plugin_whose_window_has_not_saved_is_refused_rather_than_run_on_defaults() {
        let path = r"C:\Program Files\Common Files\VST3\Known.vst3";
        let host = host("unsaved", &[path]);
        let audio = Stereo { left: vec![0.0; 8], right: vec![0.0; 8], rate: 44_100 };
        let error = host.process(&audio, &[slot(path, Some("0190abcd"))], &host.root.join("work")).unwrap_err();
        assert!(error.to_string().contains("not saved yet"), "{error}");
    }
}
