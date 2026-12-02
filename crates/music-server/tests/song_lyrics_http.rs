use reqwest::{Client, StatusCode};
use serde_json::{Value, json};
use std::{net::TcpListener, time::Duration};
use tokio::{process::Command, time::{sleep, timeout}};

async fn assert_saved_song(
    http: &Client,
    url: &str,
    lyrics: &str,
    title: &str,
    note: &str,
) -> anyhow::Result<()> {
    let song: Value = http.get(url).send().await?.error_for_status()?.json().await?;
    assert_eq!(song["lyrics"], lyrics);
    assert_eq!(song["title"], title);
    assert_eq!(song["metadata"]["note"], note);
    Ok(())
}

#[tokio::test]
async fn song_lyrics_are_updated_through_http_and_mcp() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let http = Client::builder().no_proxy().timeout(Duration::from_secs(10)).build()?;
    let socket = TcpListener::bind(("127.0.0.1", 0))?;
    let address = socket.local_addr()?;
    drop(socket);
    let mut server = Command::new(env!("CARGO_BIN_EXE_music-server"))
        .env("YUE_STUDIO_PORT", address.port().to_string())
        .env("YUE_STUDIO_DATA_ROOT", root.path().join("data"))
        .env("YUE_ENGINE_BIN", root.path().join("absent-engine"))
        .env("TIMONCOOL_SHARED_DIR", root.path().join("registry"))
        .env("DO_NOT_TRACK", "1")
        .env("STUDIO_TELEMETRY", "0")
        .env("TEMP", root.path())
        .env("TMP", root.path())
        .env("TMPDIR", root.path())
        .kill_on_drop(true)
        .spawn()?;
    let base = format!("http://{address}");
    timeout(Duration::from_secs(30), async {
        while !http.get(format!("{base}/health")).send().await.is_ok_and(|r| r.status().is_success()) {
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await?;

    let title = "A library song";
    let note = "Keep this note";
    let song: Value = http
        .post(format!("{base}/v1/library/songs"))
        .json(&json!({
            "title": title,
            "lyrics": "Original lyrics",
            "metadata": {"note": note},
            "engine_id": "fixture"
        }))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let id = song["id"].as_str().ok_or_else(|| anyhow::anyhow!("missing song id: {song}"))?;
    let song_url = format!("{base}/v1/library/songs/{id}");

    let http_lyrics = "First line\nSecond line";
    let updated = http
        .put(format!("{song_url}/lyrics"))
        .json(&json!({"lyrics": http_lyrics}))
        .send()
        .await?;
    assert_eq!(updated.status(), StatusCode::OK);
    assert_saved_song(&http, &song_url, http_lyrics, title, note).await?;

    let missing = http
        .put(format!("{base}/v1/library/songs/missing/lyrics"))
        .json(&json!({"lyrics": http_lyrics}))
        .send()
        .await?;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    assert_eq!(missing.json::<Value>().await?["code"], "song_not_found");

    let mcp_lyrics = "Words set through MCP";
    let reply: Value = http
        .post(format!("{base}/mcp"))
        .header("Accept", "application/json, text/event-stream")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "library_song_lyrics_set",
                "arguments": {"song_id": id, "lyrics": mcp_lyrics}
            }
        }))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert_eq!(reply["result"]["isError"], false, "{reply}");
    assert_eq!(reply["result"]["structuredContent"]["lyrics"], mcp_lyrics);
    assert_saved_song(&http, &song_url, mcp_lyrics, title, note).await?;

    server.kill().await?;
    Ok(())
}
