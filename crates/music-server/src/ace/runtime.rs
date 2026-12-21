use super::AceClient;
use anyhow::{bail, Context, Result};
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, TcpListener};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Launch {
    pub executable: PathBuf,
    pub models_root: PathBuf,
    pub adapters_root: Option<PathBuf>,
    pub device: Option<String>,
    pub cuda_backend: Option<PathBuf>,
    pub managed_data_root: Option<PathBuf>,
    pub log_path: PathBuf,
}

#[derive(Default)]
pub struct Runtime {
    running: Mutex<Option<Running>>,
}

struct Running {
    launch: Launch,
    device: Device,
    child: Child,
    client: AceClient,
    lease: Weak<()>,
    reached_ready: bool,
    startup_log: Option<StartupLog>,
}

struct StartupLog {
    writers: LogWriters,
    output: Option<StartupOutput>,
}

// Each writer appends one byte on entry and one on exit. Separate counters
// let us detect both earlier and later writers without locking the log.
struct LogWriters {
    starts: File,
    finishes: File,
    generation: u64,
}

impl LogWriters {
    fn enter(path: &Path) -> Option<Self> {
        let counter = |suffix: &str| {
            let mut name = path.as_os_str().to_owned();
            name.push(suffix);
            let file = OpenOptions::new()
                .create(true)
                .append(true)
                .read(true)
                .open(name)
                .ok()?;
            file.metadata().ok()?.is_file().then_some(file)
        };
        let mut starts = counter(".starts")?;
        let finishes = counter(".finishes");
        // Sample completed writers before registering. Simultaneous entrants
        // cannot both be alone, even if one exits before the other reads.
        let completed = finishes.as_ref().and_then(|file| file.metadata().ok());
        starts.write_all(b"+").ok()?;
        let generation = completed?.len().checked_add(1)?;
        Some(Self { starts, finishes: finishes?, generation })
    }
}

impl Drop for LogWriters {
    fn drop(&mut self) {
        // An unmatched start disables attribution rather than risking a false cause.
        let _ = self.finishes.write_all(b"-");
    }
}

impl StartupLog {
    fn begin(path: &Path, reader: Option<File>) -> Option<Self> {
        let writers = LogWriters::enter(path);
        let output = reader.and_then(StartupOutput::begin);
        Some(Self { writers: writers?, output })
    }

    fn cause(&mut self) -> Option<&'static str> {
        let cause = self.output.as_mut()?.cause()?;
        // Check after reading: another writer may have started during the read.
        (self.writers.starts.metadata().ok()?.len() == self.writers.generation).then_some(cause)
    }
}

struct StartupOutput {
    file: File,
    start: u64,
    boundary: String,
}

impl StartupOutput {
    const SEPARATOR: &'static str = "[ACE-Step] Server startup (unix_ns=";

    fn begin(mut file: File) -> Option<Self> {
        let metadata = file.metadata().ok()?;
        if !metadata.is_file() {
            return None;
        }
        // A launch separator lets us detect truncate-and-regrow without reading prior runs.
        let timestamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?
            .as_nanos();
        let boundary = format!("\n{}{timestamp})\n", Self::SEPARATOR);
        let start = metadata.len();
        file.write_all(boundary.as_bytes()).ok()?;
        Some(Self { file, start, boundary })
    }

    fn cause(&mut self) -> Option<&'static str> {
        const LIMIT: u64 = 64 * 1024;
        let boundary_len = self.boundary.len() as u64;
        let output_start = self.start.checked_add(boundary_len)?;
        let end = self.file.metadata().ok()?.len();
        let size = end.checked_sub(output_start)?.min(LIMIT - boundary_len);
        let offset = end - size;
        self.file.seek(SeekFrom::Start(offset)).ok()?;
        let mut bytes = vec![0; size as usize];
        self.file.read_exact(&mut bytes).ok()?;
        self.file.seek(SeekFrom::Start(self.start)).ok()?;
        let mut boundary = vec![0; self.boundary.len()];
        self.file.read_exact(&mut boundary).ok()?;
        if boundary != self.boundary.as_bytes() {
            return None;
        }
        let mut lines = bytes.split(|&byte| byte == b'\n');
        // Check the entire tail before attributing any interleaved diagnostics.
        if lines.clone().any(|line| line.starts_with(Self::SEPARATOR.as_bytes())) {
            return None;
        }
        if offset > output_start {
            lines.next();
        }
        lines.rev().find_map(|line| {
            let line = String::from_utf8_lossy(line);
            startup_marker(line.trim_end_matches('\r'))
        })
    }
}

fn startup_marker(line: &str) -> Option<&'static str> {
    if line.starts_with("[Server] ERROR: no GGUF models found in ") {
        return Some("No GGUF models found");
    }
    if line.starts_with("[Server] ERROR: no usable pipeline, synth missing:") {
        return Some("Missing synthesis components for the pipeline");
    }
    if line.starts_with("[Server] FATAL: cannot bind ") {
        return Some("Server could not bind its listening socket");
    }
    if line == "[Load] FATAL: no backend available" {
        return Some("No compute backend available");
    }
    if let Some(path) = line.strip_prefix("[Load] FATAL: STUDIO_CUDA_BACKEND=") {
        return path.strip_suffix(" did not load")
            .filter(|path| !path.is_empty())
            .map(|_| "CUDA backend library failed to load");
    }
    if let Some(test) = line.strip_prefix("[Load] FATAL: self-test on ") {
        let (device, failure) = test.split_once(' ')?;
        if device.is_empty() {
            return None;
        }
        if failure == "could not allocate" || failure.starts_with("could not allocate ") {
            return Some("Backend self-test allocation failed");
        }
        if failure.starts_with("failed (status ") {
            return Some("Backend self-test failed");
        }
    }
    if let Some(request) = line.strip_prefix("[Load] FATAL: --device ")
        .or_else(|| line.strip_prefix("--device "))
    {
        let (device, rest) = request.split_once(' ')?;
        if !device.is_empty() && rest.starts_with("not found. Available:") {
            return Some("Requested device not found");
        }
    }
    None
}

impl Running {
    async fn wait_until_ready(mut self) -> Result<Self> {
        let deadline = Instant::now() + Duration::from_secs(180);
        loop {
            self.check_startup_child()?;
            let healthy = self.client.health().await;
            self.check_startup_child()?;
            if healthy {
                // A ready child can still write into another launch's startup tail.
                if let Some(log) = &mut self.startup_log {
                    log.output = None;
                }
                self.reached_ready = true;
                return Ok(self);
            }
            if Instant::now() >= deadline {
                bail!("ACE-Step did not become ready. See {}", self.launch.log_path.display());
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    fn check_startup_child(&mut self) -> Result<()> {
        if let Some(status) = self.child.try_wait()? {
            let stage = if self.reached_ready { "after readiness" } else { "while waiting for readiness" };
            let backend = match &self.device {
                Device::Cuda(_) => " (requested backend: CUDA0)".into(),
                Device::Vulkan { index, .. } => format!(" (requested backend: Vulkan{index})"),
                Device::Default if self.launch.device.as_deref() == Some("CPU") || !cfg!(target_os = "macos") => {
                    " (requested backend: CPU)".into()
                }
                Device::Default => String::new(),
            };
            let mut message = format!("ACE-Step exited {stage}{backend} with {status}.");
            if !self.reached_ready {
                if let Some(cause) = self.startup_log.as_mut().and_then(StartupLog::cause) {
                    message.push_str(&format!(" {cause}."));
                }
            }
            bail!("{message} See {}", self.launch.log_path.display());
        }
        Ok(())
    }

    fn client_for_job(&mut self) -> AceClient {
        let lease = self.lease.upgrade().unwrap_or_else(|| Arc::new(()));
        self.lease = Arc::downgrade(&lease);
        AceClient {
            _lease: Some(lease),
            ..self.client.clone()
        }
    }

    fn idle(&self) -> Result<()> {
        if self.lease.upgrade().is_some() {
            bail!("ACE-Step is busy with an active job");
        }
        Ok(())
    }

    fn stop(&mut self) -> Result<()> {
        if self.child.try_wait()?.is_none() {
            self.child.kill().context("stop ACE-Step")?;
            self.child.wait().context("wait for ACE-Step to stop")?;
        }
        Ok(())
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

impl Runtime {
    /// Hold the returned client until the submitted job finishes or is cancelled.
    /// The client keeps the active process from being stopped or changed.
    pub async fn start(&self, launch: Launch) -> Result<AceClient> {
        self.start_with_device(launch, |launch| {
            if launch.device.as_deref() == Some("CPU") {
                return Ok(Device::Default);
            }
            let plan = crate::cached_engine_gpu().map_err(anyhow::Error::msg)?;
            Ok(Device::from_plan(&plan))
        })
        .await
    }

    async fn start_with_device(
        &self,
        launch: Launch,
        select_device: impl FnOnce(&Launch) -> Result<Device>,
    ) -> Result<AceClient> {
        let mut running = self.running.lock().await;
        let device = select_device(&launch)?;
        if let Some(current) = running.as_mut() {
            if current.child.try_wait()?.is_none() {
                if current.launch == launch && current.device == device {
                    let healthy = current.lease.strong_count() > 0 || current.client.health().await;
                    // Do not implicitly retry a PID lost during this request:
                    // a new launch can fail differently and hide its exit.
                    if let Err(error) = current.check_startup_child() {
                        *running = None;
                        return Err(error);
                    }
                    if healthy {
                        return Ok(current.client_for_job());
                    }
                }
                current.idle()?;
            }
            current.stop()?;
        }
        *running = None;
        let mut process = launch.spawn(device)?.wait_until_ready().await?;
        let client = process.client_for_job();
        *running = Some(process);
        Ok(client)
    }

    pub async fn stop(&self) -> Result<()> {
        let mut running = self.running.lock().await;
        if let Some(current) = running.as_mut() {
            if current.child.try_wait()?.is_none() {
                current.idle()?;
                current.stop()?;
            }
        }
        *running = None;
        Ok(())
    }

    pub async fn health(&self) -> bool {
        let mut running = self.running.lock().await;
        let Some(current) = running.as_mut() else {
            return false;
        };
        let (pid, client) = match current.child.try_wait() {
            Ok(Some(_)) => {
                *running = None;
                return false;
            }
            Ok(None) => (current.child.id(), current.client.clone()),
            Err(_) => return false,
        };
        drop(running);
        let healthy = client.health().await;
        let mut running = self.running.lock().await;
        let Some(current) = running.as_mut().filter(|current| {
            current.child.id() == pid && current.client.base_url() == client.base_url()
        }) else {
            return false;
        };
        match current.child.try_wait() {
            Ok(Some(_)) => {
                *running = None;
                false
            }
            Ok(None) => healthy,
            Err(_) => false,
        }
    }
}

#[derive(PartialEq, Eq)]
enum Device {
    Cuda(String),
    Vulkan {
        index: u32,
        identity: String,
    },
    Default,
}

impl Device {
    fn from_plan(plan: &crate::EngineOptions) -> Self {
        if let Some(card) = &plan.resolved_cuda_gpu {
            Self::Cuda(card.uuid.clone())
        } else if let Some(card) = &plan.resolved_vulkan_gpu {
            Self::Vulkan {
                index: card.index,
                identity: card.identity.clone(),
            }
        } else {
            Self::Default
        }
    }

    /// Returns whether the child uses the CUDA backend library.
    fn apply(&self, command: &mut Command) -> bool {
        use music_engine::yue_server::{ChildGpu, apply_child_gpu};
        match self {
            Self::Cuda(uuid) => {
                apply_child_gpu(command, ChildGpu::Cuda(uuid));
                command.args(["--device", "CUDA0"]);
                return true;
            }
            Self::Vulkan { index, .. } => {
                apply_child_gpu(command, ChildGpu::Vulkan(&format!("Vulkan{index}")));
            }
            Self::Default if !cfg!(target_os = "macos") => {
                command.args(["--device", "CPU"]);
            }
            Self::Default => {}
        }
        false
    }
}

impl Launch {
    fn spawn(self, device: Device) -> Result<Running> {
        let executable = self
            .executable
            .canonicalize()
            .with_context(|| format!("locate the ACE-Step executable {}", self.executable.display()))?;
        let models_root = self
            .models_root
            .canonicalize()
            .context("locate the ACE-Step models")?;
        if !executable.is_file() || !models_root.is_dir() {
            bail!("ACE-Step requires a server executable and a model directory");
        }
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .context("reserve a loopback port for ACE-Step")?
            .local_addr()
            .context("read the ACE-Step loopback port")?
            .port();
        let mut command = Command::new(&executable);
        command
            .current_dir(
                executable
                    .parent()
                    .context("ACE-Step executable has no directory")?,
            )
            .arg("--models")
            .arg(models_root)
            .arg("--host")
            .arg(Ipv4Addr::LOCALHOST.to_string())
            .arg("--port")
            .arg(port.to_string())
            .stdin(Stdio::null());
        if let Some(adapters) = &self.adapters_root {
            let adapters = adapters
                .canonicalize()
                .context("locate the ACE-Step adapters")?;
            if !adapters.is_dir() {
                bail!("the ACE-Step adapter path must name a directory");
            }
            command.arg("--adapters").arg(adapters);
        }
        let use_cuda = if self.device.as_deref() == Some("CPU") {
            command.args(["--device", "CPU"]);
            false
        } else {
            device.apply(&mut command)
        };
        let cuda_backend = if use_cuda {
            self.cuda_backend.as_ref()
                .map(|path| std::fs::canonicalize(path)
                    .with_context(|| format!("locate the ACE-Step CUDA backend {}", path.display())))
                .transpose()?
        } else {
            None
        };
        if let Some(path) = music_core::process::own_libraries_first(&executable) {
            command.env("LD_LIBRARY_PATH", path);
        }
        dub_core::proc::outside_appimage(&mut command);
        if let Some(root) = &self.managed_data_root {
            let mut paths = crate::native_music_runtime::runtime_paths(&executable, root);
            if cfg!(target_os = "linux") {
                command.env("LD_LIBRARY_PATH", std::env::join_paths(paths)?);
            } else if cfg!(windows) {
                let inherited = std::env::var_os("PATH").unwrap_or_default();
                paths.extend(std::env::split_paths(&inherited));
                command.env("PATH", std::env::join_paths(paths)?);
            }
        }
        match cuda_backend {
            Some(path) => {
                command.env("STUDIO_CUDA_BACKEND", path);
            }
            None => {
                command.env_remove("STUDIO_CUDA_BACKEND");
            }
        }
        if let Some(parent) = self
            .log_path
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent)?;
        }
        let startup_log = self.redirect_log(&mut command)?;
        let child = music_core::process::spawn_dying_with_parent(command)
            .with_context(|| format!("start ACE-Step at {}", executable.display()))?;
        music_core::process::adopt(&child);
        Ok(Running {
            launch: self,
            startup_log,
            device,
            child,
            client: AceClient::new(&format!("http://127.0.0.1:{port}")),
            lease: Weak::new(),
            reached_ready: false,
        })
    }

    fn redirect_log(&self, command: &mut Command) -> Result<Option<StartupLog>> {
        // Clone the writer rather than reopening a path that may have rotated.
        let mut options = OpenOptions::new();
        options.create(true).append(true);
        let (log, readable) = match options.read(true).open(&self.log_path) {
            Ok(log) => (log, true),
            Err(_) => {
                let log = options.read(false).open(&self.log_path)
                    .with_context(|| format!("open the ACE-Step log {}", self.log_path.display()))?;
                (log, false)
            }
        };
        command.stdout(Stdio::from(log.try_clone()?));
        let reader = if readable { log.try_clone().ok() } else { None };
        command.stderr(Stdio::from(log));
        Ok(StartupLog::begin(&self.log_path, reader))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::get, Router};

    #[test]
    #[ignore = "subprocess fixture for ACE-Step startup diagnostics"]
    fn ace_early_exit_fixture() {
        assert!(std::env::var_os("YUE_TEST_ACE_EARLY_EXIT").is_some());
        if let Ok(diagnostic) = std::env::var("YUE_TEST_ACE_DIAGNOSTIC") {
            eprintln!("\n{diagnostic}");
        }
        std::process::exit(23);
    }

    #[test]
    fn only_current_pre_ready_child_diagnostics_supply_a_fixed_cause() {
        let folder = tempfile::tempdir().unwrap();
        let launch = Launch {
            executable: std::env::current_exe().unwrap(),
            models_root: folder.path().to_owned(),
            adapters_root: None,
            device: None,
            cuda_backend: None,
            managed_data_root: None,
            log_path: folder.path().join("ace.log"),
        };
        let old = b"[Server] ERROR: no GGUF models found in private-models\n";
        std::fs::write(&launch.log_path, old).unwrap();
        let fatal = "[Server] FATAL: cannot bind 127.0.0.1:1234\n\
                     [Load] FATAL: STUDIO_CUDA_BACKEND=C:/private dir/key.dll did not load\n\
                     private-user-text";
        for (diagnostic, reached_ready, expected) in [
            ("unknown private failure", false, ""),
            ("prompt: [Load] FATAL: no backend available\n[Load] FATAL: self-test on GPU", false, ""),
            (fatal, false, " CUDA backend library failed to load."),
            (fatal, true, ""),
        ] {
            let mut command = Command::new(&launch.executable);
            command
                .args(["--ignored", "--exact", "ace::runtime::tests::ace_early_exit_fixture", "--nocapture"])
                .env("YUE_TEST_ACE_EARLY_EXIT", "1")
                .env("YUE_TEST_ACE_DIAGNOSTIC", diagnostic)
                .stdin(Stdio::null());
            let startup_log = launch.redirect_log(&mut command).unwrap();
            let mut child = command.spawn().unwrap();
            let status = child.wait().unwrap();
            assert_eq!(status.code(), Some(23));
            let mut process = Running {
                launch: launch.clone(),
                device: Device::Cuda("private-id".into()),
                child,
                client: AceClient::new("http://127.0.0.1:1"),
                lease: Weak::new(),
                reached_ready,
                startup_log,
            };
            let stage = if reached_ready { "after readiness" } else { "while waiting for readiness" };
            assert_eq!(
                process.check_startup_child().unwrap_err().to_string(),
                format!("ACE-Step exited {stage} (requested backend: CUDA0) with {status}.{expected} See {}",
                    launch.log_path.display())
            );
        }
        assert!(std::fs::read(&launch.log_path).unwrap().starts_with(old));
    }

    #[test]
    fn startup_markers_distinguish_device_pipeline_and_self_test_errors() {
        for (line, cause) in [
            ("[Server] ERROR: no usable pipeline, synth missing: model", "Missing synthesis components for the pipeline"),
            ("[Server] FATAL: cannot bind localhost", "Server could not bind its listening socket"),
            ("[Load] FATAL: no backend available", "No compute backend available"),
            ("[Load] FATAL: self-test on CUDA0 could not allocate buffer", "Backend self-test allocation failed"),
            ("[Load] FATAL: self-test on Vulkan1 failed (status 1)", "Backend self-test failed"),
            ("--device CUDA0 not found. Available: CPU", "Requested device not found"),
        ] {
            assert_eq!(startup_marker(line), Some(cause));
        }
    }

    #[test]
    fn overlapping_launches_suppress_even_the_last_recognized_cause() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("ace.log");
        let open = || OpenOptions::new().create(true).append(true).read(true).open(&path).unwrap();
        let mut first = StartupLog::begin(&path, Some(open())).unwrap();
        open().write_all(b"[Load] FATAL: no backend available\n").unwrap();
        assert_eq!(first.cause(), Some("No compute backend available"));
        let mut second = StartupLog::begin(&path, Some(open())).unwrap();
        assert_eq!(first.cause(), None);
        open().write_all(b"[Server] FATAL: cannot bind localhost\n").unwrap();
        assert_eq!(first.cause(), None);
        assert_eq!(second.cause(), None);
        open().write_all(&[b'x'; 70 * 1024]).unwrap();
        open().write_all(b"\n[Server] FATAL: cannot bind localhost\n").unwrap();
        drop(second);
        assert_eq!(first.cause(), None);
        drop(first);

        let first = StartupLog::begin(&path, Some(open())).unwrap();
        let mut second = StartupLog::begin(&path, Some(open())).unwrap();
        open().write_all(&[b'x'; 70 * 1024]).unwrap();
        open().write_all(b"\n[Load] FATAL: no backend available\n").unwrap();
        drop(first);
        assert_eq!(second.cause(), None);
        drop(second);

        let mut independent = StartupLog::begin(&path, Some(open())).unwrap();
        open().write_all(b"[Load] FATAL: no backend available\n").unwrap();
        assert_eq!(independent.cause(), Some("No compute backend available"));
    }

    #[test]
    fn writer_without_a_reader_still_invalidates_overlapping_diagnostics() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("ace.log");
        let mut file = OpenOptions::new().create(true).append(true).read(true).open(&path).unwrap();
        let mut first = StartupLog::begin(&path, Some(file.try_clone().unwrap())).unwrap();
        let second = StartupLog::begin(&path, None).unwrap();
        file.write_all(b"[Load] FATAL: no backend available\n").unwrap();
        drop(second);
        assert_eq!(first.cause(), None);
    }

    #[test]
    fn startup_tail_ignores_cut_lines_and_handles_non_utf8_and_truncation() {
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(b"old log\n").unwrap();
        let mut log = StartupOutput::begin(file).unwrap();
        let mut tail = b"[Load] FATAL: no backend available\n".to_vec();
        tail.resize(64 * 1024 - log.boundary.len(), b'x');
        log.file.write_all(b"prompt: ").unwrap();
        log.file.write_all(&tail).unwrap();
        assert_eq!(log.cause(), None);
        log.file.seek(SeekFrom::End(0)).unwrap();
        log.file.write_all(b"\n[Server] ERROR: no GGUF models found in \xff\r\n").unwrap();
        assert_eq!(log.cause(), Some("No GGUF models found"));
        log.file.set_len(0).unwrap();
        assert_eq!(log.cause(), None);
        log.file.rewind().unwrap();
        log.file.write_all(&[b'x'; 256]).unwrap();
        log.file.write_all(b"\n[Load] FATAL: no backend available\n").unwrap();
        assert_eq!(log.cause(), None);
    }

    #[tokio::test]
    async fn ace_early_exit_identifies_only_the_current_stage_and_requested_backend() {
        let exe = std::env::current_exe().unwrap();
        for (device, argument, backend) in [
            (Device::Cuda("private-gpu-id".into()), None, "CUDA0"),
            (Device::Vulkan { index: 2, identity: "private-vulkan-id".into() }, None, "Vulkan2"),
            (Device::Default, Some("CPU"), "CPU"),
        ] {
            let mut child = Command::new(&exe)
                .args(["--ignored", "--exact", "ace::runtime::tests::ace_early_exit_fixture"])
                .env("YUE_TEST_ACE_EARLY_EXIT", "1")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn().unwrap();
            assert_eq!(child.wait().unwrap().code(), Some(23));
            let process = Running {
                launch: Launch {
                    executable: exe.clone(),
                    models_root: PathBuf::from("models"),
                    adapters_root: None,
                    device: argument.map(str::to_owned),
                    cuda_backend: None,
                    managed_data_root: None,
                    log_path: PathBuf::from("ace-server.log"),
                },
                device,
                startup_log: None,
                child,
                client: AceClient::new("http://127.0.0.1:1"),
                lease: Weak::new(),
                reached_ready: false,
            };
            let error = process.wait_until_ready().await.err().unwrap();
            let detail = error.to_string();
            let expected = format!("ACE-Step exited while waiting for readiness (requested backend: {backend})");
            assert!(detail.starts_with(expected.as_str()), "{detail}");
            assert!(detail.contains("23") && detail.contains("ace-server.log"), "{detail}");
            assert!(!detail.contains("private-") && !detail.contains("127.0.0.1"), "{detail}");
        }
    }

    #[test]
    fn ace_start_diagnostics_name_the_missing_program_or_selected_backend() {
        let folder = tempfile::tempdir().unwrap();
        let executable = folder.path().join("ace-server.exe");
        let backend = folder.path().join("ggml-cuda.dll");
        let mut launch = Launch {
            executable: executable.clone(),
            models_root: folder.path().to_owned(),
            adapters_root: None,
            device: None,
            cuda_backend: Some(backend),
            managed_data_root: None,
            // A directory cannot be opened as the append-only log. This
            // prevents any spawn even when the CUDA library is not needed.
            log_path: folder.path().to_owned(),
        };
        let cuda = || Device::Cuda("GPU-fixture".into());
        let error = launch.clone().spawn(cuda()).err().unwrap();
        assert!(error.to_string().contains("locate the ACE-Step executable"));
        assert!(error.to_string().contains("ace-server.exe"));

        std::fs::write(executable, []).unwrap();
        let error = launch.clone().spawn(cuda()).err().unwrap();
        assert!(error.to_string().contains("locate the ACE-Step CUDA backend"));
        assert!(error.to_string().contains("ggml-cuda.dll"));

        launch.device = Some("CPU".into());
        let error = launch.spawn(cuda()).err().unwrap();
        assert!(error.to_string().contains("open the ACE-Step log"));
    }

    #[test]
    fn the_engine_gets_the_planned_card_and_only_cuda_keeps_its_backend_library() {
        use crate::gpu_plan_fixtures::{UUID, args, cuda, env, vulkan};
        use std::ffi::OsStr;
        let mut command = Command::new("ace");
        assert!(Device::from_plan(&cuda((8, 9), None)).apply(&mut command));
        assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), Some(OsStr::new(UUID)));
        assert_eq!(env(&command, "CUDA_DEVICE_ORDER"), Some(OsStr::new("PCI_BUS_ID")));
        assert_eq!(args(&command), ["--device", "CUDA0"]);

        let mut command = Command::new("ace");
        assert!(!Device::from_plan(&vulkan()).apply(&mut command));
        assert_eq!(args(&command), ["--device", "Vulkan1"]);
        assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), None);

        let mut command = Command::new("ace");
        assert!(!Device::Default.apply(&mut command));
        assert_eq!(args(&command), if cfg!(target_os = "macos") { Vec::<String>::new() } else { vec!["--device".to_owned(), "CPU".to_owned()] });
    }

    #[tokio::test]
    async fn same_launch_reuses_process_and_device_or_profile_change_waits_for_job() {
        use crate::gpu_plan_fixtures::cuda;

        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let entered = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new(tokio::sync::Notify::new());
        let pause = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (entered_http, release_http, pause_http) = (entered.clone(), release.clone(), pause.clone());
        let http = tokio::spawn(async move {
            axum::serve(
                listener,
                Router::new().route("/health", get(move || {
                    let (entered, release, pause) = (entered_http.clone(), release_http.clone(), pause_http.clone());
                    async move {
                        if pause.load(std::sync::atomic::Ordering::Relaxed) {
                            entered.notify_one();
                            release.notified().await;
                        }
                        "ok"
                    }
                })),
            )
            .await
            .unwrap();
        });
        #[cfg(windows)]
        let mut fixture = {
            let mut command = Command::new("powershell.exe");
            command.args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"]);
            command
        };
        #[cfg(not(windows))]
        let mut fixture = {
            let mut command = Command::new("sleep");
            command.arg("30");
            command
        };
        let child = fixture.spawn().unwrap();
        let pid = child.id();
        let folder = tempfile::tempdir().unwrap();
        let launch = Launch {
            executable: folder.path().join("missing-ace"),
            models_root: PathBuf::from("original"),
            adapters_root: None,
            device: None,
            cuda_backend: None,
            managed_data_root: None,
            log_path: PathBuf::new(),
        };
        let plan = cuda((8, 9), None);
        let mut other_plan = plan.clone();
        other_plan.resolved_cuda_gpu.as_mut().unwrap().uuid =
            "GPU-00000000-0000-0000-0000-000000000003".into();
        let selected = |_: &Launch| Ok(Device::from_plan(&plan));
        let runtime = Runtime {
            running: Mutex::new(Some(Running {
                launch: launch.clone(),
                device: Device::from_plan(&plan),
                child,
                client: AceClient::new(&format!("http://{address}")),
                lease: Weak::new(),
                reached_ready: true,
                startup_log: None,
            })),
        };
        let first = runtime.start_with_device(launch.clone(), selected).await.unwrap();
        let retry = runtime.start_with_device(launch.clone(), selected).await.unwrap();
        assert_eq!(first.base_url(), retry.base_url());
        let changed = Launch {
            models_root: PathBuf::from("other"),
            ..launch.clone()
        };
        for (launch, plan) in [(changed, &plan), (launch.clone(), &other_plan)] {
            let error = runtime
                .start_with_device(launch, |_| Ok(Device::from_plan(plan)))
                .await
                .err()
                .unwrap();
            assert!(error.to_string().contains("busy"));
        }
        drop(first);
        assert!(runtime
            .stop()
            .await
            .unwrap_err()
            .to_string()
            .contains("busy"));
        assert_eq!(
            runtime.running.lock().await.as_ref().unwrap().child.id(),
            pid
        );
        drop(retry);
        assert!(runtime.health().await);
        pause.store(true, std::sync::atomic::Ordering::Relaxed);
        let (healthy, ()) = tokio::join!(runtime.health(), async {
            tokio::time::timeout(Duration::from_secs(1), entered.notified()).await.unwrap();
            let mut running = runtime.running.lock().await;
            running.as_mut().unwrap().stop().unwrap();
            release.notify_one();
        });
        // Even a successful probe that started before the PID exited is stale.
        assert!(!healthy);
        assert!(runtime.running.lock().await.is_none());

        let child = fixture.spawn().unwrap();
        let pid = sysinfo::Pid::from_u32(child.id());
        *runtime.running.lock().await = Some(Running {
            launch: launch.clone(),
            device: Device::from_plan(&plan),
            child,
            client: AceClient::new(&format!("http://{address}")),
            lease: Weak::new(),
            reached_ready: true,
            startup_log: None,
        });
        let (reuse, ()) = tokio::join!(runtime.start_with_device(launch.clone(), selected), async {
            tokio::time::timeout(Duration::from_secs(1), entered.notified()).await.unwrap();
            // The reuse attempt holds the runtime lock. Terminate only its
            // owned fixture PID, without reaping it on behalf of Child.
            let mut processes = sysinfo::System::new().expect("sysinfo supports this platform");
            processes.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
            assert!(processes.process(pid).unwrap().kill());
            tokio::time::timeout(Duration::from_secs(1), async {
                loop {
                    processes.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
                    if processes.process(pid).is_none_or(|process| {
                        process.status() == sysinfo::ProcessStatus::Zombie
                    }) {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }).await.unwrap();
            release.notify_one();
        });
        let error = reuse.err().unwrap();
        let message = error.to_string();
        assert!(message.contains("ACE-Step exited after readiness (requested backend: CUDA0)"), "{error:#}");
        assert!(!message.contains(crate::gpu_plan_fixtures::UUID));
        assert!(runtime.running.lock().await.is_none());

        let error = runtime
            .start_with_device(launch.clone(), |_| Ok(Device::from_plan(&other_plan)))
            .await
            .err()
            .unwrap();
        assert!(error.to_string().contains("locate the ACE-Step executable"));
        assert!(runtime.running.lock().await.is_none());
        assert!(!runtime.health().await);

        let child = fixture.spawn().unwrap();
        let pid = sysinfo::Pid::from_u32(child.id());
        let pending_cpu = tokio::spawn(Running {
            launch,
            device: Device::Default,
            child,
            client: AceClient::new(&format!("http://{address}")),
            lease: Weak::new(),
            reached_ready: false,
            startup_log: None,
        }.wait_until_ready());
        tokio::time::timeout(Duration::from_secs(1), entered.notified()).await.unwrap();
        assert!(!pending_cpu.is_finished(), "a slow probe must leave the CPU child pending");
        let mut processes = sysinfo::System::new().expect("sysinfo supports this platform");
        processes.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
        assert!(processes.process(pid).is_some(), "the slow CPU child was not alive before cancellation");
        pending_cpu.abort();
        assert!(pending_cpu.await.err().unwrap().is_cancelled());
        processes.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
        assert!(processes.process(pid).is_none(), "cancelled CPU child was not reaped");
        release.notify_one();
        http.abort();
    }
}
