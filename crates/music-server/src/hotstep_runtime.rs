use anyhow::{Context, Result, ensure};
use std::{
    path::Path,
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

pub(super) async fn start(
    exe: &Path,
    models: &Path,
    props: &str,
    stop: &AtomicBool,
) -> Result<(
    tokio::process::Child,
    reqwest::Client,
    String,
    serde_json::Value,
)> {
    let socket = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    let port = socket.local_addr()?.port();
    drop(socket);
    let mut command = tokio::process::Command::new(exe);
    command
        .arg("--models")
        .arg(models)
        .args(["--host", "127.0.0.1", "--port", &port.to_string()]);
    let plan = crate::cached_engine_gpu().map_err(anyhow::Error::msg)?;
    apply_gpu_plan(command.as_std_mut(), &plan);
    if let Some(directory) = exe.parent() {
        command.current_dir(directory);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        command.as_std_mut().creation_flags(0x0800_0000);
    }
    let mut child = command
        .kill_on_drop(true)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| match music_core::process::blocked_by_app_control(None, Some(&error)) {
            true => anyhow::anyhow!("{}", music_core::process::APP_CONTROL_BLOCKED),
            false => anyhow::Error::new(error).context("Start HOT-Step"),
        })?;
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(30))
        .build()?;
    let url = format!("http://127.0.0.1:{port}");
    let started = tokio::time::Instant::now();
    loop {
        ensure!(!stop.load(Ordering::SeqCst), "Stopped.");
        if let Some(status) = child.try_wait()? {
            if music_core::process::blocked_by_app_control(status.code(), None) {
                anyhow::bail!("HOT-Step exited while starting ({status}): {}", music_core::process::APP_CONTROL_BLOCKED);
            }
            anyhow::bail!("HOT-Step exited while starting ({status}).");
        }
        if let Ok(reply) = http
            .get(format!("{url}{props}"))
            .timeout(Duration::from_secs(1))
            .send()
            .await
        {
            let props = json_response(reply).await?;
            return Ok((child, http, url, props));
        }
        ensure!(
            started.elapsed() < Duration::from_secs(60),
            "HOT-Step did not start within a minute."
        );
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

fn apply_gpu_plan(command: &mut std::process::Command, plan: &crate::EngineOptions) {
    use music_engine::yue_server::{ChildGpu, apply_child_gpu};
    if let Some(card) = &plan.resolved_cuda_gpu {
        apply_child_gpu(command, ChildGpu::Cuda(&card.uuid));
        command.args(["--device", "CUDA0"]);
    } else if let Some(card) = &plan.resolved_vulkan_gpu {
        apply_child_gpu(command, ChildGpu::Vulkan(&format!("Vulkan{}", card.index)));
    } else if plan.backend == music_engine::yue_server::ComputeBackend::Cpu && !cfg!(target_os = "macos") {
        command.args(["--device", "CPU"]);
    }
}

pub(super) async fn json_response(reply: reqwest::Response) -> Result<serde_json::Value> {
    let status = reply.status();
    let value: serde_json::Value = reply.json().await.context("Read HOT-Step response")?;
    ensure!(
        status.is_success(),
        "HOT-Step request failed ({status}): {value}"
    );
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::apply_gpu_plan;
    use crate::{CudaLaunchGpu, EngineOptions, VulkanGpu};
    use std::ffi::OsStr;

    fn args(command: &std::process::Command) -> Vec<String> {
        command.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect()
    }

    fn env<'a>(command: &'a std::process::Command, key: &str) -> Option<&'a OsStr> {
        command.get_envs().find(|(name, _)| *name == OsStr::new(key)).and_then(|(_, value)| value)
    }

    #[test]
    fn hotstep_gets_the_planned_cuda_card_without_any_dev_override() {
        let uuid = "GPU-00000000-0000-0000-0000-000000000002";
        let plan = EngineOptions {
            resolved_cuda_gpu: Some(CudaLaunchGpu {
                uuid: uuid.into(),
                name: "NVIDIA".into(),
                compute: (8, 9),
                driver: 590,
                build: None,
                memory_mib: 8192,
                free_mib: None,
            }),
            ..Default::default()
        };
        let mut command = std::process::Command::new("hotstep");
        apply_gpu_plan(&mut command, &plan);
        assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), Some(OsStr::new(uuid)));
        assert_eq!(env(&command, "CUDA_DEVICE_ORDER"), Some(OsStr::new("PCI_BUS_ID")));
        assert_eq!(args(&command), ["--device", "CUDA0"]);
    }

    #[test]
    fn hotstep_runs_on_the_processor_only_when_that_is_the_choice() {
        use music_engine::yue_server::ComputeBackend;
        let mut command = std::process::Command::new("hotstep");
        apply_gpu_plan(&mut command, &EngineOptions { backend: ComputeBackend::Auto, ..Default::default() });
        assert!(args(&command).is_empty());
        apply_gpu_plan(&mut command, &EngineOptions { backend: ComputeBackend::Cpu, ..Default::default() });
        assert_eq!(args(&command), if cfg!(target_os = "macos") { Vec::<String>::new() } else { vec!["--device".to_owned(), "CPU".to_owned()] });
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
        apply_gpu_plan(&mut command, &plan);
        assert_eq!(args(&command), ["--device", "Vulkan1"]);
        assert_eq!(env(&command, "CUDA_VISIBLE_DEVICES"), None);
    }
}
