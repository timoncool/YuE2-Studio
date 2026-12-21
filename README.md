<div align="center">

<!-- studio family tabs -->
[![Ultimate Music Studio](https://img.shields.io/badge/Ultimate_Music_Studio-UMS-ec4899?style=for-the-badge)](https://github.com/timoncool/YuE2-Studio) [![MiniMax Music3 Studio](https://img.shields.io/badge/MiniMax_Music3_Studio-full--length_tracks-3f3f46?style=for-the-badge)](https://github.com/timoncool/MiniMax-Music3-Studio) [![ACE-Step Studio](https://img.shields.io/badge/ACE--Step_Studio-Suno_at_home-3f3f46?style=for-the-badge)](https://github.com/timoncool/ACE-Step-Studio)

<img src="docs/logo.png" alt="" width="112" height="112" />

# Ultimate Music Studio (UMS)

*All models. All engines. One studio.* · **ex YuE2 Studio**

**Create songs with YuE2, ACE Music V1 Flash, ACE-Step and MiniMax. Bring your tracks into one library and compare takes made with different engines.**

[![Project page](https://img.shields.io/badge/Project_page-timoncool.github.io-7c3aed?style=for-the-badge)](https://timoncool.github.io/YuE2-Studio/)
[![Download](https://img.shields.io/badge/Download-Windows_·_Linux_·_macOS-0078D6?style=for-the-badge)](https://github.com/timoncool/YuE2-Studio/releases/latest)
[![Donate](https://img.shields.io/badge/Support-Donate-ff69b4?style=for-the-badge)](DONATE.md)

[![License](https://img.shields.io/github/license/timoncool/YuE2-Studio?style=flat-square)](LICENSE)
[![Stars](https://img.shields.io/github/stars/timoncool/YuE2-Studio?style=flat-square)](https://github.com/timoncool/YuE2-Studio/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/timoncool/YuE2-Studio?style=flat-square)](https://github.com/timoncool/YuE2-Studio/commits/main)
[![Downloads](https://img.shields.io/github/downloads/timoncool/YuE2-Studio/total?style=flat-square)](https://github.com/timoncool/YuE2-Studio/releases)

**English** · [Русский](README.ru.md) · [中文](README.zh.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Português](README.pt.md) · [Magyar](README.hu.md)

![Ultimate Music Studio](docs/screenshots/en-01-create.png)

</div>

[Quick start](#quick-start) · [Models](#models) · [Features](#what-you-can-do) · [GPU benchmarks](#how-fast-is-it) · [Samples](#samples) · [MCP](#drive-it-from-an-agent-mcp) · [Release notes](CHANGELOG.md)

## Quick start

1. [Download Studio](https://github.com/timoncool/YuE2-Studio/releases/latest). Choose the installer with automatic updates or portable ZIP for Windows x64, DEB or AppImage for Linux x86-64, or DMG for Apple Silicon. The Windows portable executable is still named **YuE2-Studio.exe**.
2. Open **Create** and choose a model. Studio suggests a preset for your GPU and downloads only missing components after you confirm. Interrupted downloads can resume.
3. Enter a style and lyrics or load an example. Press **Create** and find the recording in **Library**.

Already using ACE-Step Studio or MiniMax Music3 Studio? [Copy your songs and playlists](guides/en/getting-started.md#bring-your-ace-step-or-minimax-library-into-ums) without changing the originals. For WebView2, custom storage and manual downloads, see [installation help](guides/en/getting-started.md).

### ACE Music V1 Flash

In **Create**, choose **ACE Music V1 Flash**. It’s one model with three alternative engines. Install just one profile:

- **acemusic.cpp** (default) — supply your own ABC score or re-render from a saved plan and its music codes. Start with **Low VRAM** on **Auto**.
- **HOT-Step-CPP** — [train a Flash LoRA on your own recordings](guides/en/creating-music.md#hot-step-flash-lora) or use an existing adapter. Training requires a compatible NVIDIA GPU and the Flash tools.
- **audio.cpp** — set the vocal language or keep streaming with **Low VRAM** on.

In **Duration**, leave **Auto** on to let the model finish the song. Choose an approximate length to give it a target, or set a hard limit for a fixed time slot. A hard limit can cut off the music.

In Style, describe the sound: “Synth-pop, 108 BPM, warm bass, glassy keys.” Add lyrics under [Verse] and [Chorus], or leave them empty for an instrumental.

Enable ABC to compose a score first, or turn it off to go straight to audio. To try an older song with Flash, reuse its prompt, switch models and create a new take. Re-render uses the original engine.

On HOT-Step-CPP, try **King Balance** for vocal and instrumental detail or **King Diverse** for more varied arrangements. These Flash language model variants come in Q4_K_M, Q8_0 and BF16. Both support LoRA. ABC score generation is off by default. You can turn it on or supply your own score.

Also in 6.0: Ruach FTW 4.6B v1 and v2 for YuE2, full-screen lyrics editing and local analysis of dynamics, frequency balance and stereo width. [Flash guide](guides/en/creating-music.md#ace-music-v1-flash)

## Models

Local engines run on your computer. OpenRouter is an optional cloud service. In **Models and engines**, apply catalogue updates to see new compatible packages and presets.

- **Flash**: acemusic.cpp is the default. Auto can load stages one at a time to save VRAM at the cost of a later first sound. [Engine settings and memory requirements](guides/en/models-and-runtimes.md#ace-music-v1-flash)
- **YuE2**: choose the original 3B sets below or Ruach FTW 4.6B v1/v2. The 4.6B models use their own presets; the table is for 3B only.

The original YuE2 set includes the 3B model for the score and audio codes, a VAE for
48 kHz stereo and SheetSage2 for covers. The [eight experimental Ruach adapters](https://huggingface.co/goldhub/Ruach_Studio_LoRAs)
add six Russian voices, duduk and shofar. They target YuE2 3B, not Flash. Compatibility
is unverified.

**LoRA usage terms:** The eight Ruach adapters above, [J-pop T4](https://huggingface.co/storagejuju/yue2-jpop-t4-lora)
and [Ethio Music](https://huggingface.co/Behailut/Ethio-Music-YuE2) are all licensed under
**CC BY-NC 4.0** (non-commercial use only). Credit the authors when sharing these adapters.

| Your graphics card | Set | Download |
| --- | --- | --- |
| 12 GB and above | Original weights (BF16) | 9.9 GB |
| 8 GB and above | Best (Q8_0) | 5.1 GB |
| 7 GB and above | Balanced (Q6_K) | 4.3 GB |
| 5.5 GB and above | Light (Q5_K_M) | 4.0 GB |

The weights come from [Serveurperso/YuE2-GGUF](https://huggingface.co/Serveurperso/YuE2-GGUF), pinned
and checked by SHA-256. ACE-Step, MiniMax and the other models offer their own sets in the same card
of the create form. Every file with its direct link, where to put it by hand, your own and community
models, and the engine's DLLs: [Models and runtimes](guides/en/models-and-runtimes.md).

## What it needs

- **Windows 10/11 x64.** Linux (.deb, AppImage) and macOS builds are experimental.
- **A graphics card with 6 GB of video memory or more.** NVIDIA from the GTX 900 series on runs on
  CUDA, the fastest path: CUDA 13 for Turing and newer with driver 580 or newer, CUDA 12 for older
  cards and older drivers. AMD and Intel cards run through Vulkan, experimentally. Without a card
  the studio works on the processor, many times slower.
- **4–10 GB of disk** for one YuE2 model set; other models download only when you choose them.
- **LoRA training** (optional): an NVIDIA RTX 30-series card or newer with 11 GB of video memory.

Which card runs which part, Linux and AMD details: [Get started](guides/en/getting-started.md#what-it-needs) ·
[What runs where](guides/en/models-and-runtimes.md#what-runs-where).

## What you can do

### Make songs

- **ACE Music V1 Flash** — on acemusic.cpp, keep the original plan and music codes together to render another take without recomposing.

- **YuE2** — a full song up to ten minutes from a style and lyrics, with the score it was sung from.
  Read the score as sheet music, change notes, chords or key and render again: the composition
  stays, the performance changes. Or write the score first, fix it, then sing it.
- **ACE-Step 1.5** — describe the song and its own language model writes the style, the lyrics and
  the metadata. Switch the DiT (Turbo, SFT, Base) and work on a source track: Cover, Remix, Repaint,
  Add track, Extract, Complete.
- **MiniMax Music 3** — the description in three parts (global metadata, vocal details, arrangement)
  with a live count of how much of the model's budget it takes.
- **More models** — HeartMuLa, MuLaCover, Stable Audio 3, MiniMax-H3, MiDashengLM, Magenta RealTime 2,
  Vevo2, SoulX-Singer and the music models on OpenRouter, all in one searchable list.
- **Covers and continuations** — SheetSage2 writes down the melody of a recording and YuE2 sings it
  in your style; hum or write an opening and the model writes the rest; extend a song by up to two
  minutes.
- **A writing assistant** — a local Gemma model, OpenRouter or your connected agent writes the style
  and lyrics from an idea; 110 ready examples load in one click.

### Edit and finish

- **Tools → Compare sound** — select two or more library recordings and compare frequency balance, stereo width and dynamics. Follow a take across charts or hide it. The optional indices describe sound, not musical merit.

- **Score, chords and MIDI** — a MIDI editor with tracks, instruments, drums and a MIDI keyboard; a
  chord bed in your tempo, key and meter; a songbook with chords, capo and transposition; any track
  to multi-instrument MIDI.
- **A new voice for a song** — RVC voices from a curated catalogue or your own checkpoint sing over
  the song's accompaniment; train a voice of your own on an NVIDIA card.
- **Stems and sound** — six stems on the GPU and a mixer with mute, solo and pan; restore a track
  after MP3 compression; noise reduction, VST3 plugins and mastering to a reference track.
- **Release-ready files** — WAV, FLAC or MP3 at a loudness target with a report, the song's MIDI, an
  Ableton Live project with its stems, a music video with word-level karaoke.

### Library and player

- **One library for every studio** — bring songs and playlists from ACE-Step Studio and MiniMax
  Music3 Studio, play the original recording, compare two takes at the same position.
- **A player of its own** — a ten-band equalizer, MilkDrop and spectrum visualisers, a Winamp 2 mode
  with eleven skins, and a two-deck DJ mode with cue, sync and a crossfader.
- **Plain files** — playlists, likes, sorting, a cover for every track, title, lyrics and cover
  written into each file's tags; models can move to another disk with one button.

### Train

- **HOT-Step-CPP Flash training** — [train a LoRA on your own recordings](guides/en/creating-music.md#hot-step-flash-lora) by default with NVIDIA CUDA. Choose LM or, if your profile supports it, DiT. Training on music generated from prompts is a separate option.
- **LoRA on supported models** — a catalogue of ready ones with their authors credited, a search on Hugging Face, and
  training of your own from a folder of songs: lyrics from lyric databases or by ear, styles written
  by listening, a checkpoint in the library in one click.

**Guides:** [Get started](guides/en/getting-started.md) · [Create and edit music](guides/en/creating-music.md) · [Models and runtimes](guides/en/models-and-runtimes.md) · [MCP and development](guides/en/automation-and-development.md) · [Screenshots and samples](guides/en/showcase.md) · [Community](guides/en/community.md)

## How fast is it

How long a 3-minute song takes, by graphics card: averages that installations reported over 30 days
(loading the models included; people run different model sets, so yours can differ).

| Your graphics card | A 3-minute song | Speed |
|---|---|---|
| NVIDIA, 24 GB or more | about 1 minute | 2.7× faster than real time |
| NVIDIA, 16 GB | about 2 minutes | 1.6× |
| NVIDIA, 12 GB | about 2 minutes | 1.4× |
| NVIDIA, 8 GB or less | about 5 minutes | 0.6× |
| AMD, 16 GB or more (Vulkan) | 3–4 minutes | 0.9× |
| Intel Arc, 12 GB (Vulkan) | about 7 minutes | 0.4× |
| Apple silicon, 24 GB or more | about 8 minutes | 0.4× |
| Apple silicon, 16 GB | about 15 minutes | 0.2× |
| AMD, 8 GB or less (Vulkan) | about an hour | 0.05× |
| No graphics card (processor) | about 2.5 hours | 0.02× |

On our RTX 4090 with the models loaded:

- **YuE2**, Q8_0 set — 30 seconds of a song in about 5 seconds; a 3:38 song in about 46 seconds.
- **ACE-Step 1.5 Turbo** — 30 seconds of music in under half a second.
- **MiniMax Music 3**, Minimal set — about three times faster than real time.
- **RVC** — a new voice for a 30-second vocal in under 0.3 seconds.

### ACE Music V1 Flash · RTX 4090 · Windows · CUDA 13.5

Median time from launch to WAV (s) and increase in VRAM (GiB) across three 120-second requests. ABC writes the score before rendering. Low VRAM was off.

| Engine | With ABC | Without ABC |
| --- | ---: | ---: |
| acemusic.cpp BF16 | 47.00 / 11.79 | 36.82 / 11.74 |
| acemusic.cpp Q8_0 | 34.00 / 7.98 | 26.15 / 7.94 |
| HOT-Step-CPP BF16 | 52.12 / 11.99 | 43.81 / 12.04 |
| HOT-Step-CPP Q8_0 | 44.24 / 8.71 | 35.12 / 8.73 |
| audio.cpp F16 | 54.79 / 11.64 | 43.29 / 11.45 |
| audio.cpp Q8_0 | 44.41 / 8.23 | 33.88 / 8.08 |

[Listen to all 36 recordings](https://timoncool.github.io/ACE-Music-Flash-Benchmark/)

## Screenshots

![The MIDI editor: chords, sections and notes](docs/screenshots/en-16-midi-editor.png)

| | |
|---|---|
| ![Two-deck DJ mode](docs/screenshots/en-23-dj-mode.png) | ![RVC voice catalogue](docs/screenshots/en-22-rvc-voices.png) |
| Two-deck DJ mode: cue, sync, pitch and the crossfader | RVC voices: a curated catalogue or your own checkpoint |
| ![The score](docs/screenshots/en-02-score.png) | ![Compare two takes](docs/screenshots/en-21-take-comparison.png) |
| The score as sheet music and as ABC text | Two takes compared at the same playback position |
| ![The equalizer and MilkDrop](docs/screenshots/en-13-listen.png) | ![The Winamp mode](docs/screenshots/en-14-winamp.png) |
| The equalizer and MilkDrop over the studio | The whole window as a skinned Winamp 2 |
| ![Songbook](docs/screenshots/en-20-songbook.png) | ![Any track to MIDI](docs/screenshots/en-09-midi.png) |
| A lyric and chord sheet with capo and transposition | Any track to MIDI, played against the original |
| ![Training your own LoRA](docs/screenshots/en-08-training.png) | ![Agent over MCP](docs/screenshots/en-11-agent.png) |
| Your own LoRA trained on the card | An agent over MCP: what to paste into the client |

The same screens in your language are on the [project page](https://timoncool.github.io/YuE2-Studio/);
more in the [Showcase](guides/en/showcase.md).

## Samples

Made in the released build on an RTX 4090 with the recommended BF16 set, nothing edited
afterwards. Listen in the browser on the [project page](https://timoncool.github.io/YuE2-Studio/#listen)
or download the MP3s from [docs/samples](docs/samples).

| Song | How it was made | Style |
|---|---|---|
| [Houseplant Party](docs/samples/houseplant-party.mp3) | English funk disco | funk disco, slap bass, wah guitar, brass, 118 BPM |
| [My Truck Talks Back](docs/samples/my-truck-talks-back.mp3) | Country | country, male baritone, pedal steel, fiddle, 96 BPM |
| [La Siesta](docs/samples/la-siesta.mp3) | Latin pop in Spanish | latin pop, nylon guitar, congas, piano montuno, 102 BPM |
| [外卖小哥](docs/samples/delivery-rider.mp3) | Mandarin city pop | city pop, electric piano, funky bass, 108 BPM |
| [月曜日のサムライ](docs/samples/monday-samurai.mp3) | Japanese rock, anime-opening style | j-rock, female voice, distorted guitars, 168 BPM |
| [Дача, лето, комары](docs/samples/dacha-leto-komary.mp3) | A full song from a style and lyrics | folk pop, warm male voice, accordion, 104 BPM |
| [Дача, лето, комары — джаз](docs/samples/dacha-jazz-cover.mp3) | Cover: SheetSage2 wrote down the melody of the song above, YuE2 sang it as jazz | vintage jazz swing, sultry female crooner, muted trumpet |
| [Понедельник](docs/samples/ponedelnik.mp3) | Blues rock, raspy voice | blues rock, overdriven guitar, hammond organ, 96 BPM |
| [Бабушка на дискотеке](docs/samples/babushka-na-diskoteke.mp3) | Re-rendered from its saved audio codes with 64 solver steps | disco pop, funky bass, string section, 120 BPM |
| [Борщ на орбите](docs/samples/borshch-na-orbite.mp3) | Ska punk | ska punk, brass section, offbeat guitar, 150 BPM |
| [Кот-программист](docs/samples/kot-programmist.mp3) | Synthwave pop, the second take | synthwave pop, analog synths, drum machine, 112 BPM |
| [Ночной вор Барсик](docs/samples/barsik.mp3) | Style and lyrics written by the built-in assistant from a one-line idea | pop-punk, distorted guitars, 185 BPM |

## Community reviews

Video reviews and tutorials from the community (the description links this repo):

<table>
  <tr>
    <td width="33%" align="center" valign="top">
      <a href="https://www.youtube.com/watch?v=6OnV_80f6ko"><img src="docs/reviews/r1.jpg" width="100%"></a><br/>
      <a href="https://www.youtube.com/watch?v=6OnV_80f6ko"><b>AI Controversy</b></a> · EN<br/>
      <sub>Ditch Suno: This FREE AI Makes Full Songs on Your PC</sub>
    </td>
    <td width="33%" align="center" valign="top">
      <a href="https://www.youtube.com/watch?v=JrNTvpoh318"><img src="docs/reviews/r2.jpg" width="100%"></a><br/>
      <a href="https://www.youtube.com/watch?v=JrNTvpoh318"><b>ArtSonica</b></a> · ID<br/>
      <sub>Music AI GRATIS OFFLINE / NO INTERNET</sub>
    </td>
    <td width="33%" align="center" valign="top">
      <a href="https://www.youtube.com/watch?v=XxkGZU89FII"><img src="docs/reviews/r3.jpg" width="100%"></a><br/>
      <a href="https://www.youtube.com/watch?v=XxkGZU89FII"><b>AI VINCI</b></a> · EN<br/>
      <sub>The Suno Killer is Here: it's called YuE2 Studio</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" align="center" valign="top">
      <a href="https://www.youtube.com/watch?v=kpaV_1jyO3E"><img src="docs/reviews/r4.jpg" width="100%"></a><br/>
      <a href="https://www.youtube.com/watch?v=kpaV_1jyO3E"><b>Mamedov Info</b></a> · RU<br/>
      <sub>YuE2-Studio: лучшая локальная замена Suno</sub>
    </td>
    <td width="33%" align="center" valign="top">
      <a href="https://www.youtube.com/watch?v=JPUU9zB7yio"><img src="docs/reviews/r5.jpg" width="100%"></a><br/>
      <a href="https://www.youtube.com/watch?v=JPUU9zB7yio"><b>ЮЛАВИ Studio</b></a> · RU<br/>
      <sub>Забудь про Suno? Тестируем YuE2 Studio локально</sub>
    </td>
    <td width="33%" align="center" valign="top">
      <a href="https://www.youtube.com/watch?v=-TjHGgxKwBU"><img src="docs/reviews/r6.jpg" width="100%"></a><br/>
      <a href="https://www.youtube.com/watch?v=-TjHGgxKwBU"><b>Wizzdome-Music</b></a> · EN<br/>
      <sub>YuE2 Studio On Your Own PC</sub>
    </td>
  </tr>
</table>

Eight more tutorials in English, Russian, Portuguese, Korean, Indonesian, French and Chinese are in the
[Showcase](guides/en/showcase.md#community-reviews). **Made a review or tutorial?** Put a link to the
project in the description and send it through [Issues](https://github.com/timoncool/YuE2-Studio/issues).

<a id="for-ai-agents"></a>

## Drive it from an agent (MCP)

While the studio is open it serves MCP at `http://127.0.0.1:8791/mcp`:

```bash
claude mcp add --transport http yue2-studio http://127.0.0.1:8791/mcp
```

An agent that finds the studio closed starts it with `--headless`: no window, a tray icon, and it
stops by itself after ten idle minutes. Start with **studio_status** and read the **studio://skill** resource or **studio** prompt. [llms.txt](llms.txt) links to the instructions. For Claude Code, save [the skill](docs/mcp-skill.md) as **~/.claude/skills/yue2-studio/SKILL.md**. Building from source and the architecture: [Automation and development](guides/en/automation-and-development.md).

## Anonymous statistics and news

The studio asks the author's server for news at start and then every hour. The request carries no id, so news
arrive whatever you choose below: new items appear on top of the News page or as a strip across the top of the window,
and with no connection the studio shows the news of its release.

The setup screen of the first start has a checkbox **Send anonymous usage statistics**, checked by default. The same
switch is in Settings → Anonymous statistics, next to **What is sent** (the exact report of today) and **New install
id**. While it is checked, the studio sends a day's report a minute after start, every six hours, two minutes after
work ends and when it closes (a later report of the same day replaces the earlier one):

- a random install id made on this computer, not tied to the hardware or an account; unchecking the box deletes it;
- the studio and its version, the OS name and version, the window language;
- the graphics card as vendor, a video memory bucket (up to 8, 12, 16, 24+ GB) and the backend (CUDA, Vulkan or
  processor);
- how many songs were made, failed or were cancelled that day, and the model sets they were made on: a ready-made
  set by name with its parts, one put together by hand by its parts, each with its number of songs;
- why a song failed, as one line with paths, names, links and anything in quotes removed on this computer before it
  leaves; the server keeps these reasons 30 days.

Never: lyrics, prompts, audio, file names or paths, anything personal. The server keeps the country Cloudflare
reports for the connection, not the IP address. `DO_NOT_TRACK=1` or `STUDIO_TELEMETRY=0` in the environment turns
statistics off entirely: no id exists and nothing is counted.

## Other Projects by [@timoncool](https://github.com/timoncool)

| Project | Description |
|---------|-------------|
| [MiniMax Music3 Studio](https://github.com/timoncool/MiniMax-Music3-Studio) | The same studio on MiniMax Music3 — the one this grew out of |
| [ACE-Step Studio](https://github.com/timoncool/ACE-Step-Studio) | AI music studio — songs, vocals, covers, videos |
| [Speech Studio](https://github.com/timoncool/speech-studio) | Offline voice studio — text-to-speech, voice cloning, speech recognition |
| [telegram-api-mcp](https://github.com/timoncool/telegram-api-mcp) | Full Telegram Bot API as an MCP server |

## Authors

- **Nerual Dreming** — [Telegram](https://t.me/nerual_dreming) | [X](https://x.com/nerualdreming) | [neuro-cartel.com](https://neuro-cartel.com) | [ArtGeneration.me](https://artgeneration.me)
- **Нейро-Софт** — [Telegram](https://t.me/neuroport) | portable neural networks

## Acknowledgements

- [ACE Music](https://huggingface.co/ACE-Music/ACE-Music-V1-Flash) for Flash, [Serveurperso](https://github.com/ServeurpersoCom/acemusic.cpp) for acemusic.cpp and [goldhub](https://huggingface.co/goldhub) for Ruach.

- [M-A-P](https://huggingface.co/m-a-p) for YuE2-3B, the YuE2 VAE and SheetSage2.
- [Mothersuperior](https://huggingface.co/Mothersuperior) for the real-audio tokenizer head the trainer's codes come from and its paired decoder adapter, the decoder companion every render and every training runs on.
- [Serveurperso](https://github.com/ServeurpersoCom) for yue2.cpp, its examples and the GGUF conversions.
- [scragnog](https://github.com/scragnog) for [HOT-Step-CPP](https://github.com/scragnog/HOT-Step-CPP): the LoRA trainer the studio runs (its native joint AR/NAR training for YuE2), the training weights in [scragnog/YuE2-GGUF](https://huggingface.co/scragnog/YuE2-GGUF), the VST3 host, and the noise reduction, Spectral Lifter and mastering designs the studio's audio processing is ported from.
- [sergree](https://github.com/sergree) for [matchering](https://github.com/sergree/matchering), the reference mastering algorithm, and [jeankassio](https://github.com/jeankassio) for the vocal naturalizer in [ComfyUI_MusicTools](https://github.com/jeankassio/ComfyUI_MusicTools).
- The authors of the LoRA in the catalogue, each credited and linked on its card: [Mothersuperior](https://huggingface.co/Mothersuperior), [monsterovich](https://huggingface.co/monsterovich), [atomtanstudio](https://huggingface.co/atomtanstudio), [HaileyStorm](https://huggingface.co/HaileyStorm) and [ntc-ai](https://huggingface.co/ntc-ai).
- The [LAME](https://lame.sourceforge.io) project for the MP3 encoder, [Xiph.Org](https://xiph.org/flac/) for libFLAC, the FLAC encoder, and [Serial-ATA](https://github.com/Serial-ATA/lofty-rs) for lofty, which writes the tags.
- [crmne](https://github.com/crmne) for [Spotifast](https://github.com/crmne/spotifast) (MIT): the equalizer solves its band gains as its `eq.rs` does.
- [Jordan Eldredge](https://github.com/captbaritone) and the Webamp team for [Webamp](https://github.com/captbaritone/webamp) (MIT), which the Winamp mode runs, and for the [Winamp Skin Museum](https://skins.webamp.org). Winamp and its base skin are Nullsoft's.
- [Jordan Berg](https://github.com/jberg) for [Butterchurn](https://github.com/jberg/butterchurn) and [butterchurn-presets](https://github.com/jberg/butterchurn-presets) (MIT), MilkDrop in the browser. MilkDrop itself is Ryan Geiss's, and each preset is its author's, named in its title.
- [Henrique Vianna](https://github.com/hvianna) for [audioMotion-analyzer](https://github.com/hvianna/audioMotion-analyzer) (AGPL-3.0), the spectrum looks of the visualiser.
- [Borewit](https://github.com/Borewit) for [music-metadata](https://github.com/Borewit/music-metadata) (MIT) and [Stuart Knightley](https://github.com/Stuk) for [JSZip](https://github.com/Stuk/jszip) (MIT), which read tracks and skins in the Winamp mode.
- The authors of the skins that come with the studio: Winamp's base skin 2.91 (Nullsoft); Winamp5 Classified (Sven Kistner, Zarko Jovic, GuidoD, Wildrose-Wally); Winamp3 Classified (Steve Gedikian, John Slegers, PeterPan, Wildrose-Wally); Bento Classified and Internet Archive (LuigiHann); Mac OS X 1.5 Aqua (DeeLight); TopazAmp (Kelly McLarnon); Vizor (ViDA); Zaxon Remake (Daniel Jansson); Green Dimension V2 (its author, who signs the readme in ASCII art); XMMS Turquoise (from the XMMS project). Each skin keeps its own readme inside the .wsz.
- [Wikimedia Commons](https://commons.wikimedia.org) and the photographers and filmmakers who give their work to it under CC0 or into the public domain, many of them through [Unsplash](https://unsplash.com): the pictures and clips a track and its video can wear. A chosen picture keeps a link to its page.
- [Florian Körner](https://github.com/FlorianKoerner) for [DiceBear](https://www.dicebear.com) (MIT) and the authors of its CC0 styles, the patterns a track without a cover wears, and the [resvg](https://github.com/linebender/resvg) authors, whose renderer writes them into the track as PNG.
- [MRafStudio](https://github.com/MRafStudio) for the ideas of [pull request #34](https://github.com/timoncool/YuE2-Studio/pull/34): the Activity log, sorting, likes kept in the library and stems under their song.
- [wangsoft](https://github.com/wangsoft) for the Hugging Face mirror setting from wangsoft's fork, and [SkySlider](https://github.com/SkySlider) for the Linux pieces from SkySlider's fork: adapter detection and the parent-death signal.
- [stalexxx](https://github.com/stalexxx) for [pull request #51](https://github.com/timoncool/YuE2-Studio/pull/51): the service on macOS with Metal, a question before quitting during a song, and a stop that is kept at once.
- [pytraveler](https://github.com/pytraveler) for [YuE2-ComfyUI](https://github.com/pytraveler/YuE2-ComfyUI) (Apache-2.0): the reader and writer of YuE2's score, the score as a MIDI file and a MIDI file read back into a score are ported from it.
- [ryohey](https://github.com/ryohey) for [signal](https://github.com/ryohey/signal) (MIT), the MIDI editor, and Milton Paredes for the A320U SoundFonts it plays (GPL-2.0).
- [chengzuopeng](https://github.com/chengzuopeng) for [pull request #586](https://github.com/timoncool/YuE2-Studio/pull/586): ♭ and ♯ in the chord names of a score's PDF.

## Report a problem

Open **Report a problem** in **Settings → About**. **Send via GitHub** opens the issue
form with your draft filled in. You can preview the report before choosing
**Send anonymously**, which lets Studio Hub file a public issue without a GitHub account.

## Support the Author

I build open-source software and do AI research. Most of what I create is free and available to everyone. Your donations help me keep creating without worrying about where the next meal comes from =)

<!-- donate:start -->
<p>
<a href="https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD"><img src=".github/donate/en-lava-button-7bb523e7.svg" alt="From any country, including China. One-time donation. Visa · Mastercard · Apple Pay · PayPal · JCB · Diners Club · Discover · PIX · SEPA · iDEAL / Wero · Bancontact · MB WAY · Mir · SBP" width="450"></a>&nbsp;&nbsp;<a href="https://boosty.to/neuro_art"><img src=".github/donate/en-boosty-button-024a53dd.svg" alt="From Russia, Belarus or CIS. Monthly subscription. Visa / Mastercard from any country (USD, EUR) · Russian cards (Mir) · SBP · SberPay" width="370"></a>
</p>
<p>
<a href="DONATE.md"><b>All the ways to support, with instructions</b></a> · <a href="https://timoncool.github.io/YuE2-Studio/donate.html">on the site</a>
</p>
<!-- donate:end -->

## Star History

<a href="https://github.com/timoncool/YuE2-Studio/stargazers">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="docs/stars-dark.svg" />
   <source media="(prefers-color-scheme: light)" srcset="docs/stars-light.svg" />
   <img alt="Star history chart" src="docs/stars-light.svg" />
 </picture>
</a>

## License

The studio is MIT, and so is yue2.cpp. **The models are not.** The YuE2-3B and YuE2 VAE
weights are **CC BY-NC 4.0 with an individual-creator permission**
([MODEL_LICENSE](https://github.com/multimodal-art-projection/YuE/blob/main/MODEL_LICENSE),
16 September 2026): personal users, content creators and musicians acting on their own may use
them free of charge and publish, sell, license or otherwise monetize the songs they make, as long
as the use is not illegal, harmful or deceptive. Companies that want to use the weights
commercially need a license from their authors. SheetSage2, which reads the source song for
covers, and the decoder companion (Mothersuperior) are **CC BY-NC 4.0** without that permission.

One bundled component is under a different licence: the visualiser's spectrum looks come from
[audioMotion-analyzer](https://github.com/hvianna/audioMotion-analyzer), which is **AGPL-3.0**;
its source, like the studio's, is public.

The score reader and writer and the MIDI import are ported from
[YuE2-ComfyUI](https://github.com/pytraveler/YuE2-ComfyUI), which is **Apache-2.0**; its licence is
kept in [licenses/YuE2-ComfyUI-Apache-2.0.txt](licenses/YuE2-ComfyUI-Apache-2.0.txt). The MIDI
editor is [signal](https://github.com/ryohey/signal), **MIT**, built from
[our fork](https://github.com/timoncool/signal/tree/studio); the A320U SoundFonts it plays are
**GPL-2.0**, their licence in [licenses/A320U-soundfont-GPL-2.0.txt](licenses/A320U-soundfont-GPL-2.0.txt).
The ♭ ♮ ♯ of chord names in a score's PDF come from a subset of [DejaVu Sans](https://dejavu-fonts.github.io/),
under the **Bitstream Vera** licence in [licenses/DejaVu-Sans-score-accidentals-Bitstream-Vera.md](licenses/DejaVu-Sans-score-accidentals-Bitstream-Vera.md).

### Model licenses

- **[ACE-Step XL Regrind V1](https://huggingface.co/mdmachine/ACEStep-XL-Regrind-V1)** by Alexander Allan (MDMAchine), A&E Concepts: weights under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).
- **[Hissyfilter](https://huggingface.co/mcnameface/ACE-Music-v1-Flash-hissyfilter)** by mcnameface: code under Apache-2.0; weights under the [ACE Music v1 Flash Community License Agreement](https://huggingface.co/scragnog/ACE-Music-V1-Flash-GGUF/blob/8a6eb3204b38ac4929d7508afd66509e77cbbcf0/LICENSE) (Copyright (c) 2026 TimeDomain, Inc.).
- **[DeFormer S/M](https://github.com/facebookresearch/DeFormer)** by Meta (facebookresearch) is licensed under [CC BY-NC 4.0](https://github.com/facebookresearch/DeFormer/blob/main/LICENSE). The [original weights](https://huggingface.co/facebook/DeFormer) were converted to GGUF F32 for UMS.
- **[MuScriptor](https://arxiv.org/abs/2607.08168)** by Kyutai and Mirelo: MIT for the code, CC BY-NC 4.0 for the weights.

For other downloadable models, see the authors’ terms and model cards:
[MuLaCover](https://github.com/HeartMuLa/MuLaCover/blob/e27fa7fa0da7c9817879cc6210cc5693f9327946/MODEL_LICENSE),
[Vevo2](https://huggingface.co/RMSnow/Vevo2),
[Stable Audio 3](https://huggingface.co/stabilityai/stable-audio-3-small-music),
[StableStep](https://huggingface.co/scragnog/HOT-Step-CPP-StableStep),
[MiniMax-H3](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE),
[Magenta RealTime 2](https://huggingface.co/google/magenta-realtime-2#terms-of-use),
[MiDashengLM](https://huggingface.co/mispeech/midashenglm-gen#license) and
[SoulX-Singer](https://huggingface.co/audio-cpp/SoulX-Singer-GGUF).

For each catalogue voice or LoRA adapter, follow the terms at its source, not the studio’s MIT license.

What changed and when is in [CHANGELOG.md](CHANGELOG.md).
