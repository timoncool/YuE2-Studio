use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

use anyhow::{Context, Result, bail, ensure};

pub(crate) const ROFORMER_FLAG: &str = "--roformer-worker";

pub fn run_worker() -> Option<Result<()>> {
    let mut args = std::env::args_os().skip(1);
    match args.next()?.to_str()? {
        ROFORMER_FLAG => Some((|| {
            let directory = args.next().context("RoFormer worker needs a working directory")?;
            let directory = Path::new(&directory);
            let cli = args.next().context("RoFormer worker needs the engine executable")?;
            let model = args.next().context("RoFormer worker needs the model path")?;
            ensure!(args.next().is_none(), "Unexpected RoFormer worker argument");
            bind_worker_children()?;
            dub_sep::separate(&directory.join("mix.wav"), &directory.join("stems"), Path::new(&cli), Path::new(&model))
                .map_err(|error| anyhow::anyhow!("Mel-Band RoFormer: {error}"))?;
            Ok(())
        })()),
        crate::engine_hip::DEVICES_FLAG => Some((|| {
            let runtime = args.next().context("The HIP device probe needs the HIP runtime library")?;
            ensure!(args.next().is_none(), "Unexpected HIP device probe argument");
            crate::engine_hip::print_devices(Path::new(&runtime))
        })()),
        _ => None,
    }
}

pub(crate) fn bind_worker_children() -> Result<()> {
    // Killing the studio worker must also kill the CLI that dub-sep spawns.
    #[cfg(windows)]
    ensure!(music_engine::process_group::bind_children_to_this_process(),
        "Could not bind the RoFormer engine to the worker's process job");
    Ok(())
}

pub(crate) fn run(mut command: Command, log: &Path, stop: &dyn Fn() -> bool) -> Result<()> {
    ensure!(!stop(), "Separation cancelled.");
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(std::fs::File::create(log)?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    music_engine::process_group::detach_from_group(&mut command);
    let mut child = music_core::process::spawn_dying_with_parent(command)
        .context("Could not start the Mel-Band RoFormer worker")?;
    music_core::process::adopt(&child);
    let status = loop {
        if let Some(status) = child.try_wait().context("Could not check the Mel-Band RoFormer worker")? {
            break status;
        }
        if stop() {
            #[cfg(unix)]
            {
                unsafe extern "C" {
                    fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
                }
                const SIGKILL: std::ffi::c_int = 9;
                // The worker is the leader of its own process group.
                if unsafe { kill(-(child.id() as std::ffi::c_int), SIGKILL) } != 0 {
                    let error = std::io::Error::last_os_error();
                    if child.try_wait()?.is_none() {
                        return Err(error).context("Could not stop the Mel-Band RoFormer worker group");
                    }
                }
            }
            #[cfg(not(unix))]
            child.kill().context("Could not stop the Mel-Band RoFormer worker")?;
            child.wait().context("Could not wait for the stopped Mel-Band RoFormer worker")?;
            bail!("Separation cancelled.");
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    ensure!(!stop(), "Separation cancelled.");
    if !status.success() {
        let detail = std::fs::read(log).context("Could not read the Mel-Band RoFormer worker log")?;
        let detail = String::from_utf8_lossy(&detail);
        bail!("Mel-Band RoFormer worker failed ({status}): {}", detail.trim());
    }
    Ok(())
}
