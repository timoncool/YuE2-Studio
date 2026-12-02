# Reproduce the completed-engine result import failure safely

## Inputs

- Worktree base SHA: `83d069fb7446db677b21a5db57d593b3d9e89c5f`. Final tested code SHA: `83d069fb7446db677b21a5db57d593b3d9e89c5f` (evidence-only worktree change, uncommitted for supervisor landing).
- Input: `yue2-import-result-transport-diagnosis.context.md`, SHA-256 `a0421767c15c66b32512a703b6fa6ea221710d995ee0b6094d5441263c59d990`, source revision `c40f8dfa777f9d63ecf7f302647b662ae28e15e7`. Symbol references below were reconciled against the worktree base, not the frozen line numbers.
- Frozen telemetry summary: two installations reported engine done / Studio could not import the result, with `error sending request`. No per-attempt status, error chain, response body, or media/library inventory was supplied. All wire examples below are synthetic.

## Reproduction

Run the existing coverage through `node "$AGENT_SUPERVISOR_ACCEPTANCE_CLI"`. The two relevant commands in that contract are:

```text
cargo test --locked --offline --jobs 6 -p music-server --lib engine_result::tests
cargo test --locked --offline --jobs 6 -p music-server --test job_recovery
```

The first command exercises multipart bytes in memory. The second runs a CPU-only loopback `/props` fixture, seeds a temporary SQLite job, and restarts Studio. Neither command drives a terminal music job through the HTTP result path.

Observed on the worktree: the supervisor acceptance runner exited 1 at its first spawn (`spawn failed: spawn EPERM`). The declared Rust commands run directly in PowerShell both exited 0:

- `engine_result::tests`: 3 passed, 0 failed. The sentinel audio bytes survived unchanged; replay-only input failed and optional latents paired with their tracks.
- `job_recovery`: 1 passed, 0 failed. Studio started twice against an isolated data root; the seeded running row became cancelled with no replacement and its saved request still equaled `{"style":"piano"}`. This is restart evidence for that interrupted-row case only.

### Loopback fixture for the missing end-to-end gate (specified, not run)

Use a fresh temporary Studio data root and registry for each case; point `YUE_ENGINE_BASE_URL` and `YUE_ENGINE_PORT` at the same `127.0.0.1` fixture, set `YUE_ENGINE_BIN` to an absent path as in `job_recovery`, and use local YuE2 configuration. Do not point Studio at the reporter's data root. The fixture serves `GET /props` and `/health` as `200` with `{}`. Log each `POST /synth`; return a new synthetic ID for each POST (`{"id":"fixture-1"}` on the first). Submit a single synthetic request via `POST /v1/music/jobs`, e.g. `{"style":"piano","lyrics":"","duration_seconds":5,"cot":"off"}`. For `GET /job?id=fixture-1`, always reply `200 application/json` with `{"status":"done","tracks_ready":1}`. Count result GETs separately, have the fixture close each result connection, and keep the fixture process and job ID live while retrying reads.

Escaped HTTP/1.1 sample for the same ID, using connection-close framing. `\r\n` denotes CRLF and `\x00`/`\xff` denote literal bytes. The five audio bytes are the existing parser sentinel, not a listening sample.

```text
GET /job?id=fixture-1&result=1 HTTP/1.1\r\nHost: 127.0.0.1:<fixture-port>\r\n\r\n
HTTP/1.1 200 OK\r\nContent-Type: multipart/mixed; boundary=b\r\nConnection: close\r\n\r\n--b\r\nContent-Type: application/json\r\n\r\n{"style":"piano","lyrics":"","semantic_tokens":"1,2,3","seed":7}\r\n--b\r\nContent-Type: audio/mpeg\r\n\r\nID3\x00\xff\r\n--b--\r\n
```

| Fixture behavior after the `done` poll | Expected boundary at the tested code SHA |
| --- | --- |
| Disconnect before response headers on every result GET. Also test a full `503` with `{"error":"temporarily unavailable"}` as a distinct control. | The send or HTTP status check fails before multipart parsing and no media is written by this call. Studio sets `failed` / `import_failed`. An HTTP `503` is distinguishable from a request send error. |
| On the first result GET, send `200` with a `Content-Length` larger than the bytes written and close early. On the second GET for the same ID, send the complete sample. | The first fetch fails reading the HTTP body, outside the send retry loop. The second explicit fixture probe can read the completed result without a second synthesis; Studio does not currently make that second GET for a failed body read. |
| Reset the first result connection before headers, then serve the sample. | If reqwest exposes a reset/abort/broken pipe in its I/O error chain, the built-in read retry can recover on the same ID. Record the actual attempt count and error chain; a clean EOF need not match that classifier. No second `POST /synth` is needed. |
| Return the complete sample on the first GET. | Multipart parses one replay/audio pair with unchanged sentinel bytes. At the Studio boundary, expect one song with `metadata.job_id=fixture-1`; check the stored media bytes separately from parser success. |
| Change only the response header to `boundary=wrong`, leaving the complete body unchanged. | HTTP succeeds; the parser rejects with `multipart result does not start with its boundary`, before any library import. |
| Remove the audio part entirely, leaving the replay part and valid closing delimiter. Separately, keep the audio part but remove its payload. | Missing part: parser rejects `engine result ends with an unpaired replay request`. Empty `audio/mpeg` part: the parser can form a track, but the library rejects `cannot import an empty audio result`. |

In the truncated-body case, wait for Studio's first attempt to finish, then probe the same ID with `curl.exe --noproxy "*" --http1.1 --max-time 5 --silent --show-error --fail --dump-header - --output NUL "http://127.0.0.1:<fixture-port>/job?id=fixture-1&result=1"` (replace `<fixture-port>` with the bound port). This probe discards only synthetic response bytes, not stored media. Check the fixture ledger for exactly one synthesis and two result GETs, and use `GET /v1/music/jobs/fixture-1` to distinguish Studio's failed terminal state from the successful retry on the wire.

For the restart check, wait for the failed row to be durable before stopping Studio. Compare `SELECT status, request_json, resumed_as FROM music_jobs WHERE id = 'fixture-1'` before and after restart, and check `GET /v1/music/jobs/ended` and the fixture request ledger. Expected: same failed job, same persisted JSON, no replacement ID and no new synthesis. Capture live `code` and `params.detail` before restarting; rehydration keeps the message but does not restore those fields. For a multi-track follow-up, seed or early-import an existing synthetic take under the original job ID; assert its row and file remain unchanged, and distinguish a same-ID result GET from a deliberate Make again POST in the ledger. Do not delete or replace any existing take to make the test pass.

## Result

The first failing boundary consistent with the reported **send** wording is the result request after the terminal status poll: `follow_job` → `import_completed_result` → `EngineClient::result` → `result_of` → `send` on `GET /job?id=<id>&result=1`. `result_of` checks the HTTP status and reads the bytes before the multipart parser runs. At this revision the engine client disables idle connection pooling; `send` makes at most three application attempts for connect errors or (for reads) selected I/O drops. HTTP error responses, body-read errors, and parser failures occur after `send` returns and are not retried there. The music watcher reports any of these failures as `ImportFailed(error.to_string())` and leaves the terminal branch. The aggregate text does not establish why the result request failed, how many attempts were made, or whether recoverable audio still existed.

Synthesis and retrieval are different calls. Make again for a stored create request clears `client_ref` and dispatches a new `POST /synth`; it does not fetch the old result or transfer the old job's kept-track count. Import assigns a fresh song UUID and records the current job ID in metadata. Re-synthesis can therefore repeat the work and can add another take alongside previously imported audio (not necessarily byte-identical). A same-ID result GET avoids re-synthesis, but a future re-import must reconcile already committed tracks before writing anything. The running watcher skips tracks already kept during that run; that in-memory count is not a durable per-track import checkpoint.

The create path stores the serialized Studio request after the engine accepts it, separately from derived engine settings. The failed terminal write updates status and message, not `request_json`; startup rehydrates failed/cancelled history and only considers persisted queued/running jobs for automatic resubmission. Thus source shows that a durably failed job retains the saved request, not that its engine result or audio survives restart. A crash before the terminal status update leaves a different case: the unfinished path can submit a replacement subject to its checks. The recovery test covers an interrupted seeded row, not a live result failure or a crash at that boundary.

## Open checks

- **Music-server / library owners:** Run the terminal HTTP fixture and failed-row restart assertions in a separate bounded brief. Gate any fix on same-ID retrieval plus durable idempotent import, preserving early tracks and existing response fields. No code change is proposed here.
- **Reporter / engine transport owner:** For each affected installation, request the exact UTC window and a consistently redacted job ID from the last successful terminal `GET /job?id=<id>` through all `result=1` attempts. Ask for the matching `engine.log` entries (job completion, result route entry, artifact availability/size and response outcome) and `engine-startup.log` process start/stop or exit lines in that window. Correlate with Studio's failed job event (`code`, `params.detail`, timestamp) and any matching `logs/yue2-studio.log` lines. To decide the transport cause, the decisive event is the result GET attempt with the full reqwest/hyper/I/O source chain, whether headers/status arrived, and bytes received versus expected. If existing reporter logs lack that event, capture it on a gated repeat; the aggregate display string drops the cause chain. Do not request prompt text, tokens, credentials, or audio.
