//! Read-only, opt-in analysis of one library recording. Unlike the generation
//! quality gate, this measures the *selected recording*, without engine data,
//! a model, a reference upload, an intermediate render or a database write.
mod score;
mod spectrum;
pub(super) mod training_aac;

use super::{api_error, refuse_trashed, typed_coded_error, ApiError, AppState, LibraryMediaQuery};
use anyhow::{ensure, Context, Result};
use axum::{extract::{Path, Query, State}, http::StatusCode, Json};
use serde_json::Value;
use std::{path::{Path as FsPath, PathBuf}, process::Stdio, sync::LazyLock, time::Duration};
use symphonia::core::{codecs::CodecParameters, formats::TrackType};
use tokio::{io::AsyncReadExt, process::Command, sync::Semaphore, task::spawn_blocking};

static SLOT: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(1));
const MIB: u64 = 1024 * 1024;
type Failure = (StatusCode, Json<ApiError>);

const SCOPE: &str = "sound-tools";

fn package() -> Result<&'static crate::downloads::Asset> {
    let asset = crate::components::asset("analysis-ffmpeg")?;
    let name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    ensure!(asset.marker == name && asset.pick == [name], "Invalid FFmpeg package");
    Ok(asset)
}

pub(super) async fn status(State(state): State<AppState>) -> Result<Json<Value>, Failure> {
    let dl = &state.analysis_downloads;
    let package = package();
    let asset = package.as_ref().ok().copied();
    let check = dl.clone();
    let (free, installed, mixlens) = spawn_blocking(move || {
        let free = check.root().ancestors().find_map(|p| fs2::available_space(p).ok());
        let (mixlens, ffmpeg) = resolve_tools(&check, asset, crate::analysis_tools::resolve);
        (free, ffmpeg.is_ok(), mixlens.is_ok())
    }).await.map_err(failure)?;
    let bytes = match package {
        Ok(asset) => asset.bytes,
        Err(_) if installed => 0, // Local tool available; there is no package to download.
        Err(error) => return Err(failure(error)),
    };
    Ok(Json(serde_json::json!({
        "bytes": bytes, "free": free,
        "installed": installed,
        "mixlens": mixlens,
        "download": dl.active_for(SCOPE).await
    })))
}

pub(super) async fn install(State(state): State<AppState>) -> Result<Json<Value>, Failure> {
    let asset = package().map_err(failure)?;
    let started = state.analysis_downloads.start_verified(SCOPE, vec![asset]).await.map_err(failure)?;
    Ok(Json(serde_json::json!({ "started": started })))
}

pub(super) async fn cancel(State(state): State<AppState>) -> Json<Value> {
    Json(serde_json::json!({ "cancelled": state.analysis_downloads.cancel_for(SCOPE).await }))
}

pub(super) async fn analyze(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<LibraryMediaQuery>,
) -> Result<Json<Value>, Failure> {
    let song = state.library.get_song(&id)
        .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| typed_coded_error(StatusCode::NOT_FOUND, "sound_audio", "Song not found"))?;
    refuse_trashed(&song)?;
    let file = match query.audio_version.as_deref() {
        Some(version) => state.library.media_path_for_version(&song, version),
        None => state.library.media_path_for_song(&song),
    }.filter(|p| p.is_file()).ok_or_else(|| {
        typed_coded_error(StatusCode::NOT_FOUND, "sound_audio", "This recording is unavailable")
    })?;
    let _guard = SLOT.try_acquire().map_err(|_| {
        typed_coded_error(StatusCode::TOO_MANY_REQUESTS, "sound_busy", "Another sound analysis is running")
    })?;
    let _recording = crate::tagging::recording_guard(&id).await;
    let (rate, before) = {
        let input = file.clone();
        spawn_blocking(move || source(&input)).await.map_err(failure)?
            .map_err(|e| typed_coded_error(StatusCode::UNPROCESSABLE_ENTITY, "sound_format", format!("{e:#}")))?
    };
    let dl = state.analysis_downloads.clone();
    let (mixlens, ffmpeg) = spawn_blocking(move || tools(&dl)).await.map_err(failure)?
        .map_err(|e| {
            let code = if e.is::<MissingFfmpeg>() { "sound_ffmpeg" } else { "sound_tools" };
            typed_coded_error(StatusCode::SERVICE_UNAVAILABLE, code, format!("{e:#}"))
        })?;
    let result = tokio::time::timeout(
        Duration::from_secs(600), measure(&file, rate, &mixlens, &ffmpeg),
    ).await.map_err(failure)?.map_err(failure)?;
    let after = tokio::fs::metadata(&file).await.map_err(failure)?;
    if (after.len(), after.modified().ok()) != before {
        return Err(typed_coded_error(StatusCode::CONFLICT, "sound_changed", "Recording changed during analysis"));
    }
    Ok(Json(result))
}

fn failure(error: impl std::fmt::Display) -> Failure {
    typed_coded_error(StatusCode::UNPROCESSABLE_ENTITY, "sound_failed", format!("{error:#}"))
}

type FileStamp = (u64, Option<std::time::SystemTime>);

fn source(file: &FsPath) -> Result<(u32, FileStamp)> {
    // The bench uses ffprobe here. Studio's own probe checks the original
    // stream before aformat could silently upmix a mono recording.
    let before = file.metadata()?;
    let format = super::audio_pcm::open_format(file)?;
    let track = format.default_track(TrackType::Audio).context("No audio track")?;
    let Some(CodecParameters::Audio(params)) = &track.codec_params else {
        anyhow::bail!("Missing stream parameters");
    };
    let rate = params.sample_rate.context("Unknown sample rate")?;
    ensure!(matches!(rate, 44100 | 48000), "Expected 44.1 or 48 kHz, got {rate} Hz");
    let channels = params.channels.as_ref().context("Unknown channel layout")?.count();
    ensure!(channels == 2, "Expected stereo, got {channels} channels");
    if let Some(n) = track.num_frames {
        ensure!(n >= 3 * u64::from(rate), "Need at least 3 seconds");
    }
    Ok((rate, (before.len(), before.modified().ok())))
}

#[derive(Debug)]
struct MissingFfmpeg;

impl std::fmt::Display for MissingFfmpeg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FFmpeg")
    }
}

fn tools(dl: &crate::downloads::Downloader) -> Result<(PathBuf, PathBuf)> {
    let (mixlens, ffmpeg) = resolve_tools(dl, package().ok(), crate::analysis_tools::resolve);
    Ok((mixlens?, ffmpeg?))
}

fn resolve_tools(
    dl: &crate::downloads::Downloader,
    asset: Option<&crate::downloads::Asset>,
    local: impl Fn(&str) -> Result<PathBuf>,
) -> (Result<PathBuf>, Result<PathBuf>) {
    let mixlens = local("mixlens").context("MixLens");
    let ffmpeg = match asset.filter(|asset| dl.is_verified_install(asset)) {
        Some(asset) => Ok(dl.picked_into(asset).join(asset.marker)),
        None => local("ffmpeg").context(MissingFfmpeg),
    };
    (mixlens, ffmpeg)
}

fn command(exe: &FsPath) -> Command {
    let mut cmd = Command::from(dub_core::proc::host_command(exe));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        cmd.as_std_mut().creation_flags(0x0800_0000);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    cmd
}

async fn read_limited(input: impl tokio::io::AsyncRead + Unpin, limit: u64) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    input.take(limit + 1).read_to_end(&mut bytes).await?;
    ensure!(bytes.len() as u64 <= limit, "Analysis output exceeds the supported size");
    Ok(bytes)
}

async fn run(cmd: &mut Command, name: &str, limit: u64) -> Result<Vec<u8>> {
    let mut child = cmd.spawn().with_context(|| format!("Cannot start {name}"))?;
    run_child(&mut child, name, limit).await
}

async fn run_child(child: &mut tokio::process::Child, name: &str, limit: u64) -> Result<Vec<u8>> {
    let stdout = child.stdout.take().context("No measurement output")?;
    let stderr = child.stderr.take().context("No diagnostic output")?;
    let (out, err) = tokio::try_join!(read_limited(stdout, limit), read_limited(stderr, MIB))?;
    let status = child.wait().await?;
    ensure!(status.success(), "{name}: {status}: {}", String::from_utf8_lossy(&err).chars().take(1500).collect::<String>());
    Ok(out)
}

async fn scan<T: Send + 'static>(
    exe: &FsPath, input: &FsPath, filter: &[&str], parse: fn(&str) -> Result<T>,
) -> Result<T> {
    let mut cmd = command(exe);
    // Reject damaged inputs and playlists/protocols, and never open an output
    // file. All metadata arrives on stdout; no shell sees a path or filter.
    cmd.args(["-nostdin", "-hide_banner", "-v", "error", "-xerror", "-threads", "1",
        "-protocol_whitelist", "file", "-format_whitelist", "wav,flac,mp3,ogg,mov,aac,aiff,caf,matroska",
        "-i"]).arg(input).args(filter).args(["-f", "null", "-"]);
    let bytes = run(&mut cmd, "FFmpeg", 96 * MIB).await?;
    spawn_blocking(move || parse(std::str::from_utf8(&bytes)?)).await?
}

async fn measure(file: &FsPath, rate: u32, mixlens: &FsPath, ffmpeg: &FsPath) -> Result<Value> {
    let exe = mixlens.to_owned();
    let sha = spawn_blocking(move || crate::install_record::sha256_of(&exe)).await??;
    let version = run(command(ffmpeg).arg("-version"), "FFmpeg", MIB).await?;
    let version = std::str::from_utf8(&version)?.lines().next().context("Unknown FFmpeg build")?;
    let data = run(command(mixlens).arg("analyze").arg(file).arg("--master"), "MixLens", 64 * MIB).await?;
    let master = spawn_blocking(move || {
        serde_json::from_slice::<score::Meter>(&data).context("Invalid MixLens report")?.features(rate)
    }).await??;
    let mut measurements = scan(ffmpeg, file,
        &["-filter_complex", &spectrum::crossover(rate, false), "-map", "[bands]"], spectrum::bands).await?;
    measurements.stats.extend(scan(ffmpeg, file,
        &["-map", "0:a:0", "-af", spectrum::SPECTRAL], spectrum::descriptors).await?);
    let ms = scan(ffmpeg, file,
        &["-filter_complex", &spectrum::crossover(rate, true), "-map", "[bands]"], spectrum::spatial).await?;
    master.report(measurements, ms, &sha, version)
}

#[cfg(test)]
mod tests;
