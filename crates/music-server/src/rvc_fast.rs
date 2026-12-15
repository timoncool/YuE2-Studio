//! Optional native RVC runtime. Each process owns its backend and keeps
//! the last voice's compiled graphs between requests.

use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Stdio},
    sync::{Mutex, MutexGuard, TryLockError, mpsc},
    time::{Duration, Instant},
};

use anyhow::{Context, Result, anyhow, bail};
use serde::Deserialize;
use serde_json::json;

use crate::rvc_fast_install::RuntimeBackend;

static WORKER: Mutex<Option<Worker>> = Mutex::new(None);
const METAL_DEVICE_UNAVAILABLE: &str = "No Metal/MPS device with a command queue is available.";
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(12);
const CONVERSION_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const CANCELLATION_POLL: Duration = Duration::from_millis(100);

pub struct Request<'a> {
    pub vocal: &'a Path,
    pub voice: (&'a Path, &'a str),
    pub index: Option<(&'a Path, &'a str)>,
    pub semitone_shift: i32,
    pub retrieval_blend: f64,
}

impl Request<'_> {
    fn ipc(&self, output: &Path) -> serde_json::Value {
        let (voice, voice_sha256) = self.voice;
        json!({
            "vocal": self.vocal,
            "voice": voice,
            "index": self.index.map(|(path, _)| path),
            "voice_sha256": voice_sha256,
            "index_sha256": self.index.map(|(_, sha256)| sha256),
            "semitone_shift": self.semitone_shift,
            "retrieval_blend": self.retrieval_blend,
            "output": output,
        })
    }
}

pub fn availability(
    data_root: &Path,
    metal: bool,
    cancelled: &impl Fn() -> bool,
) -> Result<(), String> {
    let (runtime, cache, backend) =
        runtime_paths(data_root, metal).map_err(|error| error.to_string())?;
    let mut worker = lock_worker(&WORKER, cancelled).map_err(|error| error.to_string())?;
    ensure_worker(&mut worker, runtime, &cache, backend)
        .map(|_| ())
        .map_err(|error| format!("{error:#}"))
}

/// Reports installation and an already-running worker without starting one.
pub fn status(data_root: &Path, metal: bool) -> Result<bool, String> {
    let (runtime, _, backend) =
        runtime_paths(data_root, metal).map_err(|error| error.to_string())?;
    let device = device(backend, crate::cached_engine_gpu).map_err(|error| error.to_string())?;
    let Ok(mut slot) = WORKER.try_lock() else {
        return Ok(false);
    };
    let Some(worker) = slot
        .as_mut()
        .filter(|worker| worker.runtime == runtime && worker.device == device)
    else {
        return Ok(false);
    };
    if !worker.device_available {
        return Err(METAL_DEVICE_UNAVAILABLE.into());
    }
    worker
        .child
        .try_wait()
        .map(|exit| exit.is_none())
        .map_err(|error| error.to_string())
}

#[derive(Debug)]
pub(super) struct BackendFailure(String);

impl std::fmt::Display for BackendFailure {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(&self.0)
    }
}
impl std::error::Error for BackendFailure {}

fn from_worker_failure(message: &str) -> anyhow::Error {
    let reason = message.to_ascii_lowercase();
    // Older workers interpret a decimal string in Hz as kHz. Only recognize
    // that exact 1000x diagnostic, not a genuine rate mismatch. The caller
    // only retries in Auto with an already installed alternative backend.
    let diagnostic = reason.split_ascii_whitespace().collect::<Vec<_>>().join(" ");
    let diagnostic = diagnostic.strip_prefix("model error: ").unwrap_or(&diagnostic);
    let legacy_hz_bug = [32000, 40000, 48000].into_iter().any(|hz| {
        diagnostic == format!(
            "unsupported rvc model: checkpoint sample rate {} does not match manifest {hz}", hz * 1000
        )
    });
    if !reason.contains("cancel")
        && !reason.contains("stopped")
        && (legacy_hz_bug || [
            "tensorrt-rtx api failed",
            "engine backend is unavailable",
            "cuda out of memory",
            "cuda runtime error",
        ]
        .iter()
        .any(|diagnostic| reason.contains(diagnostic)))
    {
        BackendFailure(message.to_owned()).into()
    } else {
        anyhow!("Native RVC conversion failed: {message}")
    }
}

#[cfg(test)]
pub fn convert(
    data_root: &Path,
    metal: bool,
    request: &Request<'_>,
    cancelled: &impl Fn() -> bool,
) -> Result<audio_post::Stereo> {
    with_worker(data_root, metal, cancelled, |convert_chunk| convert_chunk(request))
}

pub(super) fn with_worker(
    data_root: &Path,
    metal: bool,
    cancelled: &impl Fn() -> bool,
    take: impl FnOnce(&mut dyn FnMut(&Request<'_>) -> Result<audio_post::Stereo>) -> Result<audio_post::Stereo>,
) -> Result<audio_post::Stereo> {
    anyhow::ensure!(!cancelled(), "Native RVC conversion cancelled.");
    let (runtime, cache, backend) =
        runtime_paths(data_root, metal).map_err(|error| BackendFailure(format!("{error:#}")))?;
    std::fs::create_dir_all(&cache).context("Create native RVC cache")?;
    let mut slot = lock_worker(&WORKER, cancelled)?;
    ensure_worker(&mut slot, runtime, &cache, backend)
        .map_err(|error| BackendFailure(format!("{error:#}")))?;
    convert_take(slot, &cache, cancelled, |worker, ipc| worker.roundtrip(ipc, cancelled), take)
}

fn lock_worker<'a, W>(
    slot: &'a Mutex<Option<W>>,
    cancelled: &impl Fn() -> bool,
) -> Result<MutexGuard<'a, Option<W>>> {
    loop {
        anyhow::ensure!(!cancelled(), "Native RVC conversion cancelled.");
        match slot.try_lock() {
            Ok(guard) => return Ok(guard),
            Err(TryLockError::WouldBlock) => std::thread::sleep(CANCELLATION_POLL),
            Err(TryLockError::Poisoned(_)) => bail!("The native RVC worker is unavailable."),
        }
    }
}

fn convert_take<W>(
    mut slot: MutexGuard<'_, Option<W>>,
    cache: &Path,
    cancelled: &impl Fn() -> bool,
    mut roundtrip: impl FnMut(&mut W, &serde_json::Value) -> Result<Reply>,
    take: impl FnOnce(&mut dyn FnMut(&Request<'_>) -> Result<audio_post::Stereo>) -> Result<audio_post::Stereo>,
) -> Result<audio_post::Stereo> {
    take(&mut |request| {
        anyhow::ensure!(!cancelled(), "Native RVC conversion cancelled.");
        let handoff = tempfile::tempdir_in(cache)?;
        let output = handoff.path().join("output.wav");
        let ipc = request.ipc(&output);
        let worker = slot.as_mut().context("The reserved native RVC worker is unavailable.")?;
        let reply = match roundtrip(worker, &ipc) {
            Ok(reply) => reply,
            Err(error) => {
                *slot = None;
                if cancelled() {
                    return Err(error);
                }
                return Err(BackendFailure(format!("{error:#}")).into());
            }
        };
        if !reply.ok {
            return Err(from_worker_failure(
                reply.error.as_deref().unwrap_or("unknown error"),
            ));
        }
        let audio = crate::audio_pcm::decode_stereo(&output).context("Read native RVC output WAV")?;
        anyhow::ensure!(audio.frames() > 0, "Native RVC returned an empty WAV.");
        Ok(audio)
    })
}

fn runtime_paths(data_root: &Path, metal: bool) -> Result<(PathBuf, PathBuf, RuntimeBackend)> {
    let root = data_root.join("rvc/native");
    let runtime = crate::rvc_fast_install::installed_worker(data_root, metal)
        .map_err(|error| anyhow!(error))?
        .context("Install the native RVC runtime and acoustic models first.")?;
    let variant = runtime
        .directory
        .file_name()
        .context("Worker has no runtime directory")?;
    Ok((
        runtime.directory.canonicalize()?,
        root.canonicalize()?.join("cache-v1").join(variant),
        runtime.backend,
    ))
}

fn device(backend: RuntimeBackend, plan: impl FnOnce() -> Result<crate::EngineOptions, String>) -> Result<Option<String>> {
    if backend == RuntimeBackend::TensorRtRtx {
        let plan = plan().map_err(anyhow::Error::msg)?;
        return Ok(Some(plan.require_cuda()?.uuid.clone()));
    }
    Ok(None)
}

fn ensure_worker<'a>(
    slot: &'a mut Option<Worker>,
    runtime: PathBuf,
    cache: &Path,
    backend: RuntimeBackend,
) -> Result<&'a mut Worker> {
    let device = device(backend, crate::cached_engine_gpu)?;
    if let Some(worker) = slot
        && (worker.runtime != runtime
            || !worker.device_available
            || worker.device != device
            || worker.child.try_wait()?.is_some())
    {
        *slot = None;
    }
    if slot.is_none() {
        *slot = Some(Worker::start(runtime, cache, backend, device)?);
    }
    let worker = slot.as_mut().context("Native RVC worker failed to start")?;
    anyhow::ensure!(worker.device_available, METAL_DEVICE_UNAVAILABLE);
    Ok(worker)
}

#[test]
fn rvc_chunk_ipc_reuses_precomputed_asset_digests() {
    let stage = tempfile::tempdir().unwrap();
    let voice = stage.path().join("voice.pth");
    let index = stage.path().join("retrieval.index");
    let output = stage.path().join("output.wav");
    let first_chunk = stage.path().join("native-vocal-1.wav");
    let second_chunk = stage.path().join("native-vocal-2.wav");
    let voice_sha256 = "a".repeat(64);
    let index_sha256 = "b".repeat(64);
    let request = Request {
        vocal: &first_chunk,
        voice: (&voice, &voice_sha256),
        index: Some((&index, &index_sha256)),
        semitone_shift: 2,
        retrieval_blend: 0.5,
    };
    for vocal in [&first_chunk, &second_chunk] {
        let ipc = Request { vocal, ..request }.ipc(&output);
        assert_eq!(ipc["vocal"], json!(vocal));
        assert_eq!(ipc["voice"], json!(voice));
        assert_eq!(ipc["voice_sha256"], voice_sha256);
        assert_eq!(ipc["index"], json!(index));
        assert_eq!(ipc["index_sha256"], index_sha256);
    }

    let ipc = Request { index: None, ..request }.ipc(&output);
    assert_eq!(ipc["voice_sha256"], voice_sha256);
    assert_eq!(ipc.get("index"), Some(&serde_json::Value::Null));
    assert_eq!(ipc.get("index_sha256"), Some(&serde_json::Value::Null));
}

#[test]
fn rvc_gpu_worker_reads_the_selected_uuid_for_each_new_launch() {
    for uuid in ["GPU-00000000-0000-0000-0000-000000000001", "GPU-00000000-0000-0000-0000-000000000002"] {
        let card = crate::hardware::NvidiaCard { index: 1, uuid: uuid.into(), name: "NVIDIA".into(), memory_gb: 8.0 };
        let gpu = crate::CudaLaunchGpu::resolve(&card, |_, _| Ok(format!("{uuid}, 8.6, 581.29, 8192, 6144"))).unwrap();
        let selected = device(RuntimeBackend::TensorRtRtx, || Ok(crate::EngineOptions { resolved_cuda_gpu: Some(gpu), ..Default::default() })).unwrap();
        assert_eq!(selected.as_deref(), Some(uuid));
    }
    assert_eq!(device(RuntimeBackend::MetalProjections, || panic!("Metal has no CUDA ordinal")).unwrap(), None);
}

#[derive(Deserialize)]
struct Hello {
    protocol: u32,
    backend: String,
    version: String,
    device_available: Option<bool>,
}

#[derive(Deserialize)]
struct Reply {
    ok: bool,
    error: Option<String>,
}

struct Worker {
    runtime: PathBuf,
    device: Option<String>,
    device_available: bool,
    child: Child,
    input: ChildStdin,
    output: mpsc::Receiver<std::io::Result<String>>,
}

impl Worker {
    fn start(runtime: PathBuf, cache: &Path, backend: RuntimeBackend, device: Option<String>) -> Result<Self> {
        #[cfg(windows)]
        let launch_dir = windows_launch_dir(&runtime)?;
        #[cfg(not(windows))]
        let launch_dir = runtime.clone();
        let exe = launch_dir.join(format!("vocal-fast{}", std::env::consts::EXE_SUFFIX));
        let models = runtime
            .parent()
            .context("Native RVC model directory missing")?;
        let mut command = dub_core::proc::host_command(&exe);
        command
            .args([
                std::ffi::OsStr::new("yue2-worker"),
                models.as_os_str(),
                cache.as_os_str(),
            ])
            .current_dir(&launch_dir)
            .env("RUST_LOG", "warn")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        if let Some(uuid) = &device {
            use music_engine::yue_server::{ChildGpu, apply_child_gpu};
            apply_child_gpu(&mut command, ChildGpu::Cuda(uuid));
            command
                .env("NVIDIA_TF32_OVERRIDE", "0")
                .env("VOCAL_TRT_PLAN_CACHE_DIR", cache.join("plans"));
        }
        #[cfg(target_os = "macos")]
        command
            .env_remove("DYLD_LIBRARY_PATH")
            .env_remove("DYLD_FALLBACK_LIBRARY_PATH");
        #[cfg(target_os = "linux")]
        {
            // TensorRT opens its companion libraries at runtime. Prepend their
            // private directory to the host environment, outside AppImage.
            let host_paths = command
                .get_envs()
                .find(|(key, _)| *key == "LD_LIBRARY_PATH")
                .map(|(_, value)| value.map(std::ffi::OsStr::to_os_string))
                .unwrap_or_else(|| std::env::var_os("LD_LIBRARY_PATH"))
                .unwrap_or_default();
            let combined = std::env::join_paths(
                std::iter::once(runtime.clone()).chain(std::env::split_paths(&host_paths)),
            )?;
            command.env("LD_LIBRARY_PATH", combined);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = music_core::process::spawn_dying_with_parent(command)
            .with_context(|| format!("Start native RVC process for {}", backend.protocol_name()))?;
        music_core::process::adopt(&child);
        let stdout = child.stdout.take().expect("worker stdout is piped");
        let input = child.stdin.take().expect("worker stdin is piped");
        let (sender, output) = mpsc::sync_channel(1);
        let mut worker = Self {
            child,
            input,
            output,
            runtime,
            device,
            device_available: true,
        };
        std::thread::Builder::new()
            .name("rvc-worker-output".into())
            .spawn(move || {
                for line in BufReader::new(stdout).lines() {
                    if sender.send(line).is_err() {
                        break;
                    }
                }
            })?;
        let hello = worker
            .receive::<Hello>(HANDSHAKE_TIMEOUT)
            .with_context(|| {
                format!(
                    "Native RVC {} runtime self-test failed",
                    backend.protocol_name()
                )
            })?;
        if hello.protocol != 1
            || hello.backend != backend.protocol_name()
            || hello.version != "0.1.7"
        {
            bail!("The native RVC worker version or backend is incompatible.");
        }
        if backend == RuntimeBackend::MetalProjections {
            worker.device_available = hello.device_available == Some(true);
        }
        Ok(worker)
    }

    fn roundtrip(
        &mut self,
        request: &serde_json::Value,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Reply> {
        anyhow::ensure!(!cancelled(), "Native RVC conversion cancelled.");
        serde_json::to_writer(&mut self.input, request)?;
        self.input.write_all(b"\n")?;
        self.input.flush()?;
        let deadline = Instant::now() + CONVERSION_TIMEOUT;
        loop {
            anyhow::ensure!(!cancelled(), "Native RVC conversion cancelled.");
            let remaining = deadline.saturating_duration_since(Instant::now());
            match self
                .output
                .recv_timeout(remaining.min(CANCELLATION_POLL))
            {
                Ok(line) => return Ok(serde_json::from_str(&line?)?),
                Err(mpsc::RecvTimeoutError::Timeout) if !remaining.is_zero() => {}
                Err(error) => {
                    return Err(error).context("Native RVC worker ended or did not respond");
                }
            }
        }
    }

    fn receive<T: for<'de> Deserialize<'de>>(&self, timeout: Duration) -> Result<T> {
        let line = self.output.recv_timeout(timeout)??;
        Ok(serde_json::from_str(&line)?)
    }
}

#[cfg(windows)]
fn windows_launch_dir(runtime: &Path) -> Result<PathBuf> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    if runtime.to_string_lossy().is_ascii() {
        return Ok(runtime.to_owned());
    }

    // TensorRT's Myelin runtime translates the directory of its loaded DLL
    // through an ANSI codepage. The executable and CWD use the existing short
    // alias while Rust opens acoustic models and audio by their Unicode paths.
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetShortPathNameW(path: *const u16, short: *mut u16, capacity: u32) -> u32;
    }
    let path: Vec<u16> = runtime.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: path is NUL-terminated and this call only requests the length.
    let capacity = unsafe { GetShortPathNameW(path.as_ptr(), std::ptr::null_mut(), 0) };
    if capacity != 0 {
        let mut short = vec![0u16; capacity as usize];
        // SAFETY: short holds capacity code units and path remains valid.
        let length = unsafe { GetShortPathNameW(path.as_ptr(), short.as_mut_ptr(), capacity) };
        if length != 0
            && length < capacity
            && short[..length as usize].iter().all(|unit| *unit < 128)
        {
            return Ok(PathBuf::from(std::ffi::OsString::from_wide(
                &short[..length as usize],
            )));
        }
    }
    bail!(
        "This TensorRT runtime needs an ASCII installation path or a Windows short path. Use audio.cpp or place Studio data in an ASCII path."
    )
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod failure_tests {
    use super::*;

    #[test]
    fn rvc_take_reserves_worker_between_chunks_and_releases_on_every_exit() {
        enum End {
            Success,
            Cancelled,
            WorkerFailure,
        }

        for end in [End::Success, End::Cancelled, End::WorkerFailure] {
            let stage = tempfile::tempdir().unwrap();
            let cache = tempfile::tempdir().unwrap();
            let slot = Mutex::new(Some(0));
            let first_chunk = stage.path().join("native-vocal-1.wav");
            let checked_gap = std::cell::Cell::new(false);
            let source = audio_post::Stereo::new(vec![0.2; 47_137], vec![-0.3; 47_137], 1_000);
            let (result, prior_worker) = std::thread::scope(|scope| {
                let (take_phase, wait_for_phase) = mpsc::channel();
                let (attempted, wait_for_attempt) = mpsc::channel();
                let other_slot = &slot;
                let unrelated = scope.spawn(move || {
                    wait_for_phase.recv().expect("The take did not reach its chunk boundary");
                    let busy = matches!(other_slot.try_lock(), Err(TryLockError::WouldBlock));
                    attempted.send(busy).unwrap();
                    wait_for_phase.recv().expect("The take did not exit normally");
                    other_slot.try_lock().expect("The take did not release its slot").replace(100)
                });
                let cancelled = || matches!(end, End::Cancelled) && checked_gap.get();
                let result = convert_take(
                    lock_worker(&slot, &cancelled).unwrap(),
                    cache.path(),
                    &cancelled,
                    |calls, ipc| {
                        *calls += 1;
                        if *calls == 2 && matches!(end, End::WorkerFailure) {
                            bail!("Fake worker disconnected");
                        }
                        let input = ipc["vocal"].as_str().unwrap();
                        let output = ipc["output"].as_str().unwrap();
                        std::fs::copy(input, output)?;
                        Ok(Reply { ok: true, error: None })
                    },
                    |convert_chunk| crate::rvc_apply::convert_native(
                        Some(source), Path::new("source.wav"), stage.path(), &cancelled,
                        |fraction| {
                            if fraction < 1.0 {
                                assert!(!checked_gap.replace(true));
                                assert!(!first_chunk.exists());
                                take_phase.send(()).unwrap();
                                assert!(wait_for_attempt.recv().unwrap(), "Unrelated work reached the slot between chunks");
                            }
                            Ok(())
                        },
                        |vocal| convert_chunk(&Request {
                            vocal,
                            voice: (Path::new("voice.pth"), "voice-digest"),
                            index: None,
                            semitone_shift: 0,
                            retrieval_blend: 0.0,
                        }),
                    ),
                );
                assert!(checked_gap.get());
                take_phase.send(()).unwrap();
                (result, unrelated.join().unwrap())
            });
            match end {
                End::Success => {
                    assert_eq!(result.unwrap().frames(), 47_137);
                    assert_eq!(prior_worker, Some(2));
                }
                End::Cancelled => {
                    let error = result.unwrap_err();
                    assert!(format!("{error:#}").contains("cancelled"));
                    assert!(!error.is::<BackendFailure>());
                    assert_eq!(prior_worker, Some(1));
                }
                End::WorkerFailure => {
                    let error = result.unwrap_err();
                    assert!(format!("{error:#}").contains("Fake worker disconnected"));
                    assert!(error.is::<BackendFailure>());
                    assert_eq!(prior_worker, None);
                }
            }
            assert_eq!(*slot.lock().unwrap(), Some(100));
            assert_eq!(std::fs::read_dir(stage.path()).unwrap().count(), 0);
            assert_eq!(std::fs::read_dir(cache.path()).unwrap().count(), 0);
        }
    }

    #[test]
    fn legacy_worker_hz_as_khz_is_not_a_bad_voice_checkpoint() {
        for rate in [32000, 40000, 48000] {
            let diagnostic = format!("unsupported RVC model:\ncheckpoint sample rate {} does not match manifest {rate}", rate * 1000);
            assert!(from_worker_failure(&diagnostic).is::<BackendFailure>());
            let message = format!("model error: {diagnostic}");
            assert!(from_worker_failure(&message).is::<BackendFailure>());
            assert!(!from_worker_failure(&format!("cancelled: {message}")).is::<BackendFailure>());
            assert!(!from_worker_failure(&format!("invalid response quoted {diagnostic}")).is::<BackendFailure>());
        }
        for (found, expected) in [(48000, 40000), (40000000, 32000), (40000000, 40000000)] {
            let message = format!("model error: unsupported RVC model: checkpoint sample rate {found} does not match manifest {expected}");
            assert!(!from_worker_failure(&message).is::<BackendFailure>());
        }
        for message in [
            "unable to open voice-40000.pth",
            "unsupported RVC model: checkpoint sample rate 40 does not match manifest 40000",
            "unsupported RVC model: checkpoint sample rate 40k does not match manifest 40000",
        ] {
            assert!(!from_worker_failure(message).is::<BackendFailure>());
        }
    }

    #[test]
    fn retries_backend_errors_and_keeps_input_and_cancellation_errors() {
        assert!(
            from_worker_failure(
                "offline inference: TensorRT-RTX API failed: createExecutionContext"
            )
            .is::<BackendFailure>()
        );
        assert!(!from_worker_failure("failed to decode vocals WAV").is::<BackendFailure>());
        assert!(!from_worker_failure("cancelled after CUDA runtime error").is::<BackendFailure>());
    }
}
