use serde_json::{Value, json};
use std::{net::TcpListener, path::Path, time::Duration};
use tokio::{
    process::{Child, Command},
    time::{sleep, timeout},
};

const TOOLS: [&str; 7] = ["stems", "midi", "restore", "recognise", "effects", "foley", "voice"];

async fn studio(root: &Path, http: &reqwest::Client) -> anyhow::Result<(Child, String)> {
    let socket = TcpListener::bind(("127.0.0.1", 0))?;
    let address = socket.local_addr()?;
    drop(socket);
    let server = Command::new(env!("CARGO_BIN_EXE_music-server"))
        .env("YUE_STUDIO_PORT", address.port().to_string())
        .env("YUE_STUDIO_DATA_ROOT", root.join("data"))
        .env("YUE_ENGINE_BIN", root.join("absent-engine"))
        .env("TIMONCOOL_SHARED_DIR", root.join("registry"))
        .env("DO_NOT_TRACK", "0")
        .env("STUDIO_TELEMETRY", "1")
        .env("STUDIO_HUB_URL", format!("http://{address}/fixture-hub"))
        .env("TEMP", root)
        .env("TMP", root)
        .env("TMPDIR", root)
        .kill_on_drop(true)
        .spawn()?;
    let base = format!("http://{address}");
    timeout(Duration::from_secs(30), async {
        while !http.get(format!("{base}/health")).send().await.is_ok_and(|r| r.status().is_success()) {
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await?;
    Ok((server, base))
}

async fn devices(http: &reqwest::Client, base: &str) -> anyhow::Result<Value> {
    Ok(http.get(format!("{base}/v1/tools/devices")).send().await?.error_for_status()?.json::<Value>().await?["tools"].clone())
}

async fn mcp(http: &reqwest::Client, base: &str, tool: &str, args: Value) -> anyhow::Result<Value> {
    let reply: Value = http
        .post(format!("{base}/mcp"))
        .header("Accept", "application/json, text/event-stream")
        .json(&json!({"jsonrpc":"2.0", "id":1, "method":"tools/call", "params":{"name":tool, "arguments":args}}))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert_ne!(reply["result"]["isError"], true, "{reply}");
    Ok(reply["result"]["structuredContent"].clone())
}

#[tokio::test]
async fn every_tool_names_where_it_computes_and_a_choice_survives_a_restart() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let http = reqwest::Client::builder().no_proxy().build()?;
    let (mut server, base) = studio(root.path(), &http).await?;

    let tools = devices(&http, &base).await?;
    for tool in TOOLS {
        assert!(["auto", "cuda", "cpu"].iter().any(|device| tools[tool]["device"] == *device), "{tool}: {tools}");
        assert!(tools[tool].get("auto").is_some(), "{tool}: {tools}");
    }

    let saved = http.put(format!("{base}/v1/tools/devices/midi")).json(&json!({"device": "cpu"})).send().await?;
    assert!(saved.status().is_success());
    let saved: Value = saved.json().await?;
    assert_eq!(saved["tools"]["midi"]["device"], "cpu");
    assert_eq!(saved["tools"]["effects"]["device"], "auto", "one tool's choice is not another's");

    for tool in ["stems", "recognise"] {
        let saved = http.put(format!("{base}/v1/tools/devices/{tool}")).json(&json!({"device": "cpu"})).send().await?;
        assert!(saved.status().is_success(), "{tool}");
    }
    let changed = mcp(&http, &base, "tool_device_set", json!({"tool": "foley", "device": "cpu"})).await?;
    assert_eq!(changed["tools"]["foley"]["device"], "cpu");

    server.kill().await?;
    let (mut server, base) = studio(root.path(), &http).await?;
    let tools = mcp(&http, &base, "tool_devices_get", json!({})).await?;
    for tool in ["midi", "stems", "recognise", "foley"] {
        assert_eq!(tools["tools"][tool]["device"], "cpu", "{tool} after a restart");
    }
    assert_eq!(tools["tools"]["restore"]["device"], "cpu", "a tool never set follows the stems until it is chosen");
    server.kill().await?;
    Ok(())
}

#[tokio::test]
async fn a_tool_or_a_device_the_studio_does_not_know_is_refused_and_changes_nothing() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let http = reqwest::Client::builder().no_proxy().build()?;
    let (mut server, base) = studio(root.path(), &http).await?;
    let before = devices(&http, &base).await?;

    let unknown_tool = http.put(format!("{base}/v1/tools/devices/karaoke")).json(&json!({"device": "cpu"})).send().await?;
    assert_eq!(unknown_tool.status(), 404);
    assert!(unknown_tool.json::<Value>().await?["error"].as_str().is_some_and(|text| text.contains("karaoke")));

    for body in [json!({"device": "fpga"}), json!({}), json!({"device": 3})] {
        let refused = http.put(format!("{base}/v1/tools/devices/midi")).json(&body).send().await?;
        assert!(refused.status().is_client_error(), "{body}");
    }
    assert_eq!(devices(&http, &base).await?, before);
    server.kill().await?;
    Ok(())
}
