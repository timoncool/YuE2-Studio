use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};

use futures_util::{Stream, StreamExt};

/// Extracts the documented choices[].delta.audio.data payloads and stops at
/// the provider's terminal marker, even when the HTTP stream stays open.
pub async fn read_audio_sse(
    stream: impl Stream<Item = reqwest::Result<axum::body::Bytes>>,
) -> Result<Vec<u8>> {
    let mut stream = std::pin::pin!(stream);
    let mut decoder = AudioSse::default();
    while let Some(chunk) = stream.next().await {
        if decoder.push(&chunk?)? {
            break;
        }
    }
    // The previous decoder also accepted a final data line without a newline.
    if !decoder.pending.is_empty() {
        decoder.done = AudioSse::line(&decoder.pending, &mut decoder.encoded)?;
    }
    tokio::task::spawn_blocking(move || normalize_audio(decoder.finish()?))
        .await.context("OpenRouter audio processing task failed")?
}

fn check_wav_size(frames: usize) -> Result<()> {
    // Hound writes a 68-byte extensible header for 24-bit stereo.
    if frames > (128 * 1024 * 1024 - 68) / 6 {
        bail!("OpenRouter decoded WAV exceeds 128 MiB");
    }
    Ok(())
}

fn normalize_audio(audio: Vec<u8>) -> Result<Vec<u8>> {
    use symphonia::core::{
        codecs::audio::{AudioCodecParameters, AudioDecoderOptions, well_known::CODEC_ID_MP3},
        packet::PacketRef,
        units::{Duration, Timestamp},
    };

    if audio.starts_with(b"RIFF") {
        // The caller validates the original WAV with wav_duration.
        return Ok(audio);
    }
    let mut data = audio.as_slice();
    if data.starts_with(b"ID3") {
        let header = data.get(..10).context("truncated OpenRouter ID3 header")?;
        let version = header[3];
        if !(2..=4).contains(&version) || header[4] == 255
            || header[5] & (0xff >> version) != 0 || header[6..10].iter().any(|byte| *byte >= 128)
        {
            bail!("invalid OpenRouter ID3 header");
        }
        let size = header[6..10].iter().fold(0usize, |size, byte| (size << 7) | usize::from(*byte));
        data = data.get(10 + size..).context("truncated OpenRouter ID3 tag")?;
        if version == 4 && header[5] & 0x10 != 0 {
            let footer = data.get(..10).context("truncated OpenRouter ID3 footer")?;
            if &footer[..3] != b"3DI" || footer[3..] != header[3..] {
                bail!("invalid OpenRouter ID3 footer");
            }
            data = &data[10..];
        }
    }

    // Feed exact Layer III frames directly: a probing reader may resync past
    // damaged bytes or treat an incomplete last packet as normal EOF.
    let first_frame = data.len();
    let mut declared_frames = None;
    let mut declared_bytes = None;
    let mut reservoir = 0;
    let mut layout = None;
    let mut packets = Vec::new();
    while !data.is_empty() {
        if data.len() == 128 && data.starts_with(b"TAG") {
            break;
        }
        let header = data.get(..4).context("truncated OpenRouter MP3 header")?;
        let version = (header[1] >> 3) & 3;
        let bitrate_index = usize::from(header[2] >> 4);
        let rate_index = usize::from((header[2] >> 2) & 3);
        if header[0] != 0xff || header[1] & 0xe6 != 0xe2 || version == 1
            || !(1..=14).contains(&bitrate_index) || rate_index == 3 || header[3] & 3 == 2
        {
            bail!("expected an OpenRouter WAV or valid MP3 frame");
        }
        let (samples, divisor, bitrates) = if version == 3 {
            (1152usize, 1, [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320])
        } else {
            (576, if version == 2 { 2 } else { 4 }, [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])
        };
        let rate = [44_100usize, 48_000, 32_000][rate_index] / divisor;
        let padding = usize::from((header[2] >> 1) & 1);
        let size = samples * 125 * bitrates[bitrate_index - 1] / rate + padding;
        let frame = data.get(..size).context("truncated OpenRouter MP3 frame")?;
        let mono = header[3] >> 6 == 3;
        // Side info: prefix through scfsi, then one fixed-width record per granule/channel.
        let (prefix_bits, record_bits, records) = match (version == 3, mono) {
            (true, false) => (20usize, 59, 4),
            (true, true) => (18, 59, 2),
            (false, false) => (10, 63, 2),
            (false, true) => (9, 63, 1),
        };
        let side_size = (prefix_bits + record_bits * records) / 8;
        let side_start = if header[1] & 1 == 0 { 6 } else { 4 };
        let main_start = side_start + side_size;
        let side = frame.get(side_start..main_start).context("truncated OpenRouter MP3 side info")?;
        if side_start == 6 {
            // MPEG Layer III protects the final 16 header bits and all side information, MSB first.
            let mut crc = 0xffff_u16;
            for &byte in header[2..].iter().chain(side) {
                crc ^= u16::from(byte) << 8;
                for _ in 0..8 {
                    crc = if crc & 0x8000 != 0 { (crc << 1) ^ 0x8005 } else { crc << 1 };
                }
            }
            if crc != u16::from_be_bytes([frame[4], frame[5]]) {
                bail!("invalid OpenRouter MP3 frame CRC");
            }
        }
        if data.len() == first_frame {
            let offset = 4 + side_size;
            if matches!(frame.get(offset..offset + 4), Some(b"Xing" | b"Info")) {
                if frame[side_start..offset].iter().any(|&byte| byte != 0) {
                    bail!("invalid OpenRouter MP3 Xing/Info side information");
                }
                let tag = frame.get(offset..offset + 8).context("invalid OpenRouter MP3 info tag")?;
                let mut field = offset + 8;
                if tag[7] & 1 != 0 {
                    let count = frame.get(field..field + 4).context("missing MP3 frame count")?;
                    declared_frames = Some(u32::from_be_bytes(count.try_into()?) as usize);
                    field += 4;
                }
                if tag[7] & 2 != 0 {
                    let bytes = frame.get(field..field + 4).context("missing MP3 byte count")?;
                    declared_bytes = Some(u32::from_be_bytes(bytes.try_into()?) as usize);
                    field += 4;
                }
                if tag[7] & 4 != 0 {
                    field += 100;
                }
                if tag[7] & 8 != 0 {
                    field += 4;
                }
                if field > frame.len() {
                    bail!("truncated OpenRouter MP3 Xing/Info fields");
                }
                data = &data[size..];
                continue;
            }
            if frame.get(36..40) == Some(b"VBRI") {
                if frame[side_start..36].iter().any(|&byte| byte != 0) {
                    bail!("invalid OpenRouter MP3 VBRI side information");
                }
                let tag = frame.get(36..62).context("truncated OpenRouter MP3 VBRI header")?;
                declared_bytes = Some(u32::from_be_bytes(tag[10..14].try_into()?) as usize);
                declared_frames = Some(u32::from_be_bytes(tag[14..18].try_into()?) as usize);
                data = &data[size..];
                continue;
            }
        }
        // Symphonia conceals reservoir underflow. Only unconsumed whole bytes
        // from the previous frame's referenced data can satisfy main_data_begin.
        let back = if version == 3 {
            usize::from(u16::from_be_bytes([side[0], side[1]]) >> 7)
        } else {
            usize::from(side[0])
        };
        if back > reservoir {
            bail!("missing OpenRouter MP3 bit reservoir data");
        }
        let mut used_bits = 0usize;
        for record in 0..records {
            // part2_3_length is the leading 12 bits of each record.
            let bit = prefix_bits + record * record_bits;
            let at = bit / 8;
            let word = u32::from_be_bytes([0, side[at], side[at + 1], side[at + 2]]);
            let length = ((word >> (12 - bit % 8)) & 0xfff) as usize;
            used_bits += length;
            if length != 0 {
                continue;
            }
            let bits = |start: usize, width: usize| {
                (bit + start..bit + start + width).fold(0usize, |value, pos| {
                    (value << 1) | usize::from((side[pos / 8] >> (7 - pos % 8)) & 1)
                })
            };
            let lines = 2 * bits(12, 9);
            if lines == 0 {
                continue;
            }
            // Table zero codes pairs of zeros without bits. Selectors beyond big_values are unused.
            let switch = if version == 3 { 33 } else { 38 };
            let (tables, second, third) = if bits(switch, 1) != 0 {
                let short = bits(switch + 1, 2) == 2;
                let boundary = match version {
                    0 => {
                        let pure_short = short && bits(switch + 3, 1) == 0;
                        let start = if pure_short { 36 } else { 54 };
                        if rate == 8000 { start * 2 } else { start }
                    }
                    2 if !short => 54,
                    _ => 36,
                };
                (switch + 4, boundary, None)
            } else {
                // Layer III long-block scalefactor band boundaries (ISO 11172-3 / 13818-3).
                let bands = match rate {
                    44_100 => [0, 4, 8, 12, 16, 20, 24, 30, 36, 44, 52, 62, 74, 90, 110, 134, 162, 196, 238, 288, 342, 418, 576],
                    48_000 => [0, 4, 8, 12, 16, 20, 24, 30, 36, 42, 50, 60, 72, 88, 106, 128, 156, 190, 230, 276, 330, 384, 576],
                    32_000 => [0, 4, 8, 12, 16, 20, 24, 30, 36, 44, 54, 66, 82, 102, 126, 156, 194, 240, 296, 364, 448, 550, 576],
                    24_000 => [0, 6, 12, 18, 24, 30, 36, 44, 54, 66, 80, 96, 114, 136, 162, 194, 232, 278, 332, 394, 464, 540, 576],
                    8_000 => [0, 12, 24, 36, 48, 60, 72, 88, 108, 132, 160, 192, 232, 280, 336, 400, 476, 566, 568, 570, 572, 574, 576],
                    _ => [0, 6, 12, 18, 24, 30, 36, 44, 54, 66, 80, 96, 116, 140, 168, 200, 238, 284, 336, 396, 464, 522, 576],
                };
                let first_count = bits(switch + 16, 4) + 1;
                let total = first_count + bits(switch + 20, 3) + 1;
                (switch + 1, bands[first_count], bands.get(total).copied())
            };
            if bits(tables, 5) != 0 || (lines > second && bits(tables + 5, 5) != 0)
                || third.is_some_and(|start| lines > start && bits(tables + 10, 5) != 0)
            {
                bail!("missing OpenRouter MP3 Huffman data");
            }
        }
        reservoir = (back + size - main_start).checked_sub(used_bits.div_ceil(8))
            .context("truncated OpenRouter MP3 main data")?;
        let current = (rate as u32, samples, if mono { 1 } else { 2 });
        if *layout.get_or_insert(current) != current {
            bail!("inconsistent OpenRouter MP3 stream parameters");
        }
        check_wav_size((packets.len() + 1) * samples)?;
        packets.push(frame);
        data = &data[size..];
    }
    let (rate, samples, channels) = layout.context("empty OpenRouter MP3")?;
    if declared_frames.is_some_and(|count| count != packets.len())
        || declared_bytes.is_some_and(|bytes| bytes != first_frame - data.len())
    {
        bail!("incomplete OpenRouter MP3");
    }
    let mut params = AudioCodecParameters::new();
    params.codec = CODEC_ID_MP3;
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(&params, &AudioDecoderOptions::default())?;
    let capacity = packets.len() * samples;
    let mut stereo = audio_post::Stereo::new(Vec::with_capacity(capacity), Vec::with_capacity(capacity), rate);
    let mut planes: Vec<Vec<f32>> = Vec::new();
    for frame in packets {
        let packet = PacketRef::new(0, Timestamp::new(stereo.frames() as i64), Duration::new(samples as u64), frame);
        let decoded = decoder.decode_ref(&packet).context("invalid OpenRouter MP3 audio frame")?;
        if decoded.spec().rate() != rate {
            bail!("inconsistent OpenRouter MP3 sample rate");
        }
        decoded.copy_to_vecs_planar(&mut planes);
        if planes.len() != channels || planes.iter().any(|plane| plane.len() != samples) {
            bail!("incomplete OpenRouter MP3 samples");
        }
        stereo.left.extend_from_slice(&planes[0]);
        stereo.right.extend_from_slice(&planes[planes.len() - 1]);
    }
    if let Some(problem) = crate::audio_pcm::stereo_problem(&stereo) {
        bail!("invalid OpenRouter MP3: {problem}");
    }
    crate::audio_pcm::wav24_bytes(&stereo)
}

#[derive(Default)]
struct AudioSse {
    pending: Vec<u8>,
    encoded: String,
    received: usize,
    done: bool,
}

impl AudioSse {
    fn push(&mut self, bytes: &[u8]) -> Result<bool> {
        const MAX_STREAM_BYTES: usize = 128 * 1024 * 1024;
        for fragment in bytes.split_inclusive(|byte| *byte == b'\n') {
            if fragment.len() > MAX_STREAM_BYTES.saturating_sub(self.received) {
                bail!("OpenRouter music stream is too large");
            }
            self.received += fragment.len();
            if let Some(line) = fragment.strip_suffix(b"\n") {
                self.pending.extend_from_slice(line);
                self.done = Self::line(&self.pending, &mut self.encoded)?;
                self.pending.clear();
                if self.done {
                    return Ok(true);
                }
            } else {
                self.pending.extend_from_slice(fragment);
            }
        }
        Ok(false)
    }

    fn line(line: &[u8], encoded: &mut String) -> Result<bool> {
        let line = std::str::from_utf8(line).context("OpenRouter music stream is not UTF-8 SSE")?;
        let Some(data) = line.trim_end_matches('\r').strip_prefix("data:") else {
            return Ok(false);
        };
        let data = data.trim_start();
        if data == "[DONE]" {
            return Ok(true);
        }
        let event: serde_json::Value = serde_json::from_str(data)
            .context("invalid JSON event in OpenRouter music stream")?;
        if event.get("error").is_some_and(|error| !error.is_null())
            || event.pointer("/choices/0/finish_reason").and_then(serde_json::Value::as_str) == Some("error")
        {
            let message = event.pointer("/error/message").and_then(serde_json::Value::as_str)
                .unwrap_or("the provider stopped before completing the audio");
            bail!("OpenRouter music generation failed: {message}");
        }
        if let Some(chunk) = event.pointer("/choices/0/delta/audio/data").and_then(serde_json::Value::as_str) {
            encoded.push_str(chunk);
        }
        Ok(false)
    }

    fn finish(self) -> Result<Vec<u8>> {
        if !self.done { bail!("OpenRouter music stream ended before [DONE]"); }
        if self.encoded.is_empty() { bail!("OpenRouter music stream contained no delta.audio.data"); }
        STANDARD.decode(self.encoded).context("OpenRouter delta.audio.data is not valid base64")
    }
}

/// Validate the full PCM payload before publishing a library song. A correct
/// header can still declare more frames than the provider actually delivered.
pub fn wav_duration(audio: &[u8]) -> Result<f64> {
    let mut reader = hound::WavReader::new(audio).context("invalid OpenRouter WAV header")?;
    let spec = reader.spec();
    if spec.sample_rate == 0 || reader.duration() == 0 {
        bail!("OpenRouter returned an empty WAV or invalid sample rate");
    }
    let duration = f64::from(reader.duration()) / f64::from(spec.sample_rate);
    match spec.sample_format {
        hound::SampleFormat::Int => reader.samples::<i32>().try_for_each(|sample| sample.map(drop)),
        hound::SampleFormat::Float => reader.samples::<f32>().try_for_each(|sample| sample.map(drop)),
    }.context("invalid OpenRouter WAV samples")?;
    Ok(duration)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode_audio_sse(body: &[u8]) -> Result<Vec<u8>> {
        let mut decoder = AudioSse::default();
        decoder.push(body)?;
        decoder.finish()
    }

    async fn read_loopback_sse(
        wav: &[u8],
        marker: bool,
    ) -> Result<Vec<u8>> {
        use axum::{body::{Body, Bytes}, http::header, response::IntoResponse, routing::get, Router};
        use futures_util::stream;
        use std::{convert::Infallible, time::Duration};

        let encoded = STANDARD.encode(wav);
        let mut body = String::new();
        for chunk in encoded.as_bytes().chunks(11) {
            let payload = serde_json::json!({
                "choices": [{ "delta": { "audio": { "data": std::str::from_utf8(chunk).unwrap() } } }]
            });
            body.push_str(&format!("data: {payload}\r\n\r\n"));
        }
        if marker {
            body.push_str("data: [DONE]\r\n\r\n");
        }
        let pieces: Vec<_> = body.as_bytes().chunks(7).map(Bytes::copy_from_slice).collect();
        let router = Router::new().route("/", get(move || {
            let pieces = pieces.clone();
            async move {
                let fragmented = stream::iter(pieces.into_iter().map(Ok::<_, Infallible>));
                let body = if marker {
                    Body::from_stream(fragmented.chain(stream::pending()))
                } else {
                    Body::from_stream(fragmented)
                };
                ([(header::CONTENT_TYPE, "text/event-stream")], body).into_response()
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("http://{}", listener.local_addr()?);
        let server = tokio::spawn(async move { axum::serve(listener, router).await });
        let result = tokio::time::timeout(Duration::from_secs(3), async {
            let response = reqwest::Client::builder().no_proxy().build()?.get(url).send().await?;
            read_audio_sse(response.bytes_stream()).await
        }).await;
        server.abort();
        result.context("the HTTP connection stayed open past [DONE]")?
    }

    #[tokio::test]
    async fn fragmented_wav_returns_at_done_without_http_eof() {
        let mut audio = std::io::Cursor::new(Vec::new());
        let spec = hound::WavSpec { channels: 1, sample_rate: 8000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut writer = hound::WavWriter::new(&mut audio, spec).unwrap();
        writer.write_sample(1_i16).unwrap();
        writer.finalize().unwrap();
        let wav = audio.into_inner();

        let decoded = read_loopback_sse(&wav, true).await.unwrap();
        assert_eq!(decoded, wav);
        assert_eq!(wav_duration(&decoded).unwrap(), 1.0 / 8000.0);
        let error = read_loopback_sse(&wav, false).await.unwrap_err();
        assert!(error.to_string().contains("ended before [DONE]"), "{error}");
    }

    #[test]
    fn decoded_wav_budget_includes_stereo_and_header() {
        assert!(check_wav_size(48_000 * 300).is_ok());
        let limit = (128 * 1024 * 1024 - 68) / 6;
        assert!(check_wav_size(limit).is_ok());
        assert!(check_wav_size(limit + 1).is_err());
        assert!(check_wav_size(usize::MAX).is_err());
    }

    #[tokio::test]
    async fn fragmented_mp3_becomes_stereo_wav_only_after_done() {
        let left: Vec<_> = (0..4800).map(|i| 0.4 * (i as f32 * 0.05).sin()).collect();
        let right: Vec<_> = (0..4800).map(|i| 0.2 * (i as f32 * 0.12).cos()).collect();
        let mp3 = audio_post::encode::mp3(&audio_post::Stereo::new(left, right, 48_000), 192).unwrap();
        let decoded = crate::audio_pcm::decode_stereo_bytes(mp3.clone(), "mp3").unwrap();
        assert!(decoded.peak() > 0.2);
        let tagged = [b"ID3\x04\0\0\0\0\0\x04\0\0\0\0".as_slice(), &mp3].concat();
        for input in [&mp3, &tagged] {
            let wav = read_loopback_sse(input, true).await.unwrap();
            let mut reader = hound::WavReader::new(wav.as_slice()).unwrap();
            let spec = reader.spec();
            assert_eq!((spec.sample_rate, spec.channels, spec.bits_per_sample), (48_000, 2, 24));
            assert_eq!(spec.sample_format, hound::SampleFormat::Int);
            assert_eq!(wav_duration(&wav).unwrap(), decoded.frames() as f64 / 48_000.0);
            let mut samples = reader.samples::<i32>();
            for (left, right) in decoded.left.iter().zip(&decoded.right) {
                for expected in [left, right] {
                    let actual = samples.next().unwrap().unwrap() as f32 / 8_388_607.0;
                    assert!((actual - expected).abs() < 1e-6);
                }
            }
        }
        let error = read_loopback_sse(&mp3, false).await.unwrap_err();
        assert!(error.to_string().contains("ended before [DONE]"));
        assert!(read_loopback_sse(&mp3[..mp3.len() - 1], true).await.is_err());
        let mut damaged = mp3.clone();
        damaged[576] = 0;
        assert!(normalize_audio(damaged).is_err());
        let corrupt = [b"RIFF".as_slice(), &mp3].concat();
        let unchanged = read_loopback_sse(&corrupt, true).await.unwrap();
        assert_eq!(unchanged, corrupt);
        assert!(wav_duration(&unchanged).is_err());
    }

    #[test]
    fn rejects_missing_reservoir_even_with_complete_frame_boundaries() {
        let tone: Vec<_> = (0..9600).map(|i| 0.4 * (i as f32 * 0.05).sin()).collect();
        let mp3 = audio_post::encode::mp3(&audio_post::Stereo::new(tone.clone(), tone, 48_000), 192).unwrap();
        let frames: Vec<_> = mp3.chunks_exact(576).collect();
        let dependent = frames.iter().position(|frame| frame[4] != 0 || frame[5] >= 128).unwrap();
        assert!(dependent > 0);
        let error = normalize_audio(mp3[dependent * 576..].to_vec()).unwrap_err();
        assert!(error.to_string().contains("reservoir"), "{error}");
    }

    #[test]
    fn empty_granules_require_zero_tables_only_in_used_regions() {
        let tone: Vec<_> = (0..4800).map(|i| 0.4 * (i as f32 * 0.05).sin()).collect();
        let mp3 = audio_post::encode::mp3(&audio_post::Stereo::new(tone.clone(), tone, 48_000), 192).unwrap();
        // MPEG-1 stereo (last granule, right channel) and MPEG-2 mono.
        for (header, size, record, switch) in [
            ([0xff, 0xfb, 0xb4, 0], 576, 20 + 3 * 59, 33),
            ([0xff, 0xf3, 0xa4, 0xc0], 288, 9, 38),
        ] {
            for (short, region, pairs, invalid) in [
                (false, 0, 0, false), (false, 0, 1, true),
                (false, 1, 2, false), (false, 1, 4, true),
                (false, 2, 4, false), (false, 2, 7, true),
                (true, 1, 18, false), (true, 1, 19, true),
            ] {
                let mut input = vec![0u8; size];
                input[..4].copy_from_slice(&header);
                let mut set = |offset: usize| {
                    let bit = record + offset;
                    input[4 + bit / 8] |= 0x80 >> (bit % 8);
                };
                for bit in 0..9 {
                    if pairs & (1 << bit) != 0 {
                        set(20 - bit);
                    }
                }
                if short {
                    set(switch);
                    set(switch + 1);
                }
                set(switch + (if short { 4 } else { 1 }) + region * 5 + 4);
                input.extend_from_slice(&mp3);
                let result = normalize_audio(input);
                if invalid {
                    assert!(result.unwrap_err().to_string().contains("Huffman"));
                } else if size == 576 {
                    result.unwrap();
                } else {
                    // The following real audio is MPEG-1 stereo, not MPEG-2 mono.
                    assert!(result.unwrap_err().to_string().contains("stream parameters"));
                }
            }
        }
    }

    #[test]
    fn xing_optional_fields_must_fit_the_metadata_frame() {
        let tone: Vec<_> = (0..4800).map(|i| 0.4 * (i as f32 * 0.05).sin()).collect();
        let mp3 = audio_post::encode::mp3(&audio_post::Stereo::new(tone.clone(), tone, 48_000), 192).unwrap();
        for (bitrate, size, flags, valid) in [
            (0x14, 96, 4, false), (0x34, 144, 4, true), (0x34, 144, 12, false),
            (0x34, 144, 7, false), (0x44, 168, 15, true),
        ] {
            let mut input = vec![0; size];
            input[..4].copy_from_slice(&[0xff, 0xfb, bitrate, 0]);
            input[36..40].copy_from_slice(b"Xing");
            input[43] = flags;
            if flags & 3 == 3 {
                input[44..48].copy_from_slice(&((mp3.len() / 576) as u32).to_be_bytes());
                input[48..52].copy_from_slice(&((size + mp3.len()) as u32).to_be_bytes());
            }
            input.extend_from_slice(&mp3);
            let result = normalize_audio(input);
            if valid {
                result.unwrap();
            } else {
                assert!(result.unwrap_err().to_string().contains("Xing/Info fields"));
            }
        }
    }

    #[test]
    fn checks_protected_frames_and_reserved_emphasis() {
        let tone: Vec<_> = (0..4800).map(|i| 0.4 * (i as f32 * 0.05).sin()).collect();
        let mut mp3 = audio_post::encode::mp3(&audio_post::Stereo::new(tone.clone(), tone, 48_000), 192).unwrap();
        let mut protected = vec![0; 576];
        protected[..6].copy_from_slice(&[0xff, 0xfa, 0xb4, 0x00, 0xf0, 0x74]);
        protected.extend_from_slice(&mp3);
        normalize_audio(protected.clone()).unwrap();
        for index in [3, 4, 5, 6, 37] {
            let mut corrupted = protected.clone();
            corrupted[index] ^= 1;
            let error = normalize_audio(corrupted).unwrap_err();
            assert!(error.to_string().contains("CRC"), "{error}");
        }
        mp3[3] = (mp3[3] & !3) | 2;
        assert!(normalize_audio(mp3).is_err());
    }

    #[test]
    fn checks_vbr_lengths_even_when_only_whole_frames_are_missing() {
        let tone: Vec<_> = (0..4800).map(|i| 0.4 * (i as f32 * 0.05).sin()).collect();
        let mp3 = audio_post::encode::mp3(&audio_post::Stereo::new(tone.clone(), tone, 48_000), 192).unwrap();
        let mut tagged = vec![0; 576];
        tagged[..4].copy_from_slice(&mp3[..4]);
        tagged.extend_from_slice(&mp3);
        let bytes = (tagged.len() as u32).to_be_bytes();
        let frames = (mp3.len() as u32 / 576).to_be_bytes();
        for magic in [b"Xing", b"Info", b"VBRI"] {
            tagged[36..62].fill(0);
            tagged[36..40].copy_from_slice(magic);
            if magic == b"VBRI" {
                tagged[41] = 1;
                tagged[46..50].copy_from_slice(&bytes);
                tagged[50..54].copy_from_slice(&frames);
                let mut wrong_count = tagged.clone();
                wrong_count[53] += 1;
                assert!(normalize_audio(wrong_count).is_err());
                let mut wrong_bytes = tagged.clone();
                wrong_bytes[49] += 1;
                assert!(normalize_audio(wrong_bytes).is_err());
            } else if magic == b"Info" {
                tagged[43] = 3;
                tagged[44..48].copy_from_slice(&frames);
                tagged[48..52].copy_from_slice(&bytes);
            } else {
                tagged[43] = 2;
                tagged[44..48].copy_from_slice(&bytes);
            }
            normalize_audio(tagged.clone()).unwrap();
            let mut damaged = tagged.clone();
            damaged[4] = 1;
            if magic == b"Info" {
                damaged[43] = 0;
            }
            let error = normalize_audio(damaged).unwrap_err();
            assert!(error.to_string().contains("side information"), "{error}");
            let cut = &tagged[..tagged.len() - 576];
            let error = normalize_audio(cut.to_vec()).unwrap_err();
            assert!(error.to_string().contains("incomplete OpenRouter MP3"), "{error}");
        }
    }

    #[test]
    fn rejects_invalid_or_contentless_mp3() {
        for bytes in [b"".as_slice(), b"ID3", b"ID3\x04\0\0\0\0\0\0", b"fLaC", &[0; 256], &[0xff, 0xfb, 0xfc, 0]] {
            assert!(normalize_audio(bytes.to_vec()).is_err());
        }
        let silence = audio_post::Stereo::new(vec![0.0; 4800], vec![0.0; 4800], 48_000);
        assert!(normalize_audio(audio_post::encode::mp3(&silence, 192).unwrap()).is_err());
    }

    #[test]
    fn joins_audio_data_across_sse_events() {
        let body = b"data: {\"choices\":[{\"delta\":{\"audio\":{\"data\":\"SU\"}}}]}\n\ndata: {\"choices\":[{\"delta\":{\"audio\":{\"data\":\"Qz\"}}}]}\n\ndata: [DONE]\n";
        let mut decoder = AudioSse::default();
        for byte in body.chunks(1) {
            if decoder.push(byte).unwrap() {
                break;
            }
        }
        assert_eq!(decoder.finish().unwrap(), b"ID3");
    }
    #[test]
    fn rejects_provider_failure_after_audio() {
        for failure in [
            r#"{"error":{"message":"stream interrupted"}}"#,
            r#"{"choices":[{"finish_reason":"error"}]}"#,
        ] {
            let body = format!(
                "data: {{\"choices\":[{{\"delta\":{{\"audio\":{{\"data\":\"UklGRg==\"}}}}}}]}}\n\ndata: {failure}\n\ndata: [DONE]\n"
            );
            assert!(decode_audio_sse(body.as_bytes()).unwrap_err().to_string().contains("generation failed"));
        }
    }
    #[test]
    fn requires_complete_nonempty_wav_frames() {
        let mut audio = std::io::Cursor::new(Vec::new());
        let spec = hound::WavSpec { channels: 1, sample_rate: 8000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut writer = hound::WavWriter::new(&mut audio, spec).unwrap();
        writer.write_sample(1_i16).unwrap();
        writer.finalize().unwrap();
        let complete = audio.into_inner();
        assert_eq!(wav_duration(&complete).unwrap(), 1.0 / 8000.0);
        assert!(wav_duration(&complete[..complete.len()-1]).is_err());
        assert!(wav_duration(b"RIFF\x04\0\0\0WAVE").is_err());
    }
    #[test]
    fn rejects_incomplete_streams() { assert!(decode_audio_sse(b"data: {}\n").is_err()); }
}
