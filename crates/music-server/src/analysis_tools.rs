//! Only the local mastering tools can be launched here. Never interpret a song
//! tag, a request, or the process working directory as an executable path.
use anyhow::{Result, bail};
use std::path::PathBuf;

pub(super) fn resolve(tool: &str) -> Result<PathBuf> {
    if !matches!(tool, "mixlens" | "ffmpeg") {
        bail!("Unsupported audio analysis tool.");
    }
    let file = format!("{tool}{}", std::env::consts::EXE_SUFFIX);
    let mut roots = Vec::new();
    if let Some(resources) = crate::engine_bundle_root().parent() {
        roots.push(resources.join("analysis-tools"));
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        roots.push(dir.join("tools"));
        roots.push(dir.to_owned());
    }
    if let Some(path) = std::env::var_os("PATH") {
        roots.extend(std::env::split_paths(&path));
    }
    if let Some(found) = roots.into_iter().filter(|p| p.is_absolute())
        .map(|p| p.join(&file)).find(|p| p.is_file())
    {
        return Ok(found);
    }
    bail!("Missing audio analysis tool: {file}. Install the analysis tools or add {file} to PATH.");
}

#[test]
fn analysis_tools_reject_paths() {
    for invalid in ["", "..", "../ffmpeg", "mixlens.exe", "analyser", "ffmpeg -i"] {
        assert!(resolve(invalid).is_err());
    }
}
