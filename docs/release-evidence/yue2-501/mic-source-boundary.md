# Retest the microphone-to-library boundary without a physical microphone

## Inputs

- Worktree base SHA: `d582da8f040217ebd356fc35fedffb11f8e71b9d`. Final code under test: `d582da8f040217ebd356fc35fedffb11f8e71b9d` (documentation only; no code change or worker commit).
- Brief input: `yue2-mic-data-boundary-regression-evidence.context.md`, SHA-256 `8e0a7cf9ca1963aa8612929cb3aa7aad4da5876e16b986ea60ea0e0bbd04e7ed`, source revision `c40f8dfa777f9d63ecf7f302647b662ae28e15e7`. Reconciled the microphone handlers, recorder and MCP route exclusions with the current worktree.
- `run_mic_fixture` generates a disposable one-second WAV: mono, 16 kHz, signed 16-bit PCM, 16,000 samples of `8000`. Each test forks its own test binary with `YUE2_STUDIO_MIC_FILE` and uses a temporary media directory and SQLite library. No recording from a person is used or retained.

## Reproduction

```text
cargo test --locked --offline --jobs 6 -p music-server --lib mic
```

The two file-backed cases enter the existing recorder via `MicStart::record` and `MicStop::finish`. One starts with a one-second limit and five-second minimum, then stops without supplying a new minimum. The other aborts the SQLite `songs` insert with `fixture write failure`, then starts and discards a new take. Their parent tests require one passing test in each child. The HTTP start guard is tested in an in-process router with a dummy handler; separate recorder tests use an injected CPAL device-loss event and an incomplete stereo frame, not a physical input.

## Result

The command exited `0`: `10 passed; 0 failed; 0 ignored; 0 measured; 978 filtered out`. Seven tests exercised microphone code; the other three matched `mic` within longer words and do not establish microphone behavior. The library provenance test among those three imports generated audio, not a retained microphone take.

This result came from running the declared Cargo command directly in the worktree. The supervisor acceptance CLI reported `spawn failed: spawn EPERM` before starting the first check from its Bash runner; the heading check and `git diff --check` were also run directly.

| Boundary | Observed assertions or source-only expectation |
| --- | --- |
| Remote/MCP microphone writes | The start middleware test asserts `403 mic_host_only` for remote, forwarded and unknown peers; `403 person_only` for an MCP-marked request; and that direct IPv4/IPv6 loopback reaches the dummy handler. In the production router, the outer network guard can refuse earlier. The stop handler rejects the MCP marker with `403 person_only` and microphone routes are not MCP tools (source review only for these points). The stop route does not use the host-only start middleware; the network guard passes authorized remote traffic through. No remote-stop refusal is established. |
| Local stop after device loss | The simulated terminal callback makes recorder status inactive with `mic_device_lost` and a readable finalized WAV; a transient xrun is not terminal. `MicStop::finish` maps a terminal recorder refusal to `500 mic_device_lost` before import by source inspection; the local HTTP stop response and absence of a library write are not exercised together. |
| Too-short and silent takes | The audible short fixture returned `400 too_short` and deleted the take. The silent branch expects `400 silent` below peak `0.001` and deletion of the take, but the filter did not exercise a zero-valued PCM WAV. |
| Save failure vs. import failure | `mic::stop` waits for finalization and asserts `recording_save_failed` for the incomplete frame. At the handler this maps to HTTP `500` by source inspection. The file-backed import test separately asserts `500 recording_import_failed`, a recovery path in the response, and an audible, readable WAV still present after a fresh capture is discarded. |
| Valid commit on retry | Not exercised. A new capture and discard is not a successful retry. Source shows that a successful stop returns `song_id`, `title`, `seconds` and `peak` and removes the staging WAV after import. A second stop cannot re-use the retained take: the recorder state has already been consumed. The separate library audio-import route can accept the retained WAV as ordinary audio, not as a retry with microphone provenance. |

## Open checks

No live service fixture ran: the declared commands exercise in-process tests only. The existing file input needs no authorization bypass, but the current tests do not combine it with the production HTTP router.

- **Server/network and MCP owners:** Use an isolated full-router harness with the existing file-backed input and temporary library. Establish the response for authorized remote `POST /v1/mic/stop`; review whether the absence of a host-only stop guard is intended. Verify both MCP writes are refused without changing recorder or library state. Do not change authorization to make a fixture work.
- **Recorder/server owner:** Exercise a zero-valued PCM WAV through direct local start/stop, asserting `400 silent`, staging cleanup and no new song. The file-backed input can supply samples but cannot produce a CPAL disconnect or a deterministic finalization error. For those cases, a separate bounded brief needs a test-only harness at the recorder/handler boundary to prove terminal `500 mic_device_lost` and distinct `500 recording_save_failed`, both before library import.
- **Library owner:** Extend the temporary-library fixture: assert no row on failed insert, clear the fault, and verify exactly one playable song and the response on a fresh valid capture. Separately verify ordinary library import of the original retained WAV, including byte preservation and `audio_import` provenance. If same-take microphone retry is required, specify the recovery contract in a separate brief.
- **Desktop/manual QA:** Physical capture remains a separate gate: only the human starts it, with OS permission on the correct input device. App audio routing is a separate check and is not evidence of microphone authorization or capture.
