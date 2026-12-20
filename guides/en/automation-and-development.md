# Automation and development

[Back to Ultimate Music Studio](../../README.md)

## For AI agents

Ultimate Music Studio (UMS, formerly YuE2 Studio) exposes a local MCP server for supported
studio operations. To connect a client:

1. Install the studio from the [latest release](https://github.com/timoncool/YuE2-Studio/releases/latest) and start it,
   with `--headless` to keep its window off the user's screen (see
   [Drive it from an agent](#drive-it-from-an-agent-mcp)).
2. Connect to its MCP server at `http://127.0.0.1:8791/mcp`:
   `claude mcp add --transport http yue2-studio http://127.0.0.1:8791/mcp`
3. Read the skill it serves (resource `studio://skill`, prompt `studio`), the same text as
   [docs/mcp-skill.md](../../docs/mcp-skill.md), and start with the tool `studio_status`.

[llms.txt](../../llms.txt) says the same for tools that look for it. To keep the skill in Claude
Code, save [docs/mcp-skill.md](../../docs/mcp-skill.md) as `~/.claude/skills/yue2-studio/SKILL.md`.

## Generate one Flash take

1. Call `music_recipe_list` (`GET /v1/music/recipes`). Pick a returned profile, then call
   `music_recipe_get` with its `engine` and `model`
   (`GET /v1/music/recipes/{engine}/profiles/{model}`). For example:

   ```sh
   curl http://127.0.0.1:8791/v1/music/recipes/acemusic-cpp/profiles/acemusic-flash-q8_0
   ```

   If the profile is not ready and is installable, call `music_recipe_install` with those
   same arguments (`POST /v1/music/recipes/{engine}/install` with `{"model":"…"}`) and poll
   the profile until `ready` is true. If it is unavailable, choose another returned profile.
2. Copy the profile's `music_source` unchanged. Optionally pass it to `music_pair_select`
   to prepare the engine. The source for audio.cpp has `kind: "audio_cpp"`, not `"native"`.
   Submit the following as `song_create` arguments, or as the JSON body of
   `POST /v1/music/jobs`, for the acemusic.cpp Q8_0 example above:

   ```json
   {
     "music_source": {"kind": "native", "engine": "acemusic-cpp", "model": "acemusic-flash-q8_0"},
     "style": "Night-drive synth-pop, 108 BPM. An intimate low male vocal over a pulsing analog bass and clipped drum-machine beat. A glassy synth answers the verses. The chorus opens wide with layered harmonies and a rising arpeggio.",
     "lyrics": "[Verse]\nBlue light on the dashboard\nI take the long way home\n\n[Chorus]\nKeep the radio on\nTill the last lights are gone",
     "duration_seconds": 30,
     "parameters": {"low_vram": "auto", "generate_score": true}
   }
   ```

   Send only active `recipe.fields` in `parameters`; do not reuse the options from another
   engine. Send an ABC string as top-level `abc` only when `recipe.abc` is true. This input
   capability is separate from `generate_score`. Query the profile again after changing the
   device or updating the catalogue.
3. Pass the returned job ID to `song_job_get` (`GET /v1/music/jobs/{job_id}`) until it
   completes; the new take then appears in the library. For a saved Flash take, use
   `song_replay` (`POST /v1/music/replay`) with `song_id`. Keep the original profile;
   send only supported overrides such as an integer step count when the saved mode has
   steps, a seed or an output format. Do not send an extension, a solver override or a
   batch of variations for Flash.

## Find a compatible adapter on Hugging Face

1. Call `lora_search_hf` (`GET /v1/adapters/hub`) with `q` and `family`.
   Use `yue2-cpp`, `acestep-cpp`, `minimaxmusic-cpp` or `ace-music-v1-flash`, matching the
   engine family you intend to use. Omitting `family` searches YuE2.
2. Call `lora_hf_files` (`GET /v1/adapters/hub/files`) with the `repo` and the same family.
   Read `listing.files` for each file's `slots` and `problem`. For example, using
   `{"repo":"HoppouAI/ACE-Music-v1-Flash-LM-HoppouAI-LoRA","family":"ace-music-v1-flash"}`
   checks a Flash-named repository whose weights do not use the native HOT-Step-CPP format.
   Do not install files with a reported problem, with no compatible slot, or marked `built_in`.
3. For a compatible file, call `lora_install_hf` (`POST /v1/adapters/hub/install`) with
   `repo`, `family`, `paths` (the exact file paths shown) and `revision` copied from
   `listing.revision`. If the repository changed, fetch the file list again before retrying.
   A search match or a `.safetensors` extension alone is not evidence of compatibility.

For a HOT-Step-CPP Flash profile with the tools and a compatible CUDA device, use its returned
`adapters` list and `adapter_slots` map. Send the selected name as `parameters.adapter` and
optionally `parameters.adapter_scale`, not the top-level `adapters` array used by YuE2.
Leave out streaming-only settings for a Flash LoRA render. Installing LoRA weights or the
Flash tools does not start training.

## Drive it from an agent (MCP)

While the studio is open it serves MCP at `http://127.0.0.1:8791/mcp`. Clients such as
Claude Code, Claude Desktop and Cursor can use the tools it lists for songs, scores, the
library, covers, stems, MIDI, karaoke, processing, playback and LoRA. The server also exposes
the writing guide and prompt examples. The available tools and each model's capabilities
determine what the client can do; the local endpoint is not a general-purpose model API.

With **Agent (MCP)** chosen as the writing assistant (Settings, Models), the connected agent
also answers the studio's own write buttons and dataset preparation. Settings, **Agent
(MCP)** shows whether an agent is connected and what to paste into the client.

```bash
claude mcp add --transport http yue2-studio http://127.0.0.1:8791/mcp
```

**Without a window.** An agent that finds the studio closed starts it with `--headless`: the
studio runs as usual with its window hidden, a tray icon the only sign of it, and stops by
itself after ten minutes with no agent calls and nothing at work (`YUE_STUDIO_IDLE_SHUTDOWN_S`
sets other seconds). Opening the studio the usual way brings its window up in the same
session. `--stop` ends it, unless its window is open or something is at work. The installed
executable is `%LOCALAPPDATA%\YuE2 Studio\YuE2-Studio.exe` on Windows (or the folder chosen
when installing), `/Applications/YuE2 Studio.app/Contents/MacOS/YuE2-Studio` on a Mac and
`/usr/bin/YuE2-Studio` from the .deb.

```powershell
Start-Process "$env:LOCALAPPDATA\YuE2 Studio\YuE2-Studio.exe" -ArgumentList '--headless' -WindowStyle Hidden
```

[docs/mcp-skill.md](../../docs/mcp-skill.md) is the skill an agent reads: every tool, what the
model expects, and step-by-step recipes.

## Architecture

```text
React UI ─┐
          ├─ YuE2-Studio.exe   (Tauri window + Rust/Axum service on 127.0.0.1:8791)
Rust axum ┘        │
                   ├─ yue2.cpp `yue-server`   (C++/CUDA, GGUF, 127.0.0.1:18087)
                   ├─ music-train.exe         (HOT-Step ace-train, LoRA training, optional)
                   └─ vst-host.exe            (HOT-Step VST3 host, a process of its own)
```

The service is compiled into the desktop binary. It supervises the engine process, restarts
it when you switch model sets, and imports finished songs itself, so a result is never lost
if the window was reloaded or closed mid-generation. Progress is read from the engine's own
log: score, audio codes, acoustic rendering, decoding.

## Building from source

```powershell
npm --prefix app install
npm --prefix desktop install
cargo test --workspace
npm --prefix app test
```

Developing the UI against a running service:

```powershell
cargo run -p music-server           # service on 127.0.0.1:8791
npm --prefix app run dev            # UI on 127.0.0.1:3791
```

The engine: `scripts/build-yue-runtime.ps1 -RuntimeBackend all` builds the pinned yue2.cpp
commit (`engines/yue2-cpp-source.json`) with runtime-loaded CUDA, Vulkan and CPU backends,
using CUDA 13, the Vulkan SDK, MSVC and Ninja. `scripts/build-release.ps1 -Version X.Y.Z` produces the NSIS installer, the
portable archive and the signed `latest.json` for the updater; it reads the signing key from
`TAURI_SIGNING_PRIVATE_KEY` or `%USERPROFILE%\.tauri\yue2-studio.key`. Model weights are
never part of a release.

Linux packages are built on the release machine in an Ubuntu 22.04 container (glibc 2.35; Docker, under WSL on
Windows): `scripts/build-linux-docker.sh <output folder>` builds the committed HEAD with
`scripts/build-release-linux.sh` and checks that the engine starts. Only the .dmg is built on GitHub, by
the `macOS build` workflow (`.github/workflows/release-unix.yml`, started by hand, optionally with a
release tag to attach it to): there is no Mac on the release machine.

On macOS there is no packaged engine, so build it once from source (needs Xcode command line
tools and CMake) and again whenever `engines/yue2-cpp-source.json` moves to a new commit:

```bash
scripts/build-yue-runtime.sh ~/yue2-engine          # builds the pinned commit with Metal
YUE_ENGINE_ROOT=~/yue2-engine cargo run -p music-server
```

Audio to MIDI is Windows-only as a download; on macOS `scripts/build-midi-runtime.sh <dir>` builds HOT-Step's `ace-midi` with Metal (point `YUE_MIDI_BIN` at the resulting `music-midi`; the dmg bundles it).

`YUE_ENGINE_ROOT` (or `YUE_ENGINE_BIN`, the path of `yue-server` itself) tells the studio where
the engine is; for the desktop app set it in the environment before launching it. `Auto` then
lets the engine choose Metal and falls back to the CPU.

Next: [get started](getting-started.md) · [models and runtimes](models-and-runtimes.md) ·
[report a problem](community.md#report-a-problem).
