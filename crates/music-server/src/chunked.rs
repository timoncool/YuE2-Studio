//! Fetching a large file over several connections at once.
//!
//! One connection per file is what the studio used to do, and on a twelve
//! gigabyte model that is one TCP stream deciding how long the user waits -
//! usually a small fraction of the line. Hugging Face serves ranges, so the
//! file is cut into pieces and several are fetched at a time.
//!
//! The shape of this is taken from Dub Studio, which learned it the hard way,
//! and the awkward parts of it are the point:
//!
//! * Four connections for the whole job, not four per file and not sixteen.
//!   Xet-CAS - where the alternative quantisations live - drops connections
//!   under heavier parallelism, and a dropped range leaves a hole in a file
//!   whose size is already correct, so nothing notices until the model fails
//!   to load.
//! * A range is only accepted when the server answers 206 and sends exactly
//!   the bytes asked for. Anything else is retried, up to eight times, with the
//!   progress of the failed attempt subtracted again.
//! * A piece counts as done only after its bytes are on the disk - `sync_data`
//!   first, then its offset is appended to the manifest beside the file. The
//!   other order survives a normal exit and loses to a power cut: the manifest
//!   would promise data that never landed, and the resumed download would skip
//!   a hole.
//! * One counted request per file. Hugging Face counts every request to
//!   `/resolve/` as a download and answers it with a redirect to a signed CDN
//!   address. The probe follows that redirect once and the pieces go to where it
//!   led, so a file is one download on the model's page whatever its size (#249).
//!   The signed address runs out after about an hour; the first piece that meets
//!   the refusal resolves it again, once.
//!
//! Where a server does not serve ranges, this falls back to reading the whole
//! body in order, which is what the studio did everywhere before.

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use futures_util::StreamExt;

/// The smallest piece worth a connection of its own.
const PIECE_MIN: u64 = 64 * 1024 * 1024;

/// How often a piece notes in the manifest how far it has come: what a download closed halfway fetches again.
const CHECKPOINT: u64 = 16 * 1024 * 1024;

/// The pieces a file of `total` bytes is fetched in, the first and the last byte of each: one per connection, fewer
/// for a file too small to be worth it. Hugging Face counts every request for a model file as a download of it, so
/// a file is a handful of requests whatever its size, and a dropped connection asks only for the rest of its piece.
fn pieces_of(total: u64) -> Vec<(u64, u64)> {
    if total == 0 {
        return Vec::new();
    }
    let count = total.div_ceil(PIECE_MIN).clamp(1, SLOTS as u64);
    let size = total.div_ceil(count);
    (0..count).map(|index| (index * size, ((index + 1) * size).min(total) - 1)).filter(|(start, _)| *start < total).collect()
}

/// Connections for the whole studio - not per file and not per panel.
///
/// Four is not shyness. Xet-CAS starts dropping connections above that, and a
/// dropped range is a hole in a file of exactly the right size. Four per file
/// looked fine until two panels downloaded at once: eight connections, and the
/// second download sat at nought bytes while the first ran. Hence one budget,
/// held by whoever is fetching a piece right now.
const SLOTS: usize = 4;

fn connections() -> &'static tokio::sync::Semaphore {
    static BUDGET: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    BUDGET.get_or_init(|| tokio::sync::Semaphore::new(SLOTS))
}

/// Attempts in a row that bring nothing before a piece gives up. Transient drops are normal on a twelve gigabyte
/// file, and an attempt that brought bytes starts the count again.
const RETRIES: u32 = 8;

/// How long a download may spend waiting to be let in before it gives up.
///
/// "Too many requests" is not a failure, it is a queue, and it must not count
/// against the attempts above: eight retries four hundred milliseconds apart
/// gave up after fourteen seconds and told the user their download was broken.
/// Hugging Face's limits clear in minutes, so the download waits minutes.
const RATE_LIMIT_BUDGET: std::time::Duration = std::time::Duration::from_secs(20 * 60);

static WAITING: Mutex<Vec<u64>> = Mutex::new(Vec::new());

struct Waiting(u64);

impl Waiting {
    async fn sleep(pause: Duration) {
        let seconds = pause.as_secs();
        WAITING.lock().unwrap().push(seconds);
        let _waiting = Self(seconds);
        tokio::time::sleep(pause).await;
    }
}

impl Drop for Waiting {
    fn drop(&mut self) {
        let mut waits = WAITING.lock().unwrap();
        let index = waits.iter().position(|&seconds| seconds == self.0).expect("server wait is registered");
        waits.swap_remove(index);
    }
}

/// Files being fetched right now. Every large download of the studio - a model set, a
/// runtime, a LoRA, the assistant's model - comes through `fetch`, so this is the one place
/// that knows whether the studio is downloading at all.
static FETCHING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Counts one fetch for as long as it lives, a cancelled one included.
struct Fetching;

impl Fetching {
    fn start() -> Self {
        FETCHING.fetch_add(1, Ordering::Relaxed);
        Fetching
    }
}

impl Drop for Fetching {
    fn drop(&mut self) {
        FETCHING.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Holds the shutdown guard from the start of an install through its final status.
pub(crate) fn track_download() -> impl Drop {
    Fetching::start()
}

/// Whether a download or its installation is still in progress.
pub fn downloading() -> bool {
    FETCHING.load(Ordering::Relaxed) > 0
}

/// The longest outstanding server wait, if there is one.
pub fn waiting_for_server() -> Option<u64> {
    WAITING.lock().unwrap().iter().copied().max()
}

/// What Hugging Face says about the window we are in.
///
/// It does not send `Retry-After`. It implements the IETF RateLimit header
/// draft instead: `RateLimit: "resolvers";r=2871;t=143` - requests left in this
/// window, and seconds until it resets. Waiting on a guess when the server has
/// told you the number is how a download sits for fifteen seconds and walks
/// straight back into the same refusal.
fn window(response: &reqwest::Response) -> Option<Window> {
    let header = response.headers().get("ratelimit")?.to_str().ok()?;
    let field = |name: &str| {
        header
            .split(';')
            .filter_map(|part| part.trim().split_once('='))
            .find(|(key, _)| key.trim() == name)
            .and_then(|(_, value)| value.trim().parse::<u64>().ok())
    };
    Some(Window { remaining: field("r")?, resets_in: field("t").unwrap_or(300) })
}

#[derive(Debug, Clone, Copy)]
struct Window {
    remaining: u64,
    resets_in: u64,
}

/// Below this many requests left in the window, a download stops asking and
/// waits for the window to turn over. Hitting nought means every request -
/// including the ones already in flight - comes back 429, which is much more
/// expensive than pausing for a minute.
const KEEP_IN_RESERVE: u64 = 25;

fn http_date(value: &str, now: chrono::NaiveDateTime) -> Option<chrono::NaiveDateTime> {
    use chrono::format::{parse, Parsed, StrftimeItems};
    use chrono::Datelike;

    match value.split_once(',') {
        None => chrono::NaiveDateTime::parse_from_str(value, "%a %b %e %T %Y").ok(),
        Some((weekday, _)) if weekday.len() == 3 => {
            chrono::NaiveDateTime::parse_from_str(value, "%a, %d %b %Y %T GMT").ok()
        }
        Some(_) => {
            let mut date = Parsed::new();
            parse(&mut date, value, StrftimeItems::new("%A, %d-%b-%y %T GMT")).ok()?;
            // RFC 9110 interprets the two-digit year using a rolling 50-year limit.
            let limit = now.checked_add_months(chrono::Months::new(600))?;
            let mut year = limit.year() - (limit.year() - date.year_mod_100()?).rem_euclid(100);
            if year == limit.year()
                && (date.month()?, date.day()?, date.to_naive_time().ok()?) > (limit.month(), limit.day(), limit.time())
            {
                year -= 100;
            }
            date.set_year(i64::from(year)).ok()?;
            date.to_naive_datetime_with_offset(0).ok()
        }
    }
}

fn asked_to_wait(response: &reqwest::Response, whole_file: bool) -> Option<Duration> {
    use reqwest::StatusCode;

    let retry_after = response.headers().get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            let value = value.trim();
            value.parse::<u64>().ok().map(Duration::from_secs).or_else(|| {
                let now = chrono::Utc::now().naive_utc();
                let date = http_date(value, now)?;
                Some(date.signed_duration_since(now).to_std().unwrap_or(Duration::ZERO))
            })
        });
    let status = response.status();
    let transient = matches!(status, StatusCode::INTERNAL_SERVER_ERROR | StatusCode::BAD_GATEWAY | StatusCode::SERVICE_UNAVAILABLE | StatusCode::GATEWAY_TIMEOUT);
    match status {
        status if status == StatusCode::TOO_MANY_REQUESTS || (whole_file && transient) => Some(retry_after.unwrap_or_else(|| {
            let seconds = window(response).map(|window| window.resets_in).unwrap_or(30);
            Duration::from_secs(seconds.clamp(1, 310))
        })),
        _ if transient || (!whole_file && status == StatusCode::REQUEST_TIMEOUT) => retry_after.or_else(|| {
            window(response)
                .filter(|window| window.remaining < KEEP_IN_RESERVE)
                .map(|window| Duration::from_secs(window.resets_in))
        }),
        status if status.is_server_error() => retry_after,
        _ => None,
    }
}

/// What the server will let us do with this file.
#[derive(Debug, Clone, Copy)]
pub struct Plan {
    pub total: u64,
    pub ranged: bool,
}

/// The address each resolved download was asked for, by the address it was
/// redirected to: a signed CDN address runs out, and only the original can be
/// resolved again.
fn origins() -> &'static Mutex<HashMap<String, String>> {
    static ORIGINS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    ORIGINS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn remember(resolved: &str, asked: &str) {
    if resolved != asked {
        if let Ok(mut map) = origins().lock() {
            // an address resolved from another resolved one keeps the first original
            let first = map.get(asked).cloned().unwrap_or_else(|| asked.to_owned());
            map.insert(resolved.to_owned(), first);
        }
    }
}

fn origin_of(resolved: &str) -> Option<String> {
    origins().lock().ok().and_then(|map| map.get(resolved).cloned())
}

/// A redirected address the server no longer honours (its signature ran out):
/// resolved again, not retried as it is.
#[derive(Debug)]
struct Expired(String);

impl std::fmt::Display for Expired {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Expired {}

/// Asks for one byte, which answers both questions at once: how big the file
/// is, and whether ranges work at all. A HEAD answers the first only, and some
/// CDNs answer it differently from the GET that follows.
///
/// The address returned is where the server's redirect led (the url itself when
/// there was none): `fetch` takes its pieces from there, so the Hub counts the
/// file once.
pub async fn probe(http: &reqwest::Client, url: &str) -> Result<(Plan, String)> {
    let mirror = crate::net::mirror_url(url);
    probe_with_mirror(http, url, Some(&mirror)).await
}

pub(crate) async fn probe_with_mirror(http: &reqwest::Client, url: &str, mirror: Option<&str>) -> Result<(Plan, String)> {
    let mut unreachable = 0;
    let mut attempts = 0;
    let last = loop {
        attempts += 1;
        let error = match probe_once(http, url, None).await {
            Ok((plan, resolved)) => {
                remember(&resolved, url);
                return Ok((plan, resolved));
            }
            Err(error) => error,
        };
        if cannot_connect(&error) {
            unreachable += 1;
        }
        if error.is::<Refused>() || attempts == RETRIES || unreachable == CONNECT_RETRIES {
            break error;
        }
        tokio::time::sleep(Duration::from_millis(500 << (attempts - 1))).await;
    };
    let cannot_connect = unreachable == CONNECT_RETRIES;
    let proxy = match crate::net::route_for(url).filter(|_| cannot_connect) {
        Some(route) if !route.takes_connections().await => Some(route),
        _ => None,
    };
    let failure = if last.is::<Refused>() {
        format!("{last} (download: {url}){}", mirror_hint(&host(url)))
    } else {
        start_failure(url, attempts, cannot_connect, &format!("{last:#}"), proxy.as_ref())
    };
    if let Some(mirror) = mirror.filter(|&mirror| mirror != url && proxy.is_none()) {
        return Box::pin(probe_with_mirror(http, mirror, None)).await
            .map_err(|error| anyhow!("{failure}; mirror failed: {error}"));
    }
    Err(anyhow!("{failure}"))
}

/// Attempts at a host that cannot be connected to at all - no route, no DNS
/// answer, a refused or timed-out connection - before the download says so.
/// Each costs up to the connect timeout, and a blocked host stays blocked.
const CONNECT_RETRIES: u32 = 3;

/// Whether the request never reached the server: a connection that failed, not
/// an answer and not a dropped transfer.
fn cannot_connect(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| cause.downcast_ref::<reqwest::Error>().is_some_and(|error| error.is_connect()))
}

fn host(url: &str) -> String {
    reqwest::Url::parse(url).ok().and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_else(|| "unknown host".to_owned())
}

fn mirror_hint(host: &str) -> &'static str {
    if host == "huggingface.co" {
        ". Settings - Network can take models from the HF-Mirror instead"
    } else {
        ""
    }
}

/// Why a download could not start. The host is named on its own, so it
/// survives the statistics' removal of addresses: which server a network
/// cannot reach is the whole question.
fn start_failure(url: &str, attempts: u32, unreachable: bool, last: &str, proxy: Option<&crate::net::ProxyRoute>) -> String {
    let host = host(url);
    if let Some(proxy) = proxy.filter(|_| unreachable) {
        return format!("could not connect to {host} ({attempts} attempts) for {url} through a proxy: {last}. {}", proxy.did_not_connect());
    }
    let mirror = mirror_hint(&host);
    if unreachable {
        format!("could not connect to {host} ({attempts} attempts) for {url}: {last}{mirror}")
    } else {
        format!("could not start {url} from {host} after {attempts} attempts: {last}{mirror}")
    }
}

/// Sends one request, waiting out a server that is only busy.
///
/// The wait comes from the server's own `Retry-After` where it gives one. This
/// is where "too many requests" stops being an error: the caller sees either a
/// real answer or a real failure, never a queue.
async fn send(http: &reqwest::Client, url: &str, range: Option<String>, stop: Option<&AtomicBool>) -> Result<reqwest::Response> {
    let mut waited = std::time::Duration::ZERO;
    loop {
        let _slot = connections().acquire().await.context("wait for a connection")?;
        let mut request = http.get(url);
        if let Some(range) = &range {
            request = request.header(reqwest::header::RANGE, range);
        }
        if stop.is_some_and(|stop| stop.load(Ordering::Relaxed)) {
            bail!("cancelled");
        }
        let response = request.send().await.map_err(|error| {
            let target = error.url().and_then(reqwest::Url::host_str).map(str::to_owned).unwrap_or_else(|| host(url));
            let reason = if error.is_redirect() {
                format!("could not follow the redirect from {target}")
            } else if error.is_timeout() && !error.is_connect() {
                format!("{target} took too long to send response headers")
            } else {
                format!("request to {target} failed")
            };
            anyhow::Error::new(error).context(reason)
        })?;
        let Some(pause) = asked_to_wait(&response, range.is_none()) else {
            // Slow down before the wall, not after it. The window is five
            // minutes long and shared by every request from this machine, so a
            // download that spends the last of it earns a refusal for
            // everything else the studio is doing.
            if let Some(window) = window(&response).filter(|window| response.status().is_success() && window.remaining < KEEP_IN_RESERVE) {
                let pause = Duration::from_secs(window.resets_in.clamp(1, 310));
                drop(_slot);
                Waiting::sleep(pause).await;
            }
            return Ok(response);
        };
        let pause = pause.max(Duration::from_secs(1));
        if pause > RATE_LIMIT_BUDGET - waited {
            return Err(Refused::WaitLimit(format!(
                "{} answered {}; retrying as requested would exceed the wait limit of {} minutes. Wait and retry the install",
                response.url().host_str().unwrap_or("unknown host"), response.status(), RATE_LIMIT_BUDGET.as_secs() / 60,
            )).into());
        }
        waited += pause;
        // The permit is dropped before sleeping, so a server that is turning
        // us away does not also hold the studio's connections shut.
        drop(response);
        drop(_slot);
        Waiting::sleep(pause).await;
    }
}

async fn probe_once(http: &reqwest::Client, url: &str, stop: Option<&AtomicBool>) -> Result<(Plan, String)> {
    probe_once_with_range_fallback(http, url, stop, is_nvidia_download).await
}

fn is_nvidia_download(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("developer.download.nvidia.com")
        && url.port().is_none()
}

async fn probe_once_with_range_fallback(
    http: &reqwest::Client,
    url: &str,
    stop: Option<&AtomicBool>,
    allows_plain_get: impl Fn(&reqwest::Url) -> bool,
) -> Result<(Plan, String)> {
    let response = send(http, url, Some("bytes=0-0".into()), stop).await?;
    // NVIDIA's runtime CDN can refuse the one-byte range even when the same
    // URL allows a regular GET. This is not a retry of an access denial from
    // another host, including one reached by a redirect.
    if response.status() == reqwest::StatusCode::FORBIDDEN
        && allows_plain_get(response.url())
        && reqwest::Url::parse(url).is_ok_and(|source| allows_plain_get(&source))
    {
        // send has already released its permit; discard the refused body
        // before asking for another slot.
        drop(response);
        let get = send(http, url, None, stop);
        let response = match stop {
            Some(stop) => unless_stopped(stop, get).await?,
            None => get.await?,
        };
        let status = response.status();
        if status != reqwest::StatusCode::OK {
            let host = response.url().host_str().unwrap_or("unknown host");
            let message = format!("{host} answered {status} to the plain GET after rejecting the byte-range probe");
            return Err(Refused::Probe { status, message }.into());
        }
        let plan = Plan { total: response.content_length().unwrap_or(0), ranged: false };
        return Ok((plan, response.url().to_string()));
    }
    let resolved = response.url().to_string();
    if response.status() == reqwest::StatusCode::PARTIAL_CONTENT {
        let total = response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.rsplit('/').next())
            .and_then(|value| value.trim().parse::<u64>().ok())
            .unwrap_or(0);
        if total > 0 {
            return Ok((Plan { total, ranged: true }, resolved));
        }
    }
    let status = response.status();
    if !status.is_success() {
        let host = response.url().host_str().unwrap_or("unknown host");
        if status.is_redirection() {
            return Err(Refused::Probe { status, message: format!("{host} answered {status}, but its redirect did not lead to a download") }.into());
        }
        let failure = format!("{host} answered {status} to the byte-range request");
        if status.is_client_error() {
            return Err(Refused::Probe { status, message: failure }.into());
        }
        bail!("{failure}");
    }
    Ok((Plan { total: response.content_length().unwrap_or(0), ranged: false }, resolved))
}

/// A signed address ran out under a piece: the first piece to meet it resolves
/// the original again, and the rest find the new address already in place.
async fn refresh(http: &reqwest::Client, current: &tokio::sync::Mutex<String>, failed: &str, stop: &AtomicBool) -> Result<()> {
    let mut url = current.lock().await;
    if *url != failed {
        return Ok(());
    }
    let origin = origin_of(failed).ok_or_else(|| anyhow!("{failed} ran out and has no address to resolve it again from"))?;
    let (_, fresh) = probe_once(http, &origin, Some(stop)).await?;
    remember(&fresh, &origin);
    *url = fresh;
    Ok(())
}

/// A terminal refusal for a new probe; a request timeout may still be retried during signed-URL refresh.
#[derive(Debug)]
enum Refused {
    Probe { status: reqwest::StatusCode, message: String },
    WaitLimit(String),
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Probe { message, .. } | Self::WaitLimit(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for Refused {}

/// The manifest beside the part file: how far each piece of it has come.
pub fn manifest_path(part: &Path) -> PathBuf {
    let mut name = part.as_os_str().to_os_string();
    name.push(".pieces");
    PathBuf::from(name)
}

/// The manifest of the sixteen megabyte pieces earlier versions fetched a file in.
fn earlier_manifest_path(part: &Path) -> PathBuf {
    let mut name = part.as_os_str().to_os_string();
    name.push(".done");
    PathBuf::from(name)
}

/// How much of a download lies in its part file: what its manifest says of each piece, the part file being reserved
/// at the whole size; a part file without a manifest (a server without ranges) holds what it is long, and one left by
/// an earlier version's pieces starts over.
pub fn on_disk(part: &Path) -> u64 {
    let Ok(length) = std::fs::metadata(part).map(|meta| meta.len()) else { return 0 };
    if manifest_path(part).exists() {
        return progress_of(part, length).values().sum();
    }
    if earlier_manifest_path(part).exists() {
        return 0;
    }
    length
}

/// The mark of the manifest's first entry, which carries the size of the file the manifest was written for.
const WHOLE: u64 = u64::MAX;

fn entry(first: u64, second: u64) -> [u8; 16] {
    let mut entry = [0u8; 16];
    entry[..8].copy_from_slice(&first.to_le_bytes());
    entry[8..].copy_from_slice(&second.to_le_bytes());
    entry
}

/// A manifest as a download writes it, for the tests of what reads one: the file's size, then each piece's first
/// byte and how far it has come.
#[cfg(test)]
pub(crate) fn manifest_of(total: u64, notes: &[(u64, u64)]) -> Vec<u8> {
    std::iter::once(entry(WHOLE, total)).chain(notes.iter().map(|(start, have)| entry(*start, *have))).flatten().collect()
}

/// How far each piece has come, by its first byte: the furthest note of the manifest, which holds only for the file
/// size it was written for.
fn progress_of(part: &Path, total: u64) -> std::collections::HashMap<u64, u64> {
    let mut progress = std::collections::HashMap::new();
    let Ok(bytes) = std::fs::read(manifest_path(part)) else { return progress };
    let mut entries = bytes.chunks_exact(16).map(|entry| {
        let (first, second) = entry.split_at(8);
        (u64::from_le_bytes(first.try_into().unwrap_or_default()), u64::from_le_bytes(second.try_into().unwrap_or_default()))
    });
    if entries.next() != Some((WHOLE, total)) {
        return progress;
    }
    let lengths: std::collections::HashMap<u64, u64> = pieces_of(total).into_iter().map(|(start, end)| (start, end - start + 1)).collect();
    for (start, have) in entries {
        if lengths.get(&start).is_some_and(|length| have <= *length) {
            let noted = progress.entry(start).or_insert(0u64);
            *noted = (*noted).max(have);
        }
    }
    progress
}

/// A piece's progress, noted after its bytes reached the disk: the other order loses a power cut, the manifest
/// promising data that never landed.
fn note(file: &File, manifest: &Mutex<File>, start: u64, have: u64) {
    file.sync_data().ok();
    if let Ok(mut manifest) = manifest.lock() {
        manifest.write_all(&entry(start, have)).ok();
        manifest.sync_data().ok();
    }
}

#[cfg(windows)]
fn write_at(file: &File, buffer: &[u8], offset: u64) -> std::io::Result<usize> {
    use std::os::windows::fs::FileExt;
    file.seek_write(buffer, offset)
}

#[cfg(not(windows))]
fn write_at(file: &File, buffer: &[u8], offset: u64) -> std::io::Result<usize> {
    use std::os::unix::fs::FileExt;
    file.write_at(buffer, offset)
}

async fn unless_stopped<T>(stop: &AtomicBool, work: impl std::future::Future<Output = Result<T>>) -> Result<T> {
    tokio::select! {
        biased;
        () = async {
            while !stop.load(Ordering::Relaxed) {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        } => bail!("cancelled"),
        outcome = work => outcome,
    }
}

pub async fn fetch(
    http: &reqwest::Client,
    url: &str,
    part: &Path,
    plan: Plan,
    written: Arc<AtomicU64>,
    cancel: Arc<AtomicBool>,
) -> Result<()> {
    let _fetching = Fetching::start();
    if cancel.load(Ordering::Relaxed) {
        bail!("cancelled");
    }
    if let Some(parent) = part.parent() {
        std::fs::create_dir_all(parent).with_context(|| format!("create {}", parent.display()))?;
    }
    if !plan.ranged || plan.total == 0 {
        return unless_stopped(&cancel, whole(http, url, part, written, &cancel)).await;
    }

    // A manifest speaks of the part file it was written beside: left after that file was removed, or beside one of
    // another length, it notes bytes that are not there.
    let reserved = std::fs::metadata(part).is_ok_and(|meta| meta.len() == plan.total);
    let file = Arc::new(
        OpenOptions::new()
            .create(true)
            .write(true)
            .read(true)
            .open(part)
            .with_context(|| format!("open {}", part.display()))?,
    );
    file.set_len(plan.total).with_context(|| format!("reserve {} bytes", plan.total))?;

    std::fs::remove_file(earlier_manifest_path(part)).ok();
    let progress = if reserved { progress_of(part, plan.total) } else { std::collections::HashMap::new() };
    let mut noted = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(progress.is_empty())
        .append(!progress.is_empty())
        .open(manifest_path(part))
        .with_context(|| format!("open {}", manifest_path(part).display()))?;
    if progress.is_empty() {
        noted.write_all(&entry(WHOLE, plan.total)).with_context(|| format!("write {}", manifest_path(part).display()))?;
    }
    let manifest = Arc::new(Mutex::new(noted));

    let mut pieces = Vec::new();
    for (start, end) in pieces_of(plan.total) {
        let have = progress.get(&start).copied().unwrap_or(0);
        written.fetch_add(have, Ordering::Relaxed);
        if have < end - start + 1 {
            pieces.push((start, end, have));
        }
    }
    if pieces.is_empty() {
        file.sync_all().ok();
        std::fs::remove_file(manifest_path(part)).ok();
        return Ok(());
    }

    let queue = Arc::new(Mutex::new(std::collections::VecDeque::from(pieces)));
    // The caller's cancel flag is the stop flag: a piece that fails stops the
    // rest, and so does the user pressing cancel.
    let stop = cancel;
    let failure: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    // Shared, not copied: a signed address resolved again by one piece is the
    // address every other piece takes next.
    let current = Arc::new(tokio::sync::Mutex::new(url.to_string()));

    // Tasks, not connections: the semaphore above decides how many of them are
    // talking to a server at any moment, so a second download gets a turn.
    let workers = (0..SLOTS.min(queue.lock().map(|queue| queue.len()).unwrap_or(1)).max(1)).map(|_| {
        let (http, current, file, queue, written, stop, failure, manifest) = (
            http.clone(),
            current.clone(),
            file.clone(),
            queue.clone(),
            written.clone(),
            stop.clone(),
            failure.clone(),
            manifest.clone(),
        );
        async move {
            loop {
                if stop.load(Ordering::Relaxed) {
                    return;
                }
                let Some((start, end, have)) = ({ let mut queue = queue.lock().unwrap(); queue.pop_front() }) else { return };
                let work = piece(&http, &current, &file, start, end, have, &written, &stop, &manifest);
                if let Err(error) = unless_stopped(&stop, work).await {
                    let mut first_failure = failure.lock().unwrap();
                    if first_failure.is_none() {
                        *first_failure = Some(error.to_string());
                        stop.store(true, Ordering::Relaxed);
                    }
                    return;
                }
            }
        }
    });
    futures_util::future::join_all(workers).await;

    if let Some(error) = failure.lock().unwrap().take() {
        // The part file and its manifest stay: what did arrive is on the disk,
        // and the next attempt fetches only what did not.
        bail!(error);
    }
    if stop.load(Ordering::Relaxed) {
        bail!("cancelled");
    }
    file.sync_all().ok();
    std::fs::remove_file(manifest_path(part)).ok();
    Ok(())
}

/// One piece from the byte it has come to, with the retries that make a long download survive a bad line: what an
/// attempt brought stays on the disk and the next one asks for the rest.
async fn piece(
    http: &reqwest::Client,
    current: &tokio::sync::Mutex<String>,
    file: &Arc<File>,
    start: u64,
    end: u64,
    mut have: u64,
    written: &Arc<AtomicU64>,
    stop: &Arc<AtomicBool>,
    manifest: &Arc<Mutex<File>>,
) -> Result<()> {
    let wanted = end - start + 1;
    let mut empty = 0u32;
    while have < wanted {
        if stop.load(Ordering::Relaxed) {
            bail!("cancelled");
        }
        let mut got = 0u64;
        let url = current.lock().await.clone();
        let outcome = once(http, &url, file, start, end, have, written, &mut got, stop, manifest).await;
        have += got;
        empty = if got > 0 { 0 } else { empty + 1 };
        let last = match outcome {
            Ok(()) if have == wanted => break,
            Ok(()) => format!("incomplete range: {have} of {wanted} bytes"),
            Err(error) => {
                if stop.load(Ordering::Relaxed) {
                    bail!("cancelled");
                }
                if error.is::<Refused>() {
                    return Err(error);
                }
                if error.is::<Expired>() && empty < RETRIES {
                    // resolved again at once: the wait below is for a bad line, not for a signature
                    match refresh(http, current, &url, stop).await {
                        Ok(()) => continue,
                        Err(_) if stop.load(Ordering::Relaxed) => bail!("cancelled"),
                        Err(again) => match again.downcast_ref::<Refused>() {
                            Some(Refused::Probe { status: reqwest::StatusCode::REQUEST_TIMEOUT, .. }) | None => {
                                format!("{error}; resolving it again: {again:#}")
                            }
                            Some(_) => return Err(again),
                        },
                    }
                } else {
                    error.to_string()
                }
            }
        };
        if empty >= RETRIES {
            return Err(anyhow!("range {}-{end} failed after {RETRIES} attempts: {last}", start + have));
        }
        // Exponential, as the Hub's own download protocol asks for: half a
        // second, then one, two, four - eight attempts spanning a minute
        // instead of the three seconds a linear back-off gave a network that
        // needs a moment to come back.
        tokio::time::sleep(std::time::Duration::from_millis(500 << empty.min(7))).await;
    }
    note(file, manifest, start, wanted);
    Ok(())
}

async fn once(
    http: &reqwest::Client,
    url: &str,
    file: &Arc<File>,
    start: u64,
    end: u64,
    have: u64,
    written: &Arc<AtomicU64>,
    got: &mut u64,
    stop: &Arc<AtomicBool>,
    manifest: &Arc<Mutex<File>>,
) -> Result<()> {
    let from = start + have;
    let response = send(http, url, Some(format!("bytes={from}-{end}")), Some(stop)).await?;
    if matches!(response.status().as_u16(), 401 | 403 | 410) && origin_of(url).is_some() {
        return Err(Expired(format!("range {from}-{end}: the redirected address answered {}", response.status())).into());
    }
    if response.status() != reqwest::StatusCode::PARTIAL_CONTENT {
        bail!("range {from}-{end}: answered {} where 206 was expected", response.status());
    }
    let mut stream = response.bytes_stream();
    let mut offset = from;
    let mut unnoted = 0u64;
    while let Some(chunk) = stream.next().await {
        // Checked here and not only between pieces: a piece is a quarter of
        // the file, which is minutes of downloading after the user has pressed
        // stop, and that reads as a button that did nothing.
        if stop.load(Ordering::Relaxed) {
            bail!("cancelled");
        }
        let chunk = chunk.context("read range")?;
        if offset + chunk.len() as u64 > end + 1 {
            bail!("range {from}-{end}: the server sent more than was asked for");
        }
        let mut placed = 0usize;
        while placed < chunk.len() {
            let count = write_at(file, &chunk[placed..], offset + placed as u64).context("write range")?;
            if count == 0 {
                bail!("short write at {}", offset + placed as u64);
            }
            placed += count;
        }
        offset += chunk.len() as u64;
        *got += chunk.len() as u64;
        written.fetch_add(chunk.len() as u64, Ordering::Relaxed);
        unnoted += chunk.len() as u64;
        if unnoted >= CHECKPOINT {
            note(file, manifest, start, have + *got);
            unnoted = 0;
        }
    }
    Ok(())
}

/// For a server that will not serve ranges: the body, in order, from the start.
async fn whole(http: &reqwest::Client, url: &str, part: &Path, written: Arc<AtomicU64>, cancel: &AtomicBool) -> Result<()> {
    let response = send(http, url, None, Some(cancel)).await?;
    if !response.status().is_success() {
        bail!("{url} answered {}", response.status());
    }
    let mut file = File::create(part).with_context(|| format!("create {}", part.display()))?;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            bail!("cancelled");
        }
        let chunk = chunk.context("read download chunk")?;
        file.write_all(&chunk).context("write download chunk")?;
        written.fetch_add(chunk.len() as u64, Ordering::Relaxed);
    }
    file.flush().context("flush download")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROBE_FORBIDDEN: &str = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    const PROBE_ARCHIVE: &str = "HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\narchive";
    const PROBE_PARTIAL: &str = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-0/7\r\nContent-Length: 1\r\nConnection: close\r\n\r\na";

    struct ProbeFixture {
        url: String,
        requests: Arc<Mutex<Vec<String>>>,
        stalled: Arc<tokio::sync::Notify>,
    }

    async fn probe_fixture(replies: Vec<Option<&'static str>>) -> ProbeFixture {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/archive.zip", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let stalled = Arc::new(tokio::sync::Notify::new());
        let (observed, signal) = (requests.clone(), stalled.clone());
        tokio::spawn(async move {
            for reply in replies {
                let (socket, _) = listener.accept().await.unwrap();
                let mut reader = BufReader::new(socket);
                let mut line = String::new();
                reader.read_line(&mut line).await.unwrap();
                let mut fields = line.split_whitespace();
                let method = fields.next().unwrap();
                let path = fields.next().unwrap();
                let mut request = format!("{method} {path}");
                loop {
                    line.clear();
                    if reader.read_line(&mut line).await.unwrap() == 0 || line == "\r\n" {
                        break;
                    }
                    if let Some((name, value)) = line.split_once(':') {
                        if name.eq_ignore_ascii_case("Range") {
                            request.push(' ');
                            request.push_str(value.trim());
                        }
                    }
                }
                observed.lock().unwrap().push(request);

                let mut socket = reader.into_inner();
                if let Some(reply) = reply {
                    socket.write_all(reply.as_bytes()).await.unwrap();
                    socket.shutdown().await.unwrap();
                } else {
                    signal.notify_one();
                    socket.read_to_end(&mut Vec::new()).await.ok();
                }
            }
        });
        ProbeFixture { url, requests, stalled }
    }

    fn fixture_allows_plain_get(url: &reqwest::Url) -> bool {
        // Exercise the same request path on HTTP loopback without a local TLS server.
        url.host_str() == Some("127.0.0.1")
    }

    #[test]
    fn the_plain_get_exception_is_only_for_the_official_nvidia_https_host() {
        assert!(is_nvidia_download(&reqwest::Url::parse(
            "https://developer.download.nvidia.com/compute/cuda/redist/libcufft/archive.zip",
        ).unwrap()));
        for url in [
            "http://developer.download.nvidia.com/archive.zip",
            "https://developer.download.nvidia.com:444/archive.zip",
            "https://developer.download.nvidia.com.example/archive.zip",
            "https://developer.download.nvidia.com@example.test/archive.zip",
            "https://download.nvidia.com/archive.zip",
            "https://huggingface.co/archive.zip",
        ] {
            assert!(!is_nvidia_download(&reqwest::Url::parse(url).unwrap()), "{url}");
        }
    }

    #[tokio::test]
    async fn a_refused_nvidia_range_probes_and_downloads_the_whole_file() {
        let fixture = probe_fixture(vec![
            Some(PROBE_FORBIDDEN),
            Some("HTTP/1.1 302 Found\r\nLocation: /resolved.zip\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
            Some(PROBE_ARCHIVE),
            Some(PROBE_ARCHIVE),
        ]).await;
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let (plan, resolved) = probe_once_with_range_fallback(&http, &fixture.url, None, fixture_allows_plain_get).await.unwrap();
        assert!(!plan.ranged);
        assert_eq!(plan.total, 7);
        assert_eq!(resolved, fixture.url.replace("/archive.zip", "/resolved.zip"));

        let folder = tempfile::tempdir().unwrap();
        let part = folder.path().join("archive.zip.part");
        fetch(&http, &resolved, &part, plan, Default::default(), Default::default()).await.unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), b"archive");
        assert_eq!(fixture.requests.lock().unwrap().as_slice(), [
            "GET /archive.zip bytes=0-0", "GET /archive.zip", "GET /resolved.zip", "GET /resolved.zip",
        ]);
    }

    #[tokio::test]
    async fn a_refusal_of_the_nvidia_plain_get_is_terminal() {
        let fixture = probe_fixture(vec![Some(PROBE_FORBIDDEN), Some(PROBE_FORBIDDEN)]).await;
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let error = probe_once_with_range_fallback(&http, &fixture.url, None, fixture_allows_plain_get).await.unwrap_err();
        assert!(matches!(error.downcast_ref::<Refused>(),
            Some(Refused::Probe { status: reqwest::StatusCode::FORBIDDEN, .. })
        ));
        assert!(error.to_string().contains("403 Forbidden to the plain GET after rejecting the byte-range probe"), "{error}");
        assert_eq!(fixture.requests.lock().unwrap().as_slice(), ["GET /archive.zip bytes=0-0", "GET /archive.zip"]);
    }

    #[tokio::test]
    async fn a_refused_range_on_another_host_requests_only_the_range() {
        let fixture = probe_fixture(vec![Some(PROBE_FORBIDDEN), Some(PROBE_ARCHIVE)]).await;
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let error = probe_with_mirror(&http, &fixture.url, None).await.unwrap_err();
        assert!(error.to_string().contains("403 Forbidden to the byte-range request"), "{error}");
        assert_eq!(fixture.requests.lock().unwrap().as_slice(), ["GET /archive.zip bytes=0-0"]);
    }

    #[tokio::test]
    async fn a_successful_nvidia_range_uses_the_existing_ranged_plan() {
        let fixture = probe_fixture(vec![Some(PROBE_PARTIAL), Some(PROBE_ARCHIVE)]).await;
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let (plan, resolved) = probe_once_with_range_fallback(&http, &fixture.url, None, fixture_allows_plain_get).await.unwrap();
        assert!(plan.ranged);
        assert_eq!(plan.total, 7);
        assert_eq!(resolved, fixture.url);
        assert_eq!(fixture.requests.lock().unwrap().as_slice(), ["GET /archive.zip bytes=0-0"]);
    }

    #[tokio::test]
    async fn a_partial_nvidia_plain_get_is_not_a_whole_file() {
        let fixture = probe_fixture(vec![Some(PROBE_FORBIDDEN), Some(PROBE_PARTIAL)]).await;
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let error = probe_once_with_range_fallback(&http, &fixture.url, None, fixture_allows_plain_get).await.unwrap_err();
        assert!(error.to_string().contains("206 Partial Content to the plain GET"), "{error}");
        assert_eq!(fixture.requests.lock().unwrap().as_slice(), ["GET /archive.zip bytes=0-0", "GET /archive.zip"]);
    }

    #[tokio::test]
    async fn cancellation_interrupts_the_plain_get_while_waiting_for_headers() {
        let fixture = probe_fixture(vec![Some(PROBE_FORBIDDEN), None]).await;
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let stop = AtomicBool::new(false);
        let probe = probe_once_with_range_fallback(&http, &fixture.url, Some(&stop), fixture_allows_plain_get);
        let cancel = async {
            fixture.stalled.notified().await;
            stop.store(true, Ordering::Relaxed);
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(4), async { tokio::join!(probe, cancel) })
            .await.expect("a stalled plain GET should stop on cancellation");
        assert_eq!(result.unwrap_err().to_string(), "cancelled");
        assert_eq!(fixture.requests.lock().unwrap().as_slice(), ["GET /archive.zip bytes=0-0", "GET /archive.zip"]);
    }

    #[tokio::test]
    async fn a_truncated_nvidia_whole_download_fails_after_a_successful_probe() {
        let fixture = probe_fixture(vec![
            Some(PROBE_FORBIDDEN),
            Some(PROBE_ARCHIVE),
            Some("HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nar"),
        ]).await;
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let (plan, resolved) = probe_once_with_range_fallback(&http, &fixture.url, None, fixture_allows_plain_get).await.unwrap();
        assert!(!plan.ranged);
        assert_eq!(plan.total, 7);
        let folder = tempfile::tempdir().unwrap();
        let part = folder.path().join("archive.zip.part");
        let error = fetch(&http, &resolved, &part, plan, Default::default(), Default::default()).await.unwrap_err();
        assert!(error.to_string().contains("read download chunk"), "{error}");
        assert!(std::fs::metadata(&part).unwrap().len() < plan.total);
        assert_eq!(fixture.requests.lock().unwrap().as_slice(), ["GET /archive.zip bytes=0-0", "GET /archive.zip", "GET /archive.zip"]);
    }

    #[test]
    fn a_manifest_gives_how_far_each_piece_of_its_file_has_come() {
        let directory = std::env::temp_dir().join(format!("yue2-chunked-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&directory).unwrap();
        let part = directory.join("model.gguf.part");
        let total = PIECE_MIN * 8;
        let pieces = pieces_of(total);
        assert_eq!(pieces.len(), SLOTS, "a file is one piece a connection, whatever its size");
        assert_eq!(pieces[0], (0, PIECE_MIN * 2 - 1));
        assert_eq!(pieces.last().unwrap().1, total - 1);
        let second = pieces[1].0;
        let notes: Vec<u8> = [entry(WHOLE, total), entry(0, CHECKPOINT), entry(0, CHECKPOINT * 3), entry(second, CHECKPOINT), entry(7, CHECKPOINT), entry(second, PIECE_MIN * 9)].concat();
        std::fs::write(manifest_path(&part), &notes).unwrap();
        let progress = progress_of(&part, total);
        assert_eq!(progress.get(&0), Some(&(CHECKPOINT * 3)), "the furthest note of a piece");
        assert_eq!(progress.get(&second), Some(&CHECKPOINT), "a note longer than its piece is not believed");
        assert_eq!(progress.len(), 2, "a note of a byte no piece starts at is not believed");
        assert!(progress_of(&part, total + 1).is_empty(), "a manifest holds for the file size it was written for");
        std::fs::remove_dir_all(&directory).ok();
    }

    #[test]
    fn a_small_file_is_one_piece_and_pieces_cover_the_file_without_gaps() {
        assert_eq!(pieces_of(0), vec![]);
        assert_eq!(pieces_of(10), vec![(0, 9)]);
        assert_eq!(pieces_of(PIECE_MIN + 1).len(), 2);
        for total in [1, PIECE_MIN - 1, PIECE_MIN, PIECE_MIN + 1, PIECE_MIN * 3 + 5, PIECE_MIN * 61 + 7] {
            let pieces = pieces_of(total);
            assert!(pieces.len() <= SLOTS);
            assert_eq!(pieces[0].0, 0);
            assert_eq!(pieces.last().unwrap().1, total - 1);
            assert!(pieces.windows(2).all(|pair| pair[0].1 + 1 == pair[1].0), "{total}: {pieces:?}");
        }
    }

    /// The header as Hugging Face actually sends it, copied from a live
    /// response rather than from the specification: what matters is what comes
    /// down the wire.
    #[test]
    fn the_rate_limit_header_is_read_the_way_the_hub_writes_it() {
        let header = "\"resolvers\";r=2819;t=216";
        let field = |name: &str| {
            header
                .split(';')
                .filter_map(|part| part.trim().split_once('='))
                .find(|(key, _)| key.trim() == name)
                .and_then(|(_, value)| value.trim().parse::<u64>().ok())
        };
        assert_eq!(field("r"), Some(2819), "requests left in this five minute window");
        assert_eq!(field("t"), Some(216), "seconds until the window resets");
    }

    #[test]
    fn a_missing_manifest_means_nothing_is_done_yet() {
        assert!(progress_of(Path::new("nowhere/at/all.part"), 10).is_empty());
    }

    #[test]
    fn a_part_file_holds_what_its_manifest_says_of_its_pieces() {
        let folder = std::env::temp_dir().join(format!("on-disk-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&folder).unwrap();
        let part = folder.join("model.gguf.part");
        let total = PIECE_MIN * 2 + 10;
        std::fs::File::create(&part).unwrap().set_len(total).unwrap();
        assert_eq!(on_disk(&part), total, "no manifest: a download without ranges");
        std::fs::write(earlier_manifest_path(&part), 0u64.to_le_bytes()).unwrap();
        assert_eq!(on_disk(&part), 0, "the pieces of an earlier version start over");
        let last = pieces_of(total).last().unwrap().0;
        std::fs::write(manifest_path(&part), [entry(WHOLE, total), entry(0, CHECKPOINT), entry(last, 10)].concat()).unwrap();
        assert_eq!(on_disk(&part), CHECKPOINT + 10);
        assert_eq!(on_disk(&folder.join("nothing.part")), 0);
        std::fs::remove_dir_all(&folder).ok();
    }

    /// A server of one file by ranges; with `cut`, its first answer stops after that many bytes. Gives its port and
    /// the ranges it was asked for.
    async fn range_server(body: Vec<u8>, cut: Option<usize>) -> (u16, Arc<Mutex<Vec<(u64, u64)>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let asked: Arc<Mutex<Vec<(u64, u64)>>> = Arc::new(Mutex::new(Vec::new()));
        let seen = asked.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                let mut request = Vec::new();
                let mut buffer = [0u8; 1024];
                while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                    let Ok(count) = socket.read(&mut buffer).await else { break };
                    if count == 0 {
                        break;
                    }
                    request.extend_from_slice(&buffer[..count]);
                }
                let text = String::from_utf8_lossy(&request).to_ascii_lowercase();
                let range = text.lines().find_map(|line| line.strip_prefix("range: bytes=")).unwrap_or("0-0").trim().to_string();
                let (from, to) = range.split_once('-').unwrap();
                let (from, to): (u64, u64) = (from.parse().unwrap(), to.parse().unwrap());
                let first = { let mut seen = seen.lock().unwrap(); seen.push((from, to)); seen.len() == 1 };
                let head = format!("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {from}-{to}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len(), to - from + 1);
                socket.write_all(head.as_bytes()).await.ok();
                let slice = &body[from as usize..=to as usize];
                socket.write_all(match cut { Some(cut) if first => &slice[..cut], _ => slice }).await.ok();
                socket.shutdown().await.ok();
            }
        });
        (port, asked)
    }

    /// A server that drops the connection halfway and answers the rest on the next request: the piece is asked for
    /// from the byte it has come to, and the file is whole.
    #[tokio::test]
    async fn a_dropped_connection_asks_only_for_the_rest_of_its_piece() {
        let body: Vec<u8> = (0..200_000u32).map(|index| (index % 251) as u8).collect();
        let (port, asked) = range_server(body.clone(), Some(70_000)).await;
        let folder = std::env::temp_dir().join(format!("resume-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&folder).unwrap();
        let part = folder.join("model.gguf.part");
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let written = Arc::new(AtomicU64::new(0));
        fetch(&http, &format!("http://127.0.0.1:{port}/model.gguf"), &part, Plan { total: body.len() as u64, ranged: true }, written.clone(), Arc::new(AtomicBool::new(false))).await.unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), body);
        assert_eq!(written.load(Ordering::Relaxed), body.len() as u64, "the bar counts every byte once");
        assert_eq!(*asked.lock().unwrap(), vec![(0, 199_999), (70_000, 199_999)]);
        assert!(!manifest_path(&part).exists());
        std::fs::remove_dir_all(&folder).ok();
    }

    #[tokio::test]
    async fn a_manifest_without_its_part_file_is_not_believed() {
        let body: Vec<u8> = (0..100_000u32).map(|index| (index % 241) as u8).collect();
        let total = body.len() as u64;
        let (port, asked) = range_server(body.clone(), None).await;
        let folder = std::env::temp_dir().join(format!("stale-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&folder).unwrap();
        let part = folder.join("model.gguf.part");
        std::fs::write(manifest_path(&part), [entry(WHOLE, total), entry(0, total)].concat()).unwrap();
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let written = Arc::new(AtomicU64::new(0));
        fetch(&http, &format!("http://127.0.0.1:{port}/model.gguf"), &part, Plan { total, ranged: true }, written.clone(), Arc::new(AtomicBool::new(false))).await.unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), body, "the bytes the manifest promised were not on the disk");
        assert_eq!(*asked.lock().unwrap(), vec![(0, total - 1)]);
        assert_eq!(written.load(Ordering::Relaxed), total);
        std::fs::remove_dir_all(&folder).ok();
    }


    /// A file served behind a redirect, as the Hub serves one: `/resolve/` answers 302 to a signed address, which serves ranges. Counts the
    /// requests to `/resolve/`; the signed address stops being honoured after `honour` ranges when `honour` is set.
    async fn hub_with_cdn(body: Arc<Vec<u8>>, honour: Option<usize>, refresh_failure: Option<reqwest::StatusCode>) -> (String, Arc<std::sync::atomic::AtomicUsize>) {
        use axum::http::{header, HeaderMap, StatusCode};
        use axum::response::IntoResponse;
        use std::sync::atomic::AtomicUsize;
        let resolves = Arc::new(AtomicUsize::new(0));
        let served = Arc::new(AtomicUsize::new(0));
        let (counted, cdn_served) = (resolves.clone(), served.clone());
        let app = axum::Router::new()
            .route(
                "/m/resolve/rev/model.gguf",
                axum::routing::get(move || {
                    let token = counted.fetch_add(1, Ordering::SeqCst) + 1;
                    async move {
                        if let Some(status) = refresh_failure.filter(|_| token == 2) {
                            return status.into_response();
                        }
                        (StatusCode::FOUND, [(header::LOCATION, format!("/cdn/model.gguf?token={token}"))]).into_response()
                    }
                }),
            )
            .route(
                "/cdn/model.gguf",
                axum::routing::get(move |query: axum::extract::RawQuery, headers: HeaderMap| {
                    let (body, served) = (body.clone(), cdn_served.clone());
                    async move {
                        let token: usize = query.0.unwrap_or_default().trim_start_matches("token=").parse().unwrap_or(0);
                        let n = served.fetch_add(1, Ordering::SeqCst);
                        if honour.is_some_and(|honour| token == 1 && n >= honour) {
                            return StatusCode::FORBIDDEN.into_response();
                        }
                        let range = headers.get(header::RANGE).and_then(|value| value.to_str().ok()).unwrap_or("bytes=0-");
                        let (a, b) = range.trim_start_matches("bytes=").split_once('-').unwrap();
                        let a: usize = a.parse().unwrap();
                        let b: usize = b.parse().unwrap_or(body.len() - 1).min(body.len() - 1);
                        (
                            StatusCode::PARTIAL_CONTENT,
                            [(header::CONTENT_RANGE, format!("bytes {a}-{b}/{}", body.len()))],
                            body[a..=b].to_vec(),
                        )
                            .into_response()
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.ok() });
        (format!("http://{address}/m/resolve/rev/model.gguf"), resolves)
    }

    fn body_of(length: usize) -> Arc<Vec<u8>> {
        Arc::new((0..length).map(|i| (i * 31 + i / 7) as u8).collect())
    }

    #[tokio::test]
    async fn chunked_download_falls_back_when_the_primary_refuses_every_start() {
        let starts = Arc::new(AtomicU64::new(0));
        let counted = starts.clone();
        let app = axum::Router::new()
            .route("/model.gguf", axum::routing::get(move || {
                counted.fetch_add(1, Ordering::SeqCst);
                async { reqwest::StatusCode::FORBIDDEN }
            }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let body = body_of(12_345);
        let (mirror, resolves) = hub_with_cdn(body.clone(), None, None).await;
        let primary = format!("http://{address}/model.gguf");
        let folder = tempfile::tempdir().unwrap();
        let part = folder.path().join("model.gguf.part");

        let (plan, resolved) = probe_with_mirror(&http, &primary, Some(&mirror)).await.unwrap();
        assert!(plan.ranged && plan.total == body.len() as u64);
        assert!(resolved.contains("/cdn/model.gguf?token=1"), "{resolved}");
        fetch(&http, &resolved, &part, plan, Arc::new(AtomicU64::new(0)), Arc::new(AtomicBool::new(false))).await.unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), *body);
        assert_eq!(starts.load(Ordering::SeqCst), 1);
        assert_eq!(resolves.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn chunked_probe_waits_for_retry_after_on_a_429() {
        use axum::http::header;
        use axum::response::IntoResponse;

        let starts = Arc::new(AtomicU64::new(0));
        let counted = starts.clone();
        let app = axum::Router::new().route("/model.gguf", axum::routing::get(move || {
            let first = counted.fetch_add(1, Ordering::SeqCst) == 0;
            async move {
                if first {
                    return (reqwest::StatusCode::TOO_MANY_REQUESTS, [
                        (header::RETRY_AFTER, "1"),
                        (header::HeaderName::from_static("ratelimit"), "\"resolvers\";r=0;t=300"),
                    ]).into_response();
                }
                (reqwest::StatusCode::PARTIAL_CONTENT, [(header::CONTENT_RANGE, "bytes 0-0/3")], "a").into_response()
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let url = format!("http://{address}/model.gguf");

        let started = tokio::time::Instant::now();
        let (plan, _) = tokio::time::timeout(Duration::from_secs(5), probe(&http, &url)).await.unwrap().unwrap();
        assert!(started.elapsed() >= Duration::from_secs(1));
        assert!(plan.ranged && plan.total == 3);
        assert_eq!(starts.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn chunked_final_error_names_the_hosts_and_why_neither_download_started() {
        use axum::http::header;

        let app = axum::Router::new()
            .route("/primary/model.gguf", axum::routing::get(|| async {
                (reqwest::StatusCode::TOO_MANY_REQUESTS, [(header::RETRY_AFTER, "3600")])
            }))
            .route("/mirror/model.gguf", axum::routing::get(|| async { reqwest::StatusCode::NOT_FOUND }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let primary = format!("http://{address}/primary/model.gguf");
        let mirror = format!("http://{address}/mirror/model.gguf");

        let error = tokio::time::timeout(Duration::from_secs(5), probe_with_mirror(&http, &primary, Some(&mirror)))
            .await.unwrap().unwrap_err().to_string();
        assert!(error.contains("127.0.0.1 answered 429 Too Many Requests; retrying as requested would exceed the wait limit of 20 minutes"), "{error}");
        assert!(error.contains("Wait and retry the install") && error.contains(&primary), "{error}");
        assert!(error.contains("mirror failed: 127.0.0.1 answered 404 Not Found to the byte-range request") && error.contains(&mirror), "{error}");
    }

    #[tokio::test]
    async fn chunked_range_does_not_retry_after_a_wait_budget_refusal() {
        use axum::http::{header, StatusCode};
        use axum::response::IntoResponse;

        for status in [StatusCode::TOO_MANY_REQUESTS, StatusCode::SERVICE_UNAVAILABLE] {
            let attempts = Arc::new(AtomicU64::new(0));
            let counted = attempts.clone();
            let app = axum::Router::new().route("/model.gguf", axum::routing::get(move || {
                let first = counted.fetch_add(1, Ordering::Relaxed) == 0;
                async move {
                    if first {
                        return (status, [(header::RETRY_AFTER, "3600")]).into_response();
                    }
                    (StatusCode::PARTIAL_CONTENT, [(header::CONTENT_RANGE, "bytes 0-0/1")], "a").into_response()
                }
            }));
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}/model.gguf", listener.local_addr().unwrap());
            tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let http = reqwest::Client::builder().no_proxy().build().unwrap();
            let folder = tempfile::tempdir().unwrap();
            let part = folder.path().join("model.gguf.part");
            let plan = Plan { total: 1, ranged: true };

            let error = tokio::time::timeout(Duration::from_secs(5), fetch(&http, &url, &part, plan, Default::default(), Default::default()))
                .await.unwrap().unwrap_err().to_string();
            assert!(error.contains(&status.to_string()) && error.contains("exceed the wait limit"), "{error}");
            assert_eq!(attempts.load(Ordering::Relaxed), 1);
        }
    }

    #[tokio::test]
    async fn chunked_range_retries_after_the_advertised_rate_limit_reset() {
        use axum::http::{header, StatusCode};
        use axum::response::IntoResponse;

        let attempts = Arc::new(AtomicU64::new(0));
        let counted = attempts.clone();
        let app = axum::Router::new().route("/model.gguf", axum::routing::get(move || {
            let first = counted.fetch_add(1, Ordering::Relaxed) == 0;
            async move {
                if first {
                    return (StatusCode::SERVICE_UNAVAILABLE, [("ratelimit", "\"resolvers\";r=0;t=1")]).into_response();
                }
                (StatusCode::PARTIAL_CONTENT, [(header::CONTENT_RANGE, "bytes 0-0/1")], "a").into_response()
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model.gguf", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::builder().no_proxy().build().unwrap();

        let started = tokio::time::Instant::now();
        let response = tokio::time::timeout(Duration::from_secs(5), send(&http, &url, Some("bytes=0-0".into()), None))
            .await.unwrap().unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert!(started.elapsed() >= Duration::from_secs(1));
        assert_eq!(attempts.load(Ordering::Relaxed), 2);
    }

    #[tokio::test]
    async fn chunked_whole_download_retries_transient_server_errors() {
        use axum::http::{HeaderMap, StatusCode};
        use axum::response::IntoResponse;

        let attempts = Arc::new(AtomicU64::new(0));
        let counted = attempts.clone();
        let app = axum::Router::new().route("/model.gguf", axum::routing::get(move |headers: HeaderMap| {
            let counted = counted.clone();
            async move {
                if headers.contains_key(reqwest::header::RANGE) {
                    return "archive".into_response();
                }
                let status = match counted.fetch_add(1, Ordering::Relaxed) {
                    0 => StatusCode::BAD_GATEWAY,
                    1 => StatusCode::SERVICE_UNAVAILABLE,
                    _ => return "archive".into_response(),
                };
                (status, [("ratelimit", "\"resolvers\";r=0;t=1")]).into_response()
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model.gguf", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let part = folder.path().join("model.gguf.part");

        let (plan, resolved) = probe(&http, &url).await.unwrap();
        assert!(!plan.ranged);
        tokio::time::timeout(Duration::from_secs(8), fetch(&http, &resolved, &part, plan, Default::default(), Default::default()))
            .await.unwrap().unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), b"archive");
        assert_eq!(attempts.load(Ordering::Relaxed), 3);
    }

    #[tokio::test]
    async fn chunked_whole_download_does_not_retry_a_permanent_server_error() {
        use axum::http::{HeaderMap, StatusCode};
        use axum::response::IntoResponse;

        let attempts = Arc::new(AtomicU64::new(0));
        let counted = attempts.clone();
        let app = axum::Router::new().route("/model.gguf", axum::routing::get(move |headers: HeaderMap| {
            let counted = counted.clone();
            async move {
                if headers.contains_key(reqwest::header::RANGE) {
                    return "archive".into_response();
                }
                counted.fetch_add(1, Ordering::Relaxed);
                (StatusCode::NOT_IMPLEMENTED, [("ratelimit", "\"resolvers\";r=0;t=180")]).into_response()
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model.gguf", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let part = folder.path().join("model.gguf.part");

        let (plan, resolved) = probe(&http, &url).await.unwrap();
        let error = tokio::time::timeout(Duration::from_secs(2), fetch(&http, &resolved, &part, plan, Default::default(), Default::default()))
            .await.expect("permanent server errors should surface immediately").unwrap_err();
        assert!(error.to_string().contains("501 Not Implemented"), "{error}");
        assert_eq!(attempts.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn chunked_cancel_stops_whole_download_http_retries() {
        use axum::http::{header, StatusCode};

        let attempts = Arc::new(AtomicU64::new(0));
        let counted = attempts.clone();
        let requested = Arc::new(tokio::sync::Notify::new());
        let signal = requested.clone();
        let app = axum::Router::new().route("/model.gguf", axum::routing::get(move || {
            counted.fetch_add(1, Ordering::Relaxed);
            signal.notify_one();
            async { (StatusCode::SERVICE_UNAVAILABLE, [(header::RETRY_AFTER, "11")]) }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model.gguf", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let part = folder.path().join("model.gguf.part");
        let plan = Plan { total: 7, ranged: false };
        let stop = Arc::new(AtomicBool::new(false));
        let mut download = Box::pin(fetch(&http, &url, &part, plan, Default::default(), stop.clone()));

        let cancel = async {
            tokio::time::timeout(Duration::from_secs(2), requested.notified()).await.unwrap();
            tokio::time::sleep(Duration::from_millis(100)).await;
            stop.store(true, Ordering::Relaxed);
        };
        tokio::select! {
            result = &mut download => panic!("download stopped before cancellation: {result:?}"),
            () = cancel => {}
        }
        let error = tokio::time::timeout(Duration::from_secs(2), download)
            .await.expect("cancellation should interrupt the retry wait").unwrap_err();
        assert_eq!(error.to_string(), "cancelled");
        assert_eq!(attempts.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn chunked_http_retry_checks_cancellation_before_sending() {
        use axum::http::{header, StatusCode};
        use axum::response::IntoResponse;

        let attempts = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let (counted, cancelled) = (attempts.clone(), stop.clone());
        let app = axum::Router::new().route("/model.gguf", axum::routing::get(move || {
            let first = counted.fetch_add(1, Ordering::Relaxed) == 0;
            let cancelled = cancelled.clone();
            async move {
                if first {
                    cancelled.store(true, Ordering::Relaxed);
                    return (StatusCode::SERVICE_UNAVAILABLE, [(header::RETRY_AFTER, "1")]).into_response();
                }
                "archive".into_response()
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model.gguf", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::builder().no_proxy().build().unwrap();

        let error = tokio::time::timeout(Duration::from_secs(5), send(&http, &url, None, Some(&stop)))
            .await.unwrap().unwrap_err();
        assert_eq!(error.to_string(), "cancelled");
        assert_eq!(attempts.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn chunked_dropped_download_clears_server_wait_status() {
        use axum::http::{header, StatusCode};

        let app = axum::Router::new().route("/model.gguf", axum::routing::get(|| async {
            (StatusCode::SERVICE_UNAVAILABLE, [(header::RETRY_AFTER, "1199")])
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model.gguf", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let part = folder.path().join("model.gguf.part");
        let plan = Plan { total: 7, ranged: false };
        let mut download = Box::pin(fetch(&http, &url, &part, plan, Default::default(), Default::default()));
        let wait_started = async {
            while waiting_for_server() != Some(1199) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        };

        tokio::select! {
            result = &mut download => panic!("download stopped before the server wait: {result:?}"),
            started = tokio::time::timeout(Duration::from_secs(2), wait_started) => started.unwrap(),
        }
        drop(download);
        assert_ne!(waiting_for_server(), Some(1199));
    }

    #[tokio::test]
    async fn chunked_retry_after_accepts_all_http_date_formats() {
        use axum::http::{header, StatusCode};
        use axum::response::IntoResponse;

        let date = chrono::Utc::now() + chrono::TimeDelta::hours(1);
        for format in ["%a, %d %b %Y %T GMT", "%A, %d-%b-%y %T GMT", "%a %b %e %T %Y"] {
            let retry_after = date.format(format).to_string();
            let attempts = Arc::new(AtomicU64::new(0));
            let counted = attempts.clone();
            let app = axum::Router::new().route("/model.gguf", axum::routing::get(move || {
                let first = counted.fetch_add(1, Ordering::Relaxed) == 0;
                let retry_after = retry_after.clone();
                async move {
                    if first {
                        return (StatusCode::SERVICE_UNAVAILABLE, [(header::RETRY_AFTER, retry_after)]).into_response();
                    }
                    "archive".into_response()
                }
            }));
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}/model.gguf", listener.local_addr().unwrap());
            tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let http = reqwest::Client::builder().no_proxy().build().unwrap();

            let error = probe(&http, &url).await.expect_err(format).to_string();
            assert!(error.contains("503 Service Unavailable") && error.contains("exceed the wait limit"), "{format}: {error}");
            assert_eq!(attempts.load(Ordering::Relaxed), 1, "{format}");
        }
    }

    /// #249: a file is one request to `/resolve/`; its pieces come from the address the redirect led to.
    #[tokio::test]
    async fn a_redirected_file_is_resolved_once_and_its_pieces_come_from_where_it_led() {
        let body = body_of(200_123);
        let (url, resolves) = hub_with_cdn(body.clone(), None, None).await;
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let (plan, resolved) = probe(&http, &url).await.unwrap();
        assert!(plan.ranged && plan.total == body.len() as u64);
        assert!(resolved.contains("/cdn/model.gguf?token=1"), "{resolved}");
        let folder = std::env::temp_dir().join(format!("resolve-once-{}", uuid::Uuid::now_v7()));
        let part = folder.join("model.gguf.part");
        fetch(&http, &resolved, &part, plan, Arc::new(AtomicU64::new(0)), Arc::new(AtomicBool::new(false))).await.unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), *body);
        assert_eq!(resolves.load(Ordering::SeqCst), 1, "one counted request for the whole file");
        std::fs::remove_dir_all(&folder).ok();
    }

    /// A signed address that has run out is resolved again once, and the download finishes from the new one.
    #[tokio::test]
    async fn a_signed_address_that_ran_out_is_resolved_again_once() {
        let body = body_of(300_009);
        let (url, resolves) = hub_with_cdn(body.clone(), Some(1), None).await;
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let (plan, resolved) = probe(&http, &url).await.unwrap();
        let folder = std::env::temp_dir().join(format!("resolve-again-{}", uuid::Uuid::now_v7()));
        let part = folder.join("model.gguf.part");
        fetch(&http, &resolved, &part, plan, Arc::new(AtomicU64::new(0)), Arc::new(AtomicBool::new(false))).await.unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), *body);
        assert_eq!(resolves.load(Ordering::SeqCst), 2, "the probe, and once more when the signature ran out");
        std::fs::remove_dir_all(&folder).ok();
    }

    #[tokio::test]
    async fn chunked_signed_url_refresh_retries_after_a_request_timeout() {
        let body = body_of(300_009);
        let (url, resolves) = hub_with_cdn(body.clone(), Some(1), Some(reqwest::StatusCode::REQUEST_TIMEOUT)).await;
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let (plan, resolved) = probe(&http, &url).await.unwrap();
        let folder = tempfile::tempdir().unwrap();
        let part = folder.path().join("model.gguf.part");

        tokio::time::timeout(Duration::from_secs(5), fetch(&http, &resolved, &part, plan, Default::default(), Default::default()))
            .await.unwrap().unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), *body);
        assert_eq!(resolves.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn chunked_signed_url_refresh_surfaces_a_permanent_refusal() {
        let (url, resolves) = hub_with_cdn(body_of(3), Some(1), Some(reqwest::StatusCode::NOT_FOUND)).await;
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let (plan, resolved) = probe(&http, &url).await.unwrap();
        let folder = tempfile::tempdir().unwrap();
        let part = folder.path().join("model.gguf.part");

        let error = tokio::time::timeout(Duration::from_secs(5), fetch(&http, &resolved, &part, plan, Default::default(), Default::default()))
            .await.unwrap().unwrap_err();
        assert!(error.to_string().contains("404 Not Found"), "{error}");
        assert_eq!(resolves.load(Ordering::SeqCst), 2);
    }

    /// A host nothing listens on is given up after three attempts, not eight,
    /// and the reason names it beside the address.
    #[tokio::test]
    async fn a_host_that_cannot_be_reached_is_named_and_not_retried_eight_times() {
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = closed.local_addr().unwrap().port();
        drop(closed);
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let error = probe(&http, &format!("http://127.0.0.1:{port}/model.gguf")).await.unwrap_err().to_string();
        assert!(error.starts_with(&format!("could not connect to 127.0.0.1 (3 attempts) for http://127.0.0.1:{port}/model.gguf: ")), "{error}");
        assert!(!error.contains("HF-Mirror"));
        assert!(start_failure("https://huggingface.co/a/b/resolve/c/d.gguf", 3, true, "x", None).starts_with("could not connect to huggingface.co (3 attempts)"));
        assert!(start_failure("https://huggingface.co/a/b/resolve/c/d.gguf", 3, true, "x", None).ends_with("HF-Mirror instead"));
        assert_eq!(start_failure("https://github.com/a/b.zip", 8, false, "x", None), "could not start https://github.com/a/b.zip from github.com after 8 attempts: x");
    }

    #[test]
    fn a_proxy_that_does_not_connect_is_named_and_the_mirror_is_not_offered() {
        let system = crate::net::ProxyRoute { address: "http://127.0.0.1:10809".into(), system: true };
        let through = start_failure("https://huggingface.co/a/b/resolve/c/d.gguf", 3, true, "tunnel error", Some(&system));
        assert!(through.contains(". The system proxy http://127.0.0.1:10809 did not answer"), "{through}");
        assert!(through.contains("choose No proxy in Settings - Providers"), "{through}");
        assert!(!through.contains("HF-Mirror"), "the mirror sits behind the same proxy: {through}");
        let own = crate::net::ProxyRoute { address: "socks5h://proxy.example:1080".into(), system: false };
        assert!(start_failure("https://github.com/a/b.zip", 3, true, "x", Some(&own)).contains("The proxy set in Settings - Providers socks5h://proxy.example:1080"));
        let answered = start_failure("https://huggingface.co/a/b/resolve/c/d.gguf", 8, false, "x", Some(&system));
        assert!(answered.ends_with("HF-Mirror instead") && !answered.contains("proxy"), "a server that answered through the proxy is not the proxy's fault: {answered}");
    }
}
