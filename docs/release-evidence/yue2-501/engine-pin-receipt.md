# YuE2 5.0.1 — Validate staged engine archive and descriptor receipts before pinning

## Inputs

- Worker base and tested source SHA: `d582da8f040217ebd356fc35fedffb11f8e71b9d`. Final worker HEAD: `d582da8f040217ebd356fc35fedffb11f8e71b9d`; this evidence is an uncommitted documentation change. The release lead records the exact landed SHA after review.
- Brief fixture: `yue2-components-pins-receipt-check.context.md`, SHA-256 `4d12842ba377518f03d770b23ee1feb7be0c1125c48c6ea971c43faca0945cd5`, extracted at `c40f8dfa777f9d63ecf7f302647b662ae28e15e7`. The current-worktree files below are authoritative for this comparison.
- Native fixtures: `distribution/components-src/engines.json` and the checked-in signed pair `docs/components/1/components.json{,.sig}`. The local catalogue is `yue2-studio`, sequence **17**, published `2026-11-26`. This is not evidence of the live or next candidate sequence.
- HOT-Step fixtures: `engines/music-train-source.json`, `engines/music-midi-source.json`, the exact URL-keyed hashes in `crates/music-server/src/pin_sha.rs`, and the packaging rules in `scripts/build-hotstep-tools.ps1`. No staged archive bytes, CI build IDs, submodule receipts, or platform ABI logs were supplied. Scope is the native `engines` rows and the archive fields in those two descriptors, not model sets or common Dub/Speech sources.

`components.rs` gives the signed catalogue a `product`, integer `sequence`, `published`, `files`, `sets` and optional `engines`. General `files` items use `path`, `unzip_into`, `marker`, `pick` and `contents` where applicable; the native runtime instead reads `engines` as `Pin` rows with `engine`, `platform`, `revision`, `directory`, `archive`, `url`, `bytes`, `sha256`, `executable`, `required` and optional `broken_windows_adapter_paths`. `components::engines()` returns the sequence **of the snapshot supplying the engine rows**, not necessarily the current catalogue's sequence; `native_music_runtime::runtimes()` caches by that sequence and uses the first matching platform row as the current pin. Preserve row ordering and explicitly identify retained compatibility rows.

## Reproduction

Use the native scheduler's isolated worktree and existing shared CPU/heavy gate. Run `node "$AGENT_SUPERVISOR_ACCEPTANCE_CLI"` to execute the supervisor's non-interactive Bash contract, including these exact Rust filters:

```sh
cargo test --locked --offline --jobs 6 -p music-server --lib native_music_runtime::tests
cargo test --locked --offline --jobs 6 -p music-server --lib the_trainer_and_the_transcriber_are_one_tools_release
```

### Static receipt contract

Use one receipt per distinct archive, not per executable. Keep the expected descriptor values separate from observations from the staged archive. The receipt is review evidence, not a new field in the signed catalogue or a replacement for the install record.

1. Bind the receipt to the full Studio SHA, repo-relative manifest/source path and unique row or descriptor fields, upstream repository and full commit, source directory, and full recursive submodule path-to-commit map. Record the build ID/run, build recipe and toolchain, patch hashes and redacted log. An empty submodule map means the builder proved no submodules were used; use `null` for unknown.
2. Record OS, architecture (`x64` = `x86_64`, `arm64` = `aarch64`), archive name, backend routes and toolkit/device flags as applicable. Record the exact immutable HTTPS URL, positive integer byte count and 64-character lowercase SHA-256 of the final packed bytes. Compare the staged byte count and SHA-256 with the fixture/proposed pin before unpacking. A replacement at the same URL is not a new verified pin.
3. Inventory the actual install-relative entrypoint(s) and required members with their SHA-256. Compare normalized, case-exact paths and hashes with `executable`/`required`, general `marker`/`contents`/`pick`, or descriptor `shipped_as` and the packaging recipe, as applicable. Reject absolute/dot-segment paths, duplicates/case collisions, escapes from the staging root, and missing or misplaced entrypoints; a matching basename in another directory does not count. An overlay with no executable must identify its plugin and the exact base runtime it was tested with.
4. Attach ABI/import evidence from the staged binaries: machine type, minimum OS/loader version, imports and resolved libraries, loader search paths, relevant exported/plugin ABI and runtime dependencies. Record each claimed CUDA 12/13, CPU or other route separately, including minimum driver and device code for CUDA. A CPU route needs evidence that no CUDA dependency is mandatory; a missing alternative is not proof that it is unsupported. Do not infer a backend or ABI from a filename, build tag, or executable hash alone.
5. For a candidate going into the signed catalogue, require the product, exact committed and live sequences, approved next sequence and candidate snapshot identity. Block approval if any is unknown; reject a rollback or changed rows under a reused sequence. `build_catalogue.py` copies the previous local sequence when assembling; `publish-components.ps1` reserves `1 + max(committed, live)` at publish time. Recheck against the publisher's actual sequence before landing and repeat review if the staged identity changed. For HOT-Step, require `repository`, `commit`, `source_dir`, `release_tag`, `asset`, `bytes` and `cuda_architectures` to be present and identical in both descriptors for the shared trainer/MIDI CUDA 13 archive; review both descriptors together. Standalone tools/overlays get separate receipts, not exceptions permitting the shared revision to diverge.

Statuses: **verified** only with matching fixture/pin and staged evidence for every required field; **pending** if no build ID, archive receipt, candidate sequence (when applicable), or ABI evidence exists; **rejected** if present evidence disagrees. Neither pending nor rejected authorizes a repin.

### Catalogue-derived sample

This is an ACE-Step Windows x64 fixture receipt, not a build receipt. The populated archive and member values are expected, not independently measured. `ggml-vulkan.dll` is declared alongside the CUDA plugins; the fixture does not attest to a CPU route.

```json
{
  "status": "pending",
  "studio_sha": "d582da8f040217ebd356fc35fedffb11f8e71b9d",
  "catalogue": {"product": "yue2-studio", "fixture_sequence": 17, "live_sequence": null, "candidate_sequence": null, "candidate_snapshot_sha256": null},
  "source": {
    "manifest": "distribution/components-src/engines.json",
    "engine": "acestep-cpp",
    "repository": "https://github.com/timoncool/acestep.cpp",
    "source_dir": null,
    "revision": "d058cd86564abbad2d1d49a1d79e3eae87688d2a",
    "submodules": null
  },
  "platform": "windows-x86_64",
  "architecture": "x64",
  "declared_backends": ["cuda12", "cuda13", "vulkan"],
  "expected": {
    "directory": "acestep-cpp-d058cd86564a",
    "archive": "ace-runtime-d058cd8-windows-universal-x64.zip",
    "url": "https://github.com/timoncool/acestep.cpp/releases/download/studio-runtime-d058cd86564a/ace-runtime-d058cd8-windows-universal-x64.zip",
    "bytes": 487829439,
    "sha256": "35a4512224cd3e8ac73cf51e08a708727a4d0b3268a2f7ac32eaf26fe3348efa",
    "entrypoints": ["ace-server.exe"],
    "required": {
      "ace-server.exe": "db8b02bb1d598e4ab849f8134ed6e88869945835a59bfe85f9554d30848c67c0",
      "cuda12/ggml-cuda.dll": "4c40050b47edb21ef420e4c3918e3b4366444c335cab516b69264aa3f2aaa415",
      "cuda13/ggml-cuda.dll": "c7cf591fbc60d557fd866c8d80f60188f739775a8050172f2b2c27122532d49d",
      "ggml-vulkan.dll": "90edd11fae0205d7c613411e613b1fa6f862e81606963316f718b62db4e8f3a1"
    }
  },
  "build_id": null,
  "observed": null,
  "abi_import_evidence": null
}
```

**Negative receipt case (static table check):** change only `expected.bytes` in the sample to `487829438`. Observed comparison: the sample then differs by one byte from both source and signed fixture (`487829439`). Expected disposition: `rejected` before unpack or pin review, not pending merely because the build ID is also absent. This is a desk check of the receipt rule, not a truncated release archive test.

### Shared HOT-Step descriptor sample

The fixture values below describe one archive even though two descriptors reference it. The entrypoint list comes from the two `shipped_as` fields and the packaging recipe; member hashes must come from staging.

```json
{
  "status": "pending",
  "studio_sha": "d582da8f040217ebd356fc35fedffb11f8e71b9d",
  "catalogue": null,
  "source": {
    "manifests": ["engines/music-train-source.json", "engines/music-midi-source.json"],
    "repository": "https://github.com/timoncool/HOT-Step-CPP.git",
    "source_dir": "engine",
    "revision": "479cbeb8f5e7de98f85f2ac8c3da305cb73839e8",
    "submodules": null
  },
  "platform": "windows-x86_64",
  "architecture": "x64",
  "declared_backends": ["cuda13"],
  "expected": {
    "release_tag": "hotstep-tools-479cbeb8-xcr0",
    "archive": "hotstep-tools-479cbeb8-xcr0-cuda-windows-x64.zip",
    "url": "https://github.com/timoncool/YuE2-Studio/releases/download/hotstep-tools-479cbeb8-xcr0/hotstep-tools-479cbeb8-xcr0-cuda-windows-x64.zip",
    "bytes": 125490974,
    "sha256": "892e370c877232edf0bb0228eac3ed54eec8c264d49f2457d3534cca5d2ab0ff",
    "entrypoints": ["music-train.exe", "music-midi.exe", "ace-caption.exe"],
    "required": null
  },
  "build_id": null,
  "observed": null,
  "abi_import_evidence": null
}
```

## Result

Static comparison against local fixtures found all eight native rows in the same order with matching revision, platform, directory, archive, URL, byte count, SHA-256 and executable/member pins. Row references below point to the exact URL/hash and member map in the input; each staged receipt is **pending**.

| `engines.json` archive | Platform | Bytes | Pinned entrypoint and backend markers |
| --- | --- | ---: | --- |
| `ace-runtime-d058cd8-windows-universal-x64.zip` | Windows x64 | 487829439 | `ace-server.exe`; CUDA 12/13, Vulkan |
| `ace-runtime-6e0e414-windows-universal-x64.zip` | Windows x64 | 494283519 | `ace-server.exe`; CUDA 12/13; retained adapter-path compatibility row |
| `ace-runtime-6e0e414-linux-x64.tar.gz` | Linux x64 | 491959398 | `ace-server`; CUDA 12/13 |
| `ace-runtime-6e0e414-macos-arm64.tar.gz` | macOS arm64 | 2838148 | `ace-server`; no separate backend pinned |
| `mm3-runtime-b79d37f-macos-arm64.tar.gz` | macOS arm64 | 2644185 | `mm-server`; no separate backend pinned |
| `mm3-runtime-46c4c90-windows-universal-x64.zip` | Windows x64 | 489206383 | `mm-server.exe`; CUDA 12/13, Vulkan, CPU x64 |
| `mm3-runtime-b79d37f-windows-universal-x64.zip` | Windows x64 | 489242062 | `mm-server.exe`; CUDA 12/13, Vulkan, CPU x64; retained adapter-path compatibility row |
| `mm3-runtime-b79d37f-linux-x64.tar.gz` | Linux x64 | 496443280 | `mm-server`; CUDA 12/13, Vulkan |

Both HOT-Step descriptors agree on repository, `source_dir: engine`, full commit `479cbeb8f5e7de98f85f2ac8c3da305cb73839e8`, tag `hotstep-tools-479cbeb8-xcr0`, asset, byte count and CUDA architectures. The package build checks repository, commit, tag, asset and CUDA architectures; the Rust test checks commit, tag, asset and bytes. The static checks complement one another; neither is build provenance. All five Windows x64 receipts are **pending**:

| Descriptor archive | Bytes | Backend / expected unpacked evidence |
| --- | ---: | --- |
| `hotstep-tools-479cbeb8-xcr0-cuda-windows-x64.zip` | 125490974 | CUDA 13 shared build: `music-train.exe`, `music-midi.exe`, `ace-caption.exe`, runtime stamp and matching ggml libraries |
| `ace-caption-479cbeb8-xcr0-windows-x64.zip` | 4227933 | Standalone caption CPU package: `ace-caption.exe` and `CAPTIONER_PICK` libraries; no bundled `ggml-cuda.dll` |
| `hotstep-trainer-cuda12-backend-windows-x64.zip` | 116410071 | CUDA 12 overlay: `ggml-cuda.dll`, no trainer executable. Tag `hotstep-trainer-75923e70-cuda12` is not proof of the full overlay build revision or ABI compatibility with the current trainer. |
| `hotstep-midi-cuda12-windows-x64.zip` | 0 (`cuda12_bytes`) | MIDI-only CUDA 12 alternative; expect `music-midi.exe` and a matched CUDA 12 backend. No confirmed URL, SHA-256 or build receipt. |
| `hotstep-midi-cpu-windows-x64.zip` | 0 (`cpu_bytes`) | MIDI-only CPU alternative; expect `music-midi.exe` and CPU libraries, no mandatory CUDA import. No confirmed URL, SHA-256 or build receipt. |

For the first three HOT-Step rows the exact URL is `https://github.com/timoncool/YuE2-Studio/releases/download/` + the listed tag + `/` + the archive name; the caption uses the shared tag, the overlay its own. The exact SHA-256 values are the entries keyed by those URLs in `pin_sha.rs`. No zero-byte entry may be signed or treated as a usable CPU/CUDA fallback. For the separately bundled Unix MIDI/caption tools, use the package receipt and its actual platform-specific paths/libraries; the Windows counts and tags are not Unix artifact evidence.

Automated evidence: the first supervisor Bash launch exited `1` before running a check (`spawn failed: spawn EPERM`, check exit code `null`). Direct invocations of both exact Rust commands in the isolated Windows worktree then exited `0`: native `4 passed; 0 failed; 1 ignored` and shared release `1 passed; 0 failed; 0 ignored`, matching the expected counts. The native synthetic ZIP test flips an archive byte and also tests a matching archive pin with a wrong member hash, requiring no failed install record or published destination. The ignored test needs a real release archive or local runtime cache; these results do not verify served archives or the candidate sequence.

## Open checks

1. **Native/HOT-Step build owners — stage.** Supply the immutable archive and build ID per pending row, source checkout and recursive gitlink revisions (HOT-Step includes `engine/ggml` and `engine/vendor/vst3sdk`), actual toolchain/device flags, and patch hashes, including the HOT-Step ggml XCR0 patch where applied. Export positive measured lengths and hashes for the two zero-byte alternatives. Identify the distinct provenance of the CUDA 12 trainer overlay; compare it with the base trainer and ggml ABI before reuse. Do not resolve a missing build by relabeling a prior archive.
2. **Runtime QA — verify staged bytes and package.** Hash and count the staged bytes, then unpack into a clean disposable root and compare the complete entrypoint/member inventory. Attach redacted PE headers/imports (`dumpbin /headers /imports`), ELF headers/version/dynamic imports (`readelf -h -V -d`), or Mach-O headers/dependencies (`otool -hv -L -l`) as applicable, with exact command, exit code and key output. Confirm resolution on the minimum supported host; for the trainer overlay validate the copied base libraries plus the overlay and CUDA 12 cuBLAS pair rather than finding CUDA 13 or a developer PATH by accident. Repeat with a wrong-size copy or moved entrypoint and record rejection with no install/pin publication.
3. **Runtime QA — manual smoke.** On authorized clean target hosts, run the actual unpacked entrypoints and verify the selected CUDA 12/13 or CPU/non-CUDA route with device/loader logs, plus Windows adapter compatibility for the current and retained rows. Record actual versus expected, nonzero case count, command exits, archive and binary hashes, and a redacted log. Package/loader compatibility does not establish real model, trainer or MIDI functionality; use separate feature gates for those runs.
4. **Release owner — sequence and handoff.** Capture the verified live snapshot/sequence, confirm candidate sequence and snapshot identity, rerun static checks on the exact proposed rows and both HOT-Step descriptors, and attach build/QA receipts and the exact landed SHA. Only then take source-pin and signed-catalogue edits to a separate bounded brief; use the existing publisher's served-byte and signature checks, not `-SkipFetch` for changed archives. Common Dub/Speech rev, remote builds/artifacts/releases, GUI, paid calls and model downloads were not changed or exercised here and remain outside this evidence gate.
