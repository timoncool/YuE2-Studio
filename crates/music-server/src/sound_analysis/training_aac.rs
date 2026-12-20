use super::{command, package, resolve_tools, run_child, MIB};
use crate::downloads::Downloader;
use anyhow::{ensure, Context, Result};
use std::{
    fs::File,
    io::{BufReader, Read, Seek, SeekFrom},
    ops::Range,
    path::{Path, PathBuf},
    time::Duration,
};
use symphonia::core::{
    codecs::{audio::{well_known::CODEC_ID_AAC, AudioDecoderOptions}, CodecParameters},
    errors::Error,
    formats::{Track, TrackType},
};
use tokio::process::{Child, Command};

const MAX_WAV_BYTES: u64 = 2048 * MIB;
const TIMEOUT: Duration = Duration::from_secs(600);

pub(crate) struct TrainingWav {
    pub(crate) path: PathBuf,
    _directory: tempfile::TempDir,
}

impl TrainingWav {
    fn new() -> Result<Self> {
        let directory = tempfile::tempdir()?;
        Ok(Self { path: directory.path().join("audio.wav"), _directory: directory })
    }
}

fn mp4_atom(file: &mut File, mut parent: Range<u64>, kind: &[u8; 4]) -> Option<Range<u64>> {
    while parent.end - parent.start >= 8 {
        file.seek(SeekFrom::Start(parent.start)).ok()?;
        let mut header = [0; 8];
        file.read_exact(&mut header).ok()?;
        let (size, header_size) = match u32::from_be_bytes(header[..4].try_into().ok()?) {
            0 => (parent.end - parent.start, 8),
            1 if parent.end - parent.start >= 16 => {
                let mut extended = [0; 8];
                file.read_exact(&mut extended).ok()?;
                (u64::from_be_bytes(extended), 16)
            }
            size => (u64::from(size), 8),
        };
        if size < header_size || size > parent.end - parent.start {
            return None;
        }
        if &header[4..] == kind {
            return Some(parent.start + header_size..parent.start + size);
        }
        parent.start += size;
    }
    None
}

// Symphonia preserves trak order but can leave the sample entry (e.g. avc3)
// unclassified. The media handler identifies the stream independently of it.
fn non_audio_handlers(input: &Path, preceding: &[Track]) -> Option<()> {
    let mut file = File::open(input).ok()?;
    let size = file.metadata().ok()?.len();
    let mut movie = mp4_atom(&mut file, 0..size, b"moov")?;
    for track in preceding {
        let trak = mp4_atom(&mut file, movie.clone(), b"trak")?;
        movie.start = trak.end;
        if track.track_type().is_some() {
            continue;
        }
        let media = mp4_atom(&mut file, trak, b"mdia")?;
        let handler = mp4_atom(&mut file, media, b"hdlr")?;
        if handler.end - handler.start < 12 {
            return None;
        }
        file.seek(SeekFrom::Start(handler.start + 8)).ok()?;
        let mut kind = [0; 4];
        file.read_exact(&mut kind).ok()?;
        if !matches!(&kind, b"vide" | b"pict" | b"subt" | b"sbtl" | b"text" | b"clcp" | b"meta" | b"tmcd" | b"hint") {
            return None;
        }
    }
    Some(())
}

// FFmpeg maps 0:a:0, whereas Symphonia can skip an unknown audio codec
// or prefer a later default track.
fn maps_to_first_audio(input: &Path, tracks: &[Track], selected: &Track) -> bool {
    let Some(index) = tracks.iter().position(|track| std::ptr::eq(track, selected)) else { return false };
    let preceding = &tracks[..index];
    if preceding.iter().any(|track| track.track_type() == Some(TrackType::Audio)) {
        return false;
    }
    preceding.iter().all(|track| track.track_type().is_some()) || non_audio_handlers(input, preceding).is_some()
}

// Only decoder initialization can opt an upload into conversion. All other
// probe outcomes leave decoding and error reporting to the native importer.
fn decoder_error(input: &Path) -> Option<Error> {
    let format = crate::audio_pcm::open_format(input).ok()?;
    let track = format.default_track(TrackType::Audio)?;
    let CodecParameters::Audio(params) = track.codec_params.as_ref()? else { return None };
    if params.codec != CODEC_ID_AAC {
        return None;
    }
    symphonia::default::get_codecs()
        .make_audio_decoder(params, &AudioDecoderOptions::default())
        .err()
        .filter(|_| maps_to_first_audio(input, format.tracks(), track))
}

fn rejection(input: &Path, probe: impl FnOnce(&Path) -> Option<Error>) -> Option<Error> {
    let extension = input.extension()?.to_str()?;
    if !["m4a", "mp4", "aac"].iter().any(|ext| extension.eq_ignore_ascii_case(ext)) {
        return None;
    }
    probe(input).filter(|error| matches!(error, Error::Unsupported("aac: aac too complex")))
}

fn ffmpeg(dl: &Downloader, local: impl Fn(&str) -> Result<PathBuf>) -> Result<PathBuf> {
    resolve_tools(dl, package().ok(), local).1
        .context("Install FFmpeg in Sound Analysis to import complex AAC audio")
}

fn wav_command(exe: &Path, input: &Path, output: &Path) -> Command {
    let mut cmd = command(exe);
    cmd.args(["-nostdin", "-v", "error", "-xerror", "-threads", "1", "-filter_threads", "1",
        "-protocol_whitelist", "file", "-format_whitelist", "mov,aac", "-i"])
        .arg(input)
        .args(["-map", "0:a:0", "-vn", "-sn", "-dn", "-threads", "1", "-ac", "2",
            "-ar", "48000", "-c:a", "pcm_s24le", "-f", "wav", "-fs"])
        .arg(MAX_WAV_BYTES.to_string())
        .arg("-n")
        .arg(output);
    cmd
}

fn validate_wav(path: &Path, limit: u64) -> Result<()> {
    let file = std::fs::File::open(path).context("FFmpeg did not produce a WAV")?;
    let size = file.metadata()?.len();
    // FFmpeg can exit successfully after stopping at -fs, even mid-song.
    ensure!(size < limit, "FFmpeg reached the WAV size limit of {limit} bytes");
    let mut input = BufReader::new(file);
    let reader = hound::WavReader::new(&mut input).context("Invalid FFmpeg WAV")?;
    let spec = reader.spec();
    ensure!(spec.channels == 2 && spec.sample_rate == 48_000 && spec.bits_per_sample == 24
        && spec.sample_format == hound::SampleFormat::Int, "Expected 48 kHz stereo PCM24 from FFmpeg");
    let samples = u64::from(reader.len());
    ensure!(samples > 0 && samples % 2 == 0, "FFmpeg produced no complete stereo audio");
    ensure!(input.stream_position()? + samples * 3 == size, "Truncated FFmpeg WAV");
    Ok(())
}

pub(crate) async fn prepare(dl: &Downloader, input: &Path) -> Result<Option<TrainingWav>> {
    let Some(error) = rejection(input, decoder_error) else { return Ok(None) };
    convert(dl, input).await.map(Some).map_err(|failure| {
        anyhow::anyhow!("decode {}: no decoder for this audio: {error}; FFmpeg: {failure:#}", input.display())
    })
}

async fn wait_for_conversion(child: &mut Child, timeout: Duration) -> Result<()> {
    let result = tokio::time::timeout(timeout, run_child(child, "FFmpeg", MIB)).await
        .with_context(|| format!("FFmpeg conversion timed out after {} seconds", timeout.as_secs()))
        .and_then(|output| output);
    if let Err(error) = result {
        // kill_on_drop only requests termination. Windows needs the WAV handle
        // closed before the temporary directory can be removed.
        if child.id().is_some() {
            child.kill().await.with_context(|| format!("{error:#}; cannot stop FFmpeg"))?;
        }
        return Err(error);
    }
    Ok(())
}

async fn convert(dl: &Downloader, input: &Path) -> Result<TrainingWav> {
    let exe = ffmpeg(dl, crate::analysis_tools::resolve)?;
    let wav = TrainingWav::new()?;
    let mut child = wav_command(&exe, input, &wav.path).spawn().context("Cannot start FFmpeg")?;
    wait_for_conversion(&mut child, TIMEOUT).await?;
    validate_wav(&wav.path, MAX_WAV_BYTES)?;
    Ok(wav)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mapping_must_not_skip_unknown_or_earlier_audio_tracks() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let input = tmp.path().join("tracks.mp4");
        let mut tracks = [Track::new(1), Track::new(2), Track::new(3)];
        tracks[0].with_codec_params(CodecParameters::Video(Default::default()));
        tracks[2].with_codec_params(CodecParameters::Audio(Default::default()));
        assert!(!maps_to_first_audio(&input, &tracks, &tracks[2]), "unclassified stream without a handler");
        tracks[1].with_codec_params(CodecParameters::Audio(Default::default()));
        assert!(!maps_to_first_audio(&input, &tracks, &tracks[2]), "unknown audio codec before AAC");
        assert!(maps_to_first_audio(&input, &tracks, &tracks[1]), "video before the first audio stream");
        Ok(())
    }

    #[test]
    fn unclassified_mp4_streams_use_their_media_handlers_before_mapping_aac() -> Result<()> {
        fn atom(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
            let size = (body.len() as u32 + 8).to_be_bytes();
            [size.as_slice(), kind, body].concat()
        }
        fn track(handler: &[u8]) -> Vec<u8> {
            let payload = [&[0; 8][..], handler].concat();
            atom(b"trak", &atom(b"mdia", &atom(b"hdlr", &payload)))
        }

        let tmp = tempfile::tempdir()?;
        let input = tmp.path().join("video and audio.mp4");
        let mut tracks = [Track::new(1), Track::new(2), Track::new(3)];
        tracks[2].with_codec_params(CodecParameters::Audio(Default::default()));
        let cases: &[(&[u8], bool)] = &[
            (b"vide", true), (b"meta", true), (b"soun", false), (b"????", false), (b"vid", false),
        ];
        for &(handler, accepted) in cases {
            let movie = atom(b"moov", &[track(b"vide"), track(handler), track(b"soun")].concat());
            std::fs::write(&input, [atom(b"mdat", b"hdlr vide"), movie].concat())?;
            assert_eq!(maps_to_first_audio(&input, &tracks, &tracks[2]), accepted, "{handler:?}");
        }
        Ok(())
    }

    #[test]
    fn only_the_specific_aac_decoder_rejection_qualifies() {
        const REASON: &str = "aac: aac too complex";
        for (name, error, accepted) in [
            ("track.M4a", Some(Error::Unsupported(REASON)), true),
            ("track.mP4", Some(Error::Unsupported(REASON)), true),
            ("track.AAC", Some(Error::Unsupported(REASON)), true),
            ("track.wav", Some(Error::Unsupported(REASON)), false),
            ("track.m4a.txt", Some(Error::Unsupported(REASON)), false),
            ("track", Some(Error::Unsupported(REASON)), false),
            ("track.aac", Some(Error::DecodeError(REASON)), false),
            ("track.mp4", Some(Error::Unsupported("other codec")), false),
            ("track.m4a", Some(Error::Unsupported("aac: aac too complex!")), false),
            ("track.m4a", None, false),
        ] {
            assert_eq!(rejection(Path::new(name), |_| error).is_some(), accepted, "{name}");
        }
    }

    #[test]
    fn ffmpeg_arguments_are_fixed_and_paths_are_single_arguments() {
        let input = "записи/0-明年今日 test.m4a";
        let output = "private folder/audio.wav";
        let cmd = wav_command(Path::new("ffmpeg"), Path::new(input), Path::new(output));
        let args: Vec<_> = cmd.as_std().get_args().map(|arg| arg.to_str().unwrap()).collect();
        assert_eq!(args, [
            "-nostdin", "-v", "error", "-xerror", "-threads", "1", "-filter_threads", "1",
            "-protocol_whitelist", "file", "-format_whitelist", "mov,aac", "-i", input,
            "-map", "0:a:0", "-vn", "-sn", "-dn", "-threads", "1", "-ac", "2", "-ar", "48000",
            "-c:a", "pcm_s24le", "-f", "wav", "-fs", "2147483648", "-n", output,
        ]);
    }

    #[tokio::test]
    async fn regular_wav_stays_native_even_with_an_aac_extension() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dl = Downloader::new(tmp.path().join("managed"));
        let path = tmp.path().join("original.wav");
        crate::audio_pcm::write_wav24_interleaved(&path, 44_100, 2, &[0.5, -0.5])?;
        assert!(prepare(&dl, &path).await?.is_none());
        let renamed = path.with_extension("m4a");
        std::fs::rename(&path, &renamed)?;
        assert!(prepare(&dl, &renamed).await?.is_none());
        Ok(())
    }

    #[test]
    fn missing_ffmpeg_points_to_sound_analysis() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dl = Downloader::new(tmp.path().to_owned());
        let error = ffmpeg(&dl, |name| anyhow::bail!("missing {name}")).unwrap_err();
        assert!(error.to_string().contains("Install FFmpeg in Sound Analysis"));
        Ok(())
    }

    #[test]
    fn private_wav_is_removed_and_incomplete_or_capped_output_is_rejected() -> Result<()> {
        let wav = TrainingWav::new()?;
        let path = wav.path.clone();
        assert!(!path.exists());
        crate::audio_pcm::write_wav24_interleaved(&path, 48_000, 2, &[])?;
        assert!(validate_wav(&path, MAX_WAV_BYTES).is_err());
        crate::audio_pcm::write_wav24_interleaved(&path, 48_000, 2, &[0.5, -0.5])?;
        validate_wav(&path, MAX_WAV_BYTES)?;
        let size = path.metadata()?.len();
        assert!(validate_wav(&path, size).is_err());
        assert!(validate_wav(&path, size - 1).is_err());
        std::fs::OpenOptions::new().write(true).open(&path)?.set_len(size - 1)?;
        assert!(validate_wav(&path, MAX_WAV_BYTES).is_err());
        drop(wav);
        assert!(!path.parent().unwrap().exists());
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires FFmpeg and YUE_TEST_TRAINING_AAC pointing to the 11-second 5.1 AAC fixture"]
    async fn timeout_reaps_ffmpeg_before_wav_cleanup() -> Result<()> {
        let input = PathBuf::from(std::env::var_os("YUE_TEST_TRAINING_AAC").context("YUE_TEST_TRAINING_AAC")?);
        let tmp = tempfile::tempdir()?;
        let dl = Downloader::new(tmp.path().join("managed"));
        let exe = ffmpeg(&dl, crate::analysis_tools::resolve)?;
        let wav = TrainingWav::new()?;
        let path = wav.path.clone();
        let mut child = wav_command(&exe, &input, &path).spawn()?;
        let error = wait_for_conversion(&mut child, Duration::ZERO).await.unwrap_err();
        assert!(error.to_string().contains("FFmpeg conversion timed out"), "{error:#}");
        assert!(child.id().is_none(), "FFmpeg must be reaped before dropping the WAV");
        drop(wav);
        assert!(!path.parent().unwrap().exists());
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires FFmpeg and YUE_TEST_TRAINING_AAC pointing to the 11-second 5.1 AAC fixture"]
    async fn complex_aac_becomes_stereo_without_changing_the_upload() -> Result<()> {
        let input = PathBuf::from(std::env::var_os("YUE_TEST_TRAINING_AAC").context("YUE_TEST_TRAINING_AAC")?);
        let before = crate::install_record::sha256_of(&input)?;
        let native = crate::audio_pcm::decode_stereo(&input).err().context("Expected native AAC rejection")?;
        assert!(matches!(native.downcast_ref::<Error>(), Some(Error::Unsupported("aac: aac too complex"))),
            "Unexpected native error: {native:#}");
        let tmp = tempfile::tempdir()?;
        let dl = Downloader::new(tmp.path().join("managed"));
        let wav = prepare(&dl, &input).await?.context("Expected AAC conversion")?;
        let audio = crate::audio_pcm::decode_stereo(&wav.path)?;
        assert_eq!(audio.rate, 48_000);
        assert_eq!(audio.left.len(), audio.right.len());
        assert!(audio.left.len().abs_diff(528_000) <= 1024, "{} frames", audio.left.len());
        let path = wav.path.clone();
        drop(wav);
        assert!(!path.exists());
        assert_eq!(before, crate::install_record::sha256_of(&input)?);
        Ok(())
    }
}
