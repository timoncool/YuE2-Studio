//! The studio from another computer: off unless the user turns it on.
//!
//! Turned on, the service listens on every address instead of loopback only,
//! and hands a browser the same interface the window shows. The studio's own
//! window and agents on this computer come in over loopback and are let
//! through as before; anything from the network needs the access key - once
//! in the address (`?key=`, which is then kept as a cookie), as a cookie, or as
//! a bearer token. The engines stay on loopback either way.

use std::net::SocketAddr;
use std::sync::{Mutex, OnceLock};

use axum::{
    extract::{ConnectInfo, Request},
    http::{header, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// The setting as it is kept.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct NetworkAccess {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub key: String,
}

fn setting() -> &'static Mutex<NetworkAccess> {
    static SETTING: OnceLock<Mutex<NetworkAccess>> = OnceLock::new();
    SETTING.get_or_init(|| Mutex::new(NetworkAccess::default()))
}

/// Whether the running service listens on the network: what the setting was
/// when it started, since the address is bound once.
fn listening() -> &'static OnceLock<bool> {
    static LISTENING: OnceLock<bool> = OnceLock::new();
    &LISTENING
}

pub fn current() -> NetworkAccess {
    setting().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
}

pub(super) fn set(access: NetworkAccess) {
    *setting().lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = access;
}

/// Loads the kept setting at the service's start and says which address to
/// bind: every address when it is on, loopback otherwise. A setting turned on
/// in the file by hand has no key yet and gets one here; the second value says
/// the setting changed and is to be saved.
pub fn start(saved: Option<NetworkAccess>) -> ([u8; 4], bool) {
    let mut saved = saved.unwrap_or_default();
    let keyed = saved.enabled && saved.key.is_empty();
    if keyed {
        saved.key = new_key();
    }
    let open = saved.enabled;
    set(saved);
    let _ = listening().set(open);
    (if open { [0, 0, 0, 0] } else { [127, 0, 0, 1] }, keyed)
}

/// 148 random bits: the random parts of two version 7 ids.
fn new_key() -> String {
    format!("{}{}", uuid::Uuid::now_v7().simple(), uuid::Uuid::now_v7().simple())
}

/// The addresses of this computer another one on the network reaches it at.
fn local_addresses() -> Vec<String> {
    // the address the system would send from, without sending anything
    let mut found = Vec::new();
    if let Ok(socket) = std::net::UdpSocket::bind("0.0.0.0:0") {
        if socket.connect("192.168.0.1:9").is_ok() {
            if let Ok(address) = socket.local_addr() {
                if !address.ip().is_loopback() && !address.ip().is_unspecified() {
                    found.push(address.ip().to_string());
                }
            }
        }
    }
    found
}

/// Whether a request comes from this computer itself. A tunnel or reverse
/// proxy on this computer (cloudflared, ngrok, nginx) forwards the network
/// from loopback, and says so in a forwarding header; the studio's window and
/// agents send none.
fn from_this_computer(peer: &SocketAddr, headers: &axum::http::HeaderMap) -> bool {
    const FORWARDED: [&str; 5] = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip", "cf-connecting-ip"];
    peer.ip().is_loopback() && !FORWARDED.iter().any(|name| headers.contains_key(*name))
}

/// Whether a page of another site sent this from the person's own browser, which reaches loopback like the window
/// does. The window, a dev server and other pages on this computer send a loopback origin, a page opened at the
/// studio's network address sends that address (or names it in X-Forwarded-Host behind a proxy), agents send none.
fn from_another_site(headers: &axum::http::HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else { return false };
    let Some(authority) = origin.to_str().ok().and_then(|origin| origin.split_once("://")).map(|(_, authority)| authority) else { return true };
    if loopback_host(authority) {
        return false;
    }
    // a reverse proxy (nginx's proxy_pass) hands the studio its own Host and the page's name as X-Forwarded-Host
    let forwarded = headers.get("x-forwarded-host").and_then(|host| host.to_str().ok()).and_then(|hosts| hosts.split(',').next()).map(str::trim);
    let asked = [headers.get(header::HOST).and_then(|host| host.to_str().ok()), forwarded];
    !asked.iter().flatten().any(|host| host.eq_ignore_ascii_case(authority))
}

/// A host, with or without its port, that can only be this computer. A site whose name was pointed at 127.0.0.1
/// (DNS rebinding) is asked for by that name.
pub(crate) fn loopback_host(authority: &str) -> bool {
    let host = match authority.strip_prefix('[') {
        Some(bracketed) => bracketed.split(']').next().unwrap_or_default(),
        None => authority.rsplit_once(':').filter(|(_, port)| port.bytes().all(|byte| byte.is_ascii_digit())).map_or(authority, |(host, _)| host),
    };
    host.eq_ignore_ascii_case("localhost") || host.to_ascii_lowercase().ends_with(".localhost") || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// CORS answers pages of this computer only: a dev server on another port, the window.
pub fn cors() -> tower_http::cors::CorsLayer {
    use tower_http::cors::{AllowOrigin, Any, CorsLayer};
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin, _| {
            origin.to_str().ok().and_then(|origin| origin.split_once("://")).is_some_and(|(_, authority)| loopback_host(authority))
        }))
        .allow_methods(Any)
        .allow_headers(Any)
        .expose_headers([header::ETAG, crate::song_midi::ORIGIN_HEADER])
}

/// The setting for the page. The key is shown only to this computer.
pub async fn status(ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: axum::http::HeaderMap) -> Json<Value> {
    let access = current();
    let local = from_this_computer(&peer, &headers);
    Json(json!({
        "enabled": access.enabled,
        "key": if local { Some(access.key) } else { None },
        "listening": listening().get().copied().unwrap_or(false),
        "addresses": if local { local_addresses() } else { Vec::new() },
        "port": crate::listen_port(),
    }))
}

#[derive(Debug, Deserialize)]
pub struct AccessChange {
    #[serde(default)]
    enabled: Option<bool>,
    /// A new key replaces the old one; every browser signed in with it is out.
    #[serde(default)]
    new_key: bool,
}

impl AccessChange {
    fn apply(self, access: &mut NetworkAccess) {
        if let Some(enabled) = self.enabled {
            access.enabled = enabled;
        }
        if self.new_key || (access.enabled && access.key.is_empty()) {
            access.key = new_key();
        }
    }
}

/// Turns access on or off, or makes a new key. Only from this computer.
pub async fn change(
    axum::extract::State(state): axum::extract::State<crate::AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: axum::http::HeaderMap,
    Json(change): Json<AccessChange>,
) -> Result<Json<Value>, (StatusCode, Json<crate::ApiError>)> {
    if !from_this_computer(&peer, &headers) {
        return Err(crate::api_error(StatusCode::FORBIDDEN, "access from the network is changed on the studio's own computer".into()));
    }
    crate::persist_studio_settings(&state, |settings| {
        change.apply(settings.network.as_mut().expect("live settings include network access"));
        Ok(())
    }).await?;
    Ok(status(ConnectInfo(peer), headers).await)
}

/// The key a request carries: `?key=`, the cookie, or a bearer token.
fn carried_key(request: &Request) -> Option<String> {
    let from_query = request.uri().query().and_then(|query| query.split('&').find_map(|pair| pair.strip_prefix("key=")).map(str::to_string));
    let from_cookie = request
        .headers()
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok())
        .and_then(|cookies| cookies.split(';').find_map(|pair| pair.trim().strip_prefix("studio_key=")).map(str::to_string));
    let from_bearer = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(str::to_string);
    from_query.or(from_cookie).or(from_bearer)
}

/// Compares keys in time that does not depend on where they differ.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

/// Lets this computer through, and the network only with the key.
pub async fn guard(ConnectInfo(peer): ConnectInfo<SocketAddr>, request: Request, next: Next) -> Response {
    let shown = |name: header::HeaderName| request.headers().get(name).map(|value| String::from_utf8_lossy(value.as_bytes()).into_owned()).unwrap_or_default();
    if from_another_site(request.headers()) {
        eprintln!("[ERROR] refused {} {}: a page of {} is not the studio's", request.method(), request.uri().path(), shown(header::ORIGIN));
        return (StatusCode::FORBIDDEN, "A page of another site cannot use the studio.").into_response();
    }
    if from_this_computer(&peer, request.headers()) {
        if !request.headers().get(header::HOST).and_then(|host| host.to_str().ok()).is_none_or(loopback_host) {
            eprintln!("[ERROR] refused {} {}: asked for as {}, not 127.0.0.1 or localhost", request.method(), request.uri().path(), shown(header::HOST));
            return (StatusCode::FORBIDDEN, "The studio answers this computer at 127.0.0.1 or localhost only.").into_response();
        }
        return next.run(request).await;
    }
    let access = current();
    if !access.enabled || access.key.is_empty() {
        return (StatusCode::FORBIDDEN, "Access from the network is off. Turn it on in the studio: Settings - Appearance - Access from the network.").into_response();
    }
    match carried_key(&request) {
        Some(key) if same(&key, &access.key) => {
            // a key in the address becomes a cookie, and the address loses it
            let in_query = request.uri().query().is_some_and(|query| query.split('&').any(|pair| pair.starts_with("key=")));
            if in_query {
                let path = request.uri().path().to_string();
                let rest: Vec<&str> = request.uri().query().unwrap_or_default().split('&').filter(|pair| !pair.starts_with("key=")).collect();
                let location = if rest.is_empty() { path } else { format!("{path}?{}", rest.join("&")) };
                return Response::builder()
                    .status(StatusCode::SEE_OTHER)
                    .header(header::LOCATION, location)
                    .header(header::SET_COOKIE, format!("studio_key={}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000", access.key))
                    .body(axum::body::Body::empty())
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
            }
            next.run(request).await
        }
        _ => {
            let path = request.uri().path();
            if path.starts_with("/v1") || path.starts_with("/mcp") || path.starts_with("/setup") || path.starts_with("/engine") || path == "/health" {
                (StatusCode::UNAUTHORIZED, "the access key is missing or wrong").into_response()
            } else {
                (StatusCode::UNAUTHORIZED, [(header::CONTENT_TYPE, "text/html; charset=utf-8")], SIGN_IN).into_response()
            }
        }
    }
}

const SIGN_IN: &str = r#"<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Studio</title>
<style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0}form{display:grid;gap:12px;width:min(360px,90vw)}input,button{font-size:16px;padding:10px 12px;border-radius:10px;border:1px solid #444;background:#1c1c1c;color:#eee}button{background:#db2777;border:0;font-weight:600}p{color:#aaa;font-size:14px;margin:0}</style></head>
<body><form method="get"><p>Access key - shown in the studio under Settings, Appearance, Access from the network.</p><input name="key" autocomplete="off" autofocus placeholder="Access key"><button>Open the studio</button></form></body></html>"#;

/// The window's own files, handed over by the desktop shell: path to bytes
/// and media type. Absent when the service runs on its own.
pub type AssetSource = Box<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>;

fn assets() -> &'static OnceLock<AssetSource> {
    static ASSETS: OnceLock<AssetSource> = OnceLock::new();
    &ASSETS
}

pub fn set_asset_source(source: AssetSource) {
    let _ = assets().set(source);
}

/// The interface for a browser: `/` is the page, anything else a file of it.
pub async fn interface(request: Request) -> Response {
    let Some(source) = assets().get() else {
        return (StatusCode::NOT_FOUND, "this service has no interface of its own; open the studio window").into_response();
    };
    let path = request.uri().path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    match source(path).or_else(|| (!path.contains('.')).then(|| source("index.html")).flatten()) {
        Some((bytes, mime)) => ([(header::CONTENT_TYPE, mime)], bytes).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_network_save_keeps_access_disabled_and_the_old_key() {
        for corrupt in [true, false] {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("settings.json");
            let before = NetworkAccess { enabled: false, key: "original-key".into() };
            let mut current: crate::PersistedStudioSettings = serde_json::from_value(json!({
                "configuration": crate::initial_configuration(),
                "lyrics_sync": crate::lyrics_sync::LyricsSyncConfig::default(),
                "network": before,
            })).unwrap();
            let (problem, code) = if corrupt {
                std::fs::write(&path, b"{").unwrap();
                let loaded = crate::load_studio_settings(&path, || panic!("Corrupt settings cannot select a GPU")).unwrap();
                (loaded.problem, "settings_corrupt")
            } else {
                crate::replace_studio_settings_file(&path, &current).unwrap();
                std::fs::create_dir(path.with_extension("json.part")).unwrap();
                (None, "settings_save_failed")
            };
            let original = std::fs::read(&path).unwrap();
            let mut staged = current.clone();
            let access = staged.network.as_mut().unwrap();
            AccessChange { enabled: Some(true), new_key: true }.apply(access);
            assert!(access.enabled);
            assert_ne!(access.key, before.key);
            let (status, Json(error)) = crate::save_studio_settings_update(&path, problem.as_ref(), staged, |staged| current = staged)
                .unwrap_err();
            assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
            assert_eq!(error.code, Some(code));
            assert_eq!(current.network, Some(before));
            assert_eq!(std::fs::read(path).unwrap(), original);
        }
    }

    #[tokio::test]
    async fn cross_origin_loopback_response_exposes_stem_etag_and_midi_origin() {
        use axum::{Router, body::Body, routing::get};
        use tower::ServiceExt;

        let origin = "http://tauri.localhost";
        let response = Router::new()
            .route("/stem.wav", get(|| async { ([(header::ETAG, "\"stem\"")], "audio") }))
            .layer(cors())
            .oneshot(Request::builder()
                .uri("http://127.0.0.1:8085/stem.wav")
                .header(header::ORIGIN, origin)
                .body(Body::empty()).unwrap())
            .await.unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], origin);
        let exposed = response.headers()[header::ACCESS_CONTROL_EXPOSE_HEADERS].to_str().unwrap();
        for expected in ["etag", "x-midi-origin"] {
            assert!(exposed.split(',').any(|name| name.trim().eq_ignore_ascii_case(expected)));
        }
    }

    #[test]
    fn a_forwarded_request_is_not_this_computer() {
        let loopback: SocketAddr = "127.0.0.1:50000".parse().unwrap();
        let mut headers = axum::http::HeaderMap::new();
        assert!(from_this_computer(&loopback, &headers));
        headers.insert("x-forwarded-for", "203.0.113.7".parse().unwrap());
        assert!(!from_this_computer(&loopback, &headers));
        let lan: SocketAddr = "192.168.1.20:50000".parse().unwrap();
        assert!(!from_this_computer(&lan, &axum::http::HeaderMap::new()));
    }

    #[test]
    fn a_page_of_another_site_is_refused_and_the_window_is_not() {
        let headers = |origin: Option<&str>, host: &str| {
            let mut headers = axum::http::HeaderMap::new();
            headers.insert(header::HOST, host.parse().unwrap());
            if let Some(origin) = origin {
                headers.insert(header::ORIGIN, origin.parse().unwrap());
            }
            headers
        };
        assert!(!from_another_site(&headers(None, "127.0.0.1:8085")));
        assert!(!from_another_site(&headers(Some("http://127.0.0.1:8085"), "127.0.0.1:8085")));
        assert!(!from_another_site(&headers(Some("http://localhost:5173"), "127.0.0.1:8085")));
        assert!(!from_another_site(&headers(Some("http://tauri.localhost"), "127.0.0.1:8085")));
        assert!(!from_another_site(&headers(Some("http://[::1]:8085"), "[::1]:8085")));
        assert!(!from_another_site(&headers(Some("http://192.168.1.5:8085"), "192.168.1.5:8085")));
        assert!(from_another_site(&headers(Some("https://evil.example"), "127.0.0.1:8085")));
        assert!(from_another_site(&headers(Some("null"), "127.0.0.1:8085")));
        assert!(from_another_site(&headers(Some("http://192.168.1.9:8085"), "192.168.1.5:8085")));
        let mut proxied = headers(Some("https://music.example"), "127.0.0.1:8085");
        proxied.insert("x-forwarded-host", "music.example".parse().unwrap());
        assert!(!from_another_site(&proxied), "a reverse proxy names the page's host in X-Forwarded-Host");
        assert!(loopback_host("127.0.0.1:8085") && loopback_host("localhost") && loopback_host("[::1]:8085"));
        assert!(!loopback_host("evil.example:8085") && !loopback_host("192.168.1.5:8085"));
    }

    #[test]
    fn keys_compare_only_equal() {
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "ab"));
    }
}
