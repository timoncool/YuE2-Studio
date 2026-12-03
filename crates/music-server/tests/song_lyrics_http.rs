use reqwest::StatusCode;
use serde_json::{Value, json};
use std::{net::TcpListener, time::Duration};
use tokio::{
    process::Command,
    time::{sleep, timeout},
};

#[tokio::test]
async fn replaces_only_song_lyrics_through_http_and_mcp() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()?;
    let socket = TcpListener::bind(("127.0.0.1", 0))?;
    let address = socket.local_addr()?;
    drop(socket);
    let base = format!("http://{address}");
    let mut server = Command::new(env!("CARGO_BIN_EXE_music-server"))
        .env("YUE_STUDIO_PORT", address.port().to_string())
        .env("YUE_STUDIO_DATA_ROOT", root.path().join("data"))
        .env("YUE_ENGINE_BIN", root.path().join("absent-engine"))
        .env("TIMONCOOL_SHARED_DIR", root.path().join("registry"))
        .env("DO_NOT_TRACK", "0")
        .env("STUDIO_TELEMETRY", "1")
        .env("STUDIO_HUB_URL", format!("{base}/fixture-hub"))
        .env("TEMP", root.path())
        .env("TMP", root.path())
        .env("TMPDIR", root.path())
        .kill_on_drop(true)
        .spawn()?;
    let health = format!("{base}/health");
    timeout(Duration::from_secs(30), async {
        while !http.get(&health).send().await.is_ok_and(|response| response.status().is_success()) {
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await?;

    let songs_url = format!("{base}/v1/library/songs");
    let title = "Original title";
    let note = "Keep this note";
    let created = http
        .post(&songs_url)
        .json(&json!({
            "title": title,
            "engine_id": "manual",
            "lyrics": "Original words",
            "metadata": { "note": note }
        }))
        .send()
        .await?;
    assert_eq!(created.status(), StatusCode::CREATED);
    let song: Value = created.json().await?;
    let id = song["id"].as_str().expect("created song has a string ID");
    let song_url = format!("{songs_url}/{id}");

    let missing = http
        .put(format!("{songs_url}/missing/lyrics"))
        .json(&json!({ "lyrics": "No song to update" }))
        .send()
        .await?;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    assert_eq!(missing.json::<Value>().await?["code"], "song_not_found");

    let lyrics_url = format!("{song_url}/lyrics");
    for (via, lyrics) in [("HTTP", "Words from PUT\nSecond line"), ("MCP", "Words from MCP")] {
        if via == "HTTP" {
            let updated = http.put(&lyrics_url).json(&json!({ "lyrics": lyrics })).send().await?;
            assert_eq!(updated.status(), StatusCode::OK);
        } else {
            let reply: Value = http
                .post(format!("{base}/mcp"))
                .header("Accept", "application/json, text/event-stream")
                .json(&json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": {
                        "name": "library_song_lyrics_set",
                        "arguments": { "song_id": id, "lyrics": lyrics }
                    }
                }))
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            assert_ne!(reply["result"]["isError"], true, "{reply}");
            assert_eq!(reply["result"]["structuredContent"]["lyrics"], lyrics, "{reply}");
        }

        let saved: Value = http.get(&song_url).send().await?.error_for_status()?.json().await?;
        assert_eq!(saved["lyrics"], lyrics, "{via}");
        assert_eq!(saved["title"], title, "{via}");
        assert_eq!(saved["metadata"]["note"], note, "{via}");
    }

    server.kill().await?;
    Ok(())
}
