//! Recording from the microphone, Speech Studio's recorder (cpal + hound, a mono 16-bit WAV): the person records a voice
//! sample, a sung melody or a take, and the recording becomes a library track every tool takes. The microphone is the
//! person's: the routes refuse the agent.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

type CaptureResult = Result<(), Refusal>;

struct RecState {
    stop_tx: Sender<CaptureResult>,
    finished_rx: Receiver<CaptureResult>,
    finished: Option<CaptureResult>,
    path: std::path::PathBuf,
    since: std::time::Instant,
    room: Arc<AtomicU64>,
}

impl RecState {
    fn wait_for_finish(&mut self, timeout: Duration) -> Option<&CaptureResult> {
        if self.finished.is_none() {
            self.finished = match self.finished_rx.recv_timeout(timeout) {
                Ok(result) => Some(result),
                Err(RecvTimeoutError::Disconnected) => Some(Err(Refusal::save_failed("The microphone recorder exited without finalizing the WAV."))),
                Err(RecvTimeoutError::Timeout) => None,
            };
        }
        self.finished.as_ref()
    }

    fn status(&mut self) -> Status {
        if let Some(Err(error)) = self.wait_for_finish(Duration::ZERO) {
            return Status { error: Some(error.clone()), ..Status::default() };
        }
        Status {
            elapsed: Some(self.since.elapsed()),
            full: self.room.load(Ordering::Relaxed) == 0,
            error: None,
        }
    }
}

/// Why the microphone did not record: a code the window words in the person's language, and the system's own words.
#[derive(Debug, Clone)]
pub struct Refusal {
    pub code: &'static str,
    pub detail: String,
}

impl Refusal {
    fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self { code, detail: detail.into() }
    }

    fn save_failed(detail: impl Into<String>) -> Self {
        Self::new("recording_save_failed", detail)
    }
}

struct Capture {
    writer: hound::WavWriter<std::io::BufWriter<std::fs::File>>,
    room: Arc<AtomicU64>,
    limit_tx: Option<Sender<CaptureResult>>,
    write_error: Option<hound::Error>,
}

impl Capture {
    fn create(
        path: &std::path::Path,
        sample_rate: u32,
        limit: Option<f64>,
        room: Arc<AtomicU64>,
        limit_tx: Sender<CaptureResult>,
    ) -> Result<Self, Refusal> {
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let writer = hound::WavWriter::create(path, spec)
            .map_err(|error| Refusal::new("unavailable", format!("{}: {error}", path.display())))?;
        let capacity = limit.map_or(u64::MAX, |seconds| (seconds.max(0.0) * f64::from(sample_rate)) as u64);
        room.store(capacity, Ordering::Relaxed);
        let limit_tx = if capacity == 0 {
            let _ = limit_tx.send(Ok(()));
            None
        } else {
            Some(limit_tx)
        };
        Ok(Self { writer, room, limit_tx, write_error: None })
    }

    fn write_frames(&mut self, count: usize, samples: impl Iterator<Item = f32>) -> f32 {
        let Some(limit_tx) = self.limit_tx.as_ref() else {
            return 0.0;
        };
        let left = self.room.load(Ordering::Relaxed);
        let fit = left.min(count as u64);
        let mut peak = 0.0f32;
        for sample in samples.take(fit as usize) {
            peak = peak.max(sample.abs());
            if let Err(error) = self.writer.write_sample(wav_sample(sample)) {
                self.write_error = Some(error);
                break;
            }
        }
        if self.write_error.is_none() {
            self.room.store(left - fit, Ordering::Relaxed);
        }
        if left == fit || self.write_error.is_some() {
            let _ = limit_tx.send(Ok(()));
            self.limit_tx = None;
        }
        peak
    }

    fn finalize(self) -> CaptureResult {
        self.writer.finalize().map_err(|error| Refusal::save_failed(format!("Could not finalize the microphone WAV: {error}")))?;
        if let Some(error) = self.write_error {
            return Err(Refusal::save_failed(format!("Could not write the microphone WAV: {error}")));
        }
        Ok(())
    }
}

fn wav_sample(sample: f32) -> i16 {
    (sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16
}

fn report_stream_error(stop_tx: &Sender<CaptureResult>, error: cpal::Error) {
    eprintln!("[ERROR] microphone stream: {error}");
    if !matches!(error.kind(), cpal::ErrorKind::DeviceChanged | cpal::ErrorKind::RealtimeDenied | cpal::ErrorKind::Xrun) {
        let _ = stop_tx.send(Err(Refusal::new("mic_device_lost", format!("The microphone input stopped: {error}"))));
    }
}

fn finish_stream(
    stream: impl Sized,
    stop_rx: Receiver<CaptureResult>,
    capture: &Mutex<Option<Capture>>,
) -> CaptureResult {
    let stopped = stop_rx.recv()
        .map_err(|_| Refusal::save_failed("the microphone stop signal disconnected"))
        .and_then(|result| result);
    drop(stream);
    peak_cell().store(0, Ordering::Relaxed);
    let saved = capture.lock().map_err(|_| Refusal::save_failed("the microphone WAV writer is poisoned"))
        .and_then(|mut capture| capture.take().ok_or_else(|| Refusal::save_failed("the microphone WAV writer is missing")))
        .and_then(Capture::finalize);
    stopped.and(saved)
}

#[derive(Default)]
pub struct Status {
    pub elapsed: Option<Duration>,
    pub full: bool,
    pub error: Option<Refusal>,
}

pub fn status() -> Result<Status, Refusal> {
    let mut guard = recorder().lock().map_err(|_| Refusal::new("unavailable", "the recorder is poisoned"))?;
    Ok(guard.as_mut().map_or_else(Status::default, RecState::status))
}

fn recorder() -> &'static Mutex<Option<RecState>> {
    static R: OnceLock<Mutex<Option<RecState>>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(None))
}

fn peak_cell() -> &'static AtomicU32 {
    static P: OnceLock<AtomicU32> = OnceLock::new();
    P.get_or_init(|| AtomicU32::new(0))
}

/// The loudest sound of the last twentieth of a second, 0..1, for the level meter.
pub fn level() -> f32 {
    f32::from_bits(peak_cell().load(Ordering::Relaxed))
}

#[derive(serde::Serialize)]
pub struct InputDevice {
    id: String,
    name: String,
}

/// The microphones, the system's default first.
pub fn input_devices() -> Vec<InputDevice> {
    use cpal::traits::{DeviceTrait, HostTrait};
    let host = cpal::default_host();
    let inputs = match host.input_devices() {
        Ok(devices) => Some(devices),
        Err(error) => {
            eprintln!("[ERROR] could not enumerate microphone inputs: {error}");
            None
        }
    };
    let mut devices: Vec<InputDevice> = Vec::new();
    for device in host.default_input_device().into_iter().chain(inputs.into_iter().flatten()) {
        let (id, description) = match device.id().and_then(|id| Ok((id, device.description()?))) {
            Ok(info) => info,
            Err(error) => {
                eprintln!("[ERROR] could not identify a microphone input: {error}");
                continue;
            }
        };
        let id = id.to_string();
        if !devices.iter().any(|listed| listed.id == id) {
            devices.push(InputDevice { id, name: description.name().to_string() });
        }
    }
    devices
}

/// Starts recording into a WAV at `path`; `device` is a microphone's ID, none for the system's; `limit` is the
/// longest the take may run, in seconds.
pub fn start(path: &std::path::Path, device: Option<String>, limit: Option<f64>) -> Result<(), Refusal> {
    let mut guard = recorder().lock().map_err(|_| Refusal::new("unavailable", "the recorder is poisoned"))?;
    if let Some(take) = guard.as_mut()
        && !matches!(take.wait_for_finish(Duration::ZERO), Some(Err(_)))
    {
        return Err(Refusal::new("busy", "The microphone is already recording."));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| Refusal::new("unavailable", format!("{}: {e}", parent.display())))?;
    }
    let path_buf = path.to_path_buf();
    let thread_path = path_buf.clone();
    let (stop_tx, stop_rx) = std::sync::mpsc::channel::<CaptureResult>();
    let (finished_tx, finished_rx) = std::sync::mpsc::channel();
    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<(), Refusal>>();
    let room = Arc::new(AtomicU64::new(u64::MAX));
    let capture_room = Arc::clone(&room);
    let limit_tx = stop_tx.clone();
    if let Ok(file) = std::env::var("YUE2_STUDIO_MIC_FILE") {
        // a file in the microphone's place, for tests on a machine without one
        let stereo = crate::audio_pcm::decode_stereo(std::path::Path::new(&file)).map_err(|e| Refusal::new("unavailable", format!("{file}: {e:#}")))?;
        let sr = stereo.rate;
        let samples: Vec<f32> = stereo.left.iter().zip(&stereo.right).map(|(l, r)| (l + r) / 2.0).collect();
        let mut capture = Capture::create(&thread_path, sr, limit, capture_room, limit_tx)?;
        std::thread::spawn(move || {
            let step = (sr / 10).max(1) as usize;
            let silence = vec![0.0f32; step];
            let mut at = 0;
            let stop_result = loop {
                let chunk = if at < samples.len() { &samples[at..(at + step).min(samples.len())] } else { &silence[..] };
                at += step;
                let peak = capture.write_frames(chunk.len(), chunk.iter().copied());
                peak_cell().store(peak.min(1.0).to_bits(), Ordering::Relaxed);
                match stop_rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(result) => break result,
                    Err(RecvTimeoutError::Timeout) => (),
                    Err(RecvTimeoutError::Disconnected) => break Err(Refusal::save_failed("the microphone stop signal disconnected")),
                }
            };
            peak_cell().store(0, Ordering::Relaxed);
            let _ = finished_tx.send(capture.finalize().and(stop_result));
        });
        *guard = Some(RecState { stop_tx, finished_rx, finished: None, path: path_buf, since: std::time::Instant::now(), room });
        return Ok(());
    }

    let callback_stop = stop_tx.clone();
    let error_stop = stop_tx.clone();
    std::thread::spawn(move || {
        use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
        let host = cpal::default_host();
        let wanted = device;
        let device = match &wanted {
            Some(id) => id.parse::<cpal::DeviceId>().ok()
                .and_then(|id| host.device_by_id(&id))
                .filter(DeviceTrait::supports_input),
            None => host.default_input_device(),
        };
        let Some(device) = device else {
            let missing = match &wanted {
                Some(id) => Refusal::new("device_gone", format!("The microphone {id} is not connected.")),
                None => Refusal::new("no_device", "No microphone was found on this computer."),
            };
            let _ = ready_tx.send(Err(missing));
            return;
        };
        let supported = match device.default_input_config() {
            Ok(c) => c,
            Err(e) => { let _ = ready_tx.send(Err(Refusal::new("unavailable", format!("The microphone's settings could not be read: {e}")))); return; }
        };
        let fmt = supported.sample_format();
        let ch = (supported.channels() as usize).max(1);
        let sr = supported.sample_rate();
        let config: cpal::StreamConfig = supported.into();
        let capture = match Capture::create(&thread_path, sr, limit, capture_room, limit_tx) {
            Ok(capture) => Arc::new(Mutex::new(Some(capture))),
            Err(error) => {
                let _ = ready_tx.send(Err(error));
                return;
            }
        };
        let emit_every = (sr / 20).max(1) as usize;

        macro_rules! cb {
            ($ty:ty) => {
                cb!($ty, cpal::Sample::to_sample::<f32>)
            };
            ($ty:ty, $to_f:expr) => {{
                let capture = Arc::clone(&capture);
                let stop_tx = callback_stop.clone();
                let mut peak = 0f32;
                let mut frames = 0usize;
                move |data: &[$ty], _: &cpal::InputCallbackInfo| {
                    let Ok(mut state) = capture.lock() else {
                        let _ = stop_tx.send(Err(Refusal::save_failed("the microphone WAV writer is poisoned")));
                        return;
                    };
                    let Some(capture) = state.as_mut() else {
                        return;
                    };
                    let mono = data.chunks_exact(ch)
                        .map(|frame| frame.iter().map(|&sample| $to_f(sample)).sum::<f32>() / ch as f32);
                    peak = peak.max(capture.write_frames(data.len() / ch, mono));
                    frames += data.len() / ch;
                    if frames >= emit_every {
                        peak_cell().store(peak.min(1.0).to_bits(), Ordering::Relaxed);
                        peak = 0.0;
                        frames = 0;
                    }
                }
            }};
        }
        let err_fn = move |error| report_stream_error(&error_stop, error);
        let built = match fmt {
            cpal::SampleFormat::F32 => device.build_input_stream(config, cb!(f32), err_fn, None),
            cpal::SampleFormat::F64 => device.build_input_stream(config, cb!(f64), err_fn, None),
            cpal::SampleFormat::I16 => device.build_input_stream(config, cb!(i16, |s: i16| s as f32 / i16::MAX as f32), err_fn, None),
            cpal::SampleFormat::I24 => device.build_input_stream(config, cb!(cpal::I24), err_fn, None),
            cpal::SampleFormat::I32 => device.build_input_stream(config, cb!(i32), err_fn, None),
            cpal::SampleFormat::U8 => device.build_input_stream(config, cb!(u8), err_fn, None),
            cpal::SampleFormat::U16 => device.build_input_stream(config, cb!(u16, |s: u16| (s as f32 - 32768.0) / 32768.0), err_fn, None),
            other => { let _ = ready_tx.send(Err(Refusal::new("unavailable", format!("The microphone's sample format {other:?} is not supported.")))); return; }
        };
        let stream = match built {
            Ok(s) => s,
            Err(e) => { let _ = ready_tx.send(Err(Refusal::new("in_use", format!("The microphone could not be opened: {e}")))); return; }
        };
        if let Err(e) = stream.play() {
            let _ = ready_tx.send(Err(Refusal::new("in_use", format!("The microphone did not start: {e}"))));
            return;
        }
        let _ = ready_tx.send(Ok(()));
        let _ = finished_tx.send(finish_stream(stream, stop_rx, &capture));
    });

    match ready_rx.recv().map_err(|e| Refusal::new("unavailable", e.to_string()))? {
        Ok(()) => {
            *guard = Some(RecState { stop_tx, finished_rx, finished: None, path: path_buf, since: std::time::Instant::now(), room });
            Ok(())
        }
        Err(e) => Err(e),
    }
}

/// Stops recording: the finished WAV.
pub fn stop() -> Result<std::path::PathBuf, Refusal> {
    let mut guard = recorder().lock().map_err(|_| Refusal::save_failed("the recorder is poisoned"))?;
    let st = guard.as_mut().ok_or_else(|| Refusal::new("not_recording", "The microphone is not recording."))?;
    // The worker may already have closed this channel after reaching the limit.
    let _ = st.stop_tx.send(Ok(()));
    let result = st.wait_for_finish(Duration::from_secs(10))
        .ok_or_else(|| Refusal::save_failed("Timed out waiting for the microphone WAV to finalize."))?
        .clone();
    let path = result.map(|()| st.path.clone());
    *guard = None;
    path
}

/// Below −60 dBFS over the whole take: a microphone the system keeps closed or a muted one writes zeros, not an error.
pub const SILENT_PEAK: f32 = 0.001;

/// The loudest sample of a recorded WAV, 0..1, and its length in seconds.
pub fn measure(path: &std::path::Path) -> Result<(f32, f64), String> {
    let mut r = hound::WavReader::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let spec = r.spec();
    let (mut peak, mut count) = (0f32, 0u64);
    for sample in r.samples::<i16>().filter_map(Result::ok) {
        peak = peak.max((sample as f32 / i16::MAX as f32).abs());
        count += 1;
    }
    Ok((peak, count as f64 / (f64::from(spec.sample_rate) * f64::from(spec.channels.max(1)))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_waits_for_the_wav_header_and_reports_finalize_errors() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("take.wav");
        assert_eq!(stop().unwrap_err().code, "not_recording");
        for channels in [1, 2] {
            let (stop_tx, stop_rx) = std::sync::mpsc::channel();
            let (finished_tx, finished_rx) = std::sync::mpsc::channel();
            let (finalizing_tx, finalizing_rx) = std::sync::mpsc::channel();
            let (resume_tx, resume_rx) = std::sync::mpsc::channel();
            let room = Arc::new(AtomicU64::new(u64::MAX));
            let spec = hound::WavSpec {
                channels,
                sample_rate: 8_000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            };
            let mut writer = hound::WavWriter::create(&path, spec).unwrap();
            writer.write_sample(16_000i16).unwrap();
            let capture = Capture { writer, room: Arc::clone(&room), limit_tx: None, write_error: None };
            *recorder().lock().unwrap() = Some(RecState {
                stop_tx,
                finished_rx,
                finished: None,
                path: path.clone(),
                since: std::time::Instant::now(),
                room,
            });

            let finalizer = std::thread::spawn(move || {
                stop_rx.recv().unwrap().unwrap();
                finalizing_tx.send(()).unwrap();
                resume_rx.recv().unwrap();
                finished_tx.send(capture.finalize()).unwrap();
            });
            let (result_tx, result_rx) = std::sync::mpsc::channel();
            let stopper = std::thread::spawn(move || result_tx.send(stop()).unwrap());

            finalizing_rx.recv_timeout(Duration::from_secs(2)).unwrap();
            let early_result = result_rx.recv_timeout(Duration::from_millis(350));
            resume_tx.send(()).unwrap();
            assert!(matches!(early_result, Err(RecvTimeoutError::Timeout)));
            let result = result_rx.recv_timeout(Duration::from_secs(2)).unwrap();
            stopper.join().unwrap();
            finalizer.join().unwrap();

            if channels == 1 {
                let mut reader = hound::WavReader::open(result.unwrap()).unwrap();
                assert_eq!(reader.duration(), 1);
                assert_eq!(reader.samples::<i16>().next().unwrap().unwrap(), 16_000);
            } else {
                let error = result.unwrap_err();
                assert_eq!(error.code, "recording_save_failed");
                assert_eq!(
                    error.detail,
                    format!("Could not finalize the microphone WAV: {}", hound::Error::UnfinishedSample),
                );
            }
        }
    }

    #[test]
    fn mic_device_loss_finishes_capture_and_surfaces_the_error_in_status() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("take.wav");
        let (stop_tx, stop_rx) = std::sync::mpsc::channel();
        let (finished_tx, finished_rx) = std::sync::mpsc::channel();
        let room = Arc::new(AtomicU64::new(u64::MAX));
        let capture = Capture::create(&path, 8_000, None, Arc::clone(&room), stop_tx.clone()).unwrap();
        let mut take = RecState {
            stop_tx,
            finished_rx,
            finished: None,
            path: path.clone(),
            since: std::time::Instant::now(),
            room,
        };
        assert!(take.status().elapsed.is_some());
        report_stream_error(&take.stop_tx, cpal::ErrorKind::Xrun.into());
        assert!(matches!(stop_rx.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty)));

        let worker = std::thread::spawn(move || {
            finished_tx.send(finish_stream((), stop_rx, &Mutex::new(Some(capture)))).unwrap();
        });
        report_stream_error(&take.stop_tx, cpal::Error::with_message(cpal::ErrorKind::DeviceNotAvailable, "input disconnected"));
        assert!(matches!(take.wait_for_finish(Duration::from_secs(2)), Some(Err(_))));
        worker.join().unwrap();

        let status = take.status();
        assert!(status.elapsed.is_none());
        assert!(!status.full);
        let error = status.error.unwrap();
        assert_eq!(error.code, "mic_device_lost");
        assert!(error.detail.contains("input disconnected"));
        assert!(hound::WavReader::open(path).is_ok());
    }

    #[test]
    fn limit_releases_input_and_leaves_a_finalized_take() {
        struct FakeInput(Sender<()>);

        impl Drop for FakeInput {
            fn drop(&mut self) {
                self.0.send(()).unwrap();
            }
        }

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("take.wav");
        let (stop_tx, stop_rx) = std::sync::mpsc::channel();
        let (closed_tx, closed_rx) = std::sync::mpsc::channel();
        let room = Arc::new(AtomicU64::new(u64::MAX));
        let capture = Capture::create(&path, 8_000, Some(0.0005), Arc::clone(&room), stop_tx).unwrap();
        let capture = Arc::new(Mutex::new(Some(capture)));
        let worker_capture = Arc::clone(&capture);
        let worker = std::thread::spawn(move || finish_stream(FakeInput(closed_tx), stop_rx, &worker_capture));

        {
            let mut state = capture.lock().unwrap();
            let capture = state.as_mut().unwrap();
            capture.write_frames(2, [0.5, -0.5].into_iter());
            assert_eq!(room.load(Ordering::Relaxed), 2);
            assert!(matches!(closed_rx.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty)));
            capture.write_frames(3, [0.25, -0.25, 1.0].into_iter());
        }
        closed_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        worker.join().unwrap().unwrap();
        assert_eq!(room.load(Ordering::Relaxed), 0);
        let mut reader = hound::WavReader::open(path).unwrap();
        let samples = reader.samples::<i16>().collect::<Result<Vec<_>, _>>().unwrap();
        assert_eq!(samples, [16_383, -16_383, 8_191, -8_191]);
    }

    #[test]
    fn wide_integer_input_converts_to_mono_wav_range() {
        use cpal::Sample;

        let i24 = [
            cpal::I24::new(-8_388_608).unwrap(),
            cpal::I24::EQUILIBRIUM,
            cpal::I24::new(8_388_607).unwrap(),
        ];
        let i32 = [i32::MIN, 0, i32::MAX];
        assert_eq!(i24.map(|sample| wav_sample(sample.to_sample::<f32>())), [-32_767, 0, 32_766]);
        assert_eq!(i32.map(|sample| wav_sample(sample.to_sample::<f32>())), [-32_767, 0, 32_767]);
    }
}
