use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

use axum::{Json, extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{ApiError, AppState, api_error};
use crate::downloads::{Asset, AssetKind, DownloadProgress, Downloader};
use anyhow::{Context, ensure};
use music_engine::yue_server::HipDevice;

const SCOPE: &str = "yue2-engine-hip";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
enum Gfx {
    #[serde(rename = "gfx1036")]
    Gfx1036,
    #[serde(rename = "gfx1100")]
    Gfx1100,
}

impl Gfx {
    fn name(self) -> &'static str {
        match self {
            Self::Gfx1036 => "gfx1036",
            Self::Gfx1100 => "gfx1100",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Adapter {
    #[serde(rename = "PNPDeviceID")]
    pnp_device_id: Option<String>,
    driver_version: Option<String>,
}

#[derive(Clone, Debug)]
pub(super) struct Host {
    gfx: Gfx,
    driver: Option<String>,
    /// More than one AMD adapter: HIP may then start only on a card matched by its PCI address.
    pub(super) several: bool,
}

/// A card's place on the PCI bus: bus, device and function, in PCI domain 0.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct PciAddress {
    pub(super) bus: u8,
    pub(super) device: u8,
    pub(super) function: u8,
}

impl PciAddress {
    /// `hipDeviceGetPCIBusId`'s `domain:bus:device.function`. None outside domain 0, which the address Windows gives a
    /// Vulkan card does not carry, so a device there is never taken for one in domain 0.
    #[cfg_attr(not(windows), allow(dead_code))]
    fn from_hip(text: &str) -> Option<Self> {
        let mut parts = text.trim().split(':');
        let (domain, bus, slot, None) = (parts.next()?, parts.next()?, parts.next()?, parts.next()) else { return None };
        let (device, function) = slot.split_once('.')?;
        (u32::from_str_radix(domain, 16).ok()? == 0).then_some(())?;
        let address = Self {
            bus: u8::from_str_radix(bus, 16).ok()?,
            device: u8::from_str_radix(device, 16).ok()?,
            function: u8::from_str_radix(function, 16).ok()?,
        };
        (address.device < 32 && address.function < 8).then_some(address)
    }
}

impl std::fmt::Display for PciAddress {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{:02x}:{:02x}.{:x}", self.bus, self.device, self.function)
    }
}

/// The card chosen for HIP, as Vulkan lists it: its PCI device id, and its PCI address when Windows gives one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct HipCard {
    pub(super) name: String,
    pub(super) device_id: u32,
    pub(super) address: Option<PciAddress>,
}

fn gfx_of(device_id: &str) -> Option<Gfx> {
    match device_id {
        "13C0" => Some(Gfx::Gfx1036),
        // ROCm's PCI map identifies these devices as gfx1100.
        "7448" | "7449" | "744A" | "744C" | "745E" => Some(Gfx::Gfx1100),
        _ => None,
    }
}

/// Whether a HIP package is published for this AMD PCI device id.
pub(super) fn has_package(device_id: u32) -> bool {
    gfx_of(&format!("{device_id:04X}")).is_some()
}

fn select_host(adapters: &[Adapter], card: Option<&HipCard>) -> Result<Host, String> {
    let amd: Vec<_> = adapters.iter().filter_map(|adapter| {
        let id = adapter.pnp_device_id.as_ref()?.to_ascii_uppercase();
        let fields = id.strip_prefix(r"PCI\VEN_1002&")?;
        // every AMD adapter counts, even one whose device id cannot be read
        let device = fields.split('&').next().and_then(|field| field.strip_prefix("DEV_")).unwrap_or_default();
        Some((device.to_owned(), adapter))
    }).collect();
    let (device, driver) = match amd.as_slice() {
        [] => return Err("No AMD PCI display adapter was detected for HIP. Choose Vulkan or Auto.".into()),
        [(device, adapter)] => {
            if card.is_some_and(|card| format!("{:04X}", card.device_id) != *device) {
                return Err("The chosen AMD adapter is no longer present.".into());
            }
            (device.clone(), adapter.driver_version.clone())
        }
        _ => {
            // Vulkan and ROCm number the adapters each their own way: only the chosen card's PCI address tells
            // which ROCm device it is (`match_card`), and its device id which package it takes.
            let Some(card) = card.filter(|card| card.address.is_some()) else {
                return Err("Multiple AMD adapters were detected. Their ROCm order cannot be verified. Choose Vulkan or Auto.".into());
            };
            let device = format!("{:04X}", card.device_id);
            let mut matching = amd.iter().filter(|(id, _)| *id == device);
            let (_, adapter) = matching.next()
                .ok_or("The chosen AMD adapter is no longer present.")?;
            let driver = if matching.next().is_none() { adapter.driver_version.clone() } else { None };
            (device, driver)
        }
    };
    let gfx = gfx_of(&device).ok_or("No HIP package matches this AMD PCI device. Choose Vulkan or Auto.")?;
    Ok(Host { gfx, driver, several: amd.len() > 1 })
}

fn query_adapters() -> Result<Vec<Adapter>, String> {
    if !cfg!(all(windows, target_arch = "x86_64")) {
        return Err("Native YuE2 HIP components are available on Windows x64.".into());
    }
    let windows = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .ok_or_else(|| "Windows system directory could not be identified.".to_string())?;
    let mut command =
        std::process::Command::new(windows.join("System32/WindowsPowerShell/v1.0/powershell.exe"));
    command.args(["-NoProfile", "-NonInteractive", "-Command",
        "ConvertTo-Json -InputObject @(Get-CimInstance Win32_VideoController | Select-Object PNPDeviceID,DriverVersion) -Compress"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| serde_json::from_slice::<Vec<Adapter>>(&output.stdout).ok())
        .ok_or_else(|| {
            "Unable to identify AMD PCI devices on this Windows host. Choose Vulkan or Auto."
                .to_string()
        })
}

fn detect_host(refresh: bool, card: Option<&HipCard>) -> Result<Host, String> {
    use std::time::{Duration, Instant};
    type Report = (Instant, Result<Vec<Adapter>, String>);
    static ADAPTERS: std::sync::Mutex<Option<Report>> = std::sync::Mutex::new(None);
    let mut cached = ADAPTERS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if refresh || cached.as_ref().is_none_or(|(checked, _)| checked.elapsed() >= Duration::from_secs(3)) {
        *cached = Some((Instant::now(), query_adapters()));
    }
    let (_, adapters) = cached.as_ref().expect("adapters were just queried");
    select_host(adapters.as_ref()?, card)
}

pub(crate) const DEVICES_FLAG: &str = "--hip-devices-worker";

/// The HIP ordinal of the card at `address`: the one device HIP lists there. Every address HIP lists must read in
/// PCI domain 0, or a device elsewhere could share the card's bus, device and function.
#[cfg_attr(not(windows), allow(dead_code))]
fn device_at(address: PciAddress, devices: &[HipDevice]) -> Result<&HipDevice, String> {
    let mut found = None;
    for device in devices {
        let at = PciAddress::from_hip(&device.pci)
            .ok_or_else(|| format!("HIP device {} has the PCI address {:?}, which cannot be compared", device.ordinal, device.pci))?;
        if at == address && found.replace(device).is_some() {
            return Err(format!("HIP lists more than one device at PCI {address}"));
        }
    }
    found.ok_or_else(|| {
        let listed: Vec<_> = devices.iter().map(|device| format!("{} at {}", device.name, device.pci)).collect();
        format!("HIP lists no device at PCI {address} ({})", if listed.is_empty() { "no devices".into() } else { listed.join(", ") })
    })
}

/// The second probe, run as the engine will be with only `device` shown: it must list that one device, at the same
/// address.
#[cfg_attr(not(windows), allow(dead_code))]
fn shown_alone(device: &HipDevice, shown: &[HipDevice]) -> Result<(), String> {
    match shown {
        [alone] if alone.pci.eq_ignore_ascii_case(&device.pci) && alone.ordinal == 0 => Ok(()),
        _ => Err(format!("with HIP_VISIBLE_DEVICES={} HIP lists {} device(s), not the one at {}", device.ordinal, shown.len(), device.pci)),
    }
}

/// The ROCm device of the card at `address`, read by the HIP runtime of the engine at `engine` in a process of its
/// own, then confirmed by a second probe that sees only that device, as the engine will.
#[cfg(windows)]
pub(super) fn match_card(engine: &Path, address: PciAddress) -> Result<HipDevice, String> {
    let root = crate::studio_data_root().ok_or("Unknown studio data directory")?;
    let package = Runtime::new(&root).engine_package(engine).map_err(|error| error.to_string())?;
    match_listed(address, |visible| {
        let devices = probe_devices(package, visible)?;
        if visible.is_none() {
            device_at(address, &devices)?.require_unique_startup_identity(&devices)?;
        }
        Ok(devices)
    })
}

/// The device at `address` in `probe(None)`, every device HIP lists, confirmed by `probe(Some(ordinal))`, the list
/// with only that device shown. Each probe is a process of its own, so the machine may change between them: the
/// match holds only while the second one still shows that device alone.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn match_listed(
    address: PciAddress,
    mut probe: impl FnMut(Option<u32>) -> Result<Vec<HipDevice>, String>,
) -> Result<HipDevice, String> {
    let device = device_at(address, &probe(None)?)?.clone();
    shown_alone(&device, &probe(Some(device.ordinal))?)?;
    Ok(device)
}

#[cfg(not(windows))]
pub(super) fn match_card(_engine: &Path, _address: PciAddress) -> Result<HipDevice, String> {
    Err("HIP cards are matched on Windows only".into())
}

/// The devices the package's HIP runtime lists, read by the studio's own executable as a worker process with
/// the engine's device environment, so the studio never loads HIP itself.
#[cfg(windows)]
fn probe_devices(package: &Package, visible: Option<u32>) -> Result<Vec<HipDevice>, String> {
    use std::io::{Read, Seek};
    use std::os::windows::process::CommandExt;
    use std::time::{Duration, Instant};
    let executable = std::env::current_exe().map_err(|error| format!("The studio executable is unknown: {error}"))?;
    let mut command = std::process::Command::new(executable);
    command.arg(DEVICES_FLAG).arg(package.asset.id);
    music_engine::yue_server::apply_hip_devices(&mut command, visible);
    // Don't let a full pipe stall the child while the parent watches its deadline.
    let capture = || -> std::io::Result<_> {
        let file = tempfile::tempfile()?;
        Ok((file.try_clone()?, file))
    };
    let (mut output, stdout) = capture().map_err(|error| error.to_string())?;
    let (mut errors, stderr) = capture().map_err(|error| error.to_string())?;
    command.stdin(std::process::Stdio::null()).stdout(stdout).stderr(stderr);
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    let mut child = music_core::process::spawn_dying_with_parent(command)
        .map_err(|error| format!("The HIP device probe did not start: {error}"))?;
    music_core::process::adopt(&child);
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < Duration::from_secs(15) => std::thread::sleep(Duration::from_millis(50)),
            result => {
                let reason = match result {
                    Ok(_) => "The HIP device probe did not answer within 15 seconds".to_string(),
                    Err(error) => format!("The HIP device probe could not be watched: {error}"),
                };
                child.kill().map_err(|error| format!("{reason}; could not stop probe: {error}"))?;
                child.wait().map_err(|error| format!("{reason}; could not reap probe: {error}"))?;
                return Err(reason);
            }
        }
    };
    let stream = if status.success() { &mut output } else { &mut errors };
    let mut message = String::new();
    stream.rewind().and_then(|_| stream.read_to_string(&mut message))
        .map_err(|error| format!("Cannot read HIP probe output ({status}): {error}"))?;
    if !status.success() {
        return Err(format!("The HIP device probe failed ({status}): {}", message.trim()));
    }
    serde_json::from_str(message.trim()).map_err(|error| format!("The HIP device probe answered unreadably: {error}"))
}

/// The HIP runtime library every published package carries beside its engine.
const HIP_RUNTIME: &str = "amdhip64_7.dll";

// Both pinned builds ship the same probe libraries, in dependency-first load order.
const PROBE_LIBRARIES: &[(&str, u64, &str)] = &[
    ("vcruntime140.dll", 124_544, "d5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066"),
    ("vcruntime140_1.dll", 49_792, "1f2d41c4aa5db0bc33ebf7b66d72943a817d7ce6cbe880502a9403823633093f"),
    ("msvcp140.dll", 557_728, "0f885b509a685d2bbfa652fed26b5fb31d88fbdab0a978c641d1c7b8aa460aa9"),
    ("rocm_kpack.dll", 181_248, "2e9734ffe6f6eefe1ff660a55dc85fffbcd2d66f794fce4878c6d95a55787b48"),
    (HIP_RUNTIME, 16_380_416, "f20e2065cee5889789bf73df0c2d1f4efb481e74ade30488c352fd65ad80ac83"),
];

#[cfg(any(windows, test))]
fn probe_package(mut args: impl Iterator<Item = std::ffi::OsString>) -> anyhow::Result<&'static Package> {
    let id = args.next().context("Missing HIP package ID")?;
    ensure!(args.next().is_none(), "Unexpected HIP device probe argument");
    PACKAGES.iter().find(|package| id == package.asset.id).context("Unknown HIP package ID")
}

#[cfg(windows)]
pub(crate) fn print_devices(args: impl Iterator<Item = std::ffi::OsString>) -> anyhow::Result<()> {
    use std::ffi::{CStr, c_char};
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::LibraryLoader::{
        GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW, SetDefaultDllDirectories,
    };
    let package = probe_package(args)?;
    let root = crate::studio_data_root().context("Unknown studio data directory")?;
    let libraries = Runtime::new(&root).probe_library(package)?;
    // Only absolute, pinned modules come from bin. All other imports, including
    // delayed loads, resolve against System32 in this worker process.
    let devices = unsafe {
        if SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32) == 0 {
            return Err(std::io::Error::last_os_error()).context("Restrict HIP worker DLL search");
        }
        let mut hip = None;
        for (library, _handle) in &libraries {
            let path: Vec<u16> = library.as_os_str().encode_wide().chain([0]).collect();
            let module = LoadLibraryExW(path.as_ptr(), std::ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32);
            if module.is_null() {
                return Err(std::io::Error::last_os_error()).with_context(|| format!("Load {}", library.display()));
            }
            if library.file_name().is_some_and(|name| name == HIP_RUNTIME) {
                hip = Some((library, module));
            }
        }
        let (runtime, module) = hip.context("Missing verified HIP runtime")?;
        let entry = |name: &[u8]| GetProcAddress(module, name.as_ptr())
            .with_context(|| format!("{} has no {}", runtime.display(), String::from_utf8_lossy(&name[..name.len() - 1])));
        let count: unsafe extern "C" fn(*mut i32) -> i32 = std::mem::transmute(entry(b"hipGetDeviceCount\0")?);
        let bus_id: unsafe extern "C" fn(*mut c_char, i32, i32) -> i32 = std::mem::transmute(entry(b"hipDeviceGetPCIBusId\0")?);
        let name: unsafe extern "C" fn(*mut c_char, i32, i32) -> i32 = std::mem::transmute(entry(b"hipDeviceGetName\0")?);
        let total: unsafe extern "C" fn(*mut usize, i32) -> i32 = std::mem::transmute(entry(b"hipDeviceTotalMem\0")?);
        let mut devices = 0;
        let status = count(&mut devices);
        ensure!(status == 0, "hipGetDeviceCount returned {status}");
        let text = |read: &dyn Fn(*mut c_char, i32) -> i32, what: &str| -> anyhow::Result<String> {
            let mut buffer = [0 as c_char; 256];
            let status = read(buffer.as_mut_ptr(), buffer.len() as i32 - 1);
            ensure!(status == 0, "{what} returned {status}");
            Ok(CStr::from_ptr(buffer.as_ptr()).to_string_lossy().trim().to_owned())
        };
        (0..devices).map(|ordinal| {
            let mut memory = 0;
            let status = total(&mut memory, ordinal);
            ensure!(status == 0, "hipDeviceTotalMem returned {status}");
            Ok(HipDevice {
                ordinal: ordinal as u32,
                pci: text(&|buffer, length| bus_id(buffer, length, ordinal), "hipDeviceGetPCIBusId")?.to_ascii_lowercase(),
                name: text(&|buffer, length| name(buffer, length, ordinal), "hipDeviceGetName")?,
                memory_bytes: memory as u64,
            })
        }).collect::<anyhow::Result<Vec<_>>>()?
    };
    println!("{}", serde_json::to_string(&devices)?);
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn print_devices(_args: impl Iterator<Item = std::ffi::OsString>) -> anyhow::Result<()> {
    anyhow::bail!("HIP devices are probed on Windows only")
}
struct Package {
    gfx: Gfx,
    revision: &'static str,
    sha256: &'static str,
    asset: Asset,
}

fn package(gfx: Gfx) -> Option<&'static Package> {
    PACKAGES.iter().find(|package| package.gfx == gfx)
}

const ENGINE_REVISION: &str = "188d13b3d619cc0fd13f47db9ff64e0bd815d577";
const ENGINE_SHA: &str = "b6ef627d585b57ebbb5c284b7492c42e341f45dc7a1e5002288ccd3574363864";

const PACKAGES: &[Package] = &[
    Package {
        gfx: Gfx::Gfx1036,
        revision: ENGINE_REVISION,
        sha256: "7ccf312e5236c190b25bca9d119cc8e2062ac49fa7fde228a5aabde1aa5f085c",
        asset: Asset {
            id: "yue2-hip-gfx1036",
            label: "YuE2 HIP (gfx1036)",
            kind: AssetKind::Runtime,
            url: "https://github.com/timoncool/yue2.cpp/releases/download/studio-hip-188d13b-4e38eee/yue2-windows-gfx1036.zip",
            relative_path: "yue2-windows-gfx1036.zip",
            bytes: 105_088_399,
            unzip_into: None,
            marker: "",
            pick: &[],
            vram_gb: None,
            note: "ROCm 10.1.0 Windows x64 runtime",
        },
    },
    Package {
        gfx: Gfx::Gfx1100,
        revision: ENGINE_REVISION,
        sha256: "4f977f2a017ea8e93936801f8566caa641c971260ef1d4a2a3ca6531109e5c0e",
        asset: Asset {
            id: "yue2-hip-gfx1100",
            label: "YuE2 HIP (gfx1100)",
            kind: AssetKind::Runtime,
            url: "https://github.com/timoncool/yue2.cpp/releases/download/studio-hip-188d13b-4e38eee/yue2-windows-gfx1100.zip",
            relative_path: "yue2-windows-gfx1100.zip",
            bytes: 115_027_012,
            unzip_into: None,
            marker: "",
            pick: &[],
            vram_gb: None,
            note: "ROCm 10.1.0 Windows x64 runtime",
        },
    },
];

pub(super) fn archive_sha(url: &str) -> Option<&'static str> {
    PACKAGES
        .iter()
        .find(|package| package.asset.url == url)
        .map(|package| package.sha256)
}

#[derive(Deserialize)]
struct Build {
    gpu_target: String,
    rocm: String,
    engine_revision: String,
    engine_sha256: String,
}

fn executable(root: &Path, package: &Package) -> anyhow::Result<(PathBuf, std::collections::HashMap<String, u64>)> {
    // Inspect real directory entries, never paths supplied by the install record.
    let mut files = std::collections::HashMap::new();
    checked_component(root)?;
    let mut directories = vec![root.to_owned()];
    while let Some(directory) = directories.pop() {
        for entry in fs::read_dir(directory)? {
            let path = entry?.path();
            let metadata = checked_component(&path)?;
            if metadata.is_dir() {
                directories.push(path);
            } else {
                let relative = path.strip_prefix(root)?.to_str().context("Invalid HIP filename")?.replace('\\', "/");
                ensure!(metadata.is_file() && files.insert(relative, metadata.len()).is_none(),
                    "Unexpected HIP component: {}", path.display());
            }
        }
    }
    let manifest =
        fs::read(root.join("BUILD.json")).context("Read installed HIP build metadata")?;
    let build: Build = serde_json::from_slice(&manifest)?;
    ensure!(
        build.gpu_target == package.gfx.name()
            && build.rocm == "10.1.0"
            && build.engine_revision == package.revision,
        "The installed HIP build does not match this device and engine revision."
    );
    ensure!(
        build.engine_sha256 == ENGINE_SHA,
        "The HIP build manifest has an unexpected executable checksum."
    );
    for file in [
        "yue-server.exe",
        "ggml-hip.dll",
        "hipblas.dll",
        "rocblas.dll",
        "libomp140.x86_64.dll",
    ].into_iter().chain(PROBE_LIBRARIES.iter().map(|&(name, _, _)| name)) {
        ensure!(
            files.contains_key(&format!("bin/{file}")),
            "The HIP component is missing {file}."
        );
    }
    ensure!(
        files.keys().any(|path| path.starts_with("bin/rocblas/library/")),
        "The HIP component is missing its rocBLAS device data."
    );
    Ok((root.join("bin/yue-server.exe"), files))
}

fn checked_component(path: &Path) -> anyhow::Result<fs::Metadata> {
    let metadata = fs::symlink_metadata(path)?;
    ensure!(!metadata.is_symlink(), "Linked HIP component: {}", path.display());
    #[cfg(windows)]
    {
        use std::os::windows::{fs::MetadataExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, GetFileInformationByHandle,
        };
        ensure!(metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
            "Redirected HIP component: {}", path.display());
        if metadata.is_file() {
            let file = fs::File::open(path)?;
            let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
            // The handle stays open until the file information has been copied.
            if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            ensure!(unsafe { info.assume_init() }.nNumberOfLinks == 1, "Hard-linked HIP component: {}", path.display());
        }
    }
    #[cfg(unix)]
    if metadata.is_file() {
        use std::os::unix::fs::MetadataExt;
        ensure!(metadata.nlink() == 1, "Hard-linked HIP component: {}", path.display());
    }
    Ok(metadata)
}

#[cfg(any(windows, test))]
fn verified_runtime_files(bin: &Path, pins: &[(&str, u64, &str)]) -> anyhow::Result<Vec<(PathBuf, fs::File)>> {
    use sha2::{Digest, Sha256};
    use std::io::Read;

    checked_component(bin)?;
    let mut read_only = fs::OpenOptions::new();
    read_only.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ};
        read_only.share_mode(FILE_SHARE_READ).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let mut buffer = vec![0u8; 1 << 20];
    let mut verified = Vec::with_capacity(pins.len());
    for &(name, size, expected) in pins {
        let path = bin.join(name);
        checked_component(&path)?;
        let mut file = read_only.open(&path).with_context(|| format!("Open HIP library {name}"))?;
        let metadata = file.metadata()?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            ensure!(metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0, "Redirected HIP library: {name}");
        }
        ensure!(metadata.is_file() && metadata.len() == size, "Unexpected HIP library size: {name}");
        let mut hash = Sha256::new();
        loop {
            let count = file.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            hash.update(&buffer[..count]);
        }
        let digest: String = hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
        ensure!(digest == expected, "HIP library checksum changed: {name}. Reinstall the HIP component.");
        verified.push((path, file));
    }
    Ok(verified)
}

#[derive(Clone)]
pub(super) struct Runtime {
    data_root: PathBuf,
    downloads: Downloader,
    installing: Arc<tokio::sync::Mutex<()>>,
}

impl Runtime {
    pub(super) fn new(root: &Path) -> Self {
        Self {
            data_root: root.to_owned(),
            downloads: Downloader::new(root.join("engine-runtime/hip")),
            installing: Default::default(),
        }
    }

    fn root(&self, package: &Package) -> PathBuf {
        self.downloads
            .root()
            .join(package.gfx.name())
            .join(&package.sha256[..12])
    }

    #[cfg(any(windows, test))]
    fn engine_package(&self, engine: &Path) -> anyhow::Result<&'static Package> {
        ensure!(self.data_root.is_absolute(), "Unknown studio data directory");
        let mut matches = PACKAGES.iter().filter(|package| self.root(package).join("bin/yue-server.exe") == engine);
        let package = matches.next().context("The engine is not a managed HIP package")?;
        ensure!(matches.next().is_none(), "Ambiguous HIP engine package");
        Ok(package)
    }

    #[cfg(any(windows, test))]
    fn probe_library(&self, package: &Package) -> anyhow::Result<Vec<(PathBuf, fs::File)>> {
        let engine = self.installed(package)?;
        ensure!(crate::pin_sha::holds(&engine, ENGINE_SHA), "The HIP executable checksum changed.");
        verified_runtime_files(engine.parent().context("Missing HIP bin directory")?, PROBE_LIBRARIES)
    }

    fn installed(&self, package: &Package) -> anyhow::Result<PathBuf> {
        let root = self.root(package);
        ensure!(self.data_root.is_absolute(), "Unknown studio data directory");
        let mut directory = self.data_root.clone();
        checked_component(&directory)?;
        for component in root.strip_prefix(&self.data_root)?.components() {
            directory.push(component);
            checked_component(&directory)?;
        }
        let (binary, mut files) = executable(&root, package)?;
        ensure!(files.remove("install.json").is_some() && !files.contains_key("install.json.installing"),
            "The HIP component is absent or incomplete.");
        let record = crate::install_record::read(&root.join("install.json")).context("Missing HIP install record")?;
        ensure!(record.sha256 == package.sha256 && record.url == package.asset.url,
            "The HIP installation does not belong to this package.");
        for entry in record.files {
            ensure!(files.remove(&entry.path) == Some(entry.size), "Missing or altered HIP component: {}", entry.path);
        }
        ensure!(files.is_empty(), "Unexpected files in the HIP installation.");
        Ok(binary)
    }

    fn ready(&self, package: &Package) -> anyhow::Result<PathBuf> {
        let binary = self.installed(package)?;
        // Polling can reuse unchanged file hashes. The worker always hashes the open handles itself.
        ensure!(crate::pin_sha::holds(&binary, ENGINE_SHA), "The HIP executable checksum changed.");
        for &(name, size, pin) in PROBE_LIBRARIES {
            let path = binary.with_file_name(name);
            ensure!(fs::metadata(&path)?.len() == size && crate::pin_sha::holds(&path, pin),
                "The HIP library {name} changed. Reinstall the HIP component.");
        }
        Ok(binary)
    }

    /// The installed engine for `card`, the card chosen for HIP, and the host it was chosen on.
    pub(super) async fn verified_executable(&self, card: Option<HipCard>) -> Result<(PathBuf, Host), String> {
        let (binary, host) = self.selected_path(true, card).await?;
        let binary = binary.ok_or_else(|| format!(
            "Install the YuE2 HIP component for {} in Engine Settings, or choose Vulkan.", host.gfx.name()
        ))?;
        Ok((binary, host))
    }

    pub(super) async fn selected_path(&self, verify: bool, card: Option<HipCard>) -> Result<(Option<PathBuf>, Host), String> {
        let runtime = self.clone();
        tokio::task::spawn_blocking(move || {
            let host = detect_host(verify, card.as_ref())?;
            let binary = runtime.path_for_host(&host, verify).map_err(|error| error.to_string())?;
            Ok((binary, host))
        }).await.map_err(|error| error.to_string())?
    }

    // Settings must be able to save the install target before its package exists.
    // An existing but invalid installation is still an error.
    fn path_for_host(&self, host: &Host, verify: bool) -> anyhow::Result<Option<PathBuf>> {
        let package = package(host.gfx).context("No published HIP component is available for this device.")?;
        match fs::symlink_metadata(self.root(package)) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
            Ok(_) => {}
        }
        let binary = if verify { self.ready(package)? } else { self.installed(package)? };
        #[cfg(windows)]
        if verify {
            music_engine::yue_server::hip_tensile_directory(&binary)?;
        }
        Ok(Some(binary))
    }

    fn unpack(&self, package: &Package) -> anyhow::Result<()> {
        let archive = self.downloads.path_of(&package.asset);
        crate::pin_sha::check(package.asset.url, &archive)?;
        let target = self.root(package);
        let parent = target.parent().context("HIP runtime directory")?;
        fs::create_dir_all(parent)?;
        let stage = tempfile::tempdir_in(parent)?;
        let files = extract_package(&archive, stage.path())?;
        let (binary, _) = executable(stage.path(), package)?;
        ensure!(
            crate::pin_sha::holds(&binary, ENGINE_SHA),
            "The HIP executable checksum does not match the build manifest."
        );
        crate::install_record::write(
            &stage.path().join("install.json"),
            package.asset.url,
            package.sha256,
            &files,
            stage.path(),
        )?;
        let backup = tempfile::tempdir_in(parent)?;
        let previous = backup.path().join("previous");
        if target.exists() {
            fs::rename(&target, &previous)?;
        }
        if let Err(error) = fs::rename(stage.path(), &target) {
            if previous.exists() {
                fs::rename(previous, target).context("Restore the previous HIP installation")?;
            }
            return Err(error.into());
        }
        Ok(())
    }
}

fn extract_package(archive: &Path, destination: &Path) -> anyhow::Result<Vec<PathBuf>> {
    let mut zip = zip::ZipArchive::new(fs::File::open(archive)?)?;
    let mut files = Vec::new();
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index)?;
        let path = entry
            .enclosed_name()
            .context("Unsafe path in HIP component")?;
        ensure!(
            !path.to_string_lossy().contains(':'),
            "Unsafe path in HIP component"
        );
        if entry.is_dir() {
            continue;
        }
        let path = destination.join(path);
        fs::create_dir_all(path.parent().context("HIP component path")?)?;
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&path)?;
        files.push(path);
        std::io::copy(&mut entry, &mut file)?;
    }
    Ok(files)
}

#[derive(Serialize)]
pub(super) struct Status {
    platform_supported: bool,
    gfx: Option<Gfx>,
    driver: Option<String>,
    supported: bool,
    active: bool,
    tested_driver: Option<&'static str>,
    pub(super) installed: bool,
    pub(super) missing_bytes: u64,
    installing: bool,
    pub(super) reason: Option<String>,
    download: Option<DownloadProgress>,
}

impl Runtime {
    pub(super) async fn status(&self, card: Result<Option<HipCard>, String>) -> Status {
        let host = tokio::task::spawn_blocking(move || detect_host(false, card?.as_ref()))
            .await
            .unwrap_or_else(|error| Err(error.to_string()));
        let mut output = Status {
            platform_supported: cfg!(all(windows, target_arch = "x86_64")),
            gfx: None,
            driver: None,
            supported: false,
            active: false,
            tested_driver: None,
            installed: false,
            missing_bytes: 0,
            installing: self.installing.try_lock().is_err(),
            reason: None,
            download: self.downloads.active_for(SCOPE).await,
        };
        match host {
            Ok(host) => {
                output.gfx = Some(host.gfx);
                output.driver = host.driver.clone();
                output.tested_driver = (host.gfx == Gfx::Gfx1036).then_some("32.0.21034.41");
                if let Some(package) = package(host.gfx) {
                    output.supported = true;
                    let runtime = self.clone();
                    match tokio::task::spawn_blocking(move || runtime.ready(package)).await {
                        Ok(result) => output.installed = result.is_ok(),
                        Err(error) => output.reason = Some(error.to_string()),
                    }
                    if !output.installed {
                        let asset = &package.asset;
                        output.missing_bytes = if self.downloads.is_installed(asset) {
                            0
                        } else {
                            asset
                                .bytes
                                .saturating_sub(self.downloads.partial_bytes(asset))
                        };
                    }
                } else {
                    output.reason =
                        Some("No published HIP component is available for this device.".into());
                }
            }
            Err(reason) => output.reason = Some(reason),
        }
        output
    }
}

pub(super) async fn get(State(state): State<AppState>) -> Json<Status> {
    let mut status = state.engine_hip.status(super::planned_hip_card(&state).await).await;
    let using_hip =
        *state.active_device.read().await == Some(music_engine::yue_server::ComputeBackend::Hip);
    status.active = using_hip && state.music_server.health().await;
    Json(status)
}

pub(super) async fn install(
    State(state): State<AppState>,
) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<ApiError>)> {
    let runtime = state.engine_hip.clone();
    let card = super::planned_hip_card(&state).await.map_err(|error| api_error(StatusCode::CONFLICT, error))?;
    let host = tokio::task::spawn_blocking(move || detect_host(true, card.as_ref()))
        .await
        .unwrap_or_else(|error| Err(error.to_string()))
        .map_err(|error| api_error(StatusCode::CONFLICT, error))?;
    let package = package(host.gfx).ok_or_else(|| {
        api_error(
            StatusCode::CONFLICT,
            "No published HIP component is available for this device.".into(),
        )
    })?;
    let guard = runtime.installing.clone().try_lock_owned().map_err(|_| {
        api_error(
            StatusCode::CONFLICT,
            "The HIP installation is already running.".into(),
        )
    })?;
    runtime.downloads.clear_finished(SCOPE).await;
    tokio::spawn(async move {
        let _guard = guard;
        let request_id = runtime.downloads.reserve_attempt();
        let result = async {
            runtime
                .downloads
                .install_all_for_attempt(SCOPE, request_id, &[&package.asset], None)
                .await?;
            let staging = runtime.clone();
            tokio::task::spawn_blocking(move || staging.unpack(package)).await?
        }
        .await;
        if let Err(error) = result {
            runtime.downloads.fail_attempt(SCOPE, request_id, format!("{error:#}"));
        }
    });
    Ok((
        StatusCode::ACCEPTED,
        Json(serde_json::json!({"started": true})),
    ))
}

pub(super) async fn cancel(State(state): State<AppState>) -> Json<Value> {
    Json(serde_json::json!({"cancelled": state.engine_hip.downloads.cancel_for(SCOPE).await}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn adapter(pnp: &str) -> Adapter {
        Adapter {
            pnp_device_id: Some(pnp.into()),
            driver_version: None,
        }
    }

    #[test]
    fn hip_probe_accepts_only_one_managed_package_id() {
        let temp = tempfile::tempdir().unwrap();
        let runtime = Runtime::new(temp.path());
        let foreign = temp.path().join(HIP_RUNTIME);
        fs::write(&foreign, b"foreign").unwrap();
        assert!(probe_package(std::iter::empty()).is_err());
        assert!(probe_package(["unknown".into()].into_iter()).is_err());
        assert!(probe_package([foreign.into_os_string()].into_iter()).is_err());
        assert!(runtime.engine_package(&temp.path().join("yue-server.exe")).is_err());
        for package in PACKAGES {
            let engine = runtime.root(package).join("bin/yue-server.exe");
            let id = runtime.engine_package(&engine).unwrap().asset.id;
            let selected = probe_package([id.into()].into_iter()).unwrap();
            assert_eq!(selected.gfx, package.gfx);
            assert!(probe_package([id.into(), "extra".into()].into_iter()).is_err());
            assert!(runtime.probe_library(selected).is_err());
        }
    }

    #[test]
    fn hip_probe_checks_open_dll_and_dependencies_without_an_archive() {
        let temp = tempfile::tempdir().unwrap();
        let bin = temp.path().join("bin");
        fs::create_dir(&bin).unwrap();
        let library = bin.join(HIP_RUNTIME);
        let dependency = bin.join("rocm_kpack.dll");
        fs::write(&library, b"original").unwrap();
        fs::write(&dependency, b"import").unwrap();
        let library_sha = crate::install_record::sha256_of(&library).unwrap();
        let dependency_sha = crate::install_record::sha256_of(&dependency).unwrap();
        let pins = [
            ("rocm_kpack.dll", 6, dependency_sha.as_str()),
            (HIP_RUNTIME, 8, library_sha.as_str()),
        ];
        let handles = verified_runtime_files(&bin, &pins).unwrap();
        assert_eq!(handles.len(), 2);
        #[cfg(windows)]
        assert!(fs::OpenOptions::new().write(true).open(&dependency).is_err());
        drop(handles);

        fs::write(&library, b"replaced").unwrap();
        let error = verified_runtime_files(&bin, &pins).unwrap_err().to_string();
        assert!(error.contains("checksum") && error.contains(HIP_RUNTIME));
        fs::write(&library, b"original").unwrap();
        fs::write(&dependency, b"forged").unwrap();
        let error = verified_runtime_files(&bin, &pins).unwrap_err().to_string();
        assert!(error.contains("checksum") && error.contains("rocm_kpack.dll"));
        fs::write(&dependency, b"short").unwrap();
        assert!(verified_runtime_files(&bin, &pins).unwrap_err().to_string().contains("size"));
    }

    #[test]
    fn hip_probe_rejects_foreign_installation_bad_engine_and_linked_library_before_loading() {
        let temp = tempfile::tempdir().unwrap();
        let runtime = Runtime::new(temp.path());
        let package = &PACKAGES[0];
        let root = runtime.root(package);
        let bin = root.join("bin");
        fs::create_dir_all(bin.join("rocblas/library")).unwrap();
        let mut files = vec![root.join("BUILD.json")];
        fs::write(&files[0], serde_json::to_vec(&serde_json::json!({
            "gpu_target": package.gfx.name(), "rocm": "10.1.0",
            "engine_revision": package.revision, "engine_sha256": ENGINE_SHA,
        })).unwrap()).unwrap();
        for name in ["yue-server.exe", "hipblas.dll", "rocblas.dll", "ggml-hip.dll",
            "libomp140.x86_64.dll", "rocblas/library/target.dat"].into_iter()
            .chain(PROBE_LIBRARIES.iter().map(|&(name, _, _)| name)) {
            fs::write(bin.join(name), b"fixture").unwrap();
            files.push(bin.join(name));
        }
        let record = |source: &Package| {
            crate::install_record::write(&root.join("install.json"), source.asset.url, source.sha256, &files, &root).unwrap();
        };
        record(&PACKAGES[1]);
        assert!(runtime.probe_library(package).unwrap_err().to_string().contains("does not belong"));
        record(package);
        assert_eq!(runtime.installed(package).unwrap(), bin.join("yue-server.exe"));
        assert!(runtime.probe_library(package).unwrap_err().to_string().contains("checksum"));
        assert!(runtime.ready(package).is_err());

        let unexpected = bin.join("SETUPAPI.dll");
        fs::write(&unexpected, b"foreign").unwrap();
        assert!(runtime.installed(package).unwrap_err().to_string().contains("Unexpected files"));
        fs::rename(unexpected, temp.path().join("SETUPAPI.dll")).unwrap();

        let nested = bin.join("rocblas/library/unrecorded.dat");
        fs::hard_link(bin.join("rocblas/library/target.dat"), &nested).unwrap();
        assert!(runtime.installed(package).unwrap_err().to_string().contains("Hard-linked"));
        fs::remove_file(nested).unwrap();
        #[cfg(unix)]
        {
            let link = bin.join("rocblas/library/redirect");
            std::os::unix::fs::symlink(temp.path(), &link).unwrap();
            assert!(runtime.installed(package).unwrap_err().to_string().contains("Linked HIP"));
            fs::remove_file(link).unwrap();
        }

        let outside = temp.path().join("outside.dll");
        fs::rename(bin.join(HIP_RUNTIME), &outside).unwrap();
        fs::hard_link(&outside, bin.join(HIP_RUNTIME)).unwrap();
        assert!(runtime.probe_library(package).unwrap_err().to_string().contains("Hard-linked"));
        #[cfg(unix)]
        {
            let redirected = temp.path().join("foreign-bin");
            fs::rename(&bin, &redirected).unwrap();
            std::os::unix::fs::symlink(redirected, &bin).unwrap();
            assert!(runtime.probe_library(package).unwrap_err().to_string().contains("Linked HIP"));
        }
    }

    #[test]
    fn published_hip_pins_are_reachable_by_catalogue_and_bind_the_engine_digest() {
        let temp = tempfile::tempdir().unwrap();
        for package in PACKAGES {
            assert_eq!(
                crate::pin_sha::sha256(package.asset.url),
                Some(package.sha256)
            );
            fs::write(
                temp.path().join("BUILD.json"),
                serde_json::to_vec(&serde_json::json!({
                    "gpu_target": package.gfx.name(), "rocm": "10.1.0",
                    "engine_revision": package.revision, "engine_sha256": "0".repeat(64),
                }))
                .unwrap(),
            )
            .unwrap();
            assert!(
                executable(temp.path(), package)
                    .unwrap_err()
                    .to_string()
                    .contains("unexpected executable checksum")
            );
        }
    }

    #[test]
    fn hip_zip_preserves_rocblas_directories_and_rejects_traversal() {
        use std::io::Write;
        let temp = tempfile::tempdir().unwrap();
        let archive = temp.path().join("runtime.zip");
        let root = temp.path().join("staged");
        let entries = |paths: &[&str]| {
            let mut writer = zip::ZipWriter::new(fs::File::create(&archive).unwrap());
            for path in paths {
                writer
                    .start_file(*path, zip::write::SimpleFileOptions::default())
                    .unwrap();
                writer.write_all(b"fixture").unwrap();
            }
            writer.finish().unwrap();
        };
        entries(&[
            "BUILD.json",
            "bin/yue-server.exe",
            "bin/rocblas/library/target.dat",
        ]);
        assert_eq!(extract_package(&archive, &root).unwrap().len(), 3);
        assert_eq!(
            fs::read(root.join("bin/rocblas/library/target.dat")).unwrap(),
            b"fixture"
        );
        entries(&["../outside.dll"]);
        assert!(extract_package(&archive, &root).is_err());
        assert!(!temp.path().join("outside.dll").exists());
    }

    #[test]
    fn selects_known_amd_pci_and_refuses_ambiguous_ordinals() {
        let amd = r"PCI\VEN_1002&DEV_13C0&SUBSYS_00000000";
        assert_eq!(
            select_host(&[adapter(amd), adapter(r"PCI\VEN_10DE&DEV_2684")], None)
                .unwrap()
                .gfx,
            Gfx::Gfx1036
        );
        assert_eq!(
            select_host(&[adapter(r"PCI\VEN_1002&DEV_744C")], None)
                .unwrap()
                .gfx,
            Gfx::Gfx1100
        );
        assert!(
            select_host(&[adapter(amd), adapter(r"PCI\VEN_1002&DEV_0000")], None)
                .unwrap_err()
                .contains("Multiple AMD")
        );
        assert!(select_host(&[adapter(r"PCI\VEN_1002&DEV_0000")], None).is_err());
    }

    fn xtx_address() -> PciAddress {
        PciAddress { bus: 3, device: 0, function: 0 }
    }

    fn card(device_id: u32, address: Option<PciAddress>) -> HipCard {
        HipCard { name: "AMD Radeon RX 7900 XTX".into(), device_id, address }
    }

    fn device(ordinal: u32, pci: &str, name: &str) -> HipDevice {
        HipDevice { ordinal, pci: pci.into(), name: name.into(), memory_bytes: 24 << 30 }
    }

    /// The devices HIP listed on the computer this was built on: the integrated Radeon first, the RX 7900 XTX second,
    /// while Vulkan lists them the other way round.
    fn listed_here() -> Vec<HipDevice> {
        vec![device(0, "0000:0f:00.0", "AMD Radeon(TM) Graphics"), device(1, "0000:03:00.0", "AMD Radeon RX 7900 XTX")]
    }

    #[test]
    fn hip_settings_can_target_an_uninstalled_second_architecture() {
        let temp = tempfile::tempdir().unwrap();
        let runtime = Runtime::new(temp.path());
        let adapters = [
            adapter(r"PCI\VEN_1002&DEV_744C"),
            adapter(r"PCI\VEN_1002&DEV_13C0"),
        ];
        let auto = select_host(&adapters, Some(&card(0x744C, Some(xtx_address())))).unwrap();
        let target = card(0x13C0, Some(PciAddress { bus: 15, device: 0, function: 0 }));
        let chosen = select_host(&adapters, Some(&target)).unwrap();
        assert_eq!((auto.gfx, chosen.gfx), (Gfx::Gfx1100, Gfx::Gfx1036));
        fs::create_dir_all(runtime.root(package(auto.gfx).unwrap())).unwrap();
        assert_eq!(runtime.path_for_host(&chosen, true).unwrap(), None);
        let install_target = package(chosen.gfx).unwrap();
        assert_eq!(install_target.asset.id, "yue2-hip-gfx1036");
        fs::create_dir_all(runtime.root(install_target)).unwrap();
        assert!(runtime.path_for_host(&chosen, true).is_err());
    }

    #[test]
    fn hip_startup_refuses_indistinguishable_cards_even_after_a_successful_pci_match() {
        let mut devices = [
            device(0, "0000:08:00.0", "RX 7900 XTX"),
            device(1, "0000:03:00.0", "RX 7900 XTX"),
        ];
        let chosen = device_at(xtx_address(), &devices).unwrap().clone();
        shown_alone(&chosen, &[HipDevice { ordinal: 0, ..chosen.clone() }]).unwrap();
        let error = chosen.require_unique_startup_identity(&devices).unwrap_err();
        assert!(error.contains("0000:03:00.0") && error.contains("0000:08:00.0"));
        devices[0].memory_bytes -= 128 << 20;
        assert!(chosen.require_unique_startup_identity(&devices).is_err());
        devices[0].memory_bytes = 16 << 30;
        chosen.require_unique_startup_identity(&devices).unwrap();
    }

    #[test]
    fn hip_does_not_guess_the_driver_of_cards_with_the_same_device_id() {
        let mut first = adapter(r"PCI\VEN_1002&DEV_744C&SUBSYS_00000001");
        first.driver_version = Some("first".into());
        let mut second = adapter(r"PCI\VEN_1002&DEV_744C&SUBSYS_00000002");
        second.driver_version = Some("second".into());
        let selected = card(0x744C, Some(xtx_address()));
        let unique = select_host(std::slice::from_ref(&first), Some(&selected)).unwrap();
        assert_eq!(unique.driver.as_deref(), Some("first"));
        let ambiguous = select_host(&[first, second], Some(&selected)).unwrap();
        assert_eq!(ambiguous.gfx, Gfx::Gfx1100);
        assert_eq!(ambiguous.driver, None);
    }

    #[test]
    fn several_amd_adapters_take_the_package_of_the_card_with_a_pci_address() {
        let here = [adapter(r"PCI\VEN_1002&DEV_164E&SUBSYS_00000000"), adapter(r"PCI\VEN_1002&DEV_744C&SUBSYS_00000000")];
        let host = select_host(&here, Some(&card(0x744C, Some(xtx_address())))).unwrap();
        assert_eq!((host.gfx, host.several), (Gfx::Gfx1100, true));
        // Without the chosen card's address the old refusal stands.
        for unmatched in [None, Some(card(0x744C, None))] {
            assert!(select_host(&here, unmatched.as_ref()).unwrap_err().contains("Multiple AMD adapters"));
        }
        // A chosen card without a package is refused, whatever else is present.
        assert!(select_host(&here, Some(&card(0x164E, Some(PciAddress { bus: 15, device: 0, function: 0 })))).unwrap_err()
            .contains("No HIP package"));
        // One AMD adapter: as before, and not several.
        assert!(!select_host(&here[1..], None).unwrap().several);
        assert!(has_package(0x744C) && has_package(0x13C0) && !has_package(0x164E));
    }

    #[test]
    fn the_chosen_card_takes_its_own_package_and_driver_whatever_else_is_present() {
        // Every card with a package, the gfx1036 one and each gfx1100 one, in one computer with an AMD card
        // without a package; each adapter has its own driver.
        let packaged = [
            (0x13C0, Gfx::Gfx1036),
            (0x7448, Gfx::Gfx1100), (0x7449, Gfx::Gfx1100), (0x744A, Gfx::Gfx1100), (0x744C, Gfx::Gfx1100), (0x745E, Gfx::Gfx1100),
        ];
        let present: Vec<Adapter> = packaged.iter().map(|(id, _)| *id).chain([0x164E]).map(|id: u32| Adapter {
            pnp_device_id: Some(format!(r"PCI\VEN_1002&DEV_{id:04X}&SUBSYS_00000000")),
            driver_version: Some(format!("driver of {id:04X}")),
        }).collect();
        let at = |bus| Some(PciAddress { bus, device: 0, function: 0 });
        for (bus, (device_id, gfx)) in (1u8..).zip(packaged) {
            let host = select_host(&present, Some(&card(device_id, at(bus))))
                .unwrap_or_else(|error| panic!("{device_id:04X}: {error}"));
            assert_eq!((host.gfx, host.several), (gfx, true), "{device_id:04X}");
            assert_eq!(host.driver, Some(format!("driver of {device_id:04X}")));
        }
        assert!(select_host(&present, Some(&card(0x164E, at(0x0f)))).unwrap_err().contains("No HIP package"));
    }

    #[test]
    fn matching_adds_no_device_id_to_the_packages() {
        // The match tells which ROCm device a card is; a device id alone does not make another architecture
        // HIP's. Of every PCI device id, exactly the ones 6.0 published take a package.
        let packaged: Vec<_> = (0..=u32::from(u16::MAX))
            .filter(|id| has_package(*id))
            .map(|id| (id, gfx_of(&format!("{id:04X}")).expect("a packaged id names its gfx")))
            .collect();
        assert_eq!(packaged, [
            (0x13C0, Gfx::Gfx1036),
            (0x7448, Gfx::Gfx1100), (0x7449, Gfx::Gfx1100), (0x744A, Gfx::Gfx1100), (0x744C, Gfx::Gfx1100), (0x745E, Gfx::Gfx1100),
        ]);
    }

    #[test]
    fn hip_pci_addresses_read_only_in_domain_zero() {
        assert_eq!(PciAddress::from_hip("0000:03:00.0"), Some(xtx_address()));
        assert_eq!(PciAddress::from_hip("0000:0F:00.0"), Some(PciAddress { bus: 15, device: 0, function: 0 }));
        assert_eq!(PciAddress::from_hip("0000:c1:1f.7"), Some(PciAddress { bus: 0xc1, device: 31, function: 7 }));
        for unreadable in ["0001:03:00.0", "03:00.0", "0000:03:00", "0000:03:20.0", "0000:03:00.8", "0000:03:00.0:1", "", "-v1"] {
            assert_eq!(PciAddress::from_hip(unreadable), None, "{unreadable}");
        }
        assert_eq!(xtx_address().to_string(), "03:00.0");
    }

    #[test]
    fn the_card_is_the_hip_device_at_its_pci_address_whatever_the_order() {
        // Vulkan0 is the RX 7900 XTX at 03:00.0; HIP lists it second.
        assert_eq!(device_at(xtx_address(), &listed_here()).unwrap().ordinal, 1);
        let mut reversed = listed_here();
        reversed.reverse();
        assert_eq!(device_at(xtx_address(), &reversed).unwrap().ordinal, 1);
        // Two equal cards are told apart by their slots.
        let twins = [device(0, "0000:03:00.0", "AMD Radeon RX 7900 XTX"), device(1, "0000:08:00.0", "AMD Radeon RX 7900 XTX")];
        assert_eq!(device_at(xtx_address(), &twins).unwrap().ordinal, 0);
        assert_eq!(device_at(PciAddress { bus: 8, device: 0, function: 0 }, &twins).unwrap().ordinal, 1);
        // An NVIDIA or Intel card is not listed by HIP at all and changes nothing.
        assert_eq!(device_at(xtx_address(), &listed_here()[1..]).unwrap().ordinal, 1);
    }

    #[test]
    fn no_hip_device_is_guessed() {
        // Nothing at the address.
        assert!(device_at(PciAddress { bus: 9, device: 0, function: 0 }, &listed_here()).unwrap_err().contains("no device at PCI 09:00.0"));
        assert!(device_at(xtx_address(), &[]).unwrap_err().contains("no devices"));
        // Two devices at one address.
        let doubled = [device(0, "0000:03:00.0", "A"), device(1, "0000:03:00.0", "B")];
        assert!(device_at(xtx_address(), &doubled).unwrap_err().contains("more than one"));
        // Another PCI domain has its own bus 03: the address Windows gives cannot tell it apart.
        let other_domain = [device(0, "0001:03:00.0", "A"), device(1, "0000:03:00.0", "B")];
        assert!(device_at(xtx_address(), &other_domain).unwrap_err().contains("cannot be compared"));
        // A virtual device's address, as ggml would write it.
        assert!(device_at(xtx_address(), &[device(0, "0000:03:00.0-v1", "A")]).is_err());
    }

    #[test]
    fn the_second_probe_must_show_the_matched_device_alone() {
        let xtx = device(1, "0000:03:00.0", "AMD Radeon RX 7900 XTX");
        assert_eq!(shown_alone(&xtx, &[device(0, "0000:03:00.0", "AMD Radeon RX 7900 XTX")]), Ok(()));
        // HIP_VISIBLE_DEVICES was not honoured: both cards.
        assert!(shown_alone(&xtx, &listed_here()).is_err());
        // The one device shown is another card.
        assert!(shown_alone(&xtx, &[device(0, "0000:0f:00.0", "AMD Radeon(TM) Graphics")]).is_err());
        assert!(shown_alone(&xtx, &[]).is_err());
    }
}
