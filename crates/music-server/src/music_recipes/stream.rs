//! A bounded, transient preview per active job. No audio is sent to a
//! different job and late listeners hear the beginning, not a partial WAV.
use super::*;
use base64::Engine as _;
use bytes::Bytes;
use eventsource_stream::Eventsource;
use futures_util::StreamExt as _;
use std::sync::{LazyLock, Mutex};
use tokio::sync::watch;

type Chunks = watch::Receiver<Vec<Bytes>>;
static FEEDS: LazyLock<Mutex<BTreeMap<String, Chunks>>> = LazyLock::new(Mutex::default);

pub(crate) struct Preview {
    id: String,
    chunks: watch::Sender<Vec<Bytes>>,
}

impl Drop for Preview {
    fn drop(&mut self) {
        FEEDS.lock().unwrap().remove(&self.id);
    }
}

pub(crate) async fn preview(Path(id): Path<String>) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    let rx = FEEDS
        .lock()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "No active preview for this song.".into()))?;
    let stream = futures_util::stream::unfold((rx, 0), |(mut rx, offset)| async move {
        loop {
            let chunk = rx.borrow_and_update().get(offset).cloned();
            if let Some(chunk) = chunk {
                return Some((Ok::<_, std::convert::Infallible>(chunk), (rx, offset + 1)));
            }
            rx.changed().await.ok()?;
        }
    });
    Ok(axum::response::Response::builder()
        .header("content-type", "audio/wav")
        .header("cache-control", "no-store")
        .body(axum::body::Body::from_stream(stream))
        .unwrap())
}

impl Preview {
    pub(super) fn start(id: &str) -> Self {
        let (chunks, rx) = watch::channel(vec![]);
        FEEDS.lock().unwrap().insert(id.into(), rx);
        Self { id: id.into(), chunks }
    }

    pub(super) fn push(&self, mut wav: Vec<u8>) -> anyhow::Result<()> {
        ensure!(
            wav.len() >= 44
                && wav.starts_with(b"RIFF")
                && &wav[8..16] == b"WAVEfmt "
                && &wav[20..24] == [1, 0, 2, 0]
                && wav[24..28] == 48000_u32.to_le_bytes()
                && wav[34..36] == [16, 0]
                && &wav[36..40] == b"data"
                && wav.len() % 4 == 0,
            "Expected stereo PCM16 48 kHz preview"
        );
        let chunks = self.chunks.borrow();
        ensure!(
            chunks.len() < 16384 && chunks.iter().map(Bytes::len).sum::<usize>() + wav.len() <= 128 * 1024 * 1024,
            "Preview exceeds size limit"
        );
        let first = chunks.is_empty();
        drop(chunks);
        // RIFF unknown length, followed by PCM only, not concatenated RIFF headers.
        wav[4..8].fill(255);
        wav[40..44].fill(255);
        let data = Bytes::from(wav).slice(if first { 0 } else { 44 }..);
        self.chunks.send_modify(|chunks| chunks.push(data));
        Ok(())
    }

    pub(super) async fn hotstep(&self, mut reply: reqwest::Response) -> anyhow::Result<()> {
        let mut pending = Vec::new();
        while let Some(chunk) = reply.chunk().await? {
            pending.extend_from_slice(&chunk);
            while pending.len() >= 8 {
                let size = u32::from_le_bytes(pending[4..8].try_into().unwrap()) as usize + 8;
                ensure!((44..=32 * 1024 * 1024).contains(&size), "Invalid preview length");
                if pending.len() < size {
                    break;
                }
                self.push(pending.drain(..size).collect())?;
            }
        }
        ensure!(pending.is_empty(), "Incomplete audio preview");
        Ok(())
    }

    pub(crate) async fn acpp(
        &self,
        server: &acpp_server::Server,
        id: &str,
        body: Value,
        stop: &AtomicBool,
    ) -> anyhow::Result<Value> {
        let config: Value = serde_json::from_slice(&std::fs::read(server.config().config_path())?)?;
        let port = u16::try_from(config["port"].as_u64().context("Missing local server port")?)?;
        let run = async {
            let http = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()?;
            let reply = http
                .post(format!("http://127.0.0.1:{port}/v1/tasks/stream"))
                .json(&json!({"model":id,"stream_format":"sse","request":body}))
                .send()
                .await?
                .error_for_status()?;
            let mut events = reply.bytes_stream().eventsource();
            while let Some(event) = events.next().await {
                let data = event?.data;
                if data == "[DONE]" {
                    break;
                }
                let mut event: Value = serde_json::from_str(&data)?;
                match event["type"].as_str() {
                    Some("task.stream.done") => return Ok(event["result"].take()),
                    Some("task.stream.event") => {
                        if let Some(wav) = event["event"]["audio"].as_str().filter(|s| !s.is_empty()) {
                            self.push(base64::engine::general_purpose::STANDARD.decode(wav)?)?;
                        }
                    }
                    Some("error") => anyhow::bail!("audio.cpp: {}", event["error"]["message"]),
                    _ => {}
                }
            }
            anyhow::bail!("Audio stream ended without a final song")
        };
        tokio::select! {
            result = tokio::time::timeout(Duration::from_secs(3600),run) => result?,
            _ = cancelled(stop) => anyhow::bail!("Stopped."),
        }
    }
}

pub(super) async fn cancelled(stop: &AtomicBool) {
    while !stop.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn late_listener_gets_one_header_all_frames_and_eof() {
        let id = "preview-test";
        let stream = Preview::start(id);
        let mut data = vec![0; 48];
        data[0..4].copy_from_slice(b"RIFF");
        data[8..16].copy_from_slice(b"WAVEfmt ");
        data[20..24].copy_from_slice(&[1, 0, 2, 0]);
        data[24..28].copy_from_slice(&48000u32.to_le_bytes());
        data[34] = 16;
        data[36..40].copy_from_slice(b"data");
        data[44] = 1;
        stream.push(data.clone()).unwrap();
        let response = preview(Path(id.into())).await.ok().unwrap();
        data[44] = 2;
        stream.push(data).unwrap();
        drop(stream);
        let audio = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
        assert_eq!(audio.len(), 52);
        assert_eq!((audio[44], audio[48]), (1, 2));
        assert!(preview(Path(id.into())).await.is_err());
    }
}
