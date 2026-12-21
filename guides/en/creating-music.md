# Create and edit music

[Back to Ultimate Music Studio](../../README.md)

## ACE Music V1 Flash

In Ultimate Music Studio (UMS, formerly YuE2 Studio), open **Create** and choose
**ACE Music V1 Flash**. Start with **acemusic.cpp** and leave
**Low VRAM** on **Auto**. Install just the selected quality variant. The model settings
let you choose another quality or switch to HOT-Step-CPP or audio.cpp; see the
[Flash runtime comparison](models-and-runtimes.md#ace-music-v1-flash).

Pick a prompt example or try this one from the catalogue:

> Night-drive synth-pop, 108 BPM. An intimate low male vocal over a pulsing analog bass and clipped drum-machine beat. A glassy synth answers the verses. The chorus opens wide with layered harmonies and a rising arpeggio.

Put that description in **Style**, not in **Lyrics**. Add words on separate lines beneath
tags such as `[Verse]` and `[Chorus]`. For an instrumental, leave the lyrics empty and
describe the instruments instead of a voice.

In **Duration**, leave **Auto** on to let Flash choose the ending. For a song around two
minutes, choose the approximate option and enter 120 seconds. That gives the music room
to finish a phrase. Use the hard limit only when the track must fit a fixed slot: it can
stop mid-phrase. If these choices are missing, update the selected engine and its catalogue.

**Listen while generating** starts a preview as soon as audio is available in a supported
mode. A new take will not interrupt a track you are already playing.
On audio.cpp, **Vocal language code** can override automatic language selection.
If your profile offers **HoppouAI v3**, install its separate package and set the
strength to 1 for normal use or 0 to switch it off. This control takes no custom files.

### Scores, covers and repeat renders

When your profile offers ABC input, paste the notation in the score card or choose a score
from the library. Include the key (for example, `K:C`) and at least one complete bar.
Do not wrap the notation in `<abc>` tags. A cover made this way follows the notes, not the
original recording. Leave the input empty and enable **Compose an ABC score first** to
let Flash write the score instead. On HOT-Step-CPP, **King Balance** and **King Diverse**
are LM variants in Q4_K_M, Q8_0 and BF16. ABC is off by default on both. You can
enable it or paste your own notes, use a compatible LoRA and train your own.

The **Plan** describes the song's structure, separately from the notes. Leave **Music codes**
empty for a new performance. On acemusic.cpp, install the optional tokenizer to extract
codes from a local recording in your library without rendering a song. To reuse them,
turn off **Auto** in **Duration**, set the length and paste the comma-separated codes
into **Music codes (CSV)**. The original plan is optional.

On acemusic.cpp the default step count follows the sampler
(AB3: 15, Euler: 16) unless you set it yourself. An LM seed of `-1` follows the song seed;
use a separate nonnegative value to control it independently.

From a completed song, choose **Re-render** to use the saved engine and profile. If
acemusic.cpp saved both the plan and music tokens, re-rendering can reuse them instead
of running the language model again. Otherwise UMS sends the saved settings to the same
profile. Re-rendering makes one take, is not an extension or a switch to another engine,
and requires the saved profile and any selected adapter to remain available. For a different
engine, start a new take.

### HOT-Step Flash LoRA

1. In **Training**, choose **ACE Music V1 Flash** and an installed **HOT-Step-CPP** profile.
   Use a supported NVIDIA GPU and install the training tools for recordings when prompted.
   Installing the tools does not start a run.
2. Keep the default source, **your own recordings**. Add distinct tracks of up to 600 seconds
   each. Studio suggests a style and lyrics automatically. Correct any mistakes and mark
   tracks without vocals as instrumental. If you set a trigger word, keep it for generation.
   Under **Advanced**, you can ask the LM to write a separate plan for each recording
   and choose how detailed it should be. Enter text in **Style contains** to include only
   tracks whose style descriptions contain that text. Leave it blank to keep all styles.
3. Choose **LM** to learn musical sequences or **DiT** to learn how the audio sounds.
   For LM, a 512-token window needs at least 20.48 seconds of usable music. Use a smaller
   supported window for shorter clips. Keep at least one track in the training split.
4. For a planned break, set **Advanced → Pause at step** before starting training.
   Start training, then resume the paused run from the training history when ready.
   Keep the run folder, prepared data and **both** files
   from the same checkpoint: the adapter and the optimizer state. The adapter alone is
   enough to generate music, but not to resume training.
5. In **Create**, choose a compatible HOT-Step-CPP Flash profile. Select the saved LM or DiT
   adapter, set its strength and add your trigger word to **Style** if you used one.

Generating examples from prompts is a separate option. It trains on **generated music**,
not the sound of your recordings. Neither method guarantees a copy of a singer’s voice.

For an existing LoRA, filter the search by **ACE Music V1 Flash** and check the target:
**LM** (`flash-lm-lora-v1`) or **DiT** (`flash-dit-lora-v1` on a DiT-capable profile).
You can also put a compatible `.safetensors` in the adapter folder shown in Create and
refresh. Select one adapter. Lower its strength for a subtler effect or raise it for
a stronger one. On native `flash-server` profiles you can keep it selected while using
your own ABC and **Listen while generating**. The older `flash-corpus` adapter mode
renders the whole track offline before playback.

## What you can do

- **A player of its own** — a ten-band equalizer on Winamp's frequencies with its presets,
  your own and .EQF files; a MilkDrop visualiser with hundreds of presets, a spectrum in ten
  looks, a black hole with its disk of light that brightens and tilts with the song, or a flight
  through a tunnel that jumps on the loud notes, over the studio, fullscreen or in its own window; and a Winamp mode that turns the whole
  window into a skinned Winamp 2 whose windows move apart, dock and resize — the original skin
  and ten more included, sharp at any scale, the Winamp Skin Museum one click away,
  Ctrl+M to switch. The song, its place and the equalizer carry over both ways.

![Full-screen playback](../../docs/screenshots/en-player.webp)

*Open the player from a song to focus on its artwork and playback controls.*

<a name="dj-mode"></a>

- **Two-deck DJ mode** — load songs on decks A and B, set cue points, sync playback and mix
  between them with the central fader. Open **DJ mode** from the sidebar.

![Two-deck DJ mode](../../docs/screenshots/en-23-dj-mode.png)

*Cue, sync, pitch and mix two tracks in DJ mode.*
- **Save as, and a Files panel** — songs, stems, MIDI, lyric sheets, scores and videos are
  saved where you say, in Windows' own Save dialog, and the Files panel shows each save.
- **A proxy for the whole studio** — HTTP, HTTPS, SOCKS5 or SOCKS4, with a login: model
  downloads, Hugging Face, OpenRouter and updates go through it.
- **Models on another disk** — the setup screen and Settings show where the downloads are kept
  and how much room that disk has; one button moves the model sets, LoRAs, the stem separator,
  karaoke, the assistant's models, the trainer and Audio to MIDI to another folder, leaving a link
  so everything that shares them keeps working. Songs and datasets stay. One more button brings
  them back.
- **Full songs from a style and lyrics** — up to ten minutes, in the languages the model
  sings. In Russian YuE2 lyrics, try a combining acute accent (U+0301) after the vowel,
  for example за́мок (castle) or замо́к (lock). Listen to the resulting take to check the stress.
  On an RTX 4090 with the Q8_0 set a 3:38 song renders in about 46 seconds.
- **Songs one by one** — ask for several songs at once and each lands in the library as soon as
  it is finished, ready to play while the rest are still made; a stopped request keeps the songs
  it finished.
<a name="score-and-songbook"></a>

- **Read and edit the score** — the model writes its composition in ABC notation first; the
  studio engraves it as sheet music. Edit the notes, tempo or key and create again: the
  composition stays, the performance changes. Or switch to melody-only, or no score at all.
  **Songbook** prints lyrics and chords with transposition, capo and chord-shape options.

![Songbook chord sheet](../../docs/screenshots/en-20-songbook.png)

*Print a lyric and chord sheet with guitar shapes, capo and transpose controls.*
- **Compose the score first** — write only the score from the style and lyrics, without
  singing it (the studio's take on yue2.cpp's `yue-plan`), read and fix it, then create.
- **Covers** — SheetSage2 listens to a recording and writes its melody as a score; YuE2
  then sings that melody in your style. The words have to fit the melody: the original
  lyrics work best, new ones need the same syllables line by line with the stresses on
  the same notes, or the singing drifts off the tune — lines stretch, pause and slide into
  the wrong section. Transcription mistakes carry into the cover too. A track from your
  library can be transcribed from its menu.

<a name="rvc-voice-catalog"></a>

- **RVC voice conversion** — in **Studio tools**, install a curated voice or import an
  RVC checkpoint with its optional retrieval index. Use a voice to render a new take with
  the song's existing accompaniment. [RVC training and runtime details](../../docs/rvc-burn-runtime.md).

![RVC voice catalog in Studio tools](../../docs/screenshots/en-22-rvc-voices.png)

*Browse curated voices or import a checkpoint and optional retrieval index.*
- **Exact replay** — every track keeps its request and its audio codes, so it can be
  re-rendered bit for bit, or re-rendered with other steps, a new sound seed, several
  variations, or another output format, without composing again.
- **110 ready examples** — the style/lyrics/score sets that ship with yue2.cpp, covers
  included, one click to load.
- **Every engine setting** — all seven sampling knobs (temperature, top-p, top-k,
  repetition penalty and its window, minimum and maximum tokens) for the score and for the
  audio codes, flow-matching steps, guidance, both seeds, lossless FLAC or MP3. Prompts open and save as JSON or YAML in the engine's own request
  format, so they move freely between the studio, the yue2.cpp WebUI and `yue-synth`.
- **Structured song writing** — build a style from its musical fields and arrange lyrics in editable sections, while keeping the plain text editable. Give the writing assistant a language, a target of 8–32 lines and additional instructions.
- **Song and render controls** — voice and tempo fields; section, line/stanza and text-case tools; Keep/Words lyric preservation and exact checkpoint tokens; batch score-plan selection and chord mirroring in repeated sections. Edit scores with MIDI grid and octave controls. Transpose generation by −24 to +24 semitones, render vocals only through native HT-Demucs as MP3 or 32-bit WAV, and switch each LoRA on or off with weights from −10 to +10.
- **A writing assistant** — a local Gemma model or OpenRouter writes the style and lyrics
  from an idea and edits the score on request; or pick your connected agent (MCP) and it
  writes instead. Lyrics you wrote yourself get their section tags with one button, the
  words exactly as you wrote them.
- **Word-level karaoke** — enhanced LRC with a timestamp on every word, aligned by Parakeet
  or Whisper. Your lyrics are kept; only the timing is borrowed.
- **Six stems on the GPU** — drums, bass, other, vocals, guitar and piano with HT-Demucs.
- **A stem mixer** — a song's stems play together on one transport over its waveform, each with
  mute, solo, volume and pan, and a loop over a section: the drums with the bass alone, or the
  band without the voice. The stem files stay as separated.
- **Any track to MIDI** — a song, a stem or a processed take becomes multi-instrument MIDI
  (34 instrument groups and drums) with MuScriptor on the GPU, in the audio.cpp server.
  A piano roll fills in while it listens; play it against the original, mute or solo
  an instrument, save the .mid. Downloaded the first time it is used.
- **Restore a track after compression** — Apollo removes the artefacts of MP3 compression
  from a song or any audio file and gives 44.1 kHz in the source's channels, as a new track
  beside it, in the audio.cpp server.
- **A MIDI editor** — a piano roll with tracks, instruments and drums: play a song in from a
  MIDI keyboard or the computer's keys, record or draw it, edit a track's MIDI, save it to the
  library as a track and send it to a cover, or open the create form's score in it. A .mid
  file becomes the score: the voice and instrument chosen, chords read or guessed, karaoke
  words offered for the lyrics.
- **Every result is a track** — stems, a processed take, a re-render and a cover land in the
  library as tracks of their own, each marked with the one it was made from and keeping the
  settings it was made with.

<a name="compare-takes"></a>

- **Compare takes** — choose two versions in a playlist and A/B them at the same playback
  position, then mark the preferred take or open it in the library.
- **[Analyse sound](#analyse-sound)** — check a finished song or an imported recording for
  changes in tone, loudness and stereo width, and listen at the marked times.

![Compare two takes](../../docs/screenshots/en-21-take-comparison.png)

*Switch between takes without losing their playback position.*
- **LoRA** — LoRA and LoKr files for either half of the model, the composition or the
  sound, each with its own strength, picked in the create form. A catalogue of ready ones
  with their authors credited, and a search on Hugging Face that downloads what you pick.
- **Ruach Studio's sound in one step** — the "Ruach Studio" preset in Settings - Models puts their
  fine-tune in place of the set's model and their YuE2-VAE-RS x3 decoder in place of the VAE's
  own, and downloads what is missing; the decoder alone can be chosen on any set. It keeps the
  10-16 kHz band at the source's level and adds nothing above 20 kHz, at 4 GB of the card while it
  decodes against 2.5 GB. Six more community models - Ruach Studio's IRA and IRAE merges - are
  in the list of your own models, in Q8_0 and Q6_K.
<a name="rvc-voice-training"></a>

- **Train an RVC voice** — on Windows x64 with an NVIDIA GPU, train from isolated voice
  recordings and install the finished checkpoint into the voice catalog. See the
  [RVC training guide](../../docs/rvc-burn-runtime.md) for the runtime and steps.

![RVC voice training](../../docs/screenshots/en-25-rvc-training.png)

*The Training panel's RVC · Burn CUDA run settings.*

<a name="lora-training"></a>

- **Train your own LoRA** — an optional tab on the LoRA page: songs of one artist or
  style become a LoRA on your own card with HOT-Step's trainer and its tuned recipe (LoKr,
  Prodigy, lyric timing from a forced aligner that also reads Cyrillic). Every setting of
  the recipe is editable. Datasets move between this studio and MiniMax Music3 Studio as a
  folder, and each saved checkpoint goes into the LoRA library in one click.
  - **A three-step wizard** — drop a folder of songs, check them, train. Albums with a
    cue sheet are cut into songs; titles and artists come from the tags, the file name and
    the folders.
  - **Preparation on its own** — lyrics come from the lyric databases players use (LRCLIB,
    QQ Music, Kugou), word for word; only a song none of them knows has its vocals
    separated and is heard by Whisper, with its usual hallucinations filtered out. The
    assistant lays the lyrics out in sections. MOSS-Music listens to every song and the
    assistant writes its style, with the tempo measured by Beat This! on the card.
  - **Every song shows where it is** — the lyrics and styles appear as each song is done,
    one model on the card at a time, each loaded once for the whole batch. A song that
    failed or was stopped has a button that finishes just that song.
  - **Picks up after a restart** — each song keeps what it has; a preparation cut off by a
    crash or a restart carries on by itself and redoes nothing.
  - **Stop by drift or by epochs** — stop when the composition half drifts too far from
    the base, or after a set number of passes over the songs.
  - **A trigger word from the start** — every dataset gets a rare word made from its name,
    which you can change.
  - **Train further** — not there yet at 750 steps? Set 1000 and the run goes on from its
    latest checkpoint with the same recipe and songs; the loss chart and the checkpoints
    continue instead of starting over.

![Example LoRA training result and checkpoint](../../docs/screenshots/en-26-lora-training.png)

*A demonstration run with its loss curve, checkpoint comparison and **Step 50 · To LoRA** action.*
- **Audio processing** — noise reduction, the Spectral Lifter, a vocal naturaliser, your
  own VST3 plugins in a chain, and mastering to a reference track. Compare before and
  after while it plays, then keep the result as a version of the track or throw it away.

![Compare processed audio before saving](../../docs/screenshots/en-normalise.webp)

*Listen to the processed result against the original before saving it as a new track.*
- **The sound as the model made it** — the engine renders 32-bit float and the studio encodes
  it once, changing nothing on the way: lossless 24-bit FLAC by default (libFLAC, the reference
  encoder), MP3 with LAME when you choose it. Normalisation is a stage under Process, after
  mastering, never part of generation.
- **Export for release** — from a song's menu: WAV in 16, 24 bits or 32-bit float, FLAC in 16 or
  24, MP3 from 128 to 320 kbps, at its own rate or 44.1–96 kHz, brought on the way to a loudness
  target: −14 LUFS for streaming, −16 for Apple Music and podcasts, −23 for broadcast, or your
  own, under a true-peak ceiling. A report shows loudness and peak before and after; the song in
  the library is untouched. The same window gives the song's MIDI - the whole score, or its lead,
  voice line or chords alone - and an Ableton Live 12 project with the song, its stems and its
  MIDI on their tracks.
- **A library of plain files** — search, playlists, cover art from prompt templates, tracks
  exported with title, lyrics and cover in their own tags (Vorbis comments in a FLAC, ID3 in an
  MP3). Interface in English, Russian,
  Chinese, Japanese, Korean and Portuguese.

![Imported tracks in the Library](../../docs/screenshots/en-library.webp)

*Imported audio appears in the Library alongside songs made in Studio.*
- **A cover for every track** — a track without one wears a free (CC0) Wikimedia Commons
  photograph that fits the genres, moods and instruments of its style, a pattern in one of 21
  DiceBear styles, or a cover OpenRouter generates for every new track. It is chosen by the
  track's seed, so it stays the same, a stem wears its song's, and it is written into the file,
  so players show it after the download.
- **One picture window** — for a cover, and for the background and centre of a music video:
  Commons photographs by search starting from the scenes a style calls up, clips free of
  copyright for a background, the track's pattern in any style, generation through
  OpenRouter, or a file of your own. No keys, no stock-site accounts.
- **Music videos** — a visualiser video of any track in 16:9, 9:16 or 1:1, with karaoke
  lyrics, text layers and effects, rendered to MP4 on your machine.
- **Activity** — a log in the sidebar of every change a connected agent makes and every
  message the studio shows.
- **No window when an agent works, a tray when you want it** — `--headless` starts the studio with
  only a tray icon, and it stops by itself after ten idle minutes; `--stop` ends it when its
  window is hidden and nothing is at work. "Keep running in the system tray when the window is
  closed" hides the window instead of quitting, and a second launch brings up the one that runs.
- **Likes, sorting and stems in order** — a like is kept with the song for every window and
  agent, every list sorts by date, title or length, and a song's stems fold under it.
- **A song from a seed** — hum, play or write an opening, turn on "Continue the song from this
  score", and the model writes the rest of the song on from it in its key and meter, the opening
  coming back as a hook.
- **Chord bed** — a score of chords over rests written at once in the tempo, key and meter you set,
  one section per lyrics tag. For a song with words the model writes its melody over those chords,
  section by section, and the song keeps the score with that melody; an instrumental is played
  from the bed as it stands, with no planning step.
- **Chords and sections** — chord variety so the song stops looping one progression, sections that
  do not open the way the one before did, chords outside the key, and the score held to the
  lyrics' sections in their order.
- **Covers that line up** — Match sections to the score retags the lyric blocks by where the source
  recording sings them; the score view moves the voice an octave down or up, apart from the band,
  and Instrumental hands the voice's notes to the instrument and keeps the chords.
- **Extend a song** — Re-render composes on from the track's last frame by 15 seconds to 2 minutes;
  with a score, each section's words wait until the score reaches it.
- **AB2 solver** — one network evaluation a step instead of two, about twice as fast at the same
  steps; midpoint stays the default.
- **Around every song** — a note of your own on each song, its parameters sent back to the form,
  shown as JSON or saved to a file; the engine's stage, step and time left on the card while it
  renders; video export from 1080p to 240p with AAC from 128 to 320 kbps; quitting while a song is
  made asks first, and a song the studio was closed on starts again; karaoke can recognise words
  with Parakeet Ultra, Moondream's fine-tune of Parakeet.

## Analyse sound

1. Open **Song Details** for a finished song or a recording you imported into the Library.
   If the song has **Versions**, choose the recording to measure first.
2. Select **Analyse sound**. The analysis runs locally, without a reference upload. It
   reads the recording as it is, without changing the original or applying player effects.
   Use stereo audio at 44.1 or 48 kHz with at least three seconds of audible sound.
3. Under **Places to check**, select a time to hear that passage in the Studio player.
   Look for the loudest and densest passages, the highest peak, the brightest passage and
   the largest change in timbre. A flat peak or negative stereo correlation gets a marker
   only when detected. A marker is a reason to listen, not proof of a defect.

**Richness** and **Mastering** are experimental indices from 0 to 100, not percentages or
judgements of the music. Each averages four equally weighted groups:

- **Richness** compares frequency coverage, variation in timbre, high-frequency energy
  and stereo width against 72 FLAC recordings, mostly metal. A high rank means more of
  that attribute. Brighter or wider is not necessarily better.
- **Mastering** checks dynamics, peaks, stereo and tone. A higher score means fewer
  measured risks. For example, check true peak (dBTP) and peaks over 0 dBTP alongside
  integrated loudness (LUFS), not just the overall score.

**Measurements** shows the observed range for each calibrated feature, not a recommended
target. High-frequency levels are relative to power below 20 kHz, not absolute dBFS.
**Stereo by band** shows six bands from 0 to 20 kHz. Side/Mid in dB compares the difference
between the channels with their sum. A dash means there was no usable reading.

**Cancel** stops the request. Switching songs or versions clears the report; select
**Analyse sound** again for the new recording. The service measures one recording at a
time. If it reports missing tools, open the error details to identify the missing program.
Make MixLens and FFmpeg available to Studio in its `analysis-tools` directory or on
`PATH`, then retry. Use matching tool versions when comparing recordings: **How to read
this** shows the FFmpeg build and MixLens digest. A failed measurement gives an error,
not a score of zero.

## Compose and edit MIDI

The embedded Signal editor has multiple tracks, instruments, drums, MIDI keyboard recording, tempo changes, editable chord symbols and section markers. Save a new composition as MIDI and rendered audio in the library, or update an existing track’s MIDI. SoundFonts are bundled locally; the editor sends no analytics.

In YuE2, the same editor opens ABC scores and applies notes, chords and sections back to the create form. The visual editor replaces the older separate score editor. Use **Apply** to update the ABC score, or send a library MIDI track to cover mode.

Next: [get started](getting-started.md) · [choose models and engines](models-and-runtimes.md) ·
[browse sample tracks](showcase.md) · [get help](community.md#report-a-problem).
