# Validate component catalog migration from an installed 5.0.0 profile

## Inputs

- Evidence review for #605, #599, #570 and #588. Dispatch base SHA and final application-code SHA reviewed: `a029054ec90734951f1dd5c5612da88c95842b84`. Review checkout `981828ab12f6b083c9d7fc1cbeeb4523bfbaf764` differs from that base only in this evidence document.
- Brief excerpts: `yue2-components-upgrade-regression-evidence.context.md`, SHA-256 `1564f850a9fd5b2e9feb1f2e6a49008fdd535c37af11e1bb18bc6741b0d51f8e`, from `c40f8dfa777f9d63ecf7f302647b662ae28e15e7`. The named symbols were reconciled against the dispatch checkout.
- Checked-in signed fixture: `docs/components/1/components.json` and `components.json.sig`, sequence **17**. The startup repair test uses this real signature at the built-in sequence with synthetic retired-channel directories, not a newer candidate over HTTP or a copied installed profile.
- The Windows ONNX fixture requires these two already-staged archives under `YUE2_ORT_ARCHIVES`. The test installs the old archive first, supplies an invalid candidate archive, then supplies the pinned candidate:

  | Archive | Bytes | SHA-256 |
  | --- | ---: | --- |
  | `onnxruntime-win-x64-1.31.1.zip` | 82,929,944 | `5869e26bb25314375f2d5ef1877e3ea06b1543d6c710e6e4a1ec2f7177ab4b2c` |
  | `onnxruntime-win-x64-1.32.0.zip` | 96,945,131 | `aaa1d04fcf86bd31e84b90bc0cbde80e632bd0720dcc5d8ba05c4fe45c09d127` |

## Reproduction

Use the native scheduler's isolated worktree and shared CPU policy. The declared supervisor contract runs the following filters in order; the download tests use disposable roots and loopback HTTP. No released profile, engine, or remote download is part of this contract.

| Command | Evidence to look for |
| --- | --- |
| `cargo test --locked --offline --jobs 6 -p music-server --lib downloads_native_music` | Expect **2 passes**: mirror length mismatch rejected before body fetch; wrong-size target replaced and valid-size **unpinned synthetic** target reused without a request. |
| `cargo test --locked --offline --jobs 6 -p music-server --lib upgrade_onnx_from_the_previous_studio_release` | Declared smoke filter only: the archive test is ignored by default. Exit 0 with one ignored and zero passed does not validate the migration. |
| `cargo test --locked --offline --jobs 6 -p music-server --lib native_music_models::tests` | Expect **4 passes**: ACE and MiniMax set roles, pinned URLs and canonical paths, ACE DiT choices, recommendations, and concurrent install conflict handling. |

## Result

**Blocked; no Rust tests executed.** The supervisor acceptance CLI still exits 1 at its first check: `spawn failed: spawn EPERM` (child exit code null). The original direct build failed with `Недостаточно места на диске. (os error 112)`. After disk space was restored, all three direct Cargo checks exited 1 before tests. Each reported `` error: failed to run custom build command for `aws-lc-sys v0.47.0` ``; the archive update ended with `LINK : fatal error LNK1114` and `код ошибки: 5.` The table above lists expected counts, not results. The separate Markdown heading check passed. Snapshot behavior below is from source and fixture inspection, not an observed bootstrap against a released profile.

| Case | Expected behavior at this SHA |
| --- | --- |
| Retired TUF channel and missing/corrupt current snapshot | Bootstrap resolves the effective data root and tries the verified current snapshot, then `components/1/components.previous.snapshot` or the old `components/1/components.json` and `components.json.sig` pair if the current snapshot is missing or malformed. It only selects a downloaded sequence at least as high as the built-in one. In the missing/malformed case, an existing retired channel or current cache directory marks repair pending. The legacy TUF files are never a trust source. A rejected or unavailable refresh leaves the last usable catalogue in service (built-in if no usable downloaded copy); a transport failure reports `component_channel_offline`. |
| Fresh signed catalogue | Refresh verifies the JSON/signature before publishing; an older sequence is not installed. A higher sequence, or the accepted sequence when repair is pending, atomically installs `components/1/components.snapshot`. The previous snapshot is updated only from a verified current snapshot. Repair reports `component_channel_repaired`; there is no TUF cache purge, and the old signed pair and installed package trees remain in place. |
| Model and receipt | At `models/<engine>/<catalogue filename>`, matching pinned bytes without a usable receipt can be reused by hashing. A current receipt must match the pin, size, file path and state and not have an in-progress marker. Otherwise the downloader uses a hash verdict keyed by path, pin, size and mtime or rehashes. A changed mtime or no trusted receipt/verdict exposes a wrong same-size file; fixture assertions do not imply detection if both size and timestamps are held fixed and a current receipt is trusted. |
| Wrong archive/mirror or retained ranges | Reject a bad staged archive before extraction. For a native model, skip a mirror that probes with a length inconsistent with the catalogue; a size-only failure reports `catalogue_size_mismatch`. Range progress with a mismatched manifest total is ignored, invalid ranges are not credited, and earlier `.done` ranges start over. If resumed bytes fail SHA verification, discard the bad part and retry the source without publishing the failed bytes. The adjacent fixtures use a wrong-body loopback mirror and a zero-filled part with a false `.pieces` range, not a captured 5.0.0 manifest. |
| Replacement ONNX runtime | The ignored fixture expects bad candidate bytes to leave 1.31.1 installed. Good 1.32.0 bytes replace the runtime DLLs under `karaoke/runtime/onnx/`; the old runtime then no longer counts as installed. Check the new URL and SHA in the Windows receipt at `<fixture-root>/karaoke/runtime/onnxruntime.zip.json`. The receipt appends `.json` to the catalogue archive path `runtime/onnxruntime.zip` inside the karaoke downloader root; it is not written in the DLL directory. |
| Single native install destination | ACE and MiniMax set weights and receipts go under `<data-root>/models/acestep-cpp/` or `<data-root>/models/minimaxmusic-cpp/`. On Windows `<data-root>` is `YUE_STUDIO_DATA_ROOT` when set, otherwise `%LOCALAPPDATA%\YuE2 Studio` (or `%APPDATA%\YuE2 Studio`). Managed engine binaries unpack under `<settings-parent>/native-music-runtimes/runtime/<catalogue directory>/`. The settings file defaults to `<data-root>/studio-settings.json`; moving it with `YUE_STUDIO_SETTINGS_PATH` moves the runtime install root, not the model weights. The legacy trees are not a second supported install destination. The native-set filter checks relative paths, not a process started at each root. |

## Open checks

- **Release QA / installed-profile owner:** The checked-in TUF fixture only creates `component-channel/music-engines/snapshot-fixture/metadata/` with and without that directory; it does not contain a legacy timestamp file or launch full bootstrap. Supply a disposable copy of an installed 5.0.0 profile. Use this redacted capture layout; substitute the profile's actual relative TUF paths, filenames and catalogue set ID, and note any absent entry rather than synthesizing a historical path:

  ```text
  <profile>/
    studio-settings.json                          [installed 5.0.0 settings; no credential values in evidence]
    component-channel/music-engines/
      <actual relative timestamp.json path>        [relative path, bytes, hash]
      <actual legacy snapshot/cache metadata path>  [relative paths, bytes, hashes]
    music-engines/                                 [list existing installed paths]
    music-models/
    music-model-objects/
    models/acestep-cpp/<file from chosen set>       [pinned valid file and receipt state]
    models/minimaxmusic-cpp/<file from chosen set>  [pinned valid file and receipt state]
    models/<engine>/<stale file>                   [same size, newer mtime or untrusted receipt]
    <actual retained part and .done/.pieces paths>  [manifest total/ranges, if present]
    components/1/                                  [absent, or record signed pair/current/previous state]
  ```

  **Prepare before starting the service.** Use the candidate service on an isolated Windows QA runner. Point both `LOCALAPPDATA` and `APPDATA` at disposable directories for **every** launch. For a default-root run, put the fixture in `%LOCALAPPDATA%\YuE2 Studio` and unset `YUE_STUDIO_DATA_ROOT` and `YUE_STUDIO_SETTINGS_PATH`. For a redirected run, use a separate data root and leave the would-be default root as an untouched control (it may be absent). Use fresh processes for the copied profile and the empty control in both layouts.

  A relocated `models` directory can be a Windows junction. Build the fixture in fresh directories using independent copies of the required files, including files behind any source junctions. Do not preserve junctions, symlinks or hard links to the installed profile. Before launch, check each fixture root and its contents, especially `models` and the donor, for reparse points; materialize any linked directory as an ordinary directory of disposable copies. If any writable path can still reach outside the sandbox, do not start the service. Leave the original profile and model store unchanged.

  Preserve the ACE and MiniMax weights, receipts and legacy catalogue paths, but use a disposable fixture with no unfinished music jobs or pending dataset preparation (`prepare.json` in the training directory). If job state cannot be verified, leave the copied library database and preparation state out of the runnable fixture and record that omission. Point `YUE_MODELS_ROOT` at a separate empty directory inside the QA sandbox so no primary YuE2 set is runnable; do not supply a primary engine executable or external engine endpoint. Disable remote access in the copied settings so the service binds to loopback. Do not launch the GUI or submit generation jobs. Confirm `GET /setup/status` reports `ready: false`, and invalidate the run if logs show resumed work or an engine launch.

  **Set catalogue routing before launch.** The watcher refreshes immediately. For offline startup, deny egress including both URLs in `components.rs::URLS` (GitHub Pages and raw.githubusercontent.com) and their `.sig` companions, including any proxy path to them. Wait for `GET /v1/components` to report `component_channel_offline`; capture `source` and `sequence` and verify no snapshot was rewritten. For verified refresh, use a fresh copy of the same pre-start fixture. Before launching, route the configured catalogue URL and its `.sig` to an isolated, TLS-trusted QA responder serving an unmodified, already-signed pair; deny external egress and make the other source unreachable or serve the same pair. The repository's sequence-17 pair can exercise repair only if it is not older than the accepted sequence and repair is pending. Poll for the watcher's result and verify the on-disk snapshot and `component_channel_repaired` for the repair case. If the responder or usable pair is unavailable, leave the HTTP check open; do not allow a live public refresh to stand in for it.

  **Stage model bytes before the install probe.** The POST accepts only a set ID. For the offline reuse/repair case, put each required replacement from the active catalogue under a separate disposable donor's canonical relative path, `<donor>/models/<engine>/<catalogue filename>`. Verify size and SHA-256 against the active pins. Set `TIMONCOOL_SHARED_DIR` to a separate disposable folder before launch and seed its `studios.json` with that donor as the only initial entry, e.g. `{"studios":[{"app":"ace","version":"qa","data_dir":"D:/qa/donor","seen":1}]}`, substituting the donor's actual absolute path. No donor process is needed. The downloader discovers the donor through this registry and checks the staged file before publishing it; keep network egress blocked so a missing or bad donor cannot fall through to a real download. Do not use the default-root control as the donor. A donor-only run is not mirror or resume-manifest evidence.

  **Exercise the HTTP path in separate copies.** Use a fresh disposable shared registry with no donors for either HTTP probe. For the chosen set, select one missing or stale target and ensure its other roles are already valid. Before launch, route the effective asset URLs to the TLS-trusted QA responder; account for configured proxies and mirror rewrites, and block all upstream fetches.

  - **Wrong mirror:** Use a copy without retained parts for the target. Route the mirror under test to the responder, supply a wrong advertised total for the size case or a full wrong-SHA body of the pinned size for the hash case, and prevent other sources from succeeding. Require a redacted responder trace for the target URL (probe and advertised total, or body transfer and its size/SHA) and the matching terminal `download.error`: catalogue-required size mismatch or SHA-256 differing from the pin, respectively. Check that no bad bytes or successful receipt were published and any preexisting target was preserved. A generic terminal error, or a failure before the responder was reached, is not evidence of rejection.
  - **Retained ranges:** On a fresh copy of the installed profile, choose a target whose final file is missing or stale and whose retained part and sidecar correspond to the active asset. Preserve the captured files at the candidate's expected paths (`<model stem>.part` with `.part.done` or `.part.pieces` beside it); if the profile uses a different path, record whether the candidate discovers it without moving it. Serve the pinned bytes from the QA responder, with `206` and accurate `Content-Range` and `Content-Length` for each request. Capture the initial sidecar type, total and offsets, the responder's requested `Range` values (excluding the initial `bytes=0-0` probe when judging reuse), the terminal download state and the final target SHA-256. A valid matching `.pieces` entry advances the corresponding request start or skips a completed piece; a legacy `.done` without a compatible `.pieces`, or a mismatched manifest total, starts over at the candidate's normal piece boundaries. If retained bytes cause a hash failure, require a clean retry in the trace and the pinned final SHA-256 before recording recovery. If no captured part/sidecar matches an asset, leave the installed-profile range check open; keep any synthetic run labeled separately.

  **Inventory the roots before launch and after completion.** For each redirected run, use the same two paths for both inventories, including when the default root was absent. Record directory presence as well as relative paths, sizes, timestamps and hashes; do not dump settings or receipt contents. Omit the `redirected` entry for a default-root run. The inventory code does not create an absent root:

  ```powershell
  $fixtureRoot = '<absolute path to disposable redirected profile>'
  $rootPaths = [ordered]@{
    redirected = $fixtureRoot
    default = Join-Path $env:LOCALAPPDATA 'YuE2 Studio'
  }
  foreach ($label in $rootPaths.Keys) {
    $root = $rootPaths[$label]
    if (-not (Test-Path -LiteralPath $root -ErrorAction Stop)) {
      "${label}: absent"
      continue
    }
    Write-Output "${label}: present"
    $profileRoot = (Get-Item -LiteralPath $root -ErrorAction Stop).FullName
    Get-ChildItem -LiteralPath $profileRoot -Force -Recurse -ErrorAction Stop | ForEach-Object {
      [pscustomobject]@{
        Path = $_.FullName.Substring($profileRoot.Length + 1)
        Kind = $(if ($_.PSIsContainer) { 'directory' } else { 'file' })
        Bytes = $_.Length
        ModifiedUtc = $_.LastWriteTimeUtc.ToString('o')
        SHA256 = $(if (-not $_.PSIsContainer) {
          (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256 -ErrorAction Stop).Hash
        })
      }
    } | Sort-Object Path | ConvertTo-Csv -NoTypeInformation
  }
  ```

  For the redirected service run, use the same root as in the inventory. For a default-root run, omit the two path assignments (the overrides must be unset):

  ```powershell
  $env:YUE_STUDIO_DATA_ROOT = $fixtureRoot
  $env:YUE_STUDIO_SETTINGS_PATH = Join-Path $env:YUE_STUDIO_DATA_ROOT 'studio-settings.json'
  $env:YUE_STUDIO_PORT = '17865'
  & '<absolute path to candidate music-server.exe>'
  # In another shell, with the same test port and the fixture set ID:
  $qaUrl = 'http://127.0.0.1:17865'
  Invoke-RestMethod "$qaUrl/v1/components"
  Invoke-RestMethod "$qaUrl/setup/status"
  $engine = 'acestep-cpp' # Repeat with 'minimaxmusic-cpp' and its fixture set ID.
  $setId = '<fixture set ID>'
  $profilesUrl = "$qaUrl/v1/music/native/$engine/profiles"
  (Invoke-RestMethod $profilesUrl).profiles | Where-Object id -eq $setId
  Invoke-RestMethod -Method Post "$profilesUrl/install" -ContentType 'application/json' -Body (@{ model = $setId } | ConvertTo-Json)
  # Repeat this GET for the same set until the transfer completes or the QA time limit expires.
  (Invoke-RestMethod $profilesUrl).profiles | Where-Object id -eq $setId
  ```

  An already-valid set should return `{"ready":true}` without a download. For `{"installing":true}`, wait for the matching profile row to reach `download.done: true` and `installing: false` before taking the final inventory. A successful install also requires `download.error: null` and `missing_bytes: 0`; a negative mirror pass instead requires the trace and matching error above. A timeout or absent row is not a pass. Record receipt state and HTTP status/code/sequence alongside the inventories: expect unchanged valid weights and retired trees, replacement of only proven stale targets after verified bytes arrive, and no native writes or newly created default root during a redirected run. Do not delete the legacy cache to force repair.
- **Runtime packaging:** With both pinned archives staged, set `YUE2_ORT_ARCHIVES` to the absolute fixture folder and run `cargo test --locked --offline --jobs 6 -p music-server --lib downloads::tests::upgrade_onnx_from_the_previous_studio_release -- --ignored --exact`. Require **one passing test**, not merely exit 0.
- **Scheduler owner:** Retry the declared acceptance on an isolated runner where the CLI can spawn non-interactive Bash and the Rust target can be built without the AWS-LC archive overwrite failure. Do not treat an empty CLI response or an ignored test as passing evidence.
- **Runtime packaging (published Windows archives):** The broad download suite skips the ignored manual archive test. On Windows, stage the three pinned ZIPs in `YUE2_MANUAL_ARCHIVES`: `transcribe-windows-cuda13-x64.zip`, `ace-caption-479cbeb8-xcr0-windows-x64.zip`, and `hotstep-tools-479cbeb8-xcr0-cuda-windows-x64.zip`. Through a separately authorized scheduler check, run `cargo test --locked --offline --jobs 6 -p music-server --lib downloads::tests::the_three_published_windows_archives_install_from_disk -- --ignored --exact`. Require **one passing test**; leave the check open if any archive is unavailable.
- **Component/download owners:** The declared filters omit the startup repair, offline, signature, wrong-SHA, corrupt-range and same-size verdict tests. Run `cargo test --locked --offline --jobs 6 -p music-server --lib components::tests`, `cargo test --locked --offline --jobs 6 -p music-server --lib downloads::tests`, and `cargo test --locked --offline --jobs 6 -p music-server --lib chunked::tests` through a separately authorized scheduler check; record counts and the names of the cases that passed. Route runtime/code fixes to a separate bounded brief.
- **Release owner:** Next-sequence signing, publication, and HTTP probes are not part of this evidence. After publication, probe the catalogue and signature and verify sequence/pins, then `POST /v1/components/refresh` on the isolated fixture and record source, sequence and status. Real engines, GUI, paid requests, remote pushes/build dispatch, and model downloads remain separate manual gates.
