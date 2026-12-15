//! The machine the studio runs on: its GPU, how much memory it has, and the
//! model set that fits in it.

use std::{process::Command, sync::OnceLock};

use serde::{Deserialize, Serialize};
use sysinfo::System;

/// Bytes in the gigabyte memory is counted in: a "32 GB" computer has 32 × 2³⁰ bytes, not 32 × 10⁹.
const GIB: f64 = (1u64 << 30) as f64;

/// The set a clean install selects when no card fits any set: the lightest,
/// so the model manager still names a concrete local target.
const FALLBACK_PROFILE: &str = "light";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hardware {
    pub gpu_name: Option<String>,
    pub total_vram_gb: f64,
    pub total_ram_gb: f64,
    /// An NVIDIA card: the engine runs on CUDA there, which needs cuBLAS.
    /// Every other card runs on Vulkan and needs nothing downloaded.
    pub nvidia: bool,
    /// The CUDA build of the engine this card and its driver run, none when
    /// neither does: such a card computes on Vulkan.
    pub cuda: Option<CudaBuild>,
    /// Whether the card and its driver run CUDA at all - what the ONNX Runtime's
    /// CUDA build needs - whichever build of the engine this platform ships.
    pub runs_cuda: bool,
    /// The CUDA build the card and its driver run, on every platform: what a trainer or a recogniser built for this
    /// machine needs, whatever the engine computes on.
    pub card_cuda: Option<CudaBuild>,
    /// The NVIDIA card's compute capability, `[7, 5]` for Turing.
    pub compute_capability: Option<(u32, u32)>,
    /// The major version of the NVIDIA driver, 581 for 581.29.
    pub driver_major: Option<u32>,
    /// The model set id that fits this card, none when no set does.
    pub recommended: Option<&'static str>,
    /// The engine computes on the card through Vulkan: a card with no CUDA build of the engine for it (every card on
    /// Linux, an AMD or Intel one on Windows), not Apple's Metal.
    pub vulkan: bool,
    /// No card the songs are computed on: none at all, or one with less memory than the smallest local set needs.
    pub on_processor: bool,
    /// The video memory the smallest local set needs, GB, when the card the songs are computed on has less: said
    /// before the first song, since such a card runs out of memory or spills into the computer's.
    pub short_of_smallest_set: Option<f64>,
}

/// The engine ships one CUDA backend per toolkit. CUDA 13 targets Turing and
/// newer and needs a driver from its own release on; CUDA 12 carries the
/// Maxwell, Pascal and Volta cards CUDA 13 dropped, and every newer card whose
/// driver predates CUDA 13. Both hold device code for each architecture, so no
/// driver ever compiles PTX.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CudaBuild {
    Cuda12,
    Cuda13,
}

impl CudaBuild {
    /// The folder beside yue-server.exe that holds this build's ggml-cuda.dll.
    pub fn folder(self) -> &'static str {
        match self {
            CudaBuild::Cuda12 => "cuda12",
            CudaBuild::Cuda13 => "cuda13",
        }
    }
}

/// The first driver of each CUDA major line on Windows, from NVIDIA's CUDA
/// compatibility tables: minor version compatibility runs a whole major line
/// on it, and device code needs nothing newer.
pub const CUDA13_DRIVER: u32 = 580;
const CUDA12_DRIVER: u32 = 525;

/// The oldest architecture the CUDA 12 build has device code for: 5.2, the
/// Maxwell of the GTX 900 series and the Tesla M40.
const CUDA12_OLDEST: (u32, u32) = (5, 2);
/// Turing, the oldest architecture CUDA 13 still targets.
const CUDA13_OLDEST: (u32, u32) = (7, 5);

/// Picks the build from the card's compute capability and the driver's major
/// version, the way Ollama chooses between its CUDA runners.
pub fn cuda_build(compute: (u32, u32), driver_major: u32) -> Option<CudaBuild> {
    if compute >= CUDA13_OLDEST && driver_major >= CUDA13_DRIVER {
        Some(CudaBuild::Cuda13)
    } else if compute >= CUDA12_OLDEST && driver_major >= CUDA12_DRIVER {
        Some(CudaBuild::Cuda12)
    } else {
        None
    }
}

/// Why neither packaged CUDA build runs on the selected card.
pub(crate) fn cuda_unavailable_reason((major, minor): (u32, u32), driver: u32) -> String {
    if (major, minor) < CUDA12_OLDEST {
        format!("compute {major}.{minor} below minimum")
    } else if driver < CUDA12_DRIVER {
        format!("driver {driver} below minimum")
    } else {
        format!("compute {major}.{minor} not packaged")
    }
}

/// The card, in the words a report needs: on NVIDIA, the card a CUDA failure
/// happened on with its architecture and driver (`NVIDIA GeForce GTX 1050,
/// compute 6.1, driver 581, cuda12 build`); on a Vulkan card, the card the
/// engine computes on and the memory it was found to have (`Intel Arc B580,
/// Vulkan, 12.0 GB`), or the AMD card HIP computes on (`AMD Radeon RX 7900
/// XTX, HIP, 24.0 GB`); on Apple Silicon, the chip and its unified memory.
pub fn describe_card(hardware: &Hardware) -> Option<String> {
    describe_card_on(hardware, cfg!(target_os = "macos"))
}

fn describe_card_on(hardware: &Hardware, macos: bool) -> Option<String> {
    let name = hardware.gpu_name.as_deref()?;
    if macos {
        return Some(if hardware.total_vram_gb > 0.0 {
            format!("{name}, Metal, {:.1} GB unified memory", hardware.total_vram_gb)
        } else {
            format!("{name}, Metal, unified memory size unavailable")
        });
    }
    if !hardware.nvidia {
        // Off NVIDIA and the Mac, a named card that is not Vulkan's is the one HIP computes on.
        let api = if hardware.vulkan { "Vulkan" } else { "HIP" };
        return Some(match hardware.total_vram_gb {
            gib if gib > 0.0 => format!("{name}, {api}, {gib:.1} GB"),
            _ => format!("{name}, {api}, memory size not published by its driver"),
        });
    }
    let compute = hardware.compute_capability.map_or("unknown".to_string(), |(major, minor)| format!("{major}.{minor}"));
    let driver = hardware.driver_major.map_or("unknown".to_string(), |major| major.to_string());
    let build = hardware.cuda.map_or("no CUDA", CudaBuild::folder);
    Some(format!("{name}, compute {compute}, driver {driver}, {build} build"))
}

/// Tensor cores before Ampere accumulate in FP16, where the V projection can
/// overflow to infinity and poison every later attention; the engine's clamp
/// keeps it in range and changes nothing on a card that never overflows.
pub fn accumulates_in_fp16() -> bool {
    hardware().compute_capability.is_some_and(|compute| compute < (8, 0))
}

/// The universal Windows and Linux packages contain cubins, without forward-compatible PTX.
fn engine_has_cuda_image(compute: (u32, u32)) -> bool {
    // Generic images also run on higher minor revisions of the same major. sm_120a is specific to 12.0.
    matches!(compute, (5, 2..) | (6..=9, _) | (12, 0))
}

pub(crate) fn engine_cuda(device: Option<((u32, u32), u32)>) -> Option<CudaBuild> {
    let (compute, driver) = device?;
    if cfg!(target_os = "macos") || !engine_has_cuda_image(compute) { return None; }
    cuda_build(compute, driver)
}

pub fn hardware() -> Hardware {
    static HOST: OnceLock<(f64, Option<(String, f64)>)> = OnceLock::new();
    let (total_ram_gb, metal) = HOST.get_or_init(|| {
        let mut system = System::new().expect("sysinfo has Windows, Linux and macOS");
        system.refresh_memory();
        (system.total_memory() as f64 / GIB, cfg!(target_os = "macos").then(display_adapter).flatten())
    });
    let plan = crate::cached_engine_gpu().ok();
    let cuda_gpu = plan.as_ref().and_then(|plan| plan.resolved_cuda_gpu.as_ref());
    let listed_card = plan.as_ref().and_then(|plan| plan.listed_card());
    let (gpu_name, total_vram_gb) = if let Some(card) = cuda_gpu {
        (Some(card.name.clone()), card.memory_mib as f64 / 1024.0)
    } else if let Some((card, _)) = listed_card {
        (Some(card.name.clone()), card.memory_gib())
    } else if let Some((name, memory)) = metal {
        (Some(name.clone()), *memory)
    } else {
        (None, 0.0)
    };
    let nvidia = cuda_gpu.is_some();
    let cuda = cuda_gpu.and_then(|card| card.build);
    Hardware {
        vulkan: listed_card.is_some_and(|(_, vulkan)| vulkan),
        on_processor: computes_on_processor(nvidia, total_vram_gb),
        short_of_smallest_set: short_of_smallest_set(nvidia, total_vram_gb),
        gpu_name,
        total_vram_gb,
        total_ram_gb: *total_ram_gb,
        nvidia,
        cuda,
        runs_cuda: cuda.is_some(),
        card_cuda: cuda,
        compute_capability: cuda_gpu.map(|card| card.compute),
        driver_major: cuda_gpu.map(|card| card.driver),
        recommended: profile_for_machine(
            total_vram_gb,
            *total_ram_gb,
            cfg!(all(target_os = "macos", target_arch = "aarch64")),
            crate::model_manager::profile_weights_bytes,
        ),
    }
}


/// Whether songs are computed on the processor: no card, or built-in graphics below the smallest local set. An
/// NVIDIA card nvidia-smi lists is where the engine computes on CUDA at any size; a Mac computes on Metal.
fn computes_on_processor(nvidia: bool, total_vram_gb: f64) -> bool {
    let smallest = vram_tiers().iter().map(|(_, tier)| *tier).fold(f64::INFINITY, f64::min);
    !cfg!(target_os = "macos") && !nvidia && total_vram_gb < smallest
}

/// What the smallest set needs, when the card that computes the songs has less of it: an NVIDIA card computes on
/// CUDA at any size, so one below the smallest tier is where songs run out of memory.
fn short_of_smallest_set(nvidia: bool, total_vram_gb: f64) -> Option<f64> {
    let smallest = vram_tiers().iter().map(|(_, tier)| *tier).fold(f64::INFINITY, f64::min);
    (!cfg!(target_os = "macos") && !computes_on_processor(nvidia, total_vram_gb) && total_vram_gb > 0.0 && total_vram_gb < smallest).then_some(smallest)
}

/// The video memory each local set needs, largest first, from the component catalogue's YuE2 sets: the strict-eviction
/// peak of the set (the larger backbone half, a KV cache sized for the longest songs, the compute buffers) and the
/// part of the card the system keeps for itself - an 8 GB card holds Balanced, not Q8_0.
fn vram_tiers() -> &'static [(&'static str, f64)] {
    crate::model_manager::vram_tiers()
}

/// The unquantised set stays in the list for whoever picks it; the studio never recommends full weights,
/// Q8_0 is near lossless at half the memory.
const FULL_WEIGHTS_PROFILE: &str = "native";

/// What the system, the window and the service hold beside the models.
const SYSTEM_RAM_GB: f64 = 4.0;
/// A set read from disk passes through memory even when its weights end on the card.
const LOADING_RAM_GB: f64 = 2.0;
/// The KV cache and compute buffers of the longest songs, when they live in RAM.
const WORK_RAM_GB: f64 = 2.0;

/// Memory a set needs on this machine. On a card the set's tier fits, the
/// weights live in video memory; on integrated graphics, which share the
/// computer's memory, or on the processor they live in RAM with the buffers.
pub fn ram_needed_gb(profile: &str, weights_bytes: u64, total_vram_gb: f64) -> f64 {
    // Apple Silicon's video memory is the system's own, so weights "on the card" still take the RAM
    let on_card = !cfg!(target_os = "macos") && vram_tiers().iter().any(|(id, tier)| *id == profile && total_vram_gb >= *tier);
    if on_card {
        SYSTEM_RAM_GB + LOADING_RAM_GB
    } else {
        weights_bytes as f64 / GIB + WORK_RAM_GB + SYSTEM_RAM_GB
    }
}

/// Prefer a smaller set on Apple Silicon with up to 16 GiB of unified memory.
/// Otherwise choose the largest set that fits, falling back to Light for RAM-only generation.
fn profile_for_machine(total_vram_gb: f64, total_ram_gb: f64, apple_silicon: bool, weights_bytes: impl Fn(&str) -> u64) -> Option<&'static str> {
    let dedicated_vram_gb = if apple_silicon { 0.0 } else { total_vram_gb };
    let fits = |id: &str| total_ram_gb >= ram_needed_gb(id, weights_bytes(id), dedicated_vram_gb);
    // On Apple Silicon with up to 16 GiB of unified memory, prefer the smaller backbone
    // to leave more room for macOS and the rest of the generation workload.
    if apple_silicon && total_ram_gb <= 16.0 {
        return Some(FALLBACK_PROFILE).filter(|id| fits(id));
    }
    vram_tiers()
        .iter()
        .filter(|(id, _)| *id != FULL_WEIGHTS_PROFILE)
        .find(|(id, tier)| total_vram_gb >= *tier && fits(id))
        .map(|(id, _)| *id)
        .or_else(|| Some(FALLBACK_PROFILE).filter(|id| fits(id)))
}

/// Chooses the complete local set on a clean install. This only records a
/// selection; downloading any component remains a separate user action.
pub fn recommended_local_profile() -> &'static str {
    hardware().recommended.unwrap_or(FALLBACK_PROFILE)
}

fn quiet(program: &str) -> Command {
    let mut command = dub_core::proc::host_command(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // A GUI process spawning a console tool flashes a window without this.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// The explicitly selected device, as nvidia-smi's -i takes it.
pub(crate) fn chosen_card() -> Vec<String> {
    crate::cached_engine_gpu().ok().and_then(|plan| plan.resolved_cuda_gpu)
        .map_or_else(Vec::new, |card| vec!["-i".into(), card.uuid])
}

pub(crate) fn valid_gpu_uuid(value: &str) -> bool {
    value.strip_prefix("GPU-").is_some_and(|uuid| uuid::Uuid::parse_str(uuid).is_ok())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub(crate) enum GpuChoice {
    LegacyIndex(u32),
    Uuid(String),
}

/// Every NVIDIA card; `None` when nvidia-smi did not answer (not on PATH, did not start, failed), which says nothing
/// about the cards. The answer is kept for half a minute: the setup status, polled every second, and the engine's
/// watchdog ask for the cards while one is chosen.
pub fn nvidia_cards() -> Option<Cards> {
    static LAST: std::sync::Mutex<Option<(std::time::Instant, Option<Cards>)>> = std::sync::Mutex::new(None);
    remembered(&LAST, CARDS_FRESH, ask_nvidia_smi_for_cards)
}

/// NVIDIA cards reported by nvidia-smi.
pub type Cards = Vec<NvidiaCard>;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NvidiaCard {
    pub index: u32,
    pub uuid: String,
    pub name: String,
    pub memory_gb: f64,
}

const CARDS_FRESH: std::time::Duration = std::time::Duration::from_secs(30);

fn remembered<T: Clone>(slot: &std::sync::Mutex<Option<(std::time::Instant, T)>>, fresh: std::time::Duration, ask: impl FnOnce() -> T) -> T {
    let mut last = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((_, answer)) = last.as_ref().filter(|(at, _)| at.elapsed() < fresh) {
        return answer.clone();
    }
    let answer = ask();
    *last = Some((std::time::Instant::now(), answer.clone()));
    answer
}

pub(crate) fn ask_nvidia_smi_for_cards() -> Option<Cards> {
    let output = quiet("nvidia-smi").args(["--query-gpu=index,uuid,name,memory.total", "--format=csv,noheader,nounits"]).output().ok()?;
    if !output.status.success() {
        return None;
    }
    parse_cards(std::str::from_utf8(&output.stdout).ok()?)
}

fn parse_cards(csv: &str) -> Option<Cards> {
    let mut cards = Vec::new();
    for line in csv.lines() {
        let mut fields = line.split(',').map(str::trim);
        let index = fields.next()?.parse().ok()?;
        let uuid = fields.next()?;
        // RTX Spark also lists its NPU (DLA-..., memory [N/A]). Only skip
        // known non-GPUs: a partial GPU inventory would make selection unsafe.
        if uuid.strip_prefix("DLA-").is_some_and(|id| !id.is_empty()) {
            continue;
        }
        if !valid_gpu_uuid(uuid) {
            return None;
        }
        let name = fields.next()?.to_string();
        let memory_gb = fields.next()?.parse::<f64>().ok()? / 1024.0;
        cards.push(NvidiaCard { index, uuid: uuid.to_string(), name, memory_gb });
    }
    Some(cards)
}

/// The display adapter with the most dedicated memory, from the driver's own
/// registry entry: `HardwareInformation.qwMemorySize` is the 64-bit size the
/// driver reports, where WMI's `AdapterRAM` wraps at 4 GB.
#[cfg(windows)]
fn display_adapter() -> Option<(String, f64)> {
    const CLASS: &str = r"HKLM\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
    let query = |value: &str| -> Option<String> {
        let output = quiet("reg").args(["query", CLASS, "/s", "/v", value]).output().ok()?;
        output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    };
    best_adapter(&query("DriverDesc")?, &query("HardwareInformation.qwMemorySize")?)
}

#[cfg(target_os = "macos")]
fn display_adapter() -> Option<(String, f64)> {
    // Apple Silicon has one GPU per machine and no separate VRAM: its memory
    // is the system's (unified), so the whole RAM is what a model set has to
    // share with the rest of the machine. The chip name is the only identity
    // macOS reports for it.
    let output = quiet("system_profiler").args(["-json", "SPDisplaysDataType"]).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    let chip = apple_chip(&text)?;
    let ram = quiet("sysctl").args(["-n", "hw.memsize"]).output().ok().and_then(|output| {
        std::str::from_utf8(&output.stdout).ok().and_then(|value| value.trim().parse::<u64>().ok())
    })?;
    Some((chip, ram as f64 / GIB))
}

/// The chip name from `system_profiler -json SPDisplaysDataType`: the value of
/// `"sppci_model" : "Apple M2 Max"`.
#[cfg(any(target_os = "macos", test))]
fn apple_chip(profile: &str) -> Option<String> {
    let after_key = profile.split("\"sppci_model\"").nth(1)?;
    let name = after_key.split('"').nth(1)?;
    name.starts_with("Apple ").then(|| name.to_string())
}

/// Linux has no registry to read the adapter from, so the card is named from
/// its PCI identity instead. The name matters beyond the setup screen: an
/// unnamed card leaves `gpu_name` empty, and `device_chain` only tries Vulkan
/// when a card was found, so the engine would fall straight to the processor
/// on a machine whose GPU works. Used by the Intel and AMD builds alike.
#[cfg(not(any(windows, target_os = "macos")))]
fn display_adapter() -> Option<(String, f64)> {
    let card = linux_cards().first()?;
    Some((card.name.clone(), card.vram_gb))
}

#[cfg(not(any(windows, target_os = "macos")))]
pub(crate) struct LinuxCard {
    pub name: String,
    pub pci: Option<String>,
    pub used_path: std::path::PathBuf,
    pub vram_gb: f64,
    pub nvidia: bool,
}

/// Static inventory for the lifetime of the studio, in DRM card order.
#[cfg(not(any(windows, target_os = "macos")))]
pub(crate) fn linux_cards() -> &'static [LinuxCard] {
    static CARDS: OnceLock<Vec<LinuxCard>> = OnceLock::new();
    CARDS.get_or_init(|| {
        let Ok(entries) = std::fs::read_dir("/sys/class/drm") else { return Vec::new() };
        let mut cards: Vec<_> = entries.flatten().filter_map(|entry| {
            let number: u32 = entry.file_name().to_str()?.strip_prefix("card")?.parse().ok()?;
            Some((number, entry.path().join("device")))
        }).collect();
        cards.sort_by_key(|(number, _)| *number);
        cards.into_iter().filter_map(|(_, device)| {
            let read = |name: &str| std::fs::read_to_string(device.join(name)).ok();
            let vendor = read("vendor")?;
            let vendor = vendor.trim();
            let model = read("device").unwrap_or_default();
            let model = model.trim();
            let pci = read("uevent").and_then(|text| text.lines().find_map(|line|
                line.strip_prefix("PCI_SLOT_NAME=").map(str::to_owned)));
            let vram_gb = read("mem_info_vram_total").and_then(|s| s.trim().parse::<u64>().ok())
                .map(|bytes| bytes as f64 / GIB)
                .or_else(|| crate::vulkan_mem::device_memory_gb(vendor, model)).unwrap_or(0.0);
            // AMD's sysfs product name can match the Vulkan renderer even
            // when lspci only names the chip family or is not installed.
            let name = read("product_name").map(|s| s.trim().to_owned())
                .filter(|name| !name.is_empty()).unwrap_or_else(|| linux_card_name(vendor, model));
            Some(LinuxCard { name, pci, vram_gb,
                used_path: device.join("mem_info_vram_used"), nvidia: vendor == "0x10de" })
        }).collect()
    })
}

#[cfg(not(any(windows, target_os = "macos")))]
fn linux_card_name(vendor_id: &str, device_id: &str) -> String {
    let vendor = match vendor_id.trim_start_matches("0x").to_ascii_lowercase().as_str() {
        "8086" => "Intel",
        "1002" | "1022" => "AMD",
        "10de" => "NVIDIA",
        _ => "PCI",
    };
    lspci_name(device_id).unwrap_or_else(|| format!("{vendor} display adapter ({vendor_id}:{device_id})"))
}

/// The `lspci` line for this PCI device, trimmed to the adapter's own name:
/// `04:00.0 VGA compatible controller: Intel Corporation Battlemage G21
/// [Arc B580] [8086:e20b]` keeps `Battlemage G21 [Arc B580]`.
#[cfg(not(any(windows, target_os = "macos")))]
fn lspci_name(device_id: &str) -> Option<String> {
    let output = quiet("lspci").args(["-nn"]).output().ok()?;
    if !output.status.success() {
        return None;
    }
    parse_lspci_name(&String::from_utf8_lossy(&output.stdout), device_id)
}

/// Pulls the adapter's own name out of an `lspci -nn` listing. The line is
/// found by the bracketed device id, which `lspci` writes as `[vendor:device]`
/// in lowercase, so the `:` keeps a class code like `[0300]` from matching.
/// The model name wraps the vendor, and the class prefix sits before the
/// first `: `, so both are dropped.
#[cfg(not(any(windows, target_os = "macos")))]
fn parse_lspci_name(listing: &str, device_id: &str) -> Option<String> {
    let id = device_id.trim_start_matches("0x").to_ascii_lowercase();
    if id.is_empty() {
        return None;
    }
    let needle = format!(":{id}]");
    let line = listing.lines().find(|line| line.to_ascii_lowercase().contains(&needle))?;
    let after_class = line.split_once(": ")?.1;
    let name = after_class.split_once(" [").map_or(after_class, |(name, _)| name).trim();
    (!name.is_empty()).then(|| name.to_owned())
}

/// Joins `reg query /s` listings of the adapter names and memory sizes by
/// their subkey and keeps the adapter with the most memory.
#[cfg(windows)]
fn best_adapter(names: &str, sizes: &str) -> Option<(String, f64)> {
    fn values(listing: &str) -> Vec<(String, String)> {
        let mut key = String::new();
        let mut out = Vec::new();
        for line in listing.lines() {
            if line.starts_with("HKEY_") {
                key = line.trim().to_owned();
            } else if let Some((_, value)) = line.trim().split_once("    REG_") {
                if let Some((_, data)) = value.split_once("    ") {
                    out.push((key.clone(), data.trim().to_owned()));
                }
            }
        }
        out
    }
    let names = values(names);
    values(sizes)
        .into_iter()
        .filter_map(|(key, size)| {
            let bytes = u64::from_str_radix(size.trim_start_matches("0x"), 16).ok()?;
            let name = names.iter().find(|(name_key, _)| *name_key == key)?.1.clone();
            (!name.starts_with("Microsoft")).then_some((name, bytes as f64 / 1024.0 / 1024.0 / 1024.0))
        })
        .max_by(|a, b| a.1.total_cmp(&b.1))
}

#[cfg(test)]
mod tests {
    /// Songs are computed on the processor without a card and on built-in graphics below the smallest set; an NVIDIA
    /// card of any size computes on CUDA. The window says so then.
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn songs_go_to_the_processor_without_a_card_or_on_built_in_graphics() {
        assert!(super::computes_on_processor(false, 0.0), "no card");
        assert!(super::computes_on_processor(false, 0.125), "Intel UHD with 128 MB");
        assert!(!super::computes_on_processor(true, 3.0), "an NVIDIA card of 3 GB computes on CUDA");
        assert!(!super::computes_on_processor(false, 16.0), "an AMD card of 16 GB");
        if !cfg!(target_os = "macos") {
            assert_eq!(super::short_of_smallest_set(true, 4.0), Some(5.5), "an NVIDIA card of 4 GB is told what the smallest set needs");
            assert_eq!(super::short_of_smallest_set(true, 6.0), None);
            assert_eq!(super::short_of_smallest_set(false, 0.0), None, "no card: that is said as the processor");
        }
    }


    #[test]
    fn the_engine_computes_on_the_cuda_build_this_platform_ships() {
        use super::{cuda_build, engine_cuda, CudaBuild};
        assert_eq!(engine_cuda(None), None);
        for compute in [(10, 0), (10, 3), (11, 0), (12, 1), (13, 0)] {
            assert_eq!(cuda_build(compute, 590), Some(CudaBuild::Cuda13));
            assert_eq!(engine_cuda(Some((compute, 590))), None);
        }
        for (compute, driver, build) in [
            ((5, 2), 560, CudaBuild::Cuda12), ((6, 1), 581, CudaBuild::Cuda12),
            ((7, 2), 581, CudaBuild::Cuda12), ((7, 5), 581, CudaBuild::Cuda13),
            ((8, 7), 590, CudaBuild::Cuda13), ((12, 0), 590, CudaBuild::Cuda13),
        ] {
            assert_eq!(engine_cuda(Some((compute, driver))), (!cfg!(target_os = "macos")).then_some(build));
        }
    }

    #[test]
    fn the_apple_chip_is_read_from_the_system_profiler_json() {
        let profile = r#"{ "SPDisplaysDataType" : [ { "_name" : "Apple M2 Max", "sppci_cores" : "30", "sppci_model" : "Apple M2 Max" } ] }"#;
        assert_eq!(super::apple_chip(profile).as_deref(), Some("Apple M2 Max"));
        assert_eq!(super::apple_chip(r#"{ "sppci_model" : "AMD Radeon Pro" }"#), None);
        assert_eq!(super::apple_chip("{}"), None);
    }

    use super::*;

    fn weights(id: &str) -> u64 {
        crate::model_manager::profile_weights_bytes(id)
    }

    #[test]
    fn with_enough_memory_the_card_picks_the_set() {
        assert_eq!(profile_for_machine(24.0, 64.0, false, weights), Some("quality-q8"));
        assert_eq!(profile_for_machine(11.9, 32.0, false, weights), Some("quality-q8"));
        assert_eq!(profile_for_machine(10.0, 16.0, false, weights), Some("quality-q8"));
        // Q8_0 on an 8 GB card ran out of memory while loading for 108 of 118 such failures of 5.0
        assert_eq!(profile_for_machine(8.0, 16.0, false, weights), Some("balanced"));
        assert_eq!(profile_for_machine(7.6, 16.0, false, weights), Some("balanced"));
        assert_eq!(profile_for_machine(6.0, 16.0, false, weights), Some("light"));
    }

    #[test]
    fn apple_silicon_with_up_to_16_gib_recommends_light_when_it_fits() {
        let weights = crate::model_manager::profile_weights_bytes;
        for memory in [15.0, 16.0] {
            assert_eq!(profile_for_machine(memory, memory, true, weights), Some("light"));
        }
        assert_eq!(profile_for_machine(17.0, 17.0, true, weights), Some("quality-q8"));
        assert_eq!(profile_for_machine(6.0, 6.0, true, weights), None);
    }

    #[test]
    fn a_discrete_gpu_with_16_gib_of_system_ram_can_still_recommend_quality() {
        let weights = crate::model_manager::profile_weights_bytes;
        assert_eq!(profile_for_machine(12.0, 16.0, false, weights), Some("quality-q8"));
    }

    #[test]
    fn without_a_card_for_any_set_the_light_one_runs_from_memory_that_holds_it() {
        assert_eq!(profile_for_machine(4.0, 16.0, false, weights), Some("light"));
        assert_eq!(profile_for_machine(0.0, 16.0, false, weights), Some("light"));
        assert_eq!(profile_for_machine(0.0, 8.0, false, weights), None);
        assert_eq!(profile_for_machine(2.0, 8.0, false, weights), None);
    }

    #[test]
    fn a_set_the_card_holds_needs_the_system_and_loading_memory_only() {
        assert_eq!(ram_needed_gb("quality-q8", weights("quality-q8"), 12.0), 6.0);
        let light_in_memory = ram_needed_gb("light", weights("light"), 0.0);
        assert!((8.5..9.0).contains(&light_in_memory), "{light_in_memory}");
        assert!(profile_for_machine(8.0, 5.0, false, weights).is_none());
    }

    #[test]
    fn every_recommendation_is_a_declared_profile() {
        for vram in [6.0, 7.5, 10.0, 16.0, 24.0] {
            assert!(crate::model_manager::profile_exists(profile_for_machine(vram, 64.0, false, weights).unwrap()));
        }
        assert!(crate::model_manager::profile_exists(FALLBACK_PROFILE));
    }

    #[test]
    fn the_cuda_build_follows_the_architecture_and_the_driver() {
        // GTX 1660 Super on a current driver: device code from CUDA 13.
        assert_eq!(cuda_build((7, 5), 581), Some(CudaBuild::Cuda13));
        assert_eq!(cuda_build((12, 0), 590), Some(CudaBuild::Cuda13));
        // Pascal and Maxwell, which CUDA 13 dropped, on any driver.
        assert_eq!(cuda_build((6, 1), 581), Some(CudaBuild::Cuda12));
        assert_eq!(cuda_build((5, 2), 560), Some(CudaBuild::Cuda12));
        assert_eq!(cuda_build((7, 0), 552), Some(CudaBuild::Cuda12));
        // A new card on a driver from before CUDA 13.
        assert_eq!(cuda_build((8, 9), 566), Some(CudaBuild::Cuda12));
        // Kepler, the first Maxwell and drivers older than CUDA 12: Vulkan.
        assert_eq!(cuda_build((3, 5), 581), None);
        assert_eq!(cuda_build((5, 0), 581), None);
        assert_eq!(cuda_build((8, 6), 511), None);
    }

    #[cfg(windows)]
    #[test]
    fn the_adapter_with_the_most_memory_wins_and_basic_display_never_does() {
        let names = "\r\nHKEY_LOCAL_MACHINE\\X\\0000\r\n    DriverDesc    REG_SZ    AMD Radeon RX 7800 XT\r\n\r\nHKEY_LOCAL_MACHINE\\X\\0001\r\n    DriverDesc    REG_SZ    Intel(R) UHD Graphics 770\r\n\r\nHKEY_LOCAL_MACHINE\\X\\0002\r\n    DriverDesc    REG_SZ    Microsoft Basic Display Adapter\r\n";
        let sizes = "\r\nHKEY_LOCAL_MACHINE\\X\\0000\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x400000000\r\n\r\nHKEY_LOCAL_MACHINE\\X\\0001\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x80000000\r\n\r\nHKEY_LOCAL_MACHINE\\X\\0002\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x800000000\r\n";
        let (name, vram) = best_adapter(names, sizes).unwrap();
        assert_eq!(name, "AMD Radeon RX 7800 XT");
        assert_eq!(vram, 16.0);
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    #[test]
    fn a_linux_card_is_named_from_its_vendor_when_lspci_is_silent() {
        // No device id resolves through lspci, so the vendor carries the name.
        let name = linux_card_name("0x8086", "0xffff");
        assert!(name.starts_with("Intel"), "got {name}");
        assert!(name.contains("0x8086"), "the ids stay visible: {name}");
        assert_eq!(linux_card_name("0x1002", "0xffff").split(' ').next(), Some("AMD"));
        assert_eq!(linux_card_name("0x10de", "0xffff").split(' ').next(), Some("NVIDIA"));
        assert_eq!(linux_card_name("0x1234", "0xffff").split(' ').next(), Some("PCI"));
        // The `0x` prefix is optional, as sysfs and lspci disagree on it.
        assert_eq!(linux_card_name("8086", "ffff").split(' ').next(), Some("Intel"));
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    #[test]
    fn an_lspci_line_keeps_the_adapter_name_and_drops_the_class_and_ids() {
        // The real shape of `lspci -nn` on this machine, with a decoy line
        // whose class text also holds a colon and brackets, and whose ids
        // share the vendor `8086`.
        let listing = concat!(
            "00:1f.3 Audio device [0403]: Intel Corporation Device [8086:7f50]\n",
            "04:00.0 VGA compatible controller [0300]: Intel Corporation Battlemage G21 [Arc B580] [8086:e20b]\n",
        );
        assert_eq!(
            parse_lspci_name(listing, "0xe20b").as_deref(),
            Some("Intel Corporation Battlemage G21")
        );
        // The sibling Intel device resolves to its own line, not the GPU's.
        assert_eq!(parse_lspci_name(listing, "0x7f50").as_deref(), Some("Intel Corporation Device"));
        // The class code `0300` must not be mistaken for a device id.
        assert_eq!(parse_lspci_name(listing, "0x0300"), None);
        // A device id nobody carries names nothing, and an empty one is safe.
        assert_eq!(parse_lspci_name(listing, "0x1234"), None);
        assert_eq!(parse_lspci_name(listing, "0x"), None);
    }

    #[test]
    fn a_saved_card_uses_its_uuid_when_cuda_and_nvml_have_opposite_orders() {
        let low_pci = "GPU-00000000-0000-0000-0000-000000000001";
        let high_pci = "GPU-00000000-0000-0000-0000-000000000002";
        // NVML calls the card at the higher PCI address 0. CUDA's PCI order would call it 1.
        let cards = parse_cards(&format!("0, {high_pci}, NVIDIA GeForce RTX 4090, 24564\n1, {low_pci}, NVIDIA GeForce RTX 3060, 12288\n")).unwrap();
        assert_eq!(cards[0].name, "NVIDIA GeForce RTX 4090");
        assert_eq!(cards[1].memory_gb, 12.0);
        assert_eq!(cards[1].uuid, low_pci);
        assert!(parse_cards("0, unreadable").is_none());
    }

    #[test]
    fn spark_npu_does_not_hide_gpus_or_renumber_their_nvml_indices() {
        let first = "GPU-00000000-0000-0000-0000-000000000001";
        let second = "GPU-00000000-0000-0000-0000-000000000002";
        let npu = "1, DLA-xxxx, NVIDIA NPU, [N/A]";
        let csv = format!("0, {first}, NVIDIA RTX Spark N1X, 98304\r\n{npu}\r\n2, {second}, NVIDIA GeForce RTX 4090, 24564\r\n");
        let cards = parse_cards(&csv).unwrap();
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0].uuid, first);
        assert_eq!(cards[0].memory_gb, 96.0);
        assert_eq!(cards[1].uuid, second);
        assert_eq!(cards[1].index, 2);
        assert_eq!(parse_cards(npu), Some(Vec::new()));
        assert!(parse_cards(&format!("{csv}3, {first}, NVIDIA GPU, [N/A]")).is_none());
        assert!(parse_cards(&format!("{csv}3, unknown, NVIDIA GPU, 8192")).is_none());
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn parsed_gpu_inventory_survives_masks_and_selects_the_shipped_cuda_image() {
        use music_engine::yue_server::ComputeBackend::{Auto, Cuda};
        use std::ffi::OsStr;
        let old = "GPU-00000000-0000-0000-0000-000000000001";
        let spark = "GPU-00000000-0000-0000-0000-000000000002";
        let csv = format!("0, {old}, GTX 1050, 4096\n1, DLA-xxxx, NVIDIA NPU, [N/A]\n2, {spark}, RTX Spark, 98304\n");
        let inventory = parse_cards(&csv).unwrap();
        let reversed = crate::visible_cuda_cards(Some(inventory.clone()), Some(OsStr::new("1,0")),
            || Ok(vec![spark.into(), old.into()])).unwrap();
        assert_eq!(reversed.iter().map(|card| card.index).collect::<Vec<_>>(), [2, 0]);

        let vulkan = Ok(Vec::new());
        let empty = crate::visible_cuda_cards(parse_cards(""), None, || panic!("no GPU to order"));
        let idle = crate::resolve_engine_device(Auto, None, &empty, &vulkan, |_, _| panic!("no GPU to probe")).unwrap();
        assert!(idle.resolved_cuda_gpu.is_none() && idle.resolved_vulkan_gpu.is_none());
        for (uuid, compute, expected) in [(old, "6.1", Some(CudaBuild::Cuda12)), (spark, "12.1", None)] {
            let visible = crate::visible_cuda_cards(Some(inventory.clone()), Some(OsStr::new(uuid)),
                || panic!("a UUID mask does not need ordinal discovery"));
            let plan = crate::resolve_engine_device(Auto, None, &visible, &vulkan, |selected, _| {
                assert_eq!(selected, Some(uuid));
                Ok(format!("{uuid}, {compute}, 590.00, 4096, 2048"))
            }).unwrap();
            assert_eq!(plan.cuda_build(), expected);
            assert_eq!(plan.resolved_cuda_gpu.as_ref().map(|card| card.uuid.as_str()), expected.map(|_| uuid));
        }

        let broken = format!("{csv}3, {old}, NVIDIA GPU, [N/A]");
        assert!(crate::visible_cuda_cards(parse_cards(&broken), None, || panic!("incomplete inventory")).is_err());
        for mask in ["", "-1"] {
            let hidden = crate::visible_cuda_cards(Some(inventory.clone()), Some(OsStr::new(mask)), || panic!("hidden GPU"));
            let error = crate::resolve_engine_device(Cuda, None, &hidden, &vulkan, |_, _| panic!("hidden GPU")).unwrap_err();
            assert!(error.contains("hides all NVIDIA GPUs") && !error.contains("driver"));
        }
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn vulkan_auto_and_explicit_choice_use_device_indices_not_inventory_order() {
        use music_engine::yue_server::ComputeBackend::{Auto, Vulkan};
        let integrated = crate::VulkanGpu {
            index: 1,
            identity: "vulkan:00000000-0000-0000-0000-000000000001".into(),
            vendor: 0x1002,
            name: "Radeon".into(),
            memory_bytes: 512 << 20,
            free_memory_bytes: None,
        };
        let discrete = crate::VulkanGpu {
            index: 0,
            identity: "vulkan:00000000-0000-0000-0000-000000000002".into(),
            memory_bytes: 16 << 30,
            ..integrated.clone()
        };
        let no_nvml = Ok(Vec::new());
        for order in [[integrated.clone(), discrete.clone()], [discrete.clone(), integrated.clone()]] {
            let inventory = Ok(Vec::from(order));
            let auto = crate::resolve_engine_device(Auto, None, &no_nvml, &inventory,
                |_, _| panic!("an AMD adapter is not an NVML device")).unwrap();
            assert_eq!(auto.resolved_vulkan_gpu, Some(discrete.clone()));
            let explicit = crate::resolve_engine_device(Vulkan, Some(GpuChoice::Uuid(integrated.identity.clone())),
                &no_nvml, &inventory, |_, _| panic!("an AMD adapter is not an NVML device")).unwrap();
            assert_eq!(explicit.resolved_vulkan_gpu, Some(integrated.clone()));
        }
    }

    #[test]
    fn a_second_ask_within_its_life_does_not_run_nvidia_smi_again() {
        let slot = std::sync::Mutex::new(None);
        let asked = std::cell::Cell::new(0);
        let ask = || {
            asked.set(asked.get() + 1);
            None::<Cards>
        };
        assert_eq!(remembered(&slot, std::time::Duration::from_secs(30), ask), None);
        assert_eq!(remembered(&slot, std::time::Duration::from_secs(30), ask), None);
        assert_eq!(asked.get(), 1, "a failed answer is kept too");
        remembered(&slot, std::time::Duration::ZERO, ask);
        assert_eq!(asked.get(), 2, "an answer past its life is asked again");
    }

    #[test]
    fn a_card_is_described_with_its_platform_backend_and_memory() {
        // A card the engine computes on is named from its PCI identity, and on
        // Linux sized by Vulkan when the kernel publishes nothing (Intel's xe
        // driver): that size is what recommends a set and keeps a working card
        // from reading as a processor-only machine.
        let card = Hardware {
            gpu_name: Some("Intel Arc B580".into()),
            total_vram_gb: 11.93,
            total_ram_gb: 32.0,
            nvidia: false,
            cuda: None,
            runs_cuda: false,
            card_cuda: None,
            compute_capability: None,
            driver_major: None,
            recommended: Some("quality-q8"),
            vulkan: true,
            on_processor: false,
            short_of_smallest_set: None,
        };
        assert_eq!(describe_card_on(&card, false).as_deref(), Some("Intel Arc B580, Vulkan, 11.9 GB"));
        // A card nothing sizes still appears in a report, saying so, instead of
        // reading as no card at all.
        let unsized_card = Hardware { total_vram_gb: 0.0, ..card.clone() };
        assert_eq!(describe_card_on(&unsized_card, false).as_deref(), Some("Intel Arc B580, Vulkan, memory size not published by its driver"));
        // The AMD card HIP computes on is named with HIP, not Vulkan.
        let hip = Hardware { gpu_name: Some("AMD Radeon RX 7900 XTX".into()), total_vram_gb: 23.98, vulkan: false, ..card.clone() };
        assert_eq!(describe_card_on(&hip, false).as_deref(), Some("AMD Radeon RX 7900 XTX, HIP, 24.0 GB"));
        let mac = Hardware {
            gpu_name: Some("Apple M2 Max".into()),
            total_vram_gb: 32.0,
            vulkan: false,
            ..card
        };
        assert_eq!(describe_card_on(&mac, true).as_deref(), Some("Apple M2 Max, Metal, 32.0 GB unified memory"));
        let no_card = Hardware { gpu_name: None, ..mac };
        assert_eq!(describe_card_on(&no_card, true), None);
        assert_eq!(describe_card_on(&no_card, false), None);
    }

    #[cfg(not(windows))]
    #[test]
    fn this_machine_reports_a_card_that_can_reach_vulkan() {
        // The engine only tries Vulkan when a card was found, so an unnamed
        // adapter is the difference between the GPU and the processor.
        if let Some((name, _)) = display_adapter() {
            assert!(!name.trim().is_empty(), "a found card is always named");
        }
    }
}
