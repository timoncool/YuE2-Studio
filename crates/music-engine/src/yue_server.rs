//! Supervisor for the `yue-server` process of yue2.cpp.
//!
//! Upstream `server.cmd` launches `yue-server --model <backbone> --vae <vae>
//! [--transcriber <gguf>] --host --port`; the models are fixed for the life of
//! the process, so choosing another quantisation restarts the engine. The
//! server stops its listener, cancels the active job and frees the models on
//! SIGINT/SIGTERM (CTRL_BREAK on Windows).

use std::{
    fs,
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    net::{IpAddr, SocketAddr, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use anyhow::{bail, Context, Result};

const DEFAULT_HOST: &str = "127.0.0.1";
/// Not upstream's 8087: a `yue-server` the user runs by hand with other
/// weights must not be mistaken for the studio's own engine.
pub const DEFAULT_PORT: u16 = 18087;

/// The loopback port the engine listens on and the studio asks it on: `YUE_ENGINE_PORT` when set, else the
/// engine's own (`DEFAULT_PORT`) when this computer lets the studio listen there, else one the system gives. Decided
/// once per run; `engine_port_note` says why it is not the engine's own.
pub fn engine_port() -> u16 {
    resolved_port().0
}

/// Why `engine_port` is not the engine's own port: what holds it, or that Windows reserves it.
pub fn engine_port_note() -> Option<&'static str> {
    resolved_port().1.as_deref()
}

fn resolved_port() -> &'static (u16, Option<String>) {
    static PORT: std::sync::OnceLock<(u16, Option<String>)> = std::sync::OnceLock::new();
    PORT.get_or_init(|| match (std::env::var("YUE_ENGINE_PORT"), port_from_environment()) {
        (_, Some(port)) => (port, None),
        (Ok(text), None) => {
            note_in_log(&format!("YUE_ENGINE_PORT={text} is not a port, so the studio chooses one"));
            let (port, note) = choose_port(DEFAULT_PORT);
            let note = format!("YUE_ENGINE_PORT={text} is not a port, so the studio chose one{}", note.map(|note| format!(": {note}")).unwrap_or_default());
            (port, Some(note))
        }
        (Err(_), None) => choose_port(DEFAULT_PORT),
    })
}

/// The port YUE_ENGINE_PORT sets, when it holds one.
fn port_from_environment() -> Option<u16> {
    std::env::var("YUE_ENGINE_PORT").ok()?.trim().parse::<u16>().ok().filter(|port| *port > 0)
}

/// Whether the engine's port is the one YUE_ENGINE_PORT sets rather than one the studio chose.
pub fn engine_port_is_set() -> bool {
    port_from_environment().is_some()
}

/// `wanted` when the studio can listen on it on loopback or this engine already answers there, else the first free
/// port of the hundred above it, which the system does not hand out to outgoing connections as it does its dynamic
/// range, else one the system gives; with the reason.
fn choose_port(wanted: u16) -> (u16, Option<String>) {
    let bindable = |port: u16| std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).map(drop);
    let refused = match bindable(wanted) {
        Ok(()) => return (wanted, None),
        Err(error) => error,
    };
    if answers_as_engine(DEFAULT_HOST, wanted, Duration::from_millis(500)) {
        return (wanted, None);
    }
    let why = port_unavailable(wanted, &refused);
    let other = (wanted.saturating_add(1)..=wanted.saturating_add(100))
        .find(|port| bindable(*port).is_ok())
        .map(Ok)
        .unwrap_or_else(|| std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).and_then(|listener| listener.local_addr()).map(|address| address.port()));
    let (port, note) = match other {
        Ok(port) => (port, format!("port {wanted} is not available to the engine ({why}); it listens on {port} instead")),
        Err(error) => (wanted, format!("port {wanted} is not available to the engine ({why}) and the system gave no other: {error}")),
    };
    note_in_log(&note);
    (port, Some(note))
}

/// What keeps the studio from listening on `port`: the range Windows reserves it in, or the program that holds it.
fn port_unavailable(port: u16, error: &std::io::Error) -> String {
    #[cfg(windows)]
    {
        // 10013 is WSAEACCES, which a reserved range gives
        if error.raw_os_error() == Some(10013) {
            if let Some((first, last)) = excluded_range(port) {
                return format!("Windows reserves ports {first}-{last}");
            }
        }
        if let Some((pid, name)) = listener_of(port) {
            return format!("{name} (PID {pid}) listens on it");
        }
    }
    #[cfg(not(windows))]
    let _ = port;
    if error.kind() == std::io::ErrorKind::AddrInUse { format!("another program listens on it: {error}") } else { error.to_string() }
}

/// The range of `netsh interface ipv4 show excludedportrange protocol=tcp` that holds `port`; none when netsh does
/// not answer within three seconds.
#[cfg(windows)]
fn excluded_range(port: u16) -> Option<(u16, u16)> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // Windows' own netsh by its full path: a bare name is looked for beside the studio first
    let system = std::path::PathBuf::from(std::env::var_os("SystemRoot")?);
    let mut child = Command::new(system.join("System32").join("netsh.exe"))
        .args(["interface", "ipv4", "show", "excludedportrange", "protocol=tcp"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    // read while it runs, so a listing longer than the pipe holds does not stop it
    let mut stdout = child.stdout.take()?;
    // the listing comes in the console's code page, not UTF-8, on a Windows in another language
    let reader = thread::spawn(move || {
        let mut listing = Vec::new();
        stdout.read_to_end(&mut listing).map(|_| String::from_utf8_lossy(&listing).into_owned())
    });
    let deadline = Instant::now() + Duration::from_secs(3);
    while child.try_wait().ok()?.is_none() {
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let listing = reader.join().ok()?.ok()?;
    excluded_range_in(&listing, port)
}

/// The range of a netsh port-range listing (lines of a first and a last port) that holds `port`.
#[cfg(any(windows, test))]
fn excluded_range_in(listing: &str, port: u16) -> Option<(u16, u16)> {
    listing.lines().find_map(|line| {
        let mut numbers = line.split_whitespace().map(str::parse::<u16>);
        let (Some(Ok(first)), Some(Ok(last))) = (numbers.next(), numbers.next()) else { return None };
        (first <= port && port <= last).then_some((first, last))
    })
}

/// The process listening on `port` on loopback or every address, IPv4 or IPv6 (a dual-stack listener on [::] holds
/// the IPv4 port too), by its PID and program name.
#[cfg(windows)]
fn listener_of(port: u16) -> Option<(u32, String)> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER};
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    const AF_INET: u32 = 2;
    const AF_INET6: u32 = 23;
    // the table: a u32 count, then the rows
    let table = |family: u32| -> Option<Vec<u32>> {
        let mut size = 0u32;
        unsafe { GetExtendedTcpTable(std::ptr::null_mut(), &mut size, 0, family, TCP_TABLE_OWNER_PID_LISTENER, 0) };
        if size == 0 {
            return None;
        }
        let mut buffer = vec![0u32; (size as usize).div_ceil(4)];
        (unsafe { GetExtendedTcpTable(buffer.as_mut_ptr().cast(), &mut size, 0, family, TCP_TABLE_OWNER_PID_LISTENER, 0) } == 0).then_some(buffer)
    };
    // addresses and ports in network byte order, a port in its field's low 16 bits
    let v4 = table(AF_INET).and_then(|buffer| {
        let rows = unsafe { std::slice::from_raw_parts(buffer.as_ptr().add(1).cast::<MIB_TCPROW_OWNER_PID>(), buffer[0] as usize) };
        let loopback = u32::from_ne_bytes([127, 0, 0, 1]);
        rows.iter().find(|row| u16::from_be(row.dwLocalPort as u16) == port && (row.dwLocalAddr == loopback || row.dwLocalAddr == 0)).map(|row| row.dwOwningPid)
    });
    let pid = v4.or_else(|| {
        table(AF_INET6).and_then(|buffer| {
            let rows = unsafe { std::slice::from_raw_parts(buffer.as_ptr().add(1).cast::<MIB_TCP6ROW_OWNER_PID>(), buffer[0] as usize) };
            let any = [0u8; 16];
            let loopback = std::net::Ipv6Addr::LOCALHOST.octets();
            rows.iter().find(|row| u16::from_be(row.dwLocalPort as u16) == port && (row.ucLocalAddr == any || row.ucLocalAddr == loopback)).map(|row| row.dwOwningPid)
        })
    })?;
    let mut name = format!("process {pid}");
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if !process.is_null() {
            let mut path = vec![0u16; 1024];
            let mut length = path.len() as u32;
            if QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut length) != 0 {
                let full = String::from_utf16_lossy(&path[..length as usize]);
                name = full.rsplit(['\\', '/']).next().unwrap_or(&full).to_string();
            }
            CloseHandle(process);
        }
    }
    Some((pid, name))
}

#[cfg(windows)]
const EXECUTABLE: &str = "yue-server.exe";
#[cfg(not(windows))]
const EXECUTABLE: &str = "yue-server";

/// The engine executable's file name on this platform.
pub fn executable_name() -> &'static str {
    EXECUTABLE
}

/// The weights one engine process serves.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct YueModelFiles {
    pub backbone: PathBuf,
    pub vae: PathBuf,
    /// A file holding a decoder alone, which decodes in place of the VAE's own; the VAE keeps encoding.
    pub vae_decoder: Option<PathBuf>,
    /// SheetSage2; without it the engine has no `/transcribe` route.
    pub transcriber: Option<PathBuf>,
    pub tokenizer: Option<PathBuf>,
    /// The folder of adapters requests may name; without it they name none.
    pub adapters: Option<PathBuf>,
    /// The decoder adapter merged under every render, beneath the request's.
    pub companion: PathBuf,
}

/// A part of the model an adapter can change, with its own strength.
#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct AdapterSlot {
    /// The engine's name for the part, its flag in `/props` and the prefix of
    /// its `<id>_scale` request field.
    pub id: &'static str,
    /// What changing that part does to a song, for the interface to name.
    pub role: &'static str,
}

/// YuE2's two halves share no weight: the autoregressive half writes the score
/// and the semantic codes, the flow-matching half renders the sound.
pub const ADAPTER_SLOTS: &[AdapterSlot] =
    &[AdapterSlot { id: "ar", role: "composition" }, AdapterSlot { id: "nar", role: "sound" }];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct YueServerLaunchConfig {
    pub executable: PathBuf,
    pub models: YueModelFiles,
    pub host: String,
    pub port: u16,
    pub options: YueServerOptions,
}

/// The ggml backend the engine computes on. The bundled engine loads its
/// backends at run time, so one build serves NVIDIA (CUDA), AMD and Intel
/// (Vulkan) and the processor; `Auto` lets ggml take the best device it finds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ComputeBackend {
    #[default]
    Auto,
    Cuda,
    Hip,
    Vulkan,
    Cpu,
}

impl ComputeBackend {
    /// The device name `yue-server` takes as `--device`, none for `Auto`.
    pub fn ggml_device(self) -> Option<&'static str> {
        match self {
            Self::Auto => None,
            Self::Cuda => Some("CUDA0"),
            Self::Hip => Some("ROCm0"),
            Self::Vulkan => Some("Vulkan0"),
            Self::Cpu => Some("CPU"),
        }
    }
}

pub enum ChildGpu<'a> {
    Cuda(&'a str),
    Vulkan(&'a str),
}

pub const VULKAN_SUBMIT_LIMIT_ENV: &str = "GGML_VK_MAX_NODES_PER_SUBMIT";

/// Variables that hide, reorder or multiply the devices HIP and ggml list: ggml names its devices `ROCm<n>` after the
/// HIP ordinal unless `GGML_CUDA_DEVICES` makes virtual ones.
pub const HIP_DEVICE_VARIABLES: [&str; 6] = [
    "HIP_VISIBLE_DEVICES",
    "ROCR_VISIBLE_DEVICES",
    "CUDA_VISIBLE_DEVICES",
    "GPU_DEVICE_ORDINAL",
    "HSA_OVERRIDE_GFX_VERSION",
    "GGML_CUDA_DEVICES",
];

/// One device as the HIP runtime lists it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct HipDevice {
    /// The HIP ordinal, which ggml names `ROCm<ordinal>`.
    pub ordinal: u32,
    /// `hipDeviceGetPCIBusId`, as `domain:bus:device.function` in hexadecimal.
    pub pci: String,
    pub name: String,
    /// `hipDeviceTotalMem`, which ggml logs as the device's VRAM.
    pub memory_bytes: u64,
}

impl HipDevice {
    fn startup_tolerance_mib(&self) -> u64 {
        ((self.memory_bytes >> 20) / 50).max(64)
    }

    /// The engine logs name and VRAM but not PCI. Reject overlapping startup
    /// signatures before an ordinal change could pass the final log check.
    pub fn require_unique_startup_identity(&self, devices: &[Self]) -> std::result::Result<(), String> {
        for other in devices {
            if other.ordinal != self.ordinal && other.name.trim() == self.name.trim()
                && (other.memory_bytes >> 20).abs_diff(self.memory_bytes >> 20)
                    <= self.startup_tolerance_mib() + other.startup_tolerance_mib()
            {
                return Err(format!("The engine cannot distinguish {} at PCI {} from PCI {} at startup",
                    self.name, self.pci, other.pci));
            }
        }
        Ok(())
    }
}

/// The device environment of every process that loads HIP for the studio, the engine and the device probe alike, so
/// both see the same ordinals: inherited device variables removed, and with `visible`, the one ordinal left.
pub fn apply_hip_devices(command: &mut Command, visible: Option<u32>) {
    for variable in HIP_DEVICE_VARIABLES {
        command.env_remove(variable);
    }
    if let Some(ordinal) = visible {
        command.env("HIP_VISIBLE_DEVICES", ordinal.to_string());
    }
}

pub fn apply_child_gpu(command: &mut Command, gpu: ChildGpu<'_>) {
    match gpu {
        ChildGpu::Cuda(uuid) => {
            command.env("CUDA_DEVICE_ORDER", "PCI_BUS_ID");
            command.env("CUDA_VISIBLE_DEVICES", uuid);
        }
        ChildGpu::Vulkan(device) => {
            command.args(["--device", device]);
        }
    }
}

/// Launch flags of `yue-server`, as its usage text documents them. They are
/// read once at startup, so changing one restarts the engine.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct YueServerOptions {
    /// The backend to compute on.
    pub backend: ComputeBackend,
    /// A selected device name, overriding the backend's default `--device`.
    pub device: Option<String>,
    /// A stable NVIDIA UUID to expose as CUDA0 in this process.
    pub cuda_visible_device: Option<String>,
    pub vulkan_submit_limit: Option<u32>,
    /// `--keep-loaded`: keep every module resident instead of evicting
    /// between the AR, NAR and VAE stages.
    pub keep_loaded: bool,
    /// `--max-batch`: songs per request, one KV set each.
    pub max_batch: Option<u32>,
    /// `--max-seq`: KV cache size; defaults to the model context (24576).
    pub max_seq: Option<u32>,
    /// `--vae-core`: VAE tile core frames (upstream default 512).
    pub vae_core: Option<u32>,
    /// `--vae-halo`: VAE tile halo frames (upstream default 16).
    pub vae_halo: Option<u32>,
    /// `--nar-chunk`: the longest acoustic chunk in frames; none is what the
    /// context holds.
    pub nar_chunk: Option<u32>,
    /// `--nar-halo`: frames a later acoustic chunk solves again before its fade, so the sound does not drop after
    /// the seam; none is the fade alone.
    pub nar_halo: Option<u32>,
    /// `--no-fa`: disable flash attention.
    pub disable_flash_attention: bool,
    /// `--clamp-fp16`: clamp hidden states to the FP16 range.
    pub clamp_fp16: bool,
    /// `--kv-q8`: the KV cache in Q8_0, about half the F16 one; the engine reads it through flash attention on a card.
    pub kv_q8: bool,
    /// The folder beside the executable whose `ggml-cuda.dll` the engine
    /// loads, passed as `YUE_CUDA_BACKEND`; none off CUDA. A release keeps
    /// one CUDA backend per toolkit in folders of their own.
    pub cuda_folder: Option<&'static str>,
    /// The card HIP computes on, matched to the chosen card by its PCI address: the only device the engine is shown,
    /// so it is `ROCm0` there. None keeps the runtime's own device order.
    pub hip_device: Option<HipDevice>,
    /// Anything else the engine accepts as a launch flag, as the line the user
    /// typed it - split like a shell would when the process starts. It is
    /// appended after every flag above, so it can also override one of them.
    pub extra_args: String,
}

impl YueServerOptions {
    pub fn arguments(&self) -> Vec<String> {
        let mut arguments = Vec::new();
        if self.keep_loaded {
            arguments.push("--keep-loaded".into());
        }
        for (flag, value) in [
            ("--max-batch", self.max_batch),
            ("--max-seq", self.max_seq),
            ("--vae-core", self.vae_core),
            ("--vae-halo", self.vae_halo),
            ("--nar-chunk", self.nar_chunk),
            ("--nar-halo", self.nar_halo),
        ] {
            if let Some(value) = value {
                arguments.push(flag.into());
                arguments.push(value.to_string());
            }
        }
        if self.disable_flash_attention {
            arguments.push("--no-fa".into());
        }
        if self.clamp_fp16 {
            arguments.push("--clamp-fp16".into());
        }
        if self.kv_q8 {
            arguments.push("--kv-q8".into());
        }
        // Last, so a line of extra arguments can also override one of the
        // flags the studio set itself - the engine keeps the value it read
        // last.
        match split_extra_args(&self.extra_args) {
            Ok(extra) => arguments.extend(extra),
            // Settings refuses a line that cannot be split, so this is a
            // settings file written by hand: better no extra flags at all
            // than half of them, said where the next start is explained.
            Err(reason) => note_in_log(&format!("the extra engine arguments were not used: {reason}")),
        }
        arguments
    }
}

/// Splits a line of extra launch arguments the way a shell would: on
/// whitespace, with single and double quotes keeping their contents together
/// - `--prompt "a long value"` reaches the engine as one argument - and a
/// backslash escaping the next character outside quotes. An unmatched quote
/// is refused rather than guessed at: it is nearly always a typo, and the
/// engine would silently start with half of the line.
pub fn split_extra_args(input: &str) -> Result<Vec<String>, String> {
    let mut arguments = Vec::new();
    let mut current = String::new();
    // Whether anything has gone into the current argument, so an empty `""`
    // still counts as one argument of its own.
    let mut started = false;
    let mut quote: Option<char> = None;
    let mut characters = input.chars();
    while let Some(character) = characters.next() {
        match quote {
            Some(delimiter) => {
                if character == delimiter {
                    quote = None;
                } else if character == '\\' && delimiter == '"' {
                    if let Some(escaped) = characters.next() {
                        current.push(escaped);
                    }
                } else {
                    current.push(character);
                }
            }
            None => match character {
                '\'' | '"' => {
                    quote = Some(character);
                    started = true;
                }
                '\\' => {
                    if let Some(escaped) = characters.next() {
                        current.push(escaped);
                        started = true;
                    }
                }
                _ if character.is_whitespace() => {
                    if started {
                        arguments.push(std::mem::take(&mut current));
                        started = false;
                    }
                }
                _ => {
                    current.push(character);
                    started = true;
                }
            },
        }
    }
    if let Some(delimiter) = quote {
        return Err(format!("the extra engine arguments have an unmatched {delimiter} quote"));
    }
    if started {
        arguments.push(current);
    }
    Ok(arguments)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct YueServerLocation {
    /// Directory of the bundled runtime, not the studio root.
    pub bundle_root: PathBuf,
    /// Explicit executable; takes priority over the bundled one.
    pub configured_executable: Option<PathBuf>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub options: YueServerOptions,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartOutcome {
    ReusedHealthyServer,
    Started,
}

#[derive(Debug, Clone, Copy)]
pub struct StartupWait {
    pub stall: Duration,
    pub cap: Duration,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StopOutcome {
    pub was_running: bool,
    pub graceful: bool,
}

pub struct YueServerSupervisor {
    config: YueServerLaunchConfig,
    child: Option<YueServerChild>,
    /// A paused engine retains its in-memory generation state.
    paused: bool,
}

struct YueServerChild {
    process: Child,
    log: fs::File,
    output_start: u64,
}

impl YueServerLocation {
    pub fn executable(&self) -> Result<PathBuf> {
        match &self.configured_executable {
            Some(path) => canonical_file(path, "configured yue-server executable"),
            None => locate_bundled_executable(&canonical_directory(&self.bundle_root, "yue-server bundle root")?),
        }
    }

    pub fn resolve(self, models: YueModelFiles) -> Result<YueServerLaunchConfig> {
        let executable = self.executable()?;
        let models = YueModelFiles {
            backbone: canonical_file(&models.backbone, "YuE2 backbone")?,
            vae: canonical_file(&models.vae, "YuE2 VAE")?,
            vae_decoder: models.vae_decoder.map(|path| canonical_file(&path, "YuE2 VAE decoder")).transpose()?,
            tokenizer: models.tokenizer.map(|path| canonical_file(&path, "YuE2 audio tokenizer")).transpose()?,
            transcriber: models
                .transcriber
                .map(|path| canonical_file(&path, "SheetSage2 transcriber"))
                .transpose()?,
            adapters: models.adapters.map(|path| canonical_directory(&path, "adapter folder")).transpose()?,
            companion: canonical_file(&models.companion, "YuE2 decoder companion")?,
        };
        let host = self.host.unwrap_or_else(|| DEFAULT_HOST.into());
        validate_loopback_host(&host)?;
        Ok(YueServerLaunchConfig { executable, models, host, port: self.port.unwrap_or(DEFAULT_PORT), options: self.options })
    }
}

impl YueServerLaunchConfig {
    /// The CUDA backend the engine loads. A developer build keeps its one
    /// `ggml-cuda.dll` beside the executable, which ggml finds by itself; a
    /// release has only the folders, and one missing is a broken install.
    pub fn cuda_backend(&self) -> Result<Option<PathBuf>> {
        let Some(folder) = self.options.cuda_folder else { return Ok(None) };
        let directory = self.executable.parent().context("the engine executable has no folder")?;
        let name = if cfg!(windows) { "ggml-cuda.dll" } else { "libggml-cuda.so" };
        let backend = directory.join(folder).join(name);
        if backend.is_file() {
            return Ok(Some(backend));
        }
        if directory.join(name).is_file() {
            return Ok(None);
        }
        if !directory.join(folder).is_dir() {
            bail!("the engine's CUDA backend build folder {} is missing; reinstall the studio", directory.join(folder).display());
        }
        bail!("the engine's CUDA backend {} is missing; reinstall the studio", backend.display())
    }

    pub fn arguments(&self) -> Vec<std::ffi::OsString> {
        let mut arguments = self.arguments_without_device();
        if let Some(device) = self.selected_device() {
            arguments.extend(["--device".into(), device.into()]);
        }
        arguments
    }

    fn selected_device(&self) -> Option<&str> {
        self.options.device.as_deref().or_else(|| self.options.backend.ggml_device())
    }

    fn arguments_without_device(&self) -> Vec<std::ffi::OsString> {
        let mut arguments: Vec<std::ffi::OsString> = vec![
            "--model".into(),
            strip_verbatim(&self.models.backbone).into(),
            "--vae".into(),
            strip_verbatim(&self.models.vae).into(),
            "--companion".into(),
            strip_verbatim(&self.models.companion).into(),
        ];
        if let Some(decoder) = &self.models.vae_decoder {
            arguments.push("--vae-decoder".into());
            arguments.push(strip_verbatim(decoder).into());
        }
        if let Some(transcriber) = &self.models.transcriber {
            arguments.push("--transcriber".into());
            arguments.push(strip_verbatim(transcriber).into());
        }
        if let Some(tokenizer) = &self.models.tokenizer {
            arguments.push("--tokenizer".into());
            arguments.push(strip_verbatim(tokenizer).into());
        }
        if let Some(adapters) = &self.models.adapters {
            arguments.push("--adapters".into());
            arguments.push(strip_verbatim(adapters).into());
        }
        arguments.extend(["--host".into(), self.host.clone().into(), "--port".into(), self.port.to_string().into()]);
        arguments.extend(self.options.arguments().into_iter().map(Into::into));
        arguments
    }

    fn apply_launch_device(&self, command: &mut Command, inherited_vulkan_limit: Option<&std::ffi::OsStr>) {
        let selected_device = self.selected_device();
        if let Some(device) = selected_device {
            if self.options.backend == ComputeBackend::Vulkan {
                apply_child_gpu(command, ChildGpu::Vulkan(device));
            } else {
                command.args(["--device", device]);
            }
        }
        if let Some(uuid) = &self.options.cuda_visible_device {
            apply_child_gpu(command, ChildGpu::Cuda(uuid));
        }
        let uses_vulkan = self.options.backend == ComputeBackend::Vulkan
            || (self.options.backend == ComputeBackend::Auto
                && selected_device.is_some_and(|device| device.starts_with("Vulkan")));
        if uses_vulkan
            && inherited_vulkan_limit.is_none()
            && let Some(limit) = self.options.vulkan_submit_limit
        {
            command.env(VULKAN_SUBMIT_LIMIT_ENV, limit.to_string());
        }
    }
}

impl YueServerSupervisor {
    pub fn new(config: YueServerLaunchConfig) -> Result<Self> {
        canonical_file(&config.executable, "yue-server executable")?;
        validate_loopback_host(&config.host)?;
        Ok(Self { config, child: None, paused: false })
    }

    pub fn config(&self) -> &YueServerLaunchConfig {
        &self.config
    }

    /// The engine process this supervisor started, while it has one.
    pub fn pid(&self) -> Option<u32> {
        self.child.as_ref().map(|child| child.process.id())
    }

    pub fn is_healthy(&self, timeout: Duration) -> bool {
        health_check(&self.config.host, self.config.port, timeout)
    }

    /// Suspension leaves model VRAM allocated but stops the engine's GPU computation.
    pub fn is_paused(&self) -> bool {
        self.paused
    }

    /// Only the child this studio started may be paused; an external listener is never touched.
    pub fn set_paused(&mut self, paused: bool) -> Result<bool> {
        self.clear_exited_child()?;
        let child = self.child.as_ref().context("No studio-owned yue-server process to pause or resume")?;
        if self.paused != paused {
            set_process_suspended(&child.process, paused)?;
            self.paused = paused;
            note_in_log(if paused {
                "generation paused; GPU compute stopped (model VRAM stays allocated)"
            } else {
                "generation resumed from the same in-memory job"
            });
        }
        Ok(self.paused)
    }

    /// Starts one owned server unless a healthy one already answers on the
    /// loopback endpoint. A live owned child still initialising is waited for,
    /// never duplicated.
    pub fn ensure_started(&mut self, startup_wait: StartupWait) -> Result<StartOutcome> {
        if self.is_healthy(Duration::from_millis(300)) {
            return Ok(StartOutcome::ReusedHealthyServer);
        }
        self.clear_exited_child()?;
        if self.paused && self.child.is_some() {
            bail!("The owned YuE2 engine is suspended; resume generation first");
        }
        if self.child.is_some() {
            return self.finish_startup(startup_wait);
        }

        let mut command = Command::new(&self.config.executable);
        if let Some(path) = music_core::process::own_libraries_first(&self.config.executable) {
            command.env("LD_LIBRARY_PATH", path);
        }
        command.args(self.config.arguments_without_device());
        self.config.apply_launch_device(&mut command, std::env::var_os(VULKAN_SUBMIT_LIMIT_ENV).as_deref());
        match self.config.cuda_backend()? {
            Some(backend) => {
                command.env("YUE_CUDA_BACKEND", backend);
            }
            None => {
                command.env_remove("YUE_CUDA_BACKEND");
            }
        }
        if self.config.options.backend == ComputeBackend::Hip {
            command.env("ROCBLAS_USE_HIPBLASLT", "0");
            #[cfg(windows)]
            command.env("ROCBLAS_TENSILE_LIBPATH", hip_tensile_directory(&self.config.executable)?);
            apply_hip_devices(&mut command, self.config.options.hip_device.as_ref().map(|device| device.ordinal));
        }
        if let Some(directory) = self.config.executable.parent() {
            command.current_dir(directory);
        }
        let log_path = startup_log_path();
        trim_log_if_huge(&log_path);
        self.start_child(command, &log_path, startup_wait)
    }

    fn start_child(&mut self, mut command: Command, log_path: &Path, startup_wait: StartupWait) -> Result<StartOutcome> {
        command.stdin(Stdio::null());
        // Appended, never truncated: the reason a run failed is in the last
        // lines of the process that failed, so they must outlive it.
        let mut output = fs::OpenOptions::new().create(true).append(true).open(log_path)
            .with_context(|| format!("open yue-server startup log {} for output", log_path.display()))?;
        writeln!(output, "[studio] ---- starting {} ----", self.config.executable.display())
            .context("write yue-server startup log marker")?;
        let log = fs::File::open(log_path)
            .with_context(|| format!("open yue-server startup log {} for reading", log_path.display()))?;
        // Both diagnostics and progress start after the marker, even when the log is reused.
        let output_start = log.metadata().context("locate yue-server startup log marker")?.len();
        command.stderr(Stdio::from(output.try_clone().context("capture yue-server stderr")?));
        command.stdout(Stdio::from(output));
        #[cfg(windows)]
        configure_child_process(&mut command);
        // Through `spawn_dying_with_parent`, not `Command::spawn`: the engine must
        // not outlive a studio that is killed rather than closed.
        let process = music_core::process::spawn_dying_with_parent(command).map_err(spawn_error)?;
        // The engine must not outlive the studio, however the studio ends.
        music_core::process::adopt(&process);
        self.paused = false;
        self.child = Some(YueServerChild { process, log, output_start });
        self.finish_startup(startup_wait)
    }

    fn finish_startup(&mut self, startup_wait: StartupWait) -> Result<StartOutcome> {
        if let Err(error) = self.wait_until_healthy(startup_wait).and_then(|()| self.check_hip_device()) {
            let _ = self.stop(Duration::from_secs(1));
            return Err(error);
        }
        Ok(StartOutcome::Started)
    }

    /// A start on a matched HIP card computes there only if the engine itself lists that one card: the device list
    /// ggml logged while it started must hold one device, of the probed name and memory, and no virtual ones.
    fn check_hip_device(&mut self) -> Result<()> {
        let options = &self.config.options;
        let Some(expected) = options.hip_device.as_ref().filter(|_| options.backend == ComputeBackend::Hip) else {
            return Ok(());
        };
        let child = self.child.as_mut().context("No studio-owned yue-server process to check")?;
        let end = child.log.metadata().context("inspect yue-server startup log for the ROCm devices")?.len();
        child.log.seek(SeekFrom::Start(child.output_start)).context("seek to yue-server startup output")?;
        let mut bytes = Vec::new();
        (&mut child.log).take(end.saturating_sub(child.output_start).min(4 << 20)).read_to_end(&mut bytes)
            .context("read yue-server startup output")?;
        check_rocm_devices(&String::from_utf8_lossy(&bytes), expected)
            .map_err(|reason| anyhow::anyhow!("The engine did not start on the HIP card the studio chose ({}, PCI {}): {reason}. Choose Vulkan or Auto.", expected.name, expected.pci))?;
        note_in_log(&format!("ROCm0 name and memory match the HIP probe for {} at PCI {}", expected.name, expected.pci));
        Ok(())
    }

    /// Asks for the upstream graceful shutdown, then forces the process down
    /// after the grace period so no engine is left holding the card.
    pub fn stop(&mut self, grace_period: Duration) -> Result<StopOutcome> {
        let Some(YueServerChild { process: child, .. }) = self.child.as_mut() else {
            self.paused = false;
            return Ok(StopOutcome { was_running: false, graceful: true });
        };
        if let Some(status) = child.try_wait().context("inspect yue-server child")? {
            note_child_exit("the engine had already exited", child.id(), status);
            self.child = None;
            self.paused = false;
            return Ok(StopOutcome { was_running: false, graceful: true });
        }

        // A suspended process cannot receive a graceful shutdown until resumed.
        let resumed = if self.paused {
            set_process_suspended(child, false).context("resume the paused engine before shutdown")
        } else {
            Ok(())
        };
        let asked = resumed.and_then(|()| {
            self.paused = false;
            request_graceful_shutdown(child)
        });
        if let Err(error) = &asked {
            note_in_log(&format!("graceful stop was not delivered ({error}); forcing it"));
        }
        let deadline = if asked.is_ok() { Instant::now() + grace_period } else { Instant::now() };
        while Instant::now() < deadline {
            if child.try_wait().context("wait for yue-server shutdown")?.is_some() {
                self.child = None;
                self.paused = false;
                return Ok(StopOutcome { was_running: true, graceful: true });
            }
            thread::sleep(Duration::from_millis(50));
        }
        child.kill().context("force-stop yue-server after grace period")?;
        child.wait().context("wait for force-stopped yue-server")?;
        self.child = None;
        self.paused = false;
        Ok(StopOutcome { was_running: true, graceful: false })
    }

    /// Whether the engine this supervisor started is still a running process: one inside a long step can miss a
    /// health probe and still be at work.
    pub fn process_alive(&mut self) -> bool {
        match self.child.as_mut().map(|child| child.process.try_wait()) {
            None | Some(Ok(Some(_))) => {
                self.paused = false;
                false
            }
            // A failed inspection is not evidence of exit. Keep the resume path.
            Some(Ok(None) | Err(_)) => true,
        }
    }

    fn clear_exited_child(&mut self) -> Result<()> {
        if let Some(YueServerChild { process: child, .. }) = self.child.as_mut() {
            if let Some(status) = child.try_wait().context("inspect yue-server child")? {
                note_child_exit("the previous engine had exited", child.id(), status);
                self.child = None;
                self.paused = false;
            }
        }
        Ok(())
    }

    fn wait_until_healthy(&mut self, startup_wait: StartupWait) -> Result<()> {
        let host = &self.config.host;
        let port = self.config.port;
        let YueServerChild { process: child, log, output_start } = self.child.as_mut().context("no starting yue-server child")?;
        let started = Instant::now();
        let deadline = started + startup_wait.cap;
        let mut last_output = started;
        let mut log_len = *output_start;
        let mut last_activity = process_activity(child);
        loop {
            let probe_timeout = deadline.saturating_duration_since(Instant::now()).min(Duration::from_millis(300));
            if !probe_timeout.is_zero() && health_check(host, port, probe_timeout) && Instant::now() < deadline {
                return Ok(());
            }
            if let Some(status) = child.try_wait().context("inspect starting yue-server")? {
                if music_core::process::blocked_by_app_control(status.code(), None) {
                    note_in_log(music_core::process::APP_CONTROL_BLOCKED);
                    bail!("yue-server exited during startup with status {status}; {}", music_core::process::APP_CONTROL_BLOCKED);
                }
                // a crash says nothing of where: Windows' record of it names the module
                let fault = music_core::process::exited_on_exception(status.code()).then(|| music_core::process::fault_of(child.id(), Duration::from_secs(5))).flatten();
                if let Some(diagnostic) = illegal_instruction_diagnostic(status.code(), fault.as_ref()) {
                    note_in_log(&diagnostic);
                }
                match fault {
                    Some(fault) => {
                        note_in_log(&format!("the engine crashed during startup: {fault}"));
                        bail!("yue-server exited during startup with status {status}; {fault}");
                    }
                    None => match startup_error_of_this_start(log, *output_start) {
                        Ok(Some(line)) => bail!("yue-server exited during startup with status {status}; {line}"),
                        Ok(None) => bail!("yue-server exited during startup with status {status}"),
                        Err(error) => bail!("yue-server exited during startup with status {status}; could not read startup log: {error:#}"),
                    },
                }
            }
            let current_len = log.metadata().context("inspect yue-server startup log progress")?.len();
            let now = Instant::now();
            if current_len > log_len {
                log_len = current_len;
                last_output = now;
            }
            // weights read from a slow disk and a card's first initialisation are silent in the log but not idle
            let busy = process_activity(child);
            if busy.is_some() && busy != last_activity {
                last_activity = busy;
                last_output = now;
            }
            let silent_for = now.duration_since(last_output);
            let reason = if now >= deadline {
                format!("did not finish starting within {} s", startup_wait.cap.as_secs())
            } else if silent_for >= startup_wait.stall {
                format!("stopped producing output for {} s during startup", startup_wait.stall.as_secs())
            } else {
                thread::sleep(Duration::from_millis(100).min(deadline - now).min(startup_wait.stall - silent_for));
                continue;
            };
            let last_line = last_startup_line(log, *output_start)?;
            bail!("yue-server {reason} (did not pass GET /health on {host}:{port}); last line: {last_line}");
        }
    }
}

/// What a starting engine has done so far, in coarse steps: megabytes read and written and tenths of a second of
/// processor time. None where the system gives no such figures.
#[cfg(windows)]
fn process_activity(child: &Child) -> Option<(u64, u64)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{GetProcessIoCounters, GetProcessTimes, IO_COUNTERS};

    let handle = child.as_raw_handle();
    let mut io: IO_COUNTERS = unsafe { std::mem::zeroed() };
    if unsafe { GetProcessIoCounters(handle, &mut io) } == 0 {
        return None;
    }
    let mut times = [FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 }; 4];
    let [created, exited, kernel, user] = &mut times;
    if unsafe { GetProcessTimes(handle, created, exited, kernel, user) } == 0 {
        return None;
    }
    let ticks = |time: &FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    Some(((io.ReadTransferCount + io.WriteTransferCount) >> 20, (ticks(kernel) + ticks(user)) / 1_000_000))
}

#[cfg(target_os = "linux")]
fn process_activity(child: &Child) -> Option<(u64, u64)> {
    let pid = child.id();
    let io = fs::read_to_string(format!("/proc/{pid}/io")).ok()?;
    let counter = |name: &str| io.lines().find_map(|line| line.strip_prefix(name)?.trim().parse::<u64>().ok());
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // the fields after the command name, which is in parentheses and may hold spaces
    let rest: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
    let cpu_ticks = rest.get(11)?.parse::<u64>().ok()? + rest.get(12)?.parse::<u64>().ok()?;
    Some(((counter("rchar:")? + counter("wchar:")?) >> 20, cpu_ticks / 10))
}

#[cfg(not(any(windows, target_os = "linux")))]
fn process_activity(_child: &Child) -> Option<(u64, u64)> {
    None
}

impl Drop for YueServerSupervisor {
    fn drop(&mut self) {
        let _ = self.stop(Duration::from_secs(2));
    }
}

fn locate_bundled_executable(bundle_root: &Path) -> Result<PathBuf> {
    let candidates = [
        bundle_root.join(EXECUTABLE),
        bundle_root.join("bin").join(EXECUTABLE),
        bundle_root.join("build").join("Release").join(EXECUTABLE),
        bundle_root.join("build").join(EXECUTABLE),
    ];
    candidates
        .iter()
        .find(|path| path.is_file())
        .map(|path| canonical_file(path, "bundled yue-server executable"))
        .transpose()?
        .with_context(|| format!("{EXECUTABLE} was not found below {}", bundle_root.display()))
}

fn canonical_file(path: &Path, label: &str) -> Result<PathBuf> {
    if !path.is_file() {
        bail!("{label} is not a file: {}", path.display());
    }
    fs::canonicalize(path).with_context(|| format!("canonicalize {label}: {}", path.display()))
}

#[cfg(windows)]
pub fn hip_tensile_directory(executable: &Path) -> Result<PathBuf> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;

    let folder = strip_verbatim(executable)
        .parent()
        .context("The HIP executable has no containing directory")?
        .join("rocblas/library");
    let mut longest_name = 0;
    for entry in fs::read_dir(&folder).context("Read the HIP rocBLAS device data")? {
        longest_name = longest_name.max(entry?.file_name().encode_wide().count());
    }
    let fits = |path: &Path| path.as_os_str().encode_wide().count() + 1 + longest_name < 260;
    if fits(&folder) {
        return Ok(folder);
    }

    // rocBLAS/Tensile uses the legacy Windows path limit for device data.
    // Ask Windows for an alias to the existing directory. Never change the
    // volume's 8.3 policy or the user's global long-path settings.
    let wide: Vec<u16> = folder.as_os_str().encode_wide().chain(Some(0)).collect();
    // SAFETY: wide is NUL-terminated and a null output asks for the required size.
    let required = unsafe { GetShortPathNameW(wide.as_ptr(), std::ptr::null_mut(), 0) };
    if required > 0 {
        let mut short = vec![0; required as usize];
        // SAFETY: the writable buffer is exactly required UTF-16 code units.
        let length = unsafe { GetShortPathNameW(wide.as_ptr(), short.as_mut_ptr(), required) };
        if length > 0 && length < required {
            let alias = PathBuf::from(std::ffi::OsString::from_wide(&short[..length as usize]));
            if fits(&alias) && fs::canonicalize(&alias).ok() == Some(fs::canonicalize(&folder)?) {
                return Ok(alias);
            }
        }
    }
    anyhow::bail!(
        "The HIP rocBLAS data path is too long and Windows has no usable short alias. Move the Studio data folder to a shorter path or choose Vulkan."
    )
}

fn canonical_directory(path: &Path, label: &str) -> Result<PathBuf> {
    if !path.is_dir() {
        bail!("{label} is not a directory: {}", path.display());
    }
    fs::canonicalize(path).with_context(|| format!("canonicalize {label}: {}", path.display()))
}

/// `canonicalize` on Windows yields `\\?\C:\...`, which the engine's C file
/// APIs accept but its log prints verbatim; the plain form reads better and
/// is equally valid for paths under MAX_PATH.
pub fn strip_verbatim(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

fn validate_loopback_host(host: &str) -> Result<()> {
    let address: IpAddr = host
        .parse()
        .with_context(|| format!("yue-server host must be an IP address, got `{host}`"))?;
    if !address.is_loopback() {
        bail!("yue-server host must remain loopback-only, got `{host}`");
    }
    Ok(())
}

fn health_check(host: &str, port: u16, timeout: Duration) -> bool {
    http_get(host, port, "/health", timeout).is_some_and(|response| response.starts_with("HTTP/1.1 200"))
}

/// Whether the server on `port` is a yue-server: its /props is a JSON object naming its backbone and VAE, which a
/// program that merely answers /health does not give.
fn answers_as_engine(host: &str, port: u16, timeout: Duration) -> bool {
    http_get(host, port, "/props", timeout).is_some_and(|response| response.starts_with("HTTP/1.1 200") && response.contains("\"model\"") && response.contains("\"vae\""))
}

/// The whole answer of a plain HTTP/1.1 GET of `path` on loopback, none when nothing answers within `timeout`.
fn http_get(host: &str, port: u16, path: &str, timeout: Duration) -> Option<String> {
    let address = host.parse::<IpAddr>().ok()?;
    let mut stream = TcpStream::connect_timeout(&SocketAddr::new(address, port), timeout).ok()?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    stream.write_all(format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").as_bytes()).ok()?;
    let mut response = String::new();
    stream.read_to_string(&mut response).ok()?;
    Some(response)
}

/// The engine's own process group, on the platform that has such a thing to ask
/// for. The lifetime binding is not here: it comes from
/// `music_core::process::spawn_dying_with_parent`, which is how the engine is
/// spawned on every platform.
#[cfg(windows)]
fn configure_child_process(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::CREATE_NEW_PROCESS_GROUP;
    // The child shares the studio's hidden console, which is what lets
    // CTRL_BREAK reach it for a graceful stop.
    command.creation_flags(CREATE_NEW_PROCESS_GROUP);
    // The job object `adopt` assigns is what kills it with us on Windows.
}

/// Suspend the current computation without discarding its generation state.
#[cfg(windows)]
fn set_process_suspended(child: &Child, paused: bool) -> Result<()> {
    use std::os::windows::io::AsRawHandle;
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtSuspendProcess(process: isize) -> i32;
        fn NtResumeProcess(process: isize) -> i32;
    }
    let handle = child.as_raw_handle() as isize;
    let status = unsafe { if paused { NtSuspendProcess(handle) } else { NtResumeProcess(handle) } };
    if status != 0 {
        bail!("Windows could not {} the engine process (NTSTATUS 0x{:08x})", if paused { "suspend" } else { "resume" }, status as u32);
    }
    Ok(())
}

#[cfg(unix)]
fn set_process_suspended(child: &Child, paused: bool) -> Result<()> {
    let signal = if paused { libc::SIGSTOP } else { libc::SIGCONT };
    if unsafe { libc::kill(child.id() as libc::pid_t, signal) } != 0 {
        return Err(std::io::Error::last_os_error()).context("signal yue-server to pause or resume");
    }
    Ok(())
}

#[cfg(not(any(unix, windows)))]
fn set_process_suspended(_child: &Child, _paused: bool) -> Result<()> {
    bail!("This platform does not support pausing generation")
}

#[cfg(windows)]
fn request_graceful_shutdown(child: &Child) -> Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::{
        Console::{GenerateConsoleCtrlEvent, CTRL_BREAK_EVENT},
        Threading::GetProcessId,
    };
    let process_group = unsafe { GetProcessId(child.as_raw_handle()) };
    if unsafe { GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, process_group) } == 0 {
        bail!("send CTRL_BREAK to yue-server process group failed")
    }
    Ok(())
}

#[cfg(not(windows))]
fn request_graceful_shutdown(child: &Child) -> Result<()> {
    let result = unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGTERM) };
    if result != 0 {
        bail!("send SIGTERM to yue-server failed: {}", std::io::Error::last_os_error());
    }
    Ok(())
}

/// The ROCm devices ggml lists as it starts (`ggml_cuda_init`), as (ordinal, name, MiB), and whether it emulates
/// virtual devices; none when the output holds no such list.
fn rocm_devices(text: &str) -> Option<(Vec<(u32, String, u64)>, bool)> {
    let mut lines = text.lines().skip_while(|line| !(line.contains("ggml_cuda_init: found ") && line.contains(" ROCm devices")));
    let (_, header) = lines.next()?.split_once("ggml_cuda_init: found ")?;
    let count: usize = header.split_once(" ROCm devices")?.0.parse().ok()?;
    let mut emulated = false;
    let mut devices = Vec::new();
    for line in lines {
        let line = line.trim();
        if line.contains("ggml_cuda_init: emulating ") {
            emulated = true;
            continue;
        }
        let Some((ordinal, description)) = line.strip_prefix("Device ").and_then(|rest| rest.split_once(": ")) else { break };
        let Ok(ordinal) = ordinal.parse() else { break };
        // `<name>, <arch> (0x<id>), VMM: <yes|no>, Wave Size: <n>, VRAM: <n> MiB`
        let Some((head, _)) = description.split_once(", VMM: ") else { break };
        let Some((name, _arch)) = head.rsplit_once(", ") else { break };
        let Some(mib) = description.rsplit_once("VRAM: ").and_then(|(_, rest)| rest.strip_suffix(" MiB")?.parse().ok()) else { break };
        devices.push((ordinal, name.to_owned(), mib));
    }
    (emulated || devices.len() == count).then_some((devices, emulated))
}

/// Whether the engine's own ROCm list is the one matched card: one physical device, no virtual ones, of the name
/// and memory the HIP probe read for it. The memory may differ by a little (an integrated card's share of the
/// system memory moves), never by another card's.
fn check_rocm_devices(text: &str, expected: &HipDevice) -> std::result::Result<(), String> {
    let (devices, emulated) = rocm_devices(text).ok_or("the engine logged no ROCm device list")?;
    if emulated {
        return Err("the engine emulates virtual ROCm devices (GGML_CUDA_DEVICES)".into());
    }
    let [(0, name, mib)] = devices.as_slice() else {
        let listed: Vec<_> = devices.iter().map(|(ordinal, name, _)| format!("ROCm{ordinal}: {name}")).collect();
        return Err(format!("the engine lists {} instead of the one card", if listed.is_empty() { "no device".into() } else { listed.join(", ") }));
    };
    let expected_mib = expected.memory_bytes >> 20;
    if name.trim() != expected.name.trim() || mib.abs_diff(expected_mib) > expected.startup_tolerance_mib() {
        return Err(format!("the engine's ROCm0 is {name} with {mib} MiB, the probe read {} with {expected_mib} MiB", expected.name));
    }
    Ok(())
}

/// The last error from this attempt, not a warning or an older attempt in the same log.
fn startup_error_of_this_start(log: &mut fs::File, output_start: u64) -> Result<Option<String>> {
    let end = log.metadata().context("inspect yue-server startup log for errors")?.len();
    let start = output_start.max(end.saturating_sub(64 * 1024));
    log.seek(SeekFrom::Start(start)).context("seek to yue-server startup errors")?;
    let mut bytes = Vec::new();
    log.take(end.saturating_sub(start)).read_to_end(&mut bytes).context("read yue-server startup errors")?;
    let tail = String::from_utf8_lossy(&bytes);
    let tail = if start > output_start {
        tail.split_once('\n').map_or("", |(_, complete_lines)| complete_lines)
    } else {
        &tail
    };
    Ok(tail.lines().rev().find(|line| {
        line.split(|character: char| !character.is_ascii_alphanumeric() && character != '_')
            .any(|word| word.eq_ignore_ascii_case("fatal") || word.eq_ignore_ascii_case("error"))
    }).map(|line| line.trim().to_owned()))
}

fn last_startup_line(log: &mut fs::File, output_start: u64) -> Result<String> {
    let end = log.metadata().context("inspect yue-server startup log for the last line")?.len();
    log.seek(SeekFrom::Start(output_start)).context("seek to yue-server startup output")?;
    let mut last_line = "<no startup output>".to_string();
    // Read a snapshot: the process may still be appending when it reaches the time cap.
    for bytes in BufReader::new(log.take(end.saturating_sub(output_start))).split(b'\n') {
        let bytes = bytes.context("read yue-server startup output")?;
        let text = String::from_utf8_lossy(&bytes);
        let line = text.trim();
        if !line.is_empty() {
            last_line = line.to_string();
        }
    }
    Ok(last_line)
}

fn spawn_error(error: std::io::Error) -> anyhow::Error {
    if music_core::process::blocked_by_app_control(None, Some(&error)) {
        return anyhow::Error::new(error).context(music_core::process::APP_CONTROL_BLOCKED);
    }
    let code = error.raw_os_error();
    let reason = match error.kind() {
        #[cfg(windows)]
        _ if matches!(code, Some(193 | 216)) => "invalid executable",
        std::io::ErrorKind::NotFound => "not found",
        std::io::ErrorKind::PermissionDenied => "permission denied",
        _ => "OS refused",
    };
    let message = match code {
        Some(code) => format!("start yue-server: {reason} (OS error {code})"),
        None => format!("start yue-server: {reason}"),
    };
    anyhow::Error::new(error).context(message)
}

/// Keep the processor capabilities even if Windows never supplies an Event 1000.
fn illegal_instruction_diagnostic(code: Option<i32>, fault: Option<&music_core::process::Fault>) -> Option<String> {
    if code != Some(0xc000001du32 as i32) {
        return None;
    }
    let mut line = format!("engine crash: illegal instruction (0xc000001d), arch={}", std::env::consts::ARCH);
    #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
    {
        use std::arch::is_x86_feature_detected;
        line.push_str(&format!(", sse4.2={} avx={} avx2={} fma={} f16c={} bmi2={} avx512f={}",
            is_x86_feature_detected!("sse4.2"), is_x86_feature_detected!("avx"),
            is_x86_feature_detected!("avx2"), is_x86_feature_detected!("fma"),
            is_x86_feature_detected!("f16c"), is_x86_feature_detected!("bmi2"),
            is_x86_feature_detected!("avx512f")));
    }
    if let Some(fault) = fault {
        line.push_str(&format!(", {fault}"));
    }
    Some(line)
}

fn note_child_exit(message: &str, pid: u32, status: std::process::ExitStatus) {
    let code = status.code();
    let hex = code.map(|value| format!(" (0x{:x})", value as u32)).unwrap_or_default();
    note_in_log(&format!("{message}: {status}{hex}"));
    if music_core::process::exited_on_exception(code) {
        let fault = music_core::process::fault_of(pid, Duration::from_secs(1));
        if let Some(diagnostic) = illegal_instruction_diagnostic(code, fault.as_ref()) {
            note_in_log(&diagnostic);
        } else if let Some(fault) = fault {
            note_in_log(&format!("engine crash: {fault}"));
        }
    }
}

/// Writes one line of the studio's own into the engine log, so a reader can
/// see what the studio did between two runs of the engine.
pub fn note_in_log(line: &str) {
    if let Ok(mut log) = fs::OpenOptions::new().create(true).append(true).open(startup_log_path()) {
        let _ = writeln!(log, "[studio] {line}");
    }
}

/// Past eight megabytes the older half of the log goes.
fn trim_log_if_huge(path: &Path) {
    const LIMIT: u64 = 8 * 1024 * 1024;
    let Ok(meta) = fs::metadata(path) else { return };
    if meta.len() < LIMIT {
        return;
    }
    let Ok(text) = fs::read_to_string(path) else { return };
    let keep = text.split_at(text.len() / 2).1;
    let start = keep.find('\n').map(|index| index + 1).unwrap_or(0);
    let _ = fs::write(path, &keep[start..]);
}

/// The engine log lives beside the studio's data, so the first-run screen can
/// read it before the engine serves anything itself.
pub fn startup_log_path() -> PathBuf {
    let root = std::env::var_os("YUE_STUDIO_DATA_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let _ = fs::create_dir_all(&root);
    root.join("engine.log")
}

/// The tail of the engine log, oldest first.
pub fn startup_log_tail(lines: usize) -> Vec<String> {
    let Ok(bytes) = fs::read(startup_log_path()) else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&bytes);
    let all: Vec<&str> = text.lines().filter(|line| !line.trim().is_empty()).collect();
    all.iter().rev().take(lines).rev().map(|line| (*line).to_string()).collect()
}

#[cfg(all(test, windows))]
#[test]
fn hip_tensile_uses_the_installed_library_folder_and_handles_legacy_limits() {
    let root = std::env::temp_dir().join(format!("yue-hip-path-{}", std::process::id()));
    let executable = root.join("bin/yue-server.exe");
    let library = root.join("bin/rocblas/library");
    fs::create_dir_all(&library).unwrap();
    fs::write(library.join("TensileLibrary.dat"), []).unwrap();
    assert_eq!(fs::canonicalize(hip_tensile_directory(&executable).unwrap()).unwrap(),
        fs::canonicalize(&library).unwrap());
    let long_root = root.join("long".repeat(30));
    let long_library = long_root.join("bin/rocblas/library");
    fs::create_dir_all(&long_library).unwrap();
    fs::write(long_library.join(format!("{}.dat", "T".repeat(150))), []).unwrap();
    match hip_tensile_directory(&long_root.join("bin/yue-server.exe")) {
        Ok(alias) => assert_eq!(fs::canonicalize(alias).unwrap(), fs::canonicalize(&long_library).unwrap()),
        Err(error) => assert!(error.to_string().contains("short alias"), "{error:#}"),
    }
    fs::remove_dir_all(root).unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_spawn_diagnoses_app_control_refusals() {
        let blocked = spawn_error(std::io::Error::from_raw_os_error(4551));
        assert_eq!(blocked.to_string(), music_core::process::APP_CONTROL_BLOCKED);
        assert_eq!(blocked.downcast_ref::<std::io::Error>().unwrap().raw_os_error(), Some(4551));
    }

    #[test]
    fn engine_spawn_reports_os_codes_and_keeps_the_cause() {
        for (code, reason) in [
            (2, "not found"),
            #[cfg(windows)]
            (5, "permission denied"),
            #[cfg(unix)]
            (libc::EACCES, "permission denied"),
            #[cfg(windows)]
            (193, "invalid executable"),
            #[cfg(windows)]
            (216, "invalid executable"),
            #[cfg(not(windows))]
            (193, "OS refused"),
            (99999, "OS refused"),
        ] {
            let error = spawn_error(std::io::Error::from_raw_os_error(code));
            assert_eq!(error.to_string(), format!("start yue-server: {reason} (OS error {code})"));
            assert_eq!(error.downcast_ref::<std::io::Error>().unwrap().raw_os_error(), Some(code));
        }
    }

    #[test]
    fn engine_spawn_keeps_private_details_only_in_the_cause() {
        let secret = r"secret: C:\Users\Анна Иванова!\yue-server.exe";
        let error = spawn_error(std::io::Error::other(secret));
        assert_eq!(error.to_string(), "start yue-server: OS refused");
        assert_eq!(error.downcast_ref::<std::io::Error>().unwrap().to_string(), secret);
    }

    #[test]
    fn illegal_instruction_keeps_cpu_capabilities_even_without_an_event_record() {
        let code = Some(0xc000001du32 as i32);
        let basic = illegal_instruction_diagnostic(code, None).unwrap();
        assert!(basic.contains(std::env::consts::ARCH));
        #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
        assert!(basic.contains(&format!("avx2={}", std::arch::is_x86_feature_detected!("avx2"))));
        let fault = music_core::process::Fault {
            module: "ggml-cpu-haswell.dll".into(), exception: "c000001d".into(), offset: "1234".into(),
        };
        assert_eq!(illegal_instruction_diagnostic(code, Some(&fault)).unwrap(), format!("{basic}, {fault}"));
        assert!(illegal_instruction_diagnostic(Some(1), None).is_none());
    }

    #[test]
    fn the_compute_backend_names_the_device_ggml_reads() {
        assert_eq!(ComputeBackend::Auto.ggml_device(), None);
        assert_eq!(ComputeBackend::Cuda.ggml_device(), Some("CUDA0"));
        assert_eq!(ComputeBackend::Vulkan.ggml_device(), Some("Vulkan0"));
        assert_eq!(ComputeBackend::Cpu.ggml_device(), Some("CPU"));
        assert_eq!(serde_json::to_value(ComputeBackend::Vulkan).unwrap(), "vulkan");
    }

    fn fresh_directory(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("yue-engine-{label}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn serve_health() {
        let port = std::env::var("YUE_STARTUP_TEST_PORT").unwrap().parse::<u16>().unwrap();
        let listener = std::net::TcpListener::bind((DEFAULT_HOST, port)).unwrap();
        for connection in listener.incoming() {
            let mut stream = connection.unwrap();
            let mut request = [0; 256];
            let count = stream.read(&mut request).unwrap();
            assert!(request[..count].starts_with(b"GET /health "));
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n").unwrap();
        }
    }

    #[test]
    #[ignore = "subprocess fixture for the startup tests"]
    fn startup_test_child() {
        let Ok(mode) = std::env::var("YUE_STARTUP_TEST_CHILD") else { return };
        match mode.as_str() {
            "health-only" => serve_health(),
            "ready" => {
                for stage in 1..=3 {
                    thread::sleep(Duration::from_secs(2));
                    eprintln!("loading step {stage}");
                }
                serve_health();
            }
            "working" => {
                // no line in the log for longer than the stall limit, but the process is at work
                let end = Instant::now() + Duration::from_secs(6);
                let mut counter = 0u64;
                while Instant::now() < end {
                    counter = std::hint::black_box(counter.wrapping_add(1));
                }
                serve_health();
            }
            "silent" => {
                println!("loading backbone\n\t");
                thread::sleep(Duration::from_secs(30));
            }
            "busy" => {
                eprint!("loading VAE");
                for _ in 0..300 {
                    thread::sleep(Duration::from_millis(100));
                    eprint!(".");
                }
            }
            "exit" | "error-exit" => {
                eprintln!("[Load] FATAL: test engine failure");
                if mode == "error-exit" {
                    eprintln!("CUDA error: out of memory");
                    eprintln!("stopping the server");
                }
                std::process::exit(7);
            }
            _ => panic!("unknown startup test child mode: {mode}"),
        }
    }

    fn run_startup_test_child(mode: &str, startup_wait: StartupWait) -> Result<StartOutcome> {
        with_startup_test_child(mode, startup_wait, |_, _| {})
    }

    fn with_startup_test_child(
        mode: &str,
        startup_wait: StartupWait,
        inspect: impl FnOnce(&mut YueServerSupervisor, u16),
    ) -> Result<StartOutcome> {
        let root = fresh_directory(mode);
        let log_path = root.join("engine.log");
        fs::write(&log_path, "[studio] ---- starting previous server ----\nFATAL previous start\n").unwrap();
        let reserved = std::net::TcpListener::bind((DEFAULT_HOST, 0)).unwrap();
        let port = reserved.local_addr().unwrap().port();
        let executable = std::env::current_exe().unwrap();
        let mut command = Command::new(&executable);
        command.args(["--ignored", "--exact", "yue_server::tests::startup_test_child", "--nocapture"])
            .env("YUE_STARTUP_TEST_CHILD", mode)
            .env("YUE_STARTUP_TEST_PORT", port.to_string());
        let mut engine = YueServerSupervisor::new(YueServerLaunchConfig {
            executable,
            models: YueModelFiles {
                backbone: root.join("b.gguf"),
                vae: root.join("v.gguf"),
                vae_decoder: None,
                transcriber: None,
                tokenizer: None,
                adapters: None,
                companion: root.join("c.safetensors"),
            },
            host: DEFAULT_HOST.into(),
            port,
            options: YueServerOptions::default(),
        }).unwrap();
        drop(reserved);
        let outcome = engine.start_child(command, &log_path, startup_wait);
        assert_eq!(engine.pid().is_some(), outcome.is_ok());
        if outcome.is_ok() {
            inspect(&mut engine, port);
        }
        drop(engine);
        fs::remove_dir_all(root).unwrap();
        outcome
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn resuming_generation_keeps_the_same_process_and_in_flight_connection() {
        let wait = StartupWait { stall: Duration::from_secs(10), cap: Duration::from_secs(30) };
        with_startup_test_child("health-only", wait, |engine, port| {
            let pid = engine.pid().unwrap();
            assert!(engine.set_paused(true).unwrap());
            assert!(engine.process_alive());
            assert_eq!(engine.pid(), Some(pid));

            let mut request = TcpStream::connect((DEFAULT_HOST, port)).unwrap();
            request.write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n").unwrap();
            request.set_read_timeout(Some(Duration::from_millis(150))).unwrap();
            let mut status = [0; 12];
            let error = request.read_exact(&mut status).unwrap_err();
            assert!(matches!(error.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock));

            assert!(!engine.set_paused(false).unwrap());
            assert_eq!(engine.pid(), Some(pid));
            request.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            request.read_exact(&mut status).unwrap();
            assert_eq!(&status, b"HTTP/1.1 200");
        }).unwrap();
    }

    #[test]
    fn engine_start_can_outlast_the_stall_limit_while_logging_progress() {
        let wait = StartupWait { stall: Duration::from_secs(3), cap: Duration::from_secs(30) };
        assert_eq!(run_startup_test_child("ready", wait).unwrap(), StartOutcome::Started);
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn engine_start_outlasts_the_stall_limit_while_the_process_is_at_work_without_logging() {
        let wait = StartupWait { stall: Duration::from_secs(2), cap: Duration::from_secs(30) };
        assert_eq!(run_startup_test_child("working", wait).unwrap(), StartOutcome::Started);
    }

    #[test]
    fn engine_start_stalls_and_reports_the_last_nonempty_line() {
        let wait = StartupWait { stall: Duration::from_secs(1), cap: Duration::from_secs(30) };
        let error = run_startup_test_child("silent", wait).unwrap_err().to_string();
        assert!(error.contains("stopped producing output for 1 s during startup"), "{error}");
        assert!(error.contains("did not pass GET /health"), "{error}");
        assert!(error.ends_with("; last line: loading backbone"), "{error}");
    }

    #[test]
    fn engine_start_hits_the_cap_even_when_partial_lines_keep_growing() {
        let wait = StartupWait { stall: Duration::from_secs(2), cap: Duration::from_secs(3) };
        let error = run_startup_test_child("busy", wait).unwrap_err().to_string();
        assert!(error.contains("did not finish starting within 3 s"), "{error}");
        assert!(error.contains("did not pass GET /health"), "{error}");
        assert!(error.contains("; last line: loading VAE."), "{error}");
    }

    #[test]
    fn engine_exit_during_startup_keeps_the_exit_status_and_last_error() {
        let wait = StartupWait { stall: Duration::from_secs(3), cap: Duration::from_secs(30) };
        for (mode, last_error) in [
            ("exit", "[Load] FATAL: test engine failure"),
            ("error-exit", "CUDA error: out of memory"),
        ] {
            let error = run_startup_test_child(mode, wait).unwrap_err().to_string();
            assert!(error.starts_with("yue-server exited during startup with status "), "{error}");
            assert!(error.ends_with(&format!("7; {last_error}")), "{error}");
        }
    }

    #[test]
    fn resolves_bundled_runtime_and_names_every_model_on_the_command_line() {
        let root = fresh_directory("runtime");
        fs::write(root.join(EXECUTABLE), b"test").unwrap();
        for name in ["b.gguf", "v.gguf", "d.gguf", "t.gguf", "audio tokenizer.gguf", "c.safetensors"] {
            fs::write(root.join(name), b"gguf").unwrap();
        }
        fs::create_dir_all(root.join("adapters")).unwrap();
        let config = YueServerLocation {
            bundle_root: root.clone(),
            configured_executable: None,
            host: None,
            port: None,
            options: YueServerOptions { keep_loaded: true, max_batch: Some(2), ..Default::default() },
        }
        .resolve(YueModelFiles {
            backbone: root.join("b.gguf"),
            vae: root.join("v.gguf"),
            vae_decoder: Some(root.join("d.gguf")),
            transcriber: Some(root.join("t.gguf")),
            tokenizer: Some(root.join("audio tokenizer.gguf")),
            adapters: Some(root.join("adapters")),
            companion: root.join("c.safetensors"),
        })
        .unwrap();
        assert_eq!(config.port, DEFAULT_PORT);
        let arguments: Vec<String> = config.arguments().iter().map(|value| value.to_string_lossy().into_owned()).collect();
        let flag = |name: &str| arguments.iter().position(|value| value == name).unwrap();
        assert!(arguments[flag("--model") + 1].ends_with("b.gguf"));
        assert!(arguments[flag("--vae") + 1].ends_with("v.gguf"));
        assert!(arguments[flag("--vae-decoder") + 1].ends_with("d.gguf"));
        assert!(arguments[flag("--transcriber") + 1].ends_with("t.gguf"));
        assert_eq!(config.models.tokenizer, Some(fs::canonicalize(root.join("audio tokenizer.gguf")).unwrap()));
        assert!(arguments[flag("--tokenizer") + 1].ends_with("audio tokenizer.gguf"));
        assert!(arguments[flag("--adapters") + 1].ends_with("adapters"));
        assert!(arguments[flag("--companion") + 1].ends_with("c.safetensors"));
        assert_eq!(arguments[flag("--port") + 1], DEFAULT_PORT.to_string());
        assert!(arguments.contains(&"--keep-loaded".to_string()));
        assert_eq!(arguments[flag("--max-batch") + 1], "2");
        assert!(!arguments.iter().any(|value| value.starts_with(r"\\?\")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_cuda_backend_comes_from_its_folder_or_a_developer_build() {
        let root = fresh_directory("cuda-backend");
        fs::write(root.join(EXECUTABLE), b"test").unwrap();
        let config = |folder| YueServerLaunchConfig {
            executable: root.join(EXECUTABLE),
            models: YueModelFiles { backbone: root.join("b.gguf"), vae: root.join("v.gguf"), vae_decoder: None, transcriber: None, tokenizer: None, adapters: None, companion: root.join("c.safetensors") },
            host: DEFAULT_HOST.into(),
            port: DEFAULT_PORT,
            options: YueServerOptions { cuda_folder: folder, ..Default::default() },
        };
        assert_eq!(config(None).cuda_backend().unwrap(), None);
        // A release without the folder is broken, never quietly off CUDA.
        assert!(config(Some("cuda12")).cuda_backend().is_err());
        fs::create_dir_all(root.join("cuda12")).unwrap();
        fs::write(root.join("cuda12").join("ggml-cuda.dll"), b"x").unwrap();
        assert_eq!(config(Some("cuda12")).cuda_backend().unwrap(), Some(root.join("cuda12").join("ggml-cuda.dll")));
        // A developer build: the one backend beside the executable.
        fs::write(root.join("ggml-cuda.dll"), b"x").unwrap();
        assert_eq!(config(Some("cuda13")).cuda_backend().unwrap(), None);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn options_become_the_documented_flags() {
        let arguments = YueServerOptions {
            backend: ComputeBackend::Vulkan,
            device: None,
            cuda_visible_device: None,
            vulkan_submit_limit: None,
            keep_loaded: true,
            max_batch: Some(2),
            max_seq: Some(8192),
            vae_core: Some(256),
            vae_halo: Some(16),
            nar_chunk: Some(2560),
            nar_halo: Some(750),
            disable_flash_attention: true,
            clamp_fp16: true,
            kv_q8: true,
            cuda_folder: None,
            hip_device: None,
            extra_args: String::new(),
        }
        .arguments();
        assert_eq!(
            arguments,
            vec![
                "--keep-loaded", "--max-batch", "2", "--max-seq", "8192", "--vae-core", "256", "--vae-halo", "16", "--nar-chunk", "2560",
                "--nar-halo", "750", "--no-fa", "--clamp-fp16", "--kv-q8"
            ]
        );
        assert!(YueServerOptions::default().arguments().is_empty());

        // A line of extra arguments arrives last, split the way a shell would
        // - a quoted value stays one argument - and can therefore also
        // override a flag the studio set above it.
        let extra = YueServerOptions { keep_loaded: true, extra_args: "--clown-mode --prompt \"a long value\"".into(), ..Default::default() }.arguments();
        assert_eq!(extra, vec!["--keep-loaded", "--clown-mode", "--prompt", "a long value"]);
    }

    #[test]
    fn gpu_launch_uses_vulkan_argument_or_cuda_environment_for_each_start() {
        let mut config = YueServerLaunchConfig {
            executable: EXECUTABLE.into(),
            models: YueModelFiles { backbone: "b.gguf".into(), vae: "v.gguf".into(), vae_decoder: None, transcriber: None, tokenizer: None, adapters: None, companion: "c.safetensors".into() },
            host: DEFAULT_HOST.into(),
            port: DEFAULT_PORT,
            options: YueServerOptions {
                backend: ComputeBackend::Vulkan,
                device: Some("Vulkan2".into()),
                extra_args: "--example value\\".into(),
                ..Default::default()
            },
        };
        assert!(config.arguments().ends_with(&["--example".into(), "value".into(), "--device".into(), "Vulkan2".into()]));
        let mut command = Command::new(EXECUTABLE);
        config.apply_launch_device(&mut command, None);
        assert_eq!(command.get_args().collect::<Vec<_>>(), ["--device", "Vulkan2"].map(std::ffi::OsStr::new));
        assert_eq!(command.get_envs().count(), 0);

        for limit in [1, 8] {
            config.options.vulkan_submit_limit = Some(limit);
            let value = limit.to_string();
            let mut command = Command::new(EXECUTABLE);
            config.apply_launch_device(&mut command, None);
            assert_eq!(
                command.get_envs().next(),
                Some((std::ffi::OsStr::new(VULKAN_SUBMIT_LIMIT_ENV), Some(std::ffi::OsStr::new(&value))))
            );
            for inherited in ["42", ""] {
                let mut command = Command::new(EXECUTABLE);
                config.apply_launch_device(&mut command, Some(std::ffi::OsStr::new(inherited)));
                assert_eq!(command.get_envs().count(), 0);
            }
        }

        config.options.backend = ComputeBackend::Auto;
        let mut command = Command::new(EXECUTABLE);
        config.apply_launch_device(&mut command, None);
        assert!(command.get_envs().any(|(key, _)| key == VULKAN_SUBMIT_LIMIT_ENV));

        config.options.backend = ComputeBackend::Cuda;
        config.options.device = None;
        for uuid in ["GPU-00000000-0000-0000-0000-000000000001", "GPU-00000000-0000-0000-0000-000000000002"] {
            config.options.cuda_visible_device = Some(uuid.into());
            let mut command = Command::new(EXECUTABLE);
            config.apply_launch_device(&mut command, None);
            assert_eq!(command.get_envs().count(), 2);
            assert_eq!(command.get_args().collect::<Vec<_>>(), ["--device", "CUDA0"].map(std::ffi::OsStr::new));
            assert!(command.get_envs().any(|(key, value)| key == "CUDA_VISIBLE_DEVICES" && value == Some(std::ffi::OsStr::new(uuid))));
            assert!(command.get_envs().any(|(key, value)| key == "CUDA_DEVICE_ORDER" && value == Some(std::ffi::OsStr::new("PCI_BUS_ID"))));
        }
    }

    #[test]
    fn every_hip_process_drops_inherited_device_variables_and_shows_only_the_matched_ordinal() {
        let mut command = Command::new(EXECUTABLE);
        apply_hip_devices(&mut command, None);
        let removed: Vec<_> = command.get_envs().filter(|(_, value)| value.is_none()).map(|(key, _)| key.to_owned()).collect();
        assert_eq!(removed.len(), HIP_DEVICE_VARIABLES.len());
        for variable in ["HIP_VISIBLE_DEVICES", "ROCR_VISIBLE_DEVICES", "CUDA_VISIBLE_DEVICES", "GPU_DEVICE_ORDINAL", "HSA_OVERRIDE_GFX_VERSION", "GGML_CUDA_DEVICES"] {
            assert!(removed.iter().any(|key| key == variable), "{variable} is not removed");
        }
        let mut command = Command::new(EXECUTABLE);
        apply_hip_devices(&mut command, Some(1));
        assert_eq!(command.get_envs().filter(|(_, value)| value.is_some()).collect::<Vec<_>>(),
            [(std::ffi::OsStr::new("HIP_VISIBLE_DEVICES"), Some(std::ffi::OsStr::new("1")))]);
        assert!(command.get_envs().any(|(key, value)| key == "GGML_CUDA_DEVICES" && value.is_none()));
    }

    #[test]
    fn a_matched_hip_start_must_list_exactly_the_probed_card() {
        let xtx = HipDevice { ordinal: 1, pci: "0000:03:00.0".into(), name: "AMD Radeon RX 7900 XTX".into(), memory_bytes: 24560 << 20 };
        let start = "[studio] ---- starting yue-server.exe ----\n";
        let one = format!("{start}ggml_cuda_init: found 1 ROCm devices (Total VRAM: 24560 MiB):\n  \
            Device 0: AMD Radeon RX 7900 XTX, gfx1100 (0x1100), VMM: no, Wave Size: 32, VRAM: 24560 MiB\n\
            load_backend: loaded ROCm backend from ggml-hip.dll\n[Load] Self-test on ROCm0: ok (259.6 ms)\n");
        assert_eq!(check_rocm_devices(&one, &xtx), Ok(()));
        // Both cards listed: the HIP_VISIBLE_DEVICES the studio set did not hold.
        let both = format!("{start}ggml_cuda_init: found 2 ROCm devices (Total VRAM: 69271 MiB):\n  \
            Device 0: AMD Radeon(TM) Graphics, gfx1036 (0x1036), VMM: no, Wave Size: 32, VRAM: 44711 MiB\n  \
            Device 1: AMD Radeon RX 7900 XTX, gfx1100 (0x1100), VMM: no, Wave Size: 32, VRAM: 24560 MiB\n");
        assert!(check_rocm_devices(&both, &xtx).unwrap_err().contains("ROCm0: AMD Radeon(TM) Graphics, ROCm1: AMD Radeon RX 7900 XTX"));
        // The one device shown is another card.
        let igpu = format!("{start}ggml_cuda_init: found 1 ROCm devices (Total VRAM: 44711 MiB):\n  \
            Device 0: AMD Radeon(TM) Graphics, gfx1036 (0x1036), VMM: no, Wave Size: 32, VRAM: 44711 MiB\n");
        assert!(check_rocm_devices(&igpu, &xtx).unwrap_err().contains("AMD Radeon(TM) Graphics"));
        // Same name, another card's memory.
        assert!(check_rocm_devices(&one, &HipDevice { memory_bytes: 16368 << 20, ..xtx.clone() }).is_err());
        // An integrated card's memory moving a little is still the card.
        let shared = HipDevice { ordinal: 0, pci: "0000:0f:00.0".into(), name: "AMD Radeon(TM) Graphics".into(), memory_bytes: 44749 << 20 };
        assert_eq!(check_rocm_devices(&igpu, &shared), Ok(()));
        // Virtual devices, or no list at all.
        let virtual_devices = format!("{start}ggml_cuda_init: found 1 ROCm devices (Total VRAM: 24560 MiB):\n\
            ggml_cuda_init: emulating 2 virtual device(s) on 1 physical device(s) (GGML_CUDA_DEVICES)\n  \
            Device 0: AMD Radeon RX 7900 XTX, gfx1100 (0x1100), VMM: no, Wave Size: 32, VRAM: 12280 MiB\n  \
            Device 1: AMD Radeon RX 7900 XTX, gfx1100 (0x1100), VMM: no, Wave Size: 32, VRAM: 12280 MiB\n");
        assert!(check_rocm_devices(&virtual_devices, &xtx).unwrap_err().contains("virtual"));
        assert!(check_rocm_devices("[Load] Self-test on Vulkan0: ok\n", &xtx).unwrap_err().contains("no ROCm device list"));
    }

    #[test]
    fn an_extra_argument_line_is_split_like_a_shell_would() {
        assert_eq!(split_extra_args("").unwrap(), Vec::<String>::new());
        assert_eq!(split_extra_args("   \n ").unwrap(), Vec::<String>::new());
        assert_eq!(split_extra_args("--flag value").unwrap(), vec!["--flag", "value"]);
        assert_eq!(split_extra_args("--flag=value --other").unwrap(), vec!["--flag=value", "--other"]);
        assert_eq!(split_extra_args("--prompt 'two words' --n=1").unwrap(), vec!["--prompt", "two words", "--n=1"]);
        assert_eq!(split_extra_args("--prompt \"two words\"").unwrap(), vec!["--prompt", "two words"]);
        assert_eq!(split_extra_args("--prompt two\\ words").unwrap(), vec!["--prompt", "two words"]);
        assert_eq!(split_extra_args("--empty \"\"").unwrap(), vec!["--empty", ""]);
        assert!(split_extra_args("--prompt \"unterminated").is_err());
        assert!(split_extra_args("--prompt 'unterminated").is_err());
    }

    #[test]
    fn a_missing_model_is_refused_before_anything_starts() {
        let root = fresh_directory("missing");
        fs::write(root.join(EXECUTABLE), b"test").unwrap();
        let location = YueServerLocation {
            bundle_root: root.clone(),
            configured_executable: None,
            host: None,
            port: None,
            options: YueServerOptions::default(),
        };
        let mut models = YueModelFiles {
            backbone: root.join("b.gguf"),
            vae: root.join("v.gguf"),
            vae_decoder: None,
            transcriber: None,
            tokenizer: None,
            adapters: None,
            companion: root.join("c.safetensors"),
        };
        assert!(location.clone().resolve(models.clone()).unwrap_err().to_string().contains("backbone"));
        for path in [&models.backbone, &models.vae, &models.companion] {
            fs::write(path, b"test").unwrap();
        }
        let config = location.clone().resolve(models.clone()).unwrap();
        assert!(!config.arguments().iter().any(|arg| arg == "--tokenizer"));
        models.tokenizer = Some(root.join("missing tokenizer.gguf"));
        assert!(location.resolve(models).unwrap_err().to_string().contains("tokenizer"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_non_loopback_listener() {
        assert!(validate_loopback_host("0.0.0.0").is_err());
        assert!(validate_loopback_host("127.0.0.1").is_ok());
    }

    #[test]
    fn a_port_another_program_holds_gives_way_to_a_free_one_with_the_holder_named() {
        let held = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        let wanted = held.local_addr().unwrap().port();
        let (port, note) = choose_port(wanted);
        assert_ne!(port, wanted);
        let note = note.expect("a reason for the other port");
        assert!(note.contains(&format!("port {wanted} is not available")) && note.contains(&format!("listens on {port} instead")), "{note}");
        #[cfg(windows)]
        assert!(note.contains(&format!("PID {}", std::process::id())), "the holder is named: {note}");
        assert!(std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).is_ok(), "the port given is free");
        drop(held);
        assert_eq!(choose_port(wanted), (wanted, None), "a free port is the one wanted");
    }

    #[test]
    fn a_port_in_a_reserved_range_is_found_in_the_listing() {
        let listing = "\nProtocol tcp Port Exclusion Ranges\n\nStart Port    End Port\n----------    --------\n      5357        5357\n     18040       18139\n     50000       50059     *\n\n* - Administered port exclusions.\n";
        assert_eq!(excluded_range_in(listing, 18087), Some((18040, 18139)));
        assert_eq!(excluded_range_in(listing, 50000), Some((50000, 50059)));
        assert_eq!(excluded_range_in(listing, 9000), None);
    }

    #[test]
    fn health_check_is_false_without_a_server() {
        assert!(!health_check("127.0.0.1", 65534, Duration::from_millis(10)));
    }
}
