//! SHA-pinned HOT-Step runtime and the shared HeartMuLa cover model files.
use crate::downloads::{Asset, AssetKind, Downloader};
use std::path::{Path, PathBuf};

const RUNTIME_FOLDER: &str = "hotstep-1.6.0-cpu";
const REVISION: &str = "335e378dca17";
const WIN_URL: &str = "https://github.com/scragnog/HOT-Step-CPP/releases/download/v1.6.0/HOT-Step-CPP-v1.6.0-win-x64-cpu.zip";

#[cfg(windows)]
macro_rules! win_member {
    ($name:literal) => {
        concat!("app/v1.6.0-335e378dca17-cpu/engine/", $name)
    };
}
#[cfg(windows)]
const WIN: Asset = Asset {
    id: "hotstep-1.6.0-win-cpu",
    label: "HOT-Step CPU runtime 1.6.0",
    kind: AssetKind::Runtime,
    url: WIN_URL,
    relative_path: "runtime/HOT-Step-CPP-v1.6.0-win-x64-cpu.zip",
    bytes: 159_879_596,
    unzip_into: Some(RUNTIME_FOLDER),
    marker: "ace-server.exe",
    pick: &[
        win_member!("ace-server.exe"),
        win_member!("ggml.dll"),
        win_member!("ggml-base.dll"),
        win_member!("ggml-cpu-alderlake.dll"),
        win_member!("ggml-cpu-cannonlake.dll"),
        win_member!("ggml-cpu-cascadelake.dll"),
        win_member!("ggml-cpu-haswell.dll"),
        win_member!("ggml-cpu-icelake.dll"),
        win_member!("ggml-cpu-sandybridge.dll"),
        win_member!("ggml-cpu-skylakex.dll"),
        win_member!("ggml-cpu-sse42.dll"),
        win_member!("ggml-cpu-x64.dll"),
        win_member!("mp3-codec.exe"),
        win_member!("msvcp140.dll"),
        win_member!("msvcp140_1.dll"),
        win_member!("vcomp140.dll"),
        win_member!("vcruntime140.dll"),
        win_member!("vcruntime140_1.dll"),
    ],
    vram_gb: None,
    note: "Native cover runtime, with the best CPU backend selected for this processor.",
};

/// A HOT-Step set of the component catalogue (`distribution/components-src/hotstep.json`) with each file's SHA-256.
pub(super) fn set(id: &str) -> Vec<(&'static Asset, &'static str)> {
    crate::components::set_files("hotstep", id).unwrap_or_else(|| panic!("the component catalogue has no HOT-Step set {id}"))
}

/// The MuLaCover weights; the codec and tokenizer are HeartMuLa's.
fn models() -> Vec<(&'static Asset, &'static str)> {
    set("mulacover")
}

pub(super) fn sha256(url: &str) -> Option<&'static str> {
    (url == WIN_URL).then_some("1543439466a4ff42e982346842a30753ffdb8790327f43a71faf783cab205a23")
}

fn server_override() -> Option<std::ffi::OsString> {
    std::env::var_os("YUE_HOTSTEP_SERVER").filter(|path| !path.is_empty())
}

pub(super) fn managed_revision() -> Option<&'static str> {
    (cfg!(windows) && server_override().is_none()).then_some(REVISION)
}

pub(super) fn server(downloader: &Downloader) -> Option<PathBuf> {
    if let Some(path) = server_override() {
        return Some(path.into());
    }
    #[cfg(windows)]
    {
        Some(downloader.runtime_dir(RUNTIME_FOLDER).join(WIN.marker))
    }
    #[cfg(not(windows))]
    {
        let _ = downloader;
        None
    }
}

pub(super) fn model_folder(downloader: &Downloader) -> PathBuf {
    downloader.root().join("models")
}

pub(super) fn missing(downloader: &Downloader) -> Vec<&'static Asset> {
    let mut missing: Vec<_> = models()
        .into_iter()
        .map(|(asset, _)| asset)
        .filter(|asset| {
            !std::fs::metadata(downloader.path_of(asset))
                .is_ok_and(|file| file.is_file() && file.len() == asset.bytes)
        })
        .collect();
    missing.extend(missing_runtime(downloader));
    missing
}

pub(super) fn missing_runtime(downloader: &Downloader) -> Option<&'static Asset> {
    #[cfg(windows)]
    { (server_override().is_none() && !downloader.is_installed(&WIN)).then_some(&WIN) }
    #[cfg(not(windows))]
    { let _ = downloader; None }
}

pub(super) fn ready(downloader: &Downloader) -> bool {
    server(downloader).as_deref().is_some_and(Path::is_file) && missing(downloader).is_empty()
}

#[cfg(all(test, windows))]
#[test]
fn cpu_runtime_matches_the_v1_6_0_release() {
    let archive = "HOT-Step-CPP-v1.6.0-win-x64-cpu.zip";
    assert_eq!(WIN.url, format!("https://github.com/scragnog/HOT-Step-CPP/releases/download/v1.6.0/{archive}"));
    assert_eq!(WIN.relative_path, format!("runtime/{archive}"));
    assert_eq!(WIN.bytes, 159_879_596);
    assert_eq!(WIN.unzip_into, Some("hotstep-1.6.0-cpu"));
    assert_eq!(REVISION, "335e378dca17");
    let member_prefix = format!("app/v1.6.0-{REVISION}-cpu/engine/");
    assert!(WIN.pick.iter().all(|member| member.starts_with(&member_prefix)));
    assert!(WIN.pick.contains(&format!("{member_prefix}ace-server.exe").as_str()));
    assert_eq!(
        crate::pin_sha::sha256(WIN.url),
        Some("1543439466a4ff42e982346842a30753ffdb8790327f43a71faf783cab205a23"),
    );
}
