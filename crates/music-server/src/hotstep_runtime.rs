use anyhow::{Context, Result, ensure};
use std::{
    path::Path,
    process::Stdio,
    sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}},
    time::Duration,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum LaunchDevice {
    Planned,
    Classic,
    CpuOnly,
}

pub(super) async fn start(
    exe: &Path,
    models: &Path,
    props: &str,
    stop: &AtomicBool,
) -> Result<(Server, reqwest::Client, String, serde_json::Value)> {
    start_on(exe, models, props, stop, LaunchDevice::Planned).await
}

pub(super) async fn start_on(
    exe: &Path,
    models: &Path,
    props: &str,
    stop: &AtomicBool,
    device: LaunchDevice,
) -> Result<(Server, reqwest::Client, String, serde_json::Value)> {
    let mut command = tokio::process::Command::new(exe);
    command.arg("--models").arg(models);
    start_server(exe, command, "HOT-Step", props, stop, device).await
}

static FLASH_PLUGINS: include_dir::Dir<'static> =
    include_dir::include_dir!("$CARGO_MANIFEST_DIR/assets/hot-flash-plugins");

fn check_flash_plugins(catalog: &serde_json::Value, selected: &[(&str, &str)]) -> Result<()> {
    for &(group, name) in selected {
        let entries = catalog.get(group)
            .and_then(serde_json::Value::as_array)
            .with_context(|| format!("Missing or invalid Flash {group} list"))?;
        ensure!(
            entries.iter().any(|entry| entry.get("name").and_then(serde_json::Value::as_str) == Some(name)),
            "The selected Flash plugin is not available in {group}."
        );
    }
    Ok(())
}

fn selected_flash_plugins(body: &serde_json::Value) -> Result<Vec<(&'static str, &str)>> {
    let mut selected = Vec::new();
    for (field, group) in [("infer_method", "solvers"), ("scheduler", "schedulers")] {
        let Some(value) = body.get(field) else { continue };
        let name = value.as_str().with_context(|| format!("Flash {field} must be a string"))?;
        if !name.is_empty() {
            selected.push((group, name));
        }
    }
    if !selected.is_empty() {
        let catalog = serde_json::from_str(include_str!("../../../app/services/hotFlashPlugins.json"))?;
        check_flash_plugins(&catalog, &selected).context("Check bundled HOT-Step Flash plugins")?;
    }
    Ok(selected)
}

// Keep launch files with the command until the child takes ownership, including
// when startup fails before the props endpoint responds.
pub(super) struct ServerCommand {
    command: tokio::process::Command,
    plugins: Option<tempfile::TempDir>,
}

impl From<tokio::process::Command> for ServerCommand {
    fn from(command: tokio::process::Command) -> Self {
        Self { command, plugins: None }
    }
}

fn flash_plugin_command(exe: &Path, models: &Path, temp_root: &Path) -> Result<ServerCommand> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("hot-step-flash-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    let dir = builder.tempdir_in(std::path::absolute(temp_root)?)?;
    FLASH_PLUGINS.extract(dir.path()).context("Extract bundled HOT-Step Flash plugins")?;
    let mut command = tokio::process::Command::new(exe);
    command.arg("--models").arg(models).arg("--user-plugins").arg(dir.path());
    Ok(ServerCommand { command, plugins: Some(dir) })
}

pub(super) async fn start_flash_with_plugins(
    exe: &Path,
    models: &Path,
    body: &serde_json::Value,
    stop: &AtomicBool,
) -> Result<(Server, reqwest::Client, String, serde_json::Value)> {
    let selected = selected_flash_plugins(body)?;
    if selected.is_empty() {
        return start(exe, models, "/flash/props", stop).await;
    }
    ensure!(!stop.load(Ordering::SeqCst), "Stopped.");
    let command = flash_plugin_command(exe, models, &std::env::temp_dir())?;
    let (server, http, url, props) =
        start_server(exe, command, "HOT-Step", "/flash/props", stop, LaunchDevice::Planned).await?;
    let catalog = tokio::select! {
        response = async {
            let reply = http.get(format!("{url}/plugins")).send().await?;
            json_response(reply).await
        } => response.context("Read HOT-Step Flash runtime plugins")?,
        _ = async {
            while !stop.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        } => anyhow::bail!("Stopped."),
    };
    ensure!(!stop.load(Ordering::SeqCst), "Stopped.");
    check_flash_plugins(&catalog, &selected).context("Check loaded HOT-Step Flash plugins")?;
    Ok((server, http, url, props))
}

pub(super) struct Server {
    child: Option<tokio::process::Child>,
    view: Option<tempfile::TempDir>,
    plugins: Option<tempfile::TempDir>,
    dit_backend: Arc<Mutex<Option<&'static str>>>,
}

impl Server {
    pub(super) fn dit_backend(&self) -> Option<&'static str> {
        *self.dit_backend.lock().expect("DiT backend")
    }

    async fn check_starting(
        &mut self,
        name: &str,
        stop: &AtomicBool,
        stderr: &mut Option<tokio::task::JoinHandle<()>>,
        failure: &Mutex<Option<String>>,
    ) -> Result<()> {
        let child = self.child.as_mut().context("Missing server process")?;
        if stop.load(Ordering::SeqCst) {
            child.kill().await.context("stop and reap the cancelled music server")?;
            anyhow::bail!("Stopped.");
        }
        let Some(status) = child.try_wait()? else {
            return Ok(());
        };
        if music_core::process::blocked_by_app_control(status.code(), None) {
            anyhow::bail!(
                "{name} exited while starting ({status}): {}",
                music_core::process::APP_CONTROL_BLOCKED
            );
        }
        // The child may exit before the pipe reader observes its final
        // line. Do not let an inherited handle keep startup waiting.
        if let Some(mut reader) = stderr.take()
            && tokio::time::timeout(Duration::from_millis(200), &mut reader).await.is_err()
        {
            reader.abort();
        }
        if let Some(reason) = failure.lock().expect("startup failure").as_ref() {
            anyhow::bail!("{name} exited while starting ({status}): {reason}.");
        }
        anyhow::bail!("{name} exited while starting ({status}).");
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        // Windows still locks mapped images after TerminateProcess returns.
        if (self.view.is_some() || self.plugins.is_some())
            && let Some(mut child) = self.child.take()
        {
            let directories = (self.view.take(), self.plugins.take());
            let _ = child.start_kill();
            if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                runtime.spawn(async move {
                    let _ = child.wait().await;
                    drop(directories);
                });
            }
        }
    }
}

// These two stock ggml loaders score variants using CPUID alone. A VM can
// advertise register sets the guest OS does not save. Rust checks XCR0 too.
#[cfg(target_arch = "x86_64")]
fn cpu_view(exe: &Path) -> Result<Option<tempfile::TempDir>> {
    use std::arch::x86_64::__cpuid;
    let no_ymm = !is_x86_feature_detected!("avx") && __cpuid(1).ecx & (1 << 28) != 0;
    let no_zmm = !is_x86_feature_detected!("avx512f")
        && __cpuid(0).eax >= 7
        && __cpuid(7).ebx & (1 << 16) != 0;
    if !no_ymm && !no_zmm {
        return Ok(None);
    }
    let dir = exe.parent().context("Missing server directory")?;
    if !dir
        .join(if cfg!(windows) {
            "ggml-cpu-x64.dll"
        } else {
            "libggml-cpu-x64.so"
        })
        .is_file()
    {
        return Ok(None);
    }
    filtered_modules(dir, exe, no_ymm).map(Some)
}

#[cfg(any(target_arch = "x86_64", test))]
fn filtered_modules(dir: &Path, exe: &Path, no_ymm: bool) -> Result<tempfile::TempDir> {
    let view = tempfile::Builder::new().prefix("cpu-").tempdir_in(dir)?;
    for entry in dir.read_dir()? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let name = entry.file_name();
        let file = name.to_string_lossy().to_ascii_lowercase();
        if entry.path() != exe
            && !file.ends_with(".dll")
            && !file.ends_with(".so")
            && !file
                .split_once(".so.")
                .is_some_and(|(_, suffix)| suffix.bytes().all(|b| b.is_ascii_digit() || b == b'.'))
        {
            continue;
        }
        if let Some((_, variant)) = file.split_once("ggml-cpu-") {
            match variant.split('.').next() {
                Some("x64" | "sse42") => {}
                Some("sandybridge" | "haswell" | "alderlake") if !no_ymm => {}
                _ => continue,
            }
        }
        let dest = view.path().join(name);
        if std::fs::hard_link(entry.path(), &dest).is_err() {
            std::fs::copy(entry.path(), dest)?;
        }
    }
    Ok(view)
}

// Never forward raw server output: it can contain lyrics, model paths and prompts.
// A loaded CUDA DLL alone does not identify the device that ran a stage.
fn compute_stage(line: &str) -> Option<(&str, &str)> {
    let (stage, rest) = line.strip_prefix("[Load] ")?.split_once(" backend: ")?;
    if !matches!(stage, "LM" | "DiT" | "AudioDecoder" | "VAE") {
        return None;
    }
    let device = rest.split_ascii_whitespace().next()?;
    is_backend_name(device).then_some((stage, device))
}

fn is_backend_name(device: &str) -> bool {
    let indexed = ["CUDA", "Vulkan", "Metal", "MTL", "ROCm"].iter().any(|prefix| {
        device.strip_prefix(prefix).is_some_and(|id| {
            !id.is_empty() && id.len() <= 3 && id.bytes().all(|b| b.is_ascii_digit())
        })
    });
    indexed || matches!(device, "CPU" | "Metal")
}

fn startup_failure(line: &str) -> Option<String> {
    let rest = line.strip_prefix("[Load] FATAL: GGML_BACKEND=")?;
    let (device, _available) = rest.split_once(" not found. Available:")?;
    is_backend_name(device).then(|| format!("the requested backend {device} is not available in this HOT-Step runtime"))
}

fn dit_backend(stage: &str, device: &str) -> Option<&'static str> {
    if stage != "DiT" {
        return None;
    }
    match device.trim_end_matches(|c: char| c.is_ascii_digit()) {
        "CPU" => Some("cpu"),
        "CUDA" => Some("cuda"),
        "Vulkan" => Some("vulkan"),
        "Metal" | "MTL" => Some("metal"),
        "ROCm" => Some("rocm"),
        _ => None,
    }
}

async fn log_compute_stages(
    mut stderr: impl tokio::io::AsyncRead + Unpin,
    name: String,
    observed: Arc<Mutex<Option<&'static str>>>,
    failure: Arc<Mutex<Option<String>>>,
) {
    use tokio::io::AsyncReadExt;
    let mut chunk = [0u8; 4096];
    let mut line = Vec::with_capacity(256);
    let mut truncated = false;
    let inspect = |line: &[u8]| {
        let Ok(text) = std::str::from_utf8(line) else { return };
        let text = text.trim_end_matches('\r');
        if let Some((stage, device)) = compute_stage(text) {
            if let Some(backend) = dit_backend(stage, device) {
                *observed.lock().expect("DiT backend") = Some(backend);
            }
            eprintln!("[{name}] [Load] {stage} backend: {device}");
        } else if let Some(reason) = startup_failure(text) {
            failure.lock().expect("startup failure").get_or_insert(reason);
        }
    };
    while let Ok(n) = stderr.read(&mut chunk).await {
        if n == 0 {
            if !truncated {
                inspect(&line);
            }
            break;
        }
        for &b in &chunk[..n] {
            if b == b'\n' {
                if !truncated {
                    inspect(&line);
                }
                line.clear();
                truncated = false;
            } else if line.len() < 256 {
                line.push(b);
            } else {
                truncated = true;
            }
        }
    }
}

#[test]
fn logs_only_known_compute_stages_and_devices() {
    assert_eq!(compute_stage("[Load] DiT backend: CUDA0 (CPU threads: 16)"), Some(("DiT", "CUDA0")));
    assert_eq!(compute_stage("[Load] AudioDecoder backend: Vulkan1 (shared)"), Some(("AudioDecoder", "Vulkan1")));
    assert_eq!(compute_stage("[Load] LM backend: CPU\r"), Some(("LM", "CPU")));
    for line in ["load_backend: loaded CUDA backend from model", "[Load] private backend: CPU",
                 "[Load] DiT backend: CUDA0/path", "[Load] LM backend: CUDA"] {
        assert!(compute_stage(line).is_none());
    }
}

#[test]
fn only_a_dit_stage_proves_the_backend_used_for_music() {
    let observed = |line| compute_stage(line).and_then(|(stage, device)| dit_backend(stage, device));
    assert_eq!(observed("[Load] DiT backend: CPU (CPU threads: 16)"), Some("cpu"));
    assert_eq!(observed("[Load] DiT backend: CUDA0"), Some("cuda"));
    assert_eq!(observed("[Load] DiT backend: MTL0"), Some("metal"));
    assert_eq!(observed("[Load] LM backend: CUDA0"), None);
    assert_eq!(observed("[Load] Startup backend: CUDA0"), None);
    assert_eq!(observed("load_backend: loaded CUDA backend from <path>"), None);
}

/// Both servers accept an ephemeral loopback address, but have different
/// model layouts and HTTP protocols. Never accept process arguments from a recipe.
pub(super) async fn start_server(
    exe: &Path,
    command: impl Into<ServerCommand>,
    name: &str,
    props: &str,
    stop: &AtomicBool,
    device: LaunchDevice,
) -> Result<(Server, reqwest::Client, String, serde_json::Value)> {
    // This is the built-in MiniMax Music3 route, not the standalone MiniMax
    // server. Label its startup failures without copying an arbitrary route.
    let name = if name == "HOT-Step" && props == "/mm3/props" { "HOT-Step MiniMax Music3" } else { name };
    start_with_device_and_paths(exe, command.into(), |_, _| Ok(()), name, props, stop, device).await
}

pub(super) async fn start_with_paths(
    exe: &Path,
    command: tokio::process::Command,
    add_paths: impl FnOnce(&mut tokio::process::Command, &Path) -> Result<()>,
    name: &str,
    props: &str,
    stop: &AtomicBool,
) -> Result<(Server, reqwest::Client, String, serde_json::Value)> {
    start_with_device_and_paths(exe, command.into(), add_paths, name, props, stop, LaunchDevice::Planned).await
}

async fn start_with_device_and_paths(
    exe: &Path,
    launch: ServerCommand,
    add_paths: impl FnOnce(&mut tokio::process::Command, &Path) -> Result<()>,
    name: &str,
    props: &str,
    stop: &AtomicBool,
    device: LaunchDevice,
) -> Result<(Server, reqwest::Client, String, serde_json::Value)> {
    let ServerCommand { mut command, plugins } = launch;
    #[cfg(target_arch = "x86_64")]
    let view = cpu_view(exe)?;
    #[cfg(not(target_arch = "x86_64"))]
    let view: Option<tempfile::TempDir> = None;
    let program;
    let exe = if let Some(dir) = &view {
        program = dir
            .path()
            .join(exe.file_name().context("Missing server name")?);
        let mut safe = tokio::process::Command::new(&program);
        safe.args(command.as_std().get_args());
        for (key, value) in command.as_std().get_envs() {
            if let Some(value) = value {
                safe.env(key, value);
            } else {
                safe.env_remove(key);
            }
        }
        command = safe;
        program.as_path()
    } else {
        exe
    };
    // A filtered CPU view changes the working directory by one level.
    add_paths(&mut command, exe.parent().context("Missing server directory")?)?;
    let socket = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    let port = socket.local_addr()?.port();
    command.args(["--host", "127.0.0.1", "--port", &port.to_string()]);
    configure_device(command.as_std_mut(), device, crate::cached_engine_gpu)?;
    ensure!(!stop.load(Ordering::SeqCst), "Stopped.");
    if let Some(root) = crate::studio_data_root() {
        let mut paths = crate::native_music_runtime::runtime_paths(exe, &root);
        if cfg!(windows) || cfg!(target_os = "linux") {
            let var = if cfg!(windows) {
                "PATH"
            } else {
                "LD_LIBRARY_PATH"
            };
            if let Some(inherited) = std::env::var_os(var) {
                paths.extend(std::env::split_paths(&inherited).filter(|p| p.is_absolute()));
            }
            command.env(var, std::env::join_paths(paths)?);
        }
    }
    // Filter the final loader path: the inherited value may contain the
    // AppImage's own ggml and must not be added back after filtering.
    dub_core::proc::outside_appimage(command.as_std_mut());
    if let Some(directory) = exe.parent() {
        command.current_dir(directory);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        command.as_std_mut().creation_flags(0x0800_0000);
    }
    drop(socket);
    let mut child = command
        .kill_on_drop(true)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(
            |error| match music_core::process::blocked_by_app_control(None, Some(&error)) {
                true => anyhow::anyhow!("{}", music_core::process::APP_CONTROL_BLOCKED),
                false => anyhow::Error::new(error).context(format!("Start {name}")),
            },
        )?;
    let dit_backend = Arc::new(Mutex::new(None));
    let failure = Arc::new(Mutex::new(None));
    let mut stderr = child.stderr.take().map(|pipe|
        tokio::spawn(log_compute_stages(pipe, name.to_owned(), dit_backend.clone(), failure.clone())));
    let mut server = Server {
        child: Some(child),
        view,
        plugins,
        dit_backend,
    };
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(30))
        .build()?;
    let url = format!("http://127.0.0.1:{port}");
    let started = tokio::time::Instant::now();
    loop {
        server.check_starting(name, stop, &mut stderr, &failure).await?;
        let reply = http
            .get(format!("{url}{props}"))
            .timeout(Duration::from_secs(1))
            .send()
            .await;
        server.check_starting(name, stop, &mut stderr, &failure).await?;
        if let Ok(reply) = reply {
            let status = reply.status();
            ensure!(status.is_success(), "{name} startup endpoint returned HTTP {status}.");
            let props = reply.json().await;
            server.check_starting(name, stop, &mut stderr, &failure).await?;
            let props = props.context("Read music server startup response")?;
            return Ok((server, http, url, props));
        }
        ensure!(
            started.elapsed() < Duration::from_secs(60),
            "{name} did not start within a minute."
        );
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

#[test]
fn cpu_view_leaves_the_signed_install_intact() {
    let root = tempfile::tempdir().unwrap();
    let files = [
        "ggml-cpu-x64.dll",
        "libggml-cpu-sse42.so",
        "ggml-cuda.dll",
        "ace-server.exe",
        "ggml-cpu-haswell.dll",
        "libggml-cpu-alderlake.so",
        "ggml-cpu-icelake.dll",
        "libggml-cpu-skylakex.so",
        "model.gguf",
        "other.exe",
    ];
    for name in files {
        std::fs::write(root.path().join(name), name).unwrap();
    }
    for (no_ymm, n) in [(true, 4), (false, 6)] {
        let view =
            filtered_modules(root.path(), &root.path().join("ace-server.exe"), no_ymm).unwrap();
        for (index, name) in files.iter().enumerate() {
            assert_eq!(view.path().join(name).is_file(), index < n);
        }
    }
    assert_eq!(root.path().read_dir().unwrap().count(), files.len());
}

pub(super) fn configure_device(
    command: &mut std::process::Command,
    device: LaunchDevice,
    plan: impl FnOnce() -> std::result::Result<crate::EngineOptions, String>,
) -> Result<()> {
    match device {
        LaunchDevice::Planned | LaunchDevice::Classic => {
            let plan = plan().map_err(anyhow::Error::msg)?;
            if device == LaunchDevice::Classic {
                // Classic uses the studio's resolved plan, not a stale
                // inherited request for a card unavailable to that plan.
                command.env_remove("GGML_BACKEND");
            }
            apply_gpu_plan(command, &plan);
            if device == LaunchDevice::Planned
                && plan.resolved_cuda_gpu.as_ref().is_some_and(|card| card.compute < (8, 0))
            {
                // ACE Flash can overflow FP16 before Ampere. An explicit device
                // must target the card exposed as CUDA0 by the UUID mask.
                let mut args = command.get_args();
                while let Some(arg) = args.next() {
                    if arg == "--clamp-fp16"
                        || (arg == "--device" && args.next() != Some(std::ffi::OsStr::new("CUDA0")))
                        || (arg.as_encoded_bytes().starts_with(b"--device=") && arg != "--device=CUDA0")
                    {
                        return Ok(());
                    }
                }
                command.arg("--clamp-fp16");
            }
        }
        LaunchDevice::CpuOnly => {
            command.env("GGML_BACKEND", "CPU");
            // A CPU-only child must not expose any CUDA card, even if its
            // parent has a device UUID or a conflicting backend preference.
            command.env("CUDA_VISIBLE_DEVICES", "-1").env_remove("CUDA_DEVICE_ORDER");
        }
    }
    Ok(())
}

fn apply_gpu_plan(command: &mut std::process::Command, plan: &crate::EngineOptions) {
    use music_engine::yue_server::{ChildGpu, apply_child_gpu};
    if let Some(card) = &plan.resolved_cuda_gpu {
        apply_child_gpu(command, ChildGpu::Cuda(&card.uuid));
        // The UUID mask exposes the selected card as CUDA0 inside ace-server.
        command.env("GGML_BACKEND", "CUDA0");
    } else if let Some(card) = &plan.resolved_vulkan_gpu {
        command.env("GGML_BACKEND", format!("Vulkan{}", card.index));
    } else if let Some(device) = plan.backend.ggml_device() {
        command.env("GGML_BACKEND", device);
    }
}

pub(super) async fn json_response(reply: reqwest::Response) -> Result<serde_json::Value> {
    let status = reply.status();
    let value: serde_json::Value = reply.json().await.context("Read music server response")?;
    ensure!(
        status.is_success(),
        "Music server request failed ({status}): {value}"
    );
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{EngineOptions, VulkanGpu, gpu_plan_fixtures, hardware::CudaBuild};
    use serde_json::json;
    use std::ffi::OsStr;

    #[test]
    fn flash_plugin_selection_is_optional_and_group_specific() {
        for body in [json!({}), json!({"infer_method": "", "scheduler": ""})] {
            assert!(selected_flash_plugins(&body).unwrap().is_empty());
        }
        let solver = json!({"infer_method": "heun", "scheduler": ""});
        let selected = selected_flash_plugins(&solver).unwrap();
        assert_eq!(selected, [("solvers", "heun")]);
        check_flash_plugins(&json!({"solvers": [{"name": "heun"}]}), &selected).unwrap();

        let scheduler = json!({"scheduler": "power"});
        let selected = selected_flash_plugins(&scheduler).unwrap();
        assert_eq!(selected, [("schedulers", "power")]);
        check_flash_plugins(&json!({"schedulers": [{"name": "power"}]}), &selected).unwrap();
    }

    #[test]
    fn flash_plugin_selection_rejects_invalid_types_and_inexact_names() {
        for body in [
            json!({"infer_method": null}),
            json!({"scheduler": false}),
            json!({"infer_method": ["heun"]}),
            json!({"scheduler": {"name": "power"}}),
            json!({"infer_method": "unknown"}),
            json!({"infer_method": "power"}),
            json!({"scheduler": "heun"}),
            json!({"infer_method": "Heun"}),
            json!({"infer_method": "heun "}),
            json!({"scheduler": " "}),
            json!({"scheduler": "md_ht_scheduler  v5.1"}),
            json!({"infer_method": "heun", "scheduler": "../power.lua"}),
        ] {
            assert!(selected_flash_plugins(&body).is_err(), "{body}");
        }
    }

    #[test]
    fn flash_plugin_runtime_must_report_both_exact_selections() {
        let body = json!({"infer_method": "stork4", "scheduler": "md_ht_scheduler v5.1"});
        let selected = selected_flash_plugins(&body).unwrap();
        let catalog = json!({
            "solvers": [{"name": "heun"}, {"name": "stork4", "params": []}],
            "schedulers": [{"name": "md_ht_scheduler v5.1"}]
        });
        check_flash_plugins(&catalog, &selected).unwrap();
        for invalid in [
            json!([]),
            json!({"solvers": {"name": "stork4"}, "schedulers": catalog["schedulers"]}),
            json!({"solvers": ["stork4"], "schedulers": catalog["schedulers"]}),
            json!({"solvers": [{"name": "heun"}], "schedulers": catalog["schedulers"]}),
            json!({"solvers": catalog["solvers"]}),
            json!({"solvers": catalog["solvers"], "schedulers": [{"name": "md_ht_scheduler v5.1 "}]}),
            json!({"solvers": catalog["schedulers"], "schedulers": catalog["solvers"]}),
        ] {
            assert!(check_flash_plugins(&invalid, &selected).is_err(), "{invalid}");
        }
    }

    #[tokio::test]
    async fn flash_plugin_bundle_keeps_paths_intact_and_is_removed_after_child_exit() {
        let root = tempfile::Builder::new().prefix("Flash plugins ").tempdir().unwrap();
        let models = root.path().join("model files");
        let exe = std::env::current_exe().unwrap();
        let ServerCommand { command, plugins } = flash_plugin_command(&exe, &models, root.path()).unwrap();
        let path = plugins.as_ref().unwrap().path().to_owned();
        assert!(path.is_absolute());
        assert_eq!(
            command.as_std().get_args().collect::<Vec<_>>(),
            [OsStr::new("--models"), models.as_os_str(), OsStr::new("--user-plugins"), path.as_os_str()]
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o077, 0);
        }

        let mut directories = vec![path.clone()];
        let mut lua = Vec::new();
        while let Some(directory) = directories.pop() {
            for entry in directory.read_dir().unwrap() {
                let file = entry.unwrap().path();
                if file.is_dir() {
                    directories.push(file);
                    continue;
                }
                let relative = file.strip_prefix(&path).unwrap();
                let bundled = FLASH_PLUGINS.get_file(relative).unwrap();
                assert_eq!(std::fs::read(&file).unwrap(), bundled.contents());
                if file.extension() == Some(OsStr::new("lua")) {
                    lua.push(file);
                }
            }
        }
        assert_eq!(lua.len(), 32);
        assert!(lua.iter().any(|file| file.ends_with("beta_math.lua")));
        assert!(lua.iter().any(|file| file.ends_with("stork4_constants.lua")));
        assert!(path.join("LICENSE").is_file());

        let child = tokio::process::Command::new(exe)
            .args(["--ignored", "--exact", "hotstep_runtime::tests::hotstep_slow_start_fixture"])
            .env("YUE_TEST_HOTSTEP_SLOW_START", "1")
            .kill_on_drop(true)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn().unwrap();
        let server = Server {
            child: Some(child),
            view: None,
            plugins,
            dit_backend: Arc::new(Mutex::new(None)),
        };
        assert!(path.is_dir());
        drop(server);
        tokio::time::timeout(Duration::from_secs(5), async {
            while path.try_exists().unwrap() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }).await.unwrap();
    }

    fn env<'a>(command: &'a std::process::Command, key: &str) -> Option<&'a OsStr> {
        command
            .get_envs()
            .find(|(name, _)| *name == OsStr::new(key))
            .and_then(|(_, value)| value)
    }

    #[test]
    fn hotstep_gets_the_planned_cuda_card_by_uuid() {
        for (compute, build) in [((6, 1), CudaBuild::Cuda12), ((8, 9), CudaBuild::Cuda13)] {
            let mut command = std::process::Command::new("hotstep");
            configure_device(&mut command, LaunchDevice::Classic, || Ok(gpu_plan_fixtures::cuda(compute, Some(build)))).unwrap();
            assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), Some(OsStr::new(gpu_plan_fixtures::UUID)));
            assert_eq!(env(&command, "CUDA_DEVICE_ORDER"), Some(OsStr::new("PCI_BUS_ID")));
            assert_eq!(env(&command, "GGML_BACKEND"), Some(OsStr::new("CUDA0")));
            assert_eq!(command.get_args().len(), 0);
        }
    }

    #[test]
    fn planned_flash_clamps_only_pre_ampere_cuda() {
        for (compute, clamp) in [
            ((6, 1), true),
            ((7, 0), true),
            ((7, 5), true),
            ((8, 0), false),
            ((8, 9), false),
        ] {
            for args in [
                &["--models", "models"][..],
                &["--device", "CUDA0", "--port", "1234"],
                &["--device=CUDA0"],
            ] {
                let mut command = std::process::Command::new("flash");
                command.args(args);
                configure_device(&mut command, LaunchDevice::Planned, || {
                    Ok(gpu_plan_fixtures::cuda(compute, Some(CudaBuild::Cuda12)))
                }).unwrap();
                let mut expected = args.to_vec();
                if clamp {
                    expected.push("--clamp-fp16");
                }
                assert_eq!(gpu_plan_fixtures::args(&command), expected, "CC {compute:?}");
                assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), Some(OsStr::new(gpu_plan_fixtures::UUID)));
                assert_eq!(env(&command, "CUDA_DEVICE_ORDER"), Some(OsStr::new("PCI_BUS_ID")));
                assert_eq!(env(&command, "GGML_BACKEND"), Some(OsStr::new("CUDA0")));
            }
        }
    }

    #[test]
    fn planned_flash_respects_other_devices_and_existing_clamp() {
        for args in [
            &["--device", "CPU"][..],
            &["--device", "Vulkan1"],
            &["--device", "MTL0"],
            &["--device", "CUDA1"],
            &["--device=CPU"],
            &["--device", "CUDA0", "--clamp-fp16"],
        ] {
            let mut command = std::process::Command::new("flash");
            command.args(args);
            configure_device(&mut command, LaunchDevice::Planned, || {
                Ok(gpu_plan_fixtures::cuda((7, 5), Some(CudaBuild::Cuda13)))
            }).unwrap();
            assert_eq!(gpu_plan_fixtures::args(&command), args);
            assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), Some(OsStr::new(gpu_plan_fixtures::UUID)));
            assert_eq!(env(&command, "GGML_BACKEND"), Some(OsStr::new("CUDA0")));
        }
    }

    #[test]
    fn planned_flash_requires_a_resolved_cuda_card() {
        for plan in [EngineOptions::default(), gpu_plan_fixtures::vulkan()] {
            let mut command = std::process::Command::new("flash");
            command.args(["--device", "CUDA0"]);
            configure_device(&mut command, LaunchDevice::Planned, || Ok(plan)).unwrap();
            assert_eq!(gpu_plan_fixtures::args(&command), ["--device", "CUDA0"]);
            assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), None);
        }
    }

    #[test]
    fn hotstep_runs_on_the_processor_only_when_that_is_the_choice() {
        use music_engine::yue_server::ComputeBackend;
        let mut command = std::process::Command::new("hotstep");
        apply_gpu_plan(
            &mut command,
            &EngineOptions {
                backend: ComputeBackend::Auto,
                ..Default::default()
            },
        );
        assert_eq!(env(&command, "GGML_BACKEND"), None);
        apply_gpu_plan(
            &mut command,
            &EngineOptions {
                backend: ComputeBackend::Cpu,
                ..Default::default()
            },
        );
        assert_eq!(env(&command, "GGML_BACKEND"), Some(OsStr::new("CPU")));
        assert_eq!(command.get_args().len(), 0);
    }

    #[test]
    fn hotstep_gets_the_planned_vulkan_device() {
        let plan = EngineOptions {
            resolved_vulkan_gpu: Some(VulkanGpu {
                index: 1,
                identity: "vulkan:1002:Radeon".into(),
                vendor: 0x1002,
                name: "Radeon".into(),
                memory_bytes: 8 << 30,
                free_memory_bytes: None,
            }),
            ..Default::default()
        };
        let mut command = std::process::Command::new("hotstep");
        configure_device(&mut command, LaunchDevice::Classic, || Ok(plan)).unwrap();
        assert_eq!(env(&command, "GGML_BACKEND"), Some(OsStr::new("Vulkan1")));
        assert_eq!(command.get_args().len(), 0);
        assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), None);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn hotstep_auto_does_not_force_cuda_past_an_inherited_hide_all_mask() {
        use music_engine::yue_server::ComputeBackend::{Auto, Cuda};
        let vulkan = Ok(Vec::new());
        for mask in ["", "-1"] {
            let hidden = crate::visible_cuda_cards(None, Some(OsStr::new(mask)), || panic!("hidden GPU"));
            let select = |backend| crate::resolve_engine_device(backend, None, &hidden, &vulkan, |_, _| panic!("hidden GPU"));
            let mut command = std::process::Command::new("ace-server");
            command.env("CUDA_VISIBLE_DEVICES", mask).env("GGML_BACKEND", "CUDA0");
            configure_device(&mut command, LaunchDevice::Classic, || select(Auto)).unwrap();
            assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), Some(OsStr::new(mask)));
            assert!(command.get_envs().any(|(name, value)| name == "GGML_BACKEND" && value.is_none()));
            let error = configure_device(&mut command, LaunchDevice::Classic, || select(Cuda)).unwrap_err();
            assert!(error.to_string().contains("CUDA_VISIBLE_DEVICES"));
            assert!(!error.to_string().contains("driver"));

            let mut shared = std::process::Command::new("recipe-server");
            shared.env("GGML_BACKEND", "recipe-owned");
            configure_device(&mut shared, LaunchDevice::Planned, || select(Auto)).unwrap();
            assert_eq!(env(&shared, "GGML_BACKEND"), Some(OsStr::new("recipe-owned")));
        }
    }

    #[test]
    #[ignore = "spawned by the HOT-Step startup failure test"]
    fn hotstep_startup_failure_fixture() {
        let backend = std::env::var("YUE_TEST_HOTSTEP_STARTUP_FAILURE").unwrap();
        eprintln!("private prompt should not appear");
        eprintln!("[Load] FATAL: GGML_BACKEND={backend} not found. Available: CPU /private/model");
        eprintln!("[Load] FATAL: GGML_BACKEND=Vulkan1 not found. Available: CPU");
        std::process::exit(23);
    }

    #[test]
    #[ignore = "spawned by the HOT-Step startup cancellation test"]
    fn hotstep_slow_start_fixture() {
        assert!(std::env::var_os("YUE_TEST_HOTSTEP_SLOW_START").is_some());
        std::thread::sleep(Duration::from_secs(30));
    }

    #[tokio::test]
    async fn hotstep_cancel_reaps_a_slow_cpu_child_before_returning() {
        let exe = std::env::current_exe().unwrap();
        let mut command = tokio::process::Command::new(exe);
        command.args(["--ignored", "--exact", "hotstep_runtime::tests::hotstep_slow_start_fixture"])
            .env("YUE_TEST_HOTSTEP_SLOW_START", "1")
            .kill_on_drop(true)
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        configure_device(command.as_std_mut(), LaunchDevice::CpuOnly, || panic!("CPU does not resolve a GPU")).unwrap();
        let mut server = Server {
            child: Some(command.spawn().unwrap()),
            view: None,
            plugins: None,
            dit_backend: Arc::new(Mutex::new(None)),
        };
        let mut stderr = None;
        let failure = Mutex::new(None);
        let stop = AtomicBool::new(false);
        server.check_starting("HOT-Step", &stop, &mut stderr, &failure).await.unwrap();
        assert!(server.child.as_mut().unwrap().try_wait().unwrap().is_none());
        stop.store(true, Ordering::SeqCst);
        let error = server.check_starting("HOT-Step", &stop, &mut stderr, &failure).await.unwrap_err();
        assert_eq!(error.to_string(), "Stopped.");
        assert!(server.child.as_mut().unwrap().try_wait().unwrap().is_some());
    }

    #[tokio::test]
    async fn hotstep_start_returns_the_first_safe_cause_for_a_child_exit() {
        let exe = std::env::current_exe().unwrap();
        let stop = AtomicBool::new(false);
        for (backend, stale, props, engine) in [
            ("CUDA0", "Vulkan2", "/props", "HOT-Step"),
            ("Vulkan2", "CUDA0", "/mm3/props", "HOT-Step MiniMax Music3"),
        ] {
            let mut command = tokio::process::Command::new(&exe);
            command
                // The launcher's following --host and --port arguments are inert
                // filters for this exact-match test harness fixture.
                .args(["--ignored", "--exact", "--nocapture", "--", "hotstep_runtime::tests::hotstep_startup_failure_fixture"])
                .env("YUE_TEST_HOTSTEP_STARTUP_FAILURE", backend);
            let error = start_server(&exe, command, "HOT-Step", props, &stop, LaunchDevice::CpuOnly)
                .await.err().unwrap();
            let detail = format!("{error:#}");
            let expected = format!("requested backend {backend}");
            let expected_phase = format!("{engine} exited while starting");
            assert!(detail.starts_with(expected_phase.as_str()), "{detail}");
            assert!(detail.contains("23") && detail.contains(expected.as_str()), "{detail}");
            for forbidden in [stale, "Vulkan1", "private prompt", "/private/model"] {
                assert!(!detail.contains(forbidden), "{detail}");
            }
        }
    }
}
